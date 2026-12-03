import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { JobRunner } from '../src/core/job-runner';
import { confinedPath, createFileRuntime, downloadUpload, extractZip } from '../src/core/script-runtime';
import { hasMeaningfulBlockly } from '../src/core/lifecycle-commands';
import { workerEnvironment } from '../src/core/platform';
import type { AgentConfig } from '../src/config';
import type { AgentLogger } from '../src/logger';
import type { ServerClient } from '../src/api/server-client';

const roots: string[] = [];
afterEach(async () => {
  if (process.platform === 'win32') Bun.gc(true);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
async function temporary() { const root = await mkdtemp(join(tmpdir(), 'lifecycle-test-')); roots.push(root); return root; }
const logger = { info() {}, error() {}, warn() {}, debug() {} } as unknown as AgentLogger;

test('signBytes signs hex or byte data with HMAC-SHA1 and rejects malformed inputs', async () => {
  const { signBytes, hexToBytes } = createFileRuntime('/unused', 'https://controller.test');
  const options = { algorithm: 'HMAC-SHA1', keyHex: '0b'.repeat(20) };
  const data = Buffer.from('Hi There');
  const expected = 'b617318655057264e28bc0b6fb378c8ef146be00';
  expect(await signBytes(data.toString('hex'), options)).toBe(expected);
  expect(await signBytes(data, options)).toBe(expected);
  expect(await signBytes(hexToBytes(data.toString('hex')), options)).toBe(expected);
  expect(hexToBytes('')).toEqual(new Uint8Array());
  expect(() => hexToBytes('abc')).toThrow('Invalid hexadecimal data');
  expect(() => hexToBytes('zz')).toThrow('Invalid hexadecimal data');
  await expect(signBytes('abc', options)).rejects.toThrow('Invalid hexadecimal signing data');
  await expect(signBytes('', { ...options, keyHex: '0x00' })).rejects.toThrow('Invalid hexadecimal signing key');
  await expect(signBytes('', { ...options, algorithm: 'HMAC-SHA256' })).rejects.toThrow('Unsupported signing algorithm');
});

test('download rejection identifies mismatched origins without exposing URL secrets', async () => {
  const controller = 'http://controller.invalid:3000';
  let message = '';
  try {
    await downloadUpload(controller, 'http://user:private-password@other.invalid:3000/uploads/servers/archive.zip?token=private-query#private-fragment', 'unused');
    throw new Error('Expected download rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toContain('download origin http://other.invalid:3000 does not match controller origin http://controller.invalid:3000');
  expect(message).toContain('AGENT_ACCESS_URL');
  expect(message).toContain('URL credentials are not allowed');
  expect(message).toContain('URL query strings and fragments are not allowed');
  for (const secret of ['user:', 'private-password', 'private-query', 'private-fragment']) {
    expect(message).not.toContain(secret);
  }
});

test('download rejection distinguishes invalid upload paths from origin mismatches', async () => {
  const controller = 'http://controller.invalid:3000';
  await expect(downloadUpload(controller, '/archives/server.zip', 'unused')).rejects.toThrow(
    'Downloads must be controller upload URLs: path must start with /uploads/games/ or /uploads/servers/',
  );
  await expect(downloadUpload(controller, '/uploads/servers/%61rchive.zip', 'unused')).rejects.toThrow(
    'Downloads must be controller upload URLs: encoded paths and backslashes are not allowed',
  );
});

test('file helpers confine paths and refuse symlinks', async () => {
  const root = await temporary();
  const runtime = createFileRuntime(root, 'http://localhost:3000');
  await runtime.createFile(root, 'test.txt', ['hello', 'world']);
  expect(await Bun.file(join(root, 'test.txt')).text()).toBe('hello\nworld');
  await expect(confinedPath(root, '../escape')).rejects.toThrow('escapes');
  await symlink('/tmp', join(root, 'link'));
  await expect(confinedPath(root, 'link', 'escape')).rejects.toThrow('Symbolic');
  await expect(runtime.removeFolder(root, '')).rejects.toThrow('root');
});

function storedZip(name: string, text: string): Buffer {
  const filename = Buffer.from(name), data = Buffer.from(text);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + filename.length, 12); end.writeUInt32LE(local.length + filename.length + data.length, 16);
  return Buffer.concat([local, filename, data, central, filename, end]);
}

test.skipIf(process.platform !== 'win32')('extractArchive supports profile source and destination paths', async () => {
  const root = await temporary();
  const profile = join(root, 'profile');
  const install = join(root, 'install');
  await Bun.write(join(profile, 'archive.zip'), storedZip('server.txt', 'installed'));
  await Bun.write(join(install, 'marker'), '');
  const runtime = createFileRuntime(install, 'http://localhost:3000', profile);

  await runtime.extractArchive('%USERPROFILE%', 'archive.zip', '%USERPROFILE%/output');
  expect(await Bun.file(join(profile, 'output', 'server.txt')).text()).toBe('installed');
  await expect(runtime.extractArchive('%USERPROFILE%', 'archive.zip', '%USERPROFILE%/../outside'))
    .rejects.toThrow();
});

type ZipFixture = { name: string; data?: string | Buffer; mode?: number; deflate?: boolean };
function fixtureZip(entries: ZipFixture[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const filename = Buffer.from(entry.name), data = Buffer.from(entry.data ?? '');
    const payload = entry.deflate ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    central.writeUInt32LE(payload.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) * 65536) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, filename, payload); centrals.push(central, filename);
    offset += local.length + filename.length + payload.length;
  }
  const central = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

test('ZIP extracts multiple non-empty entries without accumulating FileHandle warnings', async () => {
  const root = await temporary();
  const archive = join(root, 'archive.zip');
  const output = join(root, 'output');
  const entries = Array.from({ length: 16 }, (_, i) => ({ name: `file-${i}`, data: `entry ${i}`, deflate: i % 2 === 0 }));
  await Bun.write(archive, fixtureZip(entries));
  const warnings: Error[] = [];
  const onWarning = (warning: Error) => {
    if (warning.name === 'MaxListenersExceededWarning' && warning.message.includes('FileHandle')) warnings.push(warning);
  };
  process.on('warning', onWarning);
  try {
    await extractZip(root, archive, output);
    for (const entry of entries) expect(await Bun.file(join(output, entry.name)).text()).toBe(entry.data);
    expect(warnings).toEqual([]);
  } finally {
    process.off('warning', onWarning);
  }
});

test('ZIP sibling aliases before and after targets are regular copies with target executable mode', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  await Bun.write(zip, fixtureZip([
    { name: 'lib/before.so', data: 'real.so', mode: 0o120777 },
    { name: 'lib/real.so', data: 'library', mode: 0o100755, deflate: true },
    { name: 'lib/after.so', data: 'real.so', mode: 0o120600, deflate: true },
    { name: 'lib/plain', data: 'plain', mode: 0o100644 },
    { name: 'lib/plain-copy', data: 'plain', mode: 0o120777 },
  ]));
  await extractZip(root, zip, join(root, 'output'));
  for (const name of ['before.so', 'real.so', 'after.so']) {
    const path = join(root, 'output/lib', name), stat = await lstat(path);
    expect(stat.isFile()).toBe(true); expect(stat.isSymbolicLink()).toBe(false);
    if (process.platform !== 'win32') expect(stat.mode & 0o111).toBe(0o100);
    expect(await Bun.file(path).text()).toBe('library');
  }
  if (process.platform !== 'win32') expect((await lstat(join(root, 'output/lib/plain-copy'))).mode & 0o111).toBe(0);
});

test('ZIP rejects unsafe, invalid UTF-8, missing and indirect alias targets before writes', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip'), output = join(root, 'output');
  for (const target of ['', '.', '..', '../real', '/real', 'dir/real', 'dir\\real', 'C:real', 'real\0', Buffer.from([0xff]), 'missing', 'chain', 'directory']) {
    await Bun.write(zip, fixtureZip([
      { name: 'first', data: 'must not write' },
      { name: 'real', data: 'safe' },
      { name: 'chain', data: 'real', mode: 0o120777 },
      { name: 'directory/', mode: 0o40755 },
      { name: 'alias', data: target, mode: 0o120777 },
    ]));
    await expect(extractZip(root, zip, output)).rejects.toThrow('alias');
    expect(await readdir(root)).toEqual(['archive.zip']);
  }
});

