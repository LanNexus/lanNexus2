import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, lstatSync, readdirSync } from 'node:fs';
import { resolve, join, dirname, win32 } from 'node:path';

export const windowsHelper = resolve(import.meta.dir, '../../native/windows/lannexus-owner.exe');
let ready: boolean | undefined;
export function backendReady(): boolean {
  if (process.platform === 'linux') return true;
  if (process.platform !== 'win32') return false;
  return ready ??= existsSync(windowsHelper) && spawnSync(windowsHelper, ['--probe'], { windowsHide: true }).status === 0;
}
export function requireBackend(): void {
  if (!backendReady()) throw new Error('Lifecycle backend unavailable. On Windows build native/windows/lannexus-owner.exe using native/windows/build.ps1 in an MSVC Developer PowerShell; runtime compilation is never performed.');
}
export function protectDataDirectory(path: string): void {
  if (process.platform !== 'win32') return;
  requireBackend();
  for (let ancestor = resolve(path);; ancestor = dirname(ancestor)) {
    if (existsSync(ancestor) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Reparse paths cannot hold private agent data');
    if (ancestor === dirname(ancestor)) break;
  }
  mkdirSync(path, { recursive: true });
  const protect = (target: string) => {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) throw new Error('Reparse paths cannot hold private agent data');
    if (spawnSync(windowsHelper, ['--protect', resolve(target)], { windowsHide: true }).status !== 0) throw new Error('Cannot secure Windows agent data directory ACL; refusing to write private data');
    if (stat.isDirectory()) for (const name of readdirSync(target)) protect(join(target, name));
  };
  protect(path);
}
export function workerEnvironment(root: string, platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, TMPDIR: root, LANG: 'C.UTF-8' };
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !/^[a-z]:\\/i.test(systemRoot)) throw new Error('Windows SystemRoot must be an absolute local path');
  return { SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATH: win32.join(systemRoot, 'System32'), TEMP: root, TMP: root, USERPROFILE: root, HOME: root };
}
