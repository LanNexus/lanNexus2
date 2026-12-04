import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

test('RCON settings are private, authorized, and server-owned', async () => {
  if (process.env.RCON_SETTINGS_TEST === '1') {
    await scenario();
    return;
  }
  const root = mkdtempSync('/tmp/lannexus-rcon-');
  mkdirSync(path.join(root, 'src', 'db'), { recursive: true });
  symlinkSync(path.join(import.meta.dir, '..', 'src', 'db', 'migrations'), path.join(root, 'src', 'db', 'migrations'));
  const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, RCON_SETTINGS_TEST: '1', LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', UDP_DISCOVERY_ENABLED: 'false' },
    stdout: 'pipe', stderr: 'pipe',
  });
  try {
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  } finally {
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

async function scenario() {
  const { db } = await import('../src/db/client');
  const { agents, games, servers, serverRcon, users } = await import('../src/db/schema');
  const { createApp } = await import('../src/app');
  const { createSession } = await import('../src/auth/session');
  const { eq } = await import('drizzle-orm');
  const { default: AdmZip } = await import('adm-zip');
  const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'RCON game', type: 'Game' }).returning().get();
  const server = db.insert(servers).values({ name: 'RCON server', gameId: game.id }).returning().get();
  async function cookie(role: string) {
    const user = db.insert(users).values({ email: `${role}@rcon.test`, role }).returning().get();
    return `session=${(await createSession(user.id)).token}`;
  }
  const admin = await cookie('admin');
  const moderator = await cookie('moderator');
  const player = await cookie('user');
  const listener = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const address = listener.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  let releaseHold: (() => void) | undefined;
  let holdStarted: (() => void) | undefined;
  let minecraft = false;
  const held = new Promise<void>((resolve) => { holdStarted = resolve; });
  function packet(id: number, type: number, body: string) {
    const data = Buffer.from(body);
    const result = Buffer.alloc(data.length + 14);
    result.writeInt32LE(data.length + 10, 0);
    result.writeInt32LE(id, 4);
    result.writeInt32LE(type, 8);
    data.copy(result, 12);
    return result;
  }
  const rcon = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let hold = false;
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readInt32LE(0)) {
        const size = buffer.readInt32LE(0) + 4;
        const request = buffer.subarray(0, size);
        buffer = buffer.subarray(size);
        const id = request.readInt32LE(4);
        const type = request.readInt32LE(8);
        const body = request.subarray(12, size - 2).toString();
        if (type === 3) {
          if (!minecraft) socket.write(packet(id, 0, ''));
          socket.write(packet(body === 'secret-rcon-value' ? id : -1, 2, ''));
        } else if (type === 2) {
          if (body === 'hold') {
            hold = true;
            holdStarted?.();
            releaseHold = () => { socket.write(packet(id, 0, 'held')); hold = false; };
          } else if (body === 'large') {
            socket.write(packet(id, 0, 'x'.repeat(2 * 1024 * 1024 + 1)));
          } else if (body === 'fragmented' && minecraft) {
            socket.write(packet(id, 0, 'x'.repeat(4096)));
            socket.write(packet(id, 0, 'tail'));
          } else {
            const reply = packet(id, 0, `ran ${body}`);
            socket.write(reply.subarray(0, 3));
            socket.write(reply.subarray(3));
          }
        } else if (type === 0) {
          if (hold) {
            const release = releaseHold;
            releaseHold = () => { release?.(); socket.write(packet(id, 0, '')); };
          } else socket.write(packet(id, 0, ''));
        }
      }
    });
  });
  rcon.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => rcon.once('listening', resolve));
  const rconAddress = rcon.address();
  assert(rconAddress && typeof rconAddress === 'object');
  async function request(endpoint: string, method = 'GET', body?: unknown, session: string | null = admin) {
    return fetch(`${origin}/api/v1/servers/${server.id}${endpoint}`, {
      method,
      headers: { ...(session ? { Cookie: session } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  try {
    for (const [session, status] of [[null, 401], [player, 403], [moderator, 403]] as const) {
      const response = await request('/rcon/settings', 'GET', undefined, session);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    const invalid = await request('/rcon/settings', 'PATCH', { protocol: '__proto__', port: 27015, password: 'secret' });
    assert.equal(invalid.status, 400);
    const saved = await request('/rcon/settings', 'PATCH', { protocol: 'source-minecraft', port: 27015, password: 'secret-rcon-value' });
    assert.equal(saved.status, 200);
    const savedText = await saved.text();
    assert(!savedText.includes('secret-rcon-value'));
    assert.equal(JSON.parse(savedText).hasPassword, true);
    const changed = await request('/rcon/settings', 'PATCH', { protocol: 'source-minecraft', port: 25575 });
    assert.equal(changed.status, 200);
    assert.equal(db.select().from(serverRcon).where(eq(serverRcon.serverId, server.id)).get()?.password, 'secret-rcon-value');
    const status = await request('/rcon/status', 'GET', undefined, moderator);
    assert.deepEqual(await status.json(), { configured: true });
    const publicResponse = await request('', 'GET', undefined, null);
    assert(!(await publicResponse.text()).includes('secret-rcon-value'));
    const cloned = await request('/clone', 'POST');
    assert.equal(cloned.status, 201);
    const clone = await cloned.json() as { id: number };
    assert.equal(db.select().from(serverRcon).where(eq(serverRcon.serverId, clone.id)).get(), undefined);
    const exported = await request('/export');
    assert.equal(exported.status, 200);
    const zip = new AdmZip(Buffer.from(await exported.arrayBuffer()));
    const manifest = zip.getEntry('game-server.json');
    assert(manifest);
    assert(!manifest.getData().toString().includes('secret-rcon-value'));
    const cleared = await request('/rcon/settings', 'PATCH', { protocol: 'source-minecraft', port: 25575, password: null });
    assert.equal((await cleared.json() as { hasPassword: boolean }).hasPassword, false);
    const agent = db.insert(agents).values({ name: 'RCON agent', os: 'linux', ip: '127.0.0.1', status: 'online' }).returning().get();
    db.update(servers).set({ agentId: agent.id, status: 'running' }).where(eq(servers.id, server.id)).run();
    await request('/rcon/settings', 'PATCH', { protocol: 'source-minecraft', port: rconAddress.port, password: 'secret-rcon-value' });
    for (const [session, statusCode] of [[null, 401], [player, 403]] as const) {
      assert.equal((await request('/rcon/commands', 'POST', { command: 'list' }, session)).status, statusCode);
    }
    const command = await request('/rcon/commands', 'POST', { command: 'list' }, moderator);
    assert.equal(command.status, 200);
    assert.deepEqual(await command.json(), { output: 'ran list' });
    assert.equal((await request('/rcon/commands', 'POST', { command: 'x'.repeat(1015) }, moderator)).status, 400);
    assert.equal((await request('/rcon/commands', 'POST', { command: 'list', host: 'example.com' }, moderator)).status, 400);
    const pending = request('/rcon/commands', 'POST', { command: 'hold' }, moderator);
    await held;
    const busy = await request('/rcon/commands', 'POST', { command: 'list' }, admin);
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '1');
    releaseHold?.();
    assert.equal((await pending).status, 200);
    minecraft = true;
    const fragmented = await request('/rcon/commands', 'POST', { command: 'fragmented' }, moderator);
    assert.equal(fragmented.status, 200);
    assert.equal((await fragmented.json() as { output: string }).output, 'x'.repeat(4096) + 'tail');
    minecraft = false;
    const large = await request('/rcon/commands', 'POST', { command: 'large' }, moderator);
    assert.equal(large.status, 502);
    assert.equal((await large.json() as { code: string }).code, 'RCON_UNCERTAIN');
    await request('/rcon/settings', 'PATCH', { protocol: 'source-minecraft', port: rconAddress.port, password: 'wrong-password' });
    const authFailure = await request('/rcon/commands', 'POST', { command: 'list' }, moderator);
    assert.equal(authFailure.status, 502);
    assert(!(await authFailure.text()).includes('wrong-password'));
    db.delete(servers).where(eq(servers.id, server.id)).run();
    assert.equal(db.select().from(serverRcon).where(eq(serverRcon.serverId, server.id)).get(), undefined);
  } finally {
    rcon.close();
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
}