test('ZIP rejects normalized collisions and file/alias ancestors in either order before writes', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  const cases: ZipFixture[][] = [
    [{ name: 'a', data: 'x' }, { name: './a', data: 'y' }],
    [{ name: 'a/', mode: 0o40755 }, { name: 'a', data: 'x' }],
    [{ name: 'a', data: 'x' }, { name: 'a/b', data: 'y' }],
    [{ name: 'a', data: 'real', mode: 0o120777 }, { name: 'a/b', data: 'y' }, { name: 'real', data: 'z' }],
    [{ name: 'dir', mode: 0o40755 }],
    [{ name: 'file/', mode: 0o100644 }],
  ];
  for (const entries of cases) for (const ordered of [entries, [...entries].reverse()]) {
    await Bun.write(zip, fixtureZip(ordered));
    await expect(extractZip(root, zip, join(root, 'output'))).rejects.toThrow();
    expect(await readdir(root)).toEqual(['archive.zip']);
  }
});

test('ZIP preflights malformed last payload and directory payload before all writes', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  for (const last of [{ name: 'last', data: 'bad' }, { name: 'last/', data: 'bad', mode: 0o40755 }, { name: 'last', data: 'first', mode: 0o120777 }]) {
    const bytes = fixtureZip([{ name: 'first', data: 'safe' }, last]);
    const end = bytes.length - 22, central = bytes.readUInt32LE(end + 16);
    // Last payload claims a different expanded size, detected before even the first file is created.
    bytes.writeUInt32LE(999, central + 46 + 'first'.length + 24);
    await Bun.write(zip, bytes);
    await expect(extractZip(root, zip, join(root, 'output'))).rejects.toThrow('last');
    expect(await readdir(root)).toEqual(['archive.zip']);
  }
});

