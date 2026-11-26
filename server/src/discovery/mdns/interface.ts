import { existsSync } from 'node:fs';
import os from 'node:os';
import { createSocket } from 'node:dgram';
import { logger } from '@/shared/utils/logger';

export interface MdnsInterface {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  virtual: boolean;
}

export interface ContainerNetworkInfo {
  inContainer: boolean;
  bridge: boolean;
}

// Interfaces that never reach a physical LAN. mDNS on these is useless at best
// and a container bridge at worst.
const VIRTUAL_INTERFACE =
  /^(utun|tun|tap|wg|.*_wg|tailscale|zt|ppp|docker|veth|br-|virbr|vmnet|hamachi|cilium|cali|kube|podman|surfshark)/i;
const BRIDGE_INTERFACE = /^(docker|br-|veth|cilium|cali|kube|podman)/i;

function isIpv4Interface(info: os.NetworkInterfaceInfo): boolean {
  return (info.family === 'IPv4' || (info.family as unknown) === 4) && !info.internal;
}

/** Enumerate non-internal IPv4 interfaces. */
export function listIpv4Interfaces(): MdnsInterface[] {
  const interfaces: MdnsInterface[] = [];

  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const info of entries ?? []) {
      if (!isIpv4Interface(info)) continue;
      interfaces.push({
        name,
        address: info.address,
        netmask: info.netmask,
        mac: info.mac,
        virtual: VIRTUAL_INTERFACE.test(name),
      });
    }
  }

  return interfaces;
}

/**
 * Find the source address the OS would use to reach the internet. A UDP
 * `connect` sends no packets; it only makes the kernel pick a route. This is
 * how the responder prefers the same interface a browser would use, without
 * shelling out to `ip route`.
 */
export function getDefaultRouteAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    let settled = false;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      socket.close();
      resolve(value);
    };

    socket.once('error', () => finish(null));

    try {
      socket.bind(0, '0.0.0.0', () => {
        try {
          socket.connect(53, '8.8.8.8', () => {
            try {
              finish(socket.address().address);
            } catch {
              finish(null);
            }
          });
        } catch {
          finish(null);
        }
      });
    } catch {
      finish(null);
    }
  });
}

/**
 * Choose the interface to advertise. An explicit override wins; otherwise the
 * default-route address is preferred, then the first non-virtual, non
 * link-local IPv4 interface.
 */
export function selectFromInterfaces(
  interfaces: MdnsInterface[],
  defaultRouteAddress: string | null,
  override?: string,
): MdnsInterface | null {
  if (override) {
    const byName = interfaces.find((iface) => iface.name === override);
    if (byName) return byName;
    const byAddress = interfaces.find((iface) => iface.address === override);
    if (byAddress) return byAddress;
    return null;
  }

  const nonVirtual = interfaces.filter(
    (iface) => !iface.virtual && !iface.address.startsWith('169.254.'),
  );
  const virtual = interfaces.filter(
    (iface) => iface.virtual && !iface.address.startsWith('169.254.'),
  );

  // Prefer a physical interface that owns the default route.
  if (defaultRouteAddress) {
    const match = nonVirtual.find((iface) => iface.address === defaultRouteAddress);
    if (match) return match;
  }

  // A VPN/tunnel often owns the default route; the LAN is the better mDNS
  // interface, so prefer any physical interface over the tunnel.
  if (nonVirtual.length > 0) return nonVirtual[0]!;

  // Single-interface hosts (or VPN-only hosts) fall back to the tunnel.
  if (defaultRouteAddress) {
    const match = virtual.find((iface) => iface.address === defaultRouteAddress);
    if (match) return match;
  }

  return interfaces.find((iface) => !iface.address.startsWith('169.254.')) ?? interfaces[0] ?? null;
}

/** Resolve the interface to advertise, honoring `MDNS_INTERFACE`. */
export async function selectMdnsInterface(override?: string): Promise<MdnsInterface | null> {
  const interfaces = listIpv4Interfaces();
  if (interfaces.length === 0) return null;
  const defaultRouteAddress = await getDefaultRouteAddress();

  if (override) {
    const match = selectFromInterfaces(interfaces, defaultRouteAddress, override);
    if (match) return match;
    logger.warn('MDNS_INTERFACE does not match any interface; falling back to auto-selection', {
      override,
    });
  }

  return selectFromInterfaces(interfaces, defaultRouteAddress);
}

function isInCidr(address: string, cidr: string): boolean {
  const [networkRaw, prefixRaw] = cidr.split('/');
  const network = networkRaw ?? '';
  const prefix = Number(prefixRaw);
  const addrParts = address.split('.').map(Number);
  const netParts = network.split('.').map(Number);

  if (addrParts.length !== 4 || netParts.length !== 4 || !Number.isInteger(prefix)) return false;

  const toBits = (parts: number[]): number =>
    parts.reduce((acc, part) => ((acc << 8) | part) >>> 0, 0);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toBits(addrParts) & mask) === (toBits(netParts) & mask);
}

/**
 * Classify whether the selected interface is a container bridge. Multicast on
 * a bridge never reaches the physical LAN, so callers warn the operator.
 */
export function classifyContainerNetwork(
  iface: MdnsInterface,
  inContainer: boolean,
): ContainerNetworkInfo {
  return {
    inContainer,
    bridge: BRIDGE_INTERFACE.test(iface.name) || isInCidr(iface.address, '172.17.0.0/16'),
  };
}

export function detectContainerNetwork(iface: MdnsInterface): ContainerNetworkInfo {
  const inContainer =
    existsSync('/.dockerenv') ||
    existsSync('/run/.containerenv') ||
    Boolean(process.env.KUBERNETES_SERVICE_HOST);
  return classifyContainerNetwork(iface, inContainer);
}
