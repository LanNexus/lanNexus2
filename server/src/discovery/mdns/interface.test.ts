import { describe, expect, it } from 'bun:test';
import {
  classifyContainerNetwork,
  listIpv4Interfaces,
  selectFromInterfaces,
  type MdnsInterface,
} from './interface';

function iface(overrides: Partial<MdnsInterface> = {}): MdnsInterface {
  return {
    name: 'eth0',
    address: '192.168.1.20',
    netmask: '255.255.255.0',
    mac: 'aa:bb:cc:dd:ee:ff',
    virtual: false,
    ...overrides,
  };
}

describe('mDNS interface selection', () => {
  it('lists only non-internal IPv4 interfaces', () => {
    const interfaces = listIpv4Interfaces();
    expect(Array.isArray(interfaces)).toBe(true);
    for (const entry of interfaces) {
      expect(entry.address).not.toBe('127.0.0.1');
      expect(entry.address).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    }
  });

  it('prefers the default-route address', () => {
    const selected = selectFromInterfaces(
      [iface({ name: 'eth0', address: '192.168.1.20' }), iface({ name: 'wlan0', address: '10.0.0.5' })],
      '10.0.0.5',
    );
    expect(selected?.name).toBe('wlan0');
  });

  it('falls back to the first non-virtual, non-link-local interface', () => {
    const selected = selectFromInterfaces(
      [
        iface({ name: 'docker0', address: '172.17.0.1', virtual: true }),
        iface({ name: 'eth0', address: '169.254.1.5' }),
        iface({ name: 'wlan0', address: '192.168.1.20' }),
      ],
      null,
    );
    expect(selected?.name).toBe('wlan0');
  });

  it('prefers a physical LAN interface over a VPN default route', () => {
    const selected = selectFromInterfaces(
      [
        iface({ name: 'surfshark_wg', address: '10.14.0.2', virtual: true }),
        iface({ name: 'eth0', address: '192.168.1.20' }),
      ],
      '10.14.0.2',
    );
    expect(selected?.name).toBe('eth0');
  });

  it('returns null when there are no interfaces to select', () => {
    expect(selectFromInterfaces([], null)).toBeNull();
    expect(selectFromInterfaces([], '10.0.0.5')).toBeNull();
    expect(selectFromInterfaces([], null, 'eth0')).toBeNull();
  });

  it('uses an explicit override by name or address', () => {
    const interfaces = [
      iface({ name: 'eth0', address: '192.168.1.20' }),
      iface({ name: 'wlan0', address: '10.0.0.5' }),
    ];
    expect(selectFromInterfaces(interfaces, null, 'wlan0')?.address).toBe('10.0.0.5');
    expect(selectFromInterfaces(interfaces, null, '192.168.1.20')?.name).toBe('eth0');
    expect(selectFromInterfaces(interfaces, null, 'missing')).toBeNull();
  });

  it('classifies container bridge interfaces', () => {
    expect(classifyContainerNetwork(iface({ name: 'eth0' }), true)).toEqual({
      inContainer: true,
      bridge: false,
    });
    expect(classifyContainerNetwork(iface({ name: 'docker0' }), true)).toEqual({
      inContainer: true,
      bridge: true,
    });
    expect(classifyContainerNetwork(iface({ address: '172.17.0.2' }), true).bridge).toBe(true);
    expect(classifyContainerNetwork(iface({ name: 'eth0' }), false)).toEqual({
      inContainer: false,
      bridge: false,
    });
  });
});