test('ZIP expanded budget includes each alias copy', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  const bytes = fixtureZip([
    { name: 'real', data: 'x', deflate: true },
    ...Array.from({ length: 5 }, (_, i) => ({ name: `alias${i}`, data: 'real', mode: 0o120777 })),
  ]);
  // Use ZIP64 metadata to reject the aggregate budget before reading large data.
  const end = bytes.length - 22, central = bytes.readUInt32LE(end + 16);
  bytes.writeUInt32LE(0xffffffff, central + 24);
  const extra = Buffer.alloc(12);
  extra.writeUInt16LE(1, 0); extra.writeUInt16LE(8, 2); extra.writeBigUInt64LE(6n * 1024n ** 3n, 4);
  bytes.writeUInt16LE(extra.length, central + 30);
  const extraStart = central + 46 + 'real'.length;
  const withExtra = Buffer.concat([bytes.subarray(0, extraStart), extra, bytes.subarray(extraStart)]);
  withExtra.writeUInt32LE(bytes.readUInt32LE(end + 12) + extra.length, end + extra.length + 12);
  await Bun.write(zip, withExtra);
  await expect(extractZip(root, zip, join(root, 'output'))).rejects.toThrow('expanded size limit');
  expect(await readdir(root)).toEqual(['archive.zip']);
});

