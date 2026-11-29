import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, lstatSync, readdirSync } from 'node:fs';
import { resolve, join, dirname, win32 } from 'node:path';

const protectedDirectories = new Map<string, { dev: number; ino: number; birthtimeMs: number }>();

declare const LANNEXUS_AGENT_STANDALONE: boolean;
export const isStandalone = typeof LANNEXUS_AGENT_STANDALONE !== 'undefined' && LANNEXUS_AGENT_STANDALONE;
export const lifecycleWorkerFlag = '--lifecycle-worker';

export function backendReady(): boolean {
  return process.platform === 'linux' || process.platform === 'win32';
}
export function requireBackend(): void {
  if (!backendReady()) throw new Error(`Lifecycle execution is unsupported on ${process.platform}`);
}
function windowsSystemRoot(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !/^[a-z]:\\/i.test(systemRoot)) throw new Error('Windows SystemRoot must be an absolute local path');
  return systemRoot;
}
function currentWindowsSid(systemRoot: string): string {
  const result = spawnSync(join(systemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'],
    { windowsHide: true, encoding: 'utf8' });
  if (result.error) throw new Error(`Cannot determine the current Windows account SID: ${result.error.message}`);
  const sid = typeof result.stdout === 'string' ? result.stdout.match(/\bS-1-(?:\d+-)+\d+\b/)?.[0] : undefined;
  if (result.status !== 0 || !sid) throw new Error('Cannot determine the current Windows account SID');
  return `*${sid}`;
}
function assertWindowsDataTree(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error('Reparse paths cannot hold private agent data');
  if (stat.isDirectory()) for (const name of readdirSync(path)) assertWindowsDataTree(join(path, name));
}
function protectWindowsPath(path: string, sid: string, systemRoot: string): void {
  const executable = join(systemRoot, 'System32', 'icacls.exe');
  const reset = spawnSync(executable, [path, '/reset'], { windowsHide: true, encoding: 'utf8' });
  if (reset.error) throw new Error(`Cannot reset Windows agent data directory ACL: ${reset.error.message}`);
  if (reset.status !== 0) throw new Error(`Cannot reset Windows agent data directory ACL (icacls exit ${reset.status})`);
  const result = spawnSync(executable,
    [path, '/inheritance:r', '/grant:r', `${sid}:(OI)(CI)F`], { windowsHide: true, encoding: 'utf8' });
  if (result.error) throw new Error(`Cannot secure Windows agent data directory ACL: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Cannot secure Windows agent data directory ACL (icacls exit ${result.status})`);
  // Repair existing explicit ACLs in one process, inheriting only from the secured root.
  if (readdirSync(path).length > 0) {
    const children = spawnSync(executable, [join(path, '*'), '/reset', '/T', '/L', '/Q'],
      { windowsHide: true, encoding: 'utf8' });
    if (children.error) throw new Error(`Cannot secure Windows agent data contents ACL: ${children.error.message}`);
    if (children.status !== 0) throw new Error(`Cannot secure Windows agent data contents ACL (icacls exit ${children.status})`);
  }
}
export function protectDataDirectory(path: string): void {
  if (process.platform !== 'win32') return;
  requireBackend();
  for (let ancestor = resolve(path);; ancestor = dirname(ancestor)) {
    if (existsSync(ancestor) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Reparse paths cannot hold private agent data');
    if (ancestor === dirname(ancestor)) break;
  }
  mkdirSync(path, { recursive: true });
  const root = resolve(path);
  const stat = lstatSync(root);
  const key = root.toLowerCase();
  const protectedDirectory = protectedDirectories.get(key);
  if (protectedDirectory?.dev === stat.dev && protectedDirectory.ino === stat.ino &&
      protectedDirectory.birthtimeMs === stat.birthtimeMs) return;
  assertWindowsDataTree(root);
  const systemRoot = windowsSystemRoot();
  protectWindowsPath(root, currentWindowsSid(systemRoot), systemRoot);
  protectedDirectories.set(key, { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs });
}
export function terminateWindowsProcessTree(pid: number): void {
  if (process.platform !== 'win32') throw new Error('Windows process-tree termination requires a Windows agent');
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid owned Windows process ID');
  const result = spawnSync(join(windowsSystemRoot(), 'System32', 'taskkill.exe'),
    ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
  if (result.error) throw new Error(`Windows process-tree termination failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Windows process-tree termination failed (taskkill exit ${result.status})`);
}
export function workerEnvironment(root: string, platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, TMPDIR: root, LANG: 'C.UTF-8' };
  const systemRoot = windowsSystemRoot();
  const userProfile = process.env.USERPROFILE;
  if (!userProfile || !/^[a-z]:\\/i.test(userProfile)) throw new Error('Windows USERPROFILE must be an absolute local path');
  return { SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATH: win32.join(systemRoot, 'System32'), TEMP: root, TMP: root, USERPROFILE: userProfile, HOME: userProfile };
}