test('ZIP preflights invalid deflate in the last entry before creating output', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  const bytes = fixtureZip([{ name: 'first', data: 'safe' }, { name: 'last', data: 'broken', deflate: true }]);
  const lastHeader = 30 + 'first'.length + 'safe'.length;
  bytes[lastHeader + 30 + 'last'.length] = 0x07; // Reserved DEFLATE block type.
  await Bun.write(zip, bytes);
  await expect(extractZip(root, zip, join(root, 'output'))).rejects.toThrow('last');
  expect(await readdir(root)).toEqual(['archive.zip']);
});

test('ZIP extraction accepts stored files and rejects traversal before writes', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  await Bun.write(zip, storedZip('folder/file.txt', 'safe'));
  await extractZip(root, zip, root);
  expect(await Bun.file(join(root, 'folder/file.txt')).text()).toBe('safe');
  await Bun.write(zip, storedZip('../escape', 'bad'));
  await expect(extractZip(root, zip, root)).rejects.toThrow('Unsafe');
});

test('ZIP preflight rejects overwriting its source, including Windows case aliases', async () => {
  const root = await temporary(), zip = join(root, 'archive.zip');
  for (const name of ['archive.zip', ...(process.platform === 'win32' ? ['ARCHIVE.ZIP'] : [])]) {
    const bytes = fixtureZip([{ name, data: 'must not replace archive' }]);
    await Bun.write(zip, bytes);
    await expect(extractZip(root, zip, root)).rejects.toThrow('source archive');
    expect([...new Uint8Array(await Bun.file(zip).arrayBuffer())]).toEqual([...bytes]);
  }
});

test('empty Start workspace permits defaults but meaningful saved Blockly needs JavaScript', () => {
  expect(hasMeaningfulBlockly({ blocks: { blocks: [{ type: 'start_block' }] } })).toBe(false);
  expect(hasMeaningfulBlockly({ blocks: { blocks: [{ type: 'start_block', next: { block: { type: 'run_block' } } }] } })).toBe(true);
});

test('install downloads checksum-bound controller ZIP and records local installed state', async () => {
  const root = await temporary(), zip = storedZip('server.txt', 'installed');
  const controller = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(zip) });
  const server = `http://127.0.0.1:${controller.port}`;
  const reports: Array<Record<string, unknown>> = [];
  const client = { agentId: 7, token: 'secret', async reportRunStatus() {}, async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); } } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir: root, server, ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig, logger, client);
  try {
    const now = Date.now();
    const command = { version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 1, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
      input: { game_server_id: 1, archive: `${server}/uploads/servers/archives/server.zip`, archive_checksum: new Bun.CryptoHasher('sha256').update(zip).digest('hex') } };
    expect((await runner.accept(command)).accepted).toBe(true);
    for (let i = 0; !reports.length && i < 100; i++) await Bun.sleep(25);
    expect(reports[0]?.isInstalled).toBe(true);
    const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
    expect(await Bun.file(join(root, 'instances', namespace, '7', '1', 'server.txt')).text()).toBe('installed');
  } finally { await runner.close(); controller.stop(true); }
});

test.skipIf(process.platform !== 'linux')('SteamCMD installs use literal arguments and sanitized environment before the saved script', async () => {
  const root = await temporary(), dataDir = join(root, 'data space;literal');
  const steamcmdPath = join(root, 'steamcmd mock');
  await Bun.write(steamcmdPath, '#!/bin/sh\nprintf "%s\\n" "$@" > steam-args.txt\n[ -z "$AGENT_TOKEN" ] || exit 9\n[ "$6" != "999" ] || exit 17\nprintf installed > steam-installed.txt\n');
  await chmod(steamcmdPath, 0o755);
  const server = 'http://localhost:3000';
  const reports: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const capturedLogger = { info() {}, warn() {}, debug() {}, error(...args: unknown[]) { errors.push(args.map(String).join(' ')); } } as unknown as AgentLogger;
  const client = { agentId: 7, token: 'secret', async reportRunStatus() {}, async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); } } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir, server, ip: '127.0.0.1', allowInsecureExecution: true, steamcmdPath } as AgentConfig, capturedLogger, client);
  const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
  const instance = (id: number) => join(dataDir, 'instances', namespace, '7', String(id));
  const script = "if (await Bun.file(installPath + '/steam-installed.txt').text() !== 'installed') throw new Error('SteamCMD did not finish'); await createFile(installPath, 'configured.txt', ['done']);";
  const previousToken = process.env.AGENT_TOKEN;
  process.env.AGENT_TOKEN = 'must-not-reach-steamcmd';
  try {
    for (const [id, appId, installScript] of [[1, '12345', script], [2, '42', null], [3, '999', script]] as const) {
      const now = Date.now();
      const command = { version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: id, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
        input: { game_server_id: id, steam_app_id: appId, install_script: installScript,
          ...(id === 1 ? { archive: `${server}/uploads/servers/archives/unavailable.zip`, archive_checksum: '0'.repeat(64) } : {}) } };
      expect((await runner.accept(command)).accepted).toBe(true);
      for (let attempt = 0; reports.length < id && attempt < 200; attempt++) await Bun.sleep(25);
      expect(reports[id - 1]).toMatchObject(id === 3 ? { isInstalled: false, installStatus: 'failed' } : { isInstalled: true, installStatus: 'idle' });
      expect((await Bun.file(join(instance(id), 'steam-args.txt')).text()).trim().split('\n')).toEqual([
        '+force_install_dir', instance(id), '+login', 'anonymous', '+app_update', appId, 'validate', '+quit',
      ]);
    }
    expect(await Bun.file(join(instance(1), 'configured.txt')).text()).toBe('done');
    expect(await Bun.file(join(instance(2), 'steam-installed.txt')).text()).toBe('installed');
    expect(await Bun.file(join(instance(3), 'configured.txt')).exists()).toBe(false);
    expect(errors.some(message => message.includes('SteamCMD failed: Process exited with code 17'))).toBe(true);
    const now = Date.now();
    expect((await runner.accept({ version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 4, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
      input: { game_server_id: 4, steam_app_id: '123;touch injected' } })).accepted).toBe(false);
  } finally {
    await runner.close();
    if (previousToken === undefined) delete process.env.AGENT_TOKEN;
    else process.env.AGENT_TOKEN = previousToken;
  }
});

test.skipIf(process.platform !== 'linux')('Linux .exe installs and default starts use umu-run and signal it on stop', async () => {
  const root = await temporary();
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const server = 'https://controller.test';
  const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
  const instance = join(dataDir, 'instances', namespace, '7', '1');
  const launcher = join(bin, 'umu-run');
  await Bun.write(launcher, `#!/bin/sh
set -eu
test -z "\${AGENT_TOKEN:-}"
printf '%s\\n' "$WINEPREFIX" "$@" > launch.txt
printf '%s\\n' "\${DISPLAY:-}" "\${XAUTHORITY:-}" "\${WAYLAND_DISPLAY:-}" "\${XDG_RUNTIME_DIR:-}" > display.txt
case "$1" in
  *setup.exe) exit 0 ;;
esac
trap 'printf stopped > umu-stopped.txt; exit 0' TERM
while :; do sleep 0.05; done
`);
  await chmod(launcher, 0o755);
  const reports: Array<Record<string, unknown>> = [];
  const client = {
    agentId: 7, token: 'secret',
    async reportRunStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); },
    async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); },
  } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir, server, ip: '127.0.0.1', umuDesktopDisplay: true } as AgentConfig, logger, client);
  const previousPath = process.env.PATH;
  const desktop = { DISPLAY: ':77', XAUTHORITY: '/test/xauth', WAYLAND_DISPLAY: 'test-wayland', XDG_RUNTIME_DIR: '/test/runtime' };
  const previousDesktop = Object.keys(desktop).map(key => [key, process.env[key]] as const);
  process.env.PATH = `${bin}:${previousPath ?? '/usr/bin:/bin'}`;
  Object.assign(process.env, desktop);
  async function command(operation: string, input: Record<string, unknown> = {}) {
    const now = Date.now();
    const commandId = crypto.randomUUID();
    expect((await runner.accept({
      version: 1, commandId, agentId: 7, serverId: 1, operation, issuedAt: now, expiresAt: now + 60_000,
      input: { game_server_id: 1, ...input },
    })).accepted).toBe(true);
    return commandId;
  }
  try {
    await command('install', {
      install_script: `
        if (process.env.DISPLAY || process.env.XDG_RUNTIME_DIR) throw new Error('Desktop leaked into worker');
        await createFile(installPath, 'setup.exe', ['mock setup']);
        await createFile(installPath, 'Server name.EXE', ['mock server']);
        await runInstaller(installPath, 'setup.exe', ['--quiet', { '--label': 'space ; value' }]);
      `,
    });
    for (let i = 0; !reports[0] && i < 100; i++) await Bun.sleep(25);
    expect(reports[0]).toMatchObject({ isInstalled: true });
    expect((await Bun.file(join(instance, 'launch.txt')).text()).trimEnd().split('\n')).toEqual([
      join(instance, '.wine'), join(instance, 'setup.exe'), '--quiet', '--label', 'space ; value',
    ]);
    expect((await Bun.file(join(instance, 'display.txt')).text()).trim()).toBe('');

    await command('start', { executable: 'Server name.EXE' });
    for (let i = 0; !reports[1] && i < 100; i++) await Bun.sleep(25);
    expect(reports[1]).toMatchObject({ status: 'running' });
    expect((await Bun.file(join(instance, 'launch.txt')).text()).trimEnd().split('\n')).toEqual([
      join(instance, '.wine'), join(instance, 'Server name.EXE'),
    ]);
    expect((await Bun.file(join(instance, 'display.txt')).text()).trimEnd().split('\n')).toEqual(Object.values(desktop));

    const stopId = await command('stop');
    const stopReport = () => reports.find(report => report.completedCommandId === stopId);
    for (let i = 0; !stopReport() && i < 100; i++) await Bun.sleep(25);
    expect(stopReport()).toMatchObject({ status: 'stopped' });
    expect(await Bun.file(join(instance, 'umu-stopped.txt')).text()).toBe('stopped');
  } finally {
    await runner.close();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    for (const [key, value] of previousDesktop) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Steam install without configured executable fails before the saved script', async () => {
  const root = await temporary(), server = 'http://localhost:3000';
  const reports: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const capturedLogger = { info() {}, warn() {}, debug() {}, error(...args: unknown[]) { errors.push(args.map(String).join(' ')); } } as unknown as AgentLogger;
  const client = { agentId: 7, token: 'secret', async reportRunStatus() {}, async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); } } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir: root, server, ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig, capturedLogger, client);
  try {
    const now = Date.now();
    expect((await runner.accept({ version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 1, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
      input: { game_server_id: 1, steam_app_id: '42', install_script: "await createFile(installPath, 'configured.txt', ['done']);" } })).accepted).toBe(true);
    for (let attempt = 0; !reports.length && attempt < 200; attempt++) await Bun.sleep(25);
    expect(reports[0]).toMatchObject({ isInstalled: false, installStatus: 'failed' });
    expect(errors.some(message => message.includes('configure --steamcmd-path or AGENT_STEAMCMD_PATH'))).toBe(true);
    const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
    expect(await Bun.file(join(root, 'instances', namespace, '7', '1', 'configured.txt')).exists()).toBe(false);
  } finally { await runner.close(); }
});

test('saved install script reads each command configuration snapshot in a credential-free worker', async () => {
  const root = await temporary(), zip = storedZip('server.txt', 'installed');
  const controller = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(zip) });
  const server = `http://127.0.0.1:${controller.port}`;
  const reports: Array<Record<string, unknown>> = [];
  const token = 'controller-credential-not-for-script';
  const client = { agentId: 7, token, async reportRunStatus() {}, async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); } } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir: root, server, ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig, logger, client);
  const script = `
    if (process.env.AGENT_TOKEN || Object.values(process.env).includes(${JSON.stringify(token)})) throw new Error('credential leaked');
    await extractArchive(installPath, '.package.zip', installPath);
    await createFile(installPath, 'config.json', [JSON.stringify({
      port: getConfigValue('port'), enabled: getConfigValue('enabled'), nested: getConfigValue('nested')
    })]);
    let data = hexToBytes('4869205468657265');
    let signature = await signBytes(data, { algorithm: 'HMAC-SHA1', keyHex: '${'0b'.repeat(20)}' });
    await createFile(installPath, 'signature.txt', [signature]);
  `;
  const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
  const instance = join(root, 'instances', namespace, '7', '1');
  try {
    const snapshots = [{ port: 0, enabled: false, nested: { label: 'first' } }, { port: 27015, enabled: true, nested: { label: 'second' } }];
    for (const [index, snapshot] of snapshots.entries()) {
      const now = Date.now();
      expect((await runner.accept({ version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 1, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
        input: { game_server_id: 1, archive: `${server}/uploads/servers/archives/server.zip`, archive_checksum: new Bun.CryptoHasher('sha256').update(zip).digest('hex'), install_script: script, server_config: snapshot } })).accepted).toBe(true);
      for (let i = 0; reports.length <= index && i < 100; i++) await Bun.sleep(25);
      expect(reports[index]).toMatchObject({ isInstalled: true, installStatus: 'idle' });
      expect(await Bun.file(join(instance, 'server.txt')).text()).toBe('installed');
      expect(await Bun.file(join(instance, 'config.json')).json()).toEqual(snapshot);
      expect(await Bun.file(join(instance, 'signature.txt')).text()).toBe('b617318655057264e28bc0b6fb378c8ef146be00');
    }
  } finally { await runner.close(); controller.stop(true); }
});

test('Windows worker rejects unavailable or relative account profiles', () => {
  const originalProfile = process.env.USERPROFILE;
  const originalSystemRoot = process.env.SystemRoot;
  try {
    process.env.SystemRoot = 'C:\\Windows';
    for (const profile of [undefined, '', 'relative\\profile', 'C:profile']) {
      if (profile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = profile;
      expect(() => workerEnvironment('C:\\instance', 'win32')).toThrow('Windows USERPROFILE must be an absolute local path');
    }
  } finally {
    if (originalProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalProfile;
    if (originalSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = originalSystemRoot;
  }
});

test.skipIf(process.platform !== 'win32')('worker and launched executable share the account profile used by file helpers', async () => {
  const root = await temporary(), profile = join(root, 'profile'), data = join(root, 'data');
  await mkdir(profile);
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot) throw new Error('SystemRoot is required');
  await copyFile(join(systemRoot, 'System32', 'cmd.exe'), join(profile, 'cmd.exe'));
  const originalProfile = process.env.USERPROFILE;
  process.env.USERPROFILE = profile;
  const zip = storedZip('server.txt', 'installed');
  const config = 'sv.serverName "Profile Config"';
  const controller = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request =>
    new Response(new URL(request.url).pathname.endsWith('.con') ? config : zip) });
  const server = `http://127.0.0.1:${controller.port}`;
  const reports: Array<Record<string, unknown>> = [];
  const client = { agentId: 7, token: 'test-token', async reportRunStatus() {}, async reportInstallStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); } } as unknown as ServerClient;
  const runner = new JobRunner({ dataDir: data, server, ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig, logger, client);
  try {
    const now = Date.now();
    const installScript = `
      if (process.env.USERPROFILE !== ${JSON.stringify(profile)} || process.env.HOME !== ${JSON.stringify(profile)}) throw new Error('worker profile mismatch');
      if (process.env.TEMP !== installPath || process.env.TMP !== installPath) throw new Error('temporary path mismatch');
      if (Object.values(process.env).includes('test-token')) throw new Error('credential leaked');
      await run('%USERPROFILE%/cmd.exe', { '/c': 'exit 0' });
      await runInstaller('%USERPROFILE%', 'cmd.exe', ['/c', 'exit 0']);
      await runCommand('echo profile > cwd.txt', '%USERPROFILE%');
      await runCommand('echo %USERPROFILE%> profile.txt & echo %HOME%> home.txt', '%USERPROFILE%');
      await downloadServerConfig('_serverSettings.con', '%USERPROFILE%/Documents/Battlefield 2/ServerConfigs',
        '_serverSettings.con', '/uploads/servers/configs/settings.con');
      await runCommand('type "%USERPROFILE%\\\\Documents\\\\Battlefield 2\\\\ServerConfigs\\\\_serverSettings.con" > loaded-config.txt');
    `;
    const command = { version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 1, operation: 'install', issuedAt: now, expiresAt: now + 60_000,
      input: { game_server_id: 1, archive: `${server}/uploads/servers/archives/server.zip`, archive_checksum: new Bun.CryptoHasher('sha256').update(zip).digest('hex'), install_script: installScript } };
    expect((await runner.accept(command)).accepted).toBe(true);
    for (let i = 0; !reports.length && i < 200; i++) await Bun.sleep(25);
    expect(reports[0]).toMatchObject({ isInstalled: true, installStatus: 'idle' });
    expect((await Bun.file(join(profile, 'cwd.txt')).text()).trim()).toBe('profile');
    expect((await Bun.file(join(profile, 'profile.txt')).text()).trim()).toBe(profile);
    expect((await Bun.file(join(profile, 'home.txt')).text()).trim()).toBe(profile);
    const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
    expect(await Bun.file(join(data, 'instances', namespace, '7', '1', 'loaded-config.txt')).text()).toBe(config);
  } finally {
    await runner.close();
    controller.stop(true);
    if (originalProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalProfile;
  }
});

test('authenticated queue deduplicates before acknowledgment and manages spawned start/stop', async () => {
  const root = await temporary();
  const reports: Array<Record<string, unknown>> = [];
  const client = { agentId: 7, token: 'not-passed-to-worker', async reportRunStatus(_id: number, payload: Record<string, unknown>) { reports.push(payload); }, async reportInstallStatus() {} } as unknown as ServerClient;
  const config = { dataDir: root, server: 'http://localhost:3000', ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig;
  const runner = new JobRunner(config, logger, client);
  const now = Date.now();
  const command = { version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 42, operation: 'start', issuedAt: now, expiresAt: now + 60_000,
    input: { game_server_id: 42, play_script: 'if (process.env.AGENT_TOKEN) throw new Error("credential leaked"); await runCommand("sleep 30", installPath, {newWindow:true, detached:true});' } };
  try {
    expect((await runner.accept({ ...command, agentId: 8 })).accepted).toBe(false);
    const namespace = new Bun.CryptoHasher('sha256').update(config.server).digest('hex');
    await mkdir(join(root, 'instances', namespace, '7', '42'), { recursive: true });
    using journal = new Database(join(root, 'authenticated-lifecycle.sqlite'));
    journal.query('INSERT INTO installed VALUES (?,?,?)').run(namespace, 7, 42);
    expect((await runner.accept(command)).accepted).toBe(true);
    expect((await runner.accept(command)).code).toBe('DUPLICATE');
    for (let i = 0; !reports.some(report => report.status === 'running') && i < 100; i++) await Bun.sleep(25);
    expect(reports.some(report => report.status === 'running')).toBe(true);
    expect((await runner.accept({ ...command, commandId: crypto.randomUUID(), operation: 'stop', input: { game_server_id: 42 } })).accepted).toBe(true);
    for (let i = 0; !reports.some(report => report.status === 'stopped') && i < 100; i++) await Bun.sleep(25);
    expect(reports.some(report => report.status === 'stopped')).toBe(true);
  } finally { await runner.close(); }
});
