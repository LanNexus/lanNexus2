import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;
const TRANSPORT_MAX_BYTES = 6 * MAX_BYTES + 1024;
const scenarios = {
  authorization: 'config content requires a moderator or admin session and disables caching, including errors',
  text: 'config content preserves UTF-8 bytes, BOM, CRLF and empty text',
  boundary: 'config content accepts exactly 10 MiB on GET and PUT and rejects byte overflow unchanged',
  escaped: 'config content accepts a fully Unicode-escaped 10 MiB ASCII document',
  transport: 'config content enforces its JSON transport bound and rejects malformed or unsupported bodies',
  validation: 'config content rejects binary, malformed UTF-8, surrogates and invalid fields without writes',
  confinement: 'config content is scoped to its server and rejects unsafe paths, links and shared aliases',
  concurrency: 'config content uses SHA-256 revisions and only one concurrent writer can win',
};

for (const [scenario, title] of Object.entries(scenarios)) {
  if (process.env.CONFIG_CONTENT_TEST_SCENARIO) {
    if (process.env.CONFIG_CONTENT_TEST_SCENARIO === scenario) test(title, () => runScenario(scenario), 90_000);
    continue;
  }
  test(title, async () => {
    const root = mkdtempSync('/tmp/opencode/server-config-content-');
    mkdirSync(path.join(root, 'src', 'db'), { recursive: true });
    symlinkSync(path.join(import.meta.dir, '..', 'src', 'db', 'migrations'), path.join(root, 'src', 'db', 'migrations'));
    // A fresh process prevents singleton config/database imports in other tests
    // from directing this fixture at a developer's uploads or database.
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: path.join(import.meta.dir, '..'),
      env: {
        ...process.env,
        CONFIG_CONTENT_TEST_SCENARIO: scenario,
        LAN_NEXUS_ROOT: root,
        DATABASE_PATH: ':memory:',
        API_PREFIX: '/api/v1',
        NODE_ENV: 'test', LOG_LEVEL: 'error', UDP_DISCOVERY_ENABLED: 'false',
        DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    // Scenarios run sequentially in isolated subprocesses so the escaped JSON
    // case does not retain its large parser buffers during subsequent cases.
    const timer = setTimeout(() => child.kill('SIGKILL'), 100_000);
    try {
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      child.kill();
      rmSync(root, { recursive: true, force: true });
    }
  }, 110_000);
}

async function runScenario(scenario: string) {
  const { eq } = await import('drizzle-orm');
  const { db } = await import('../src/db/client');
  const { games, servers, serverConfigs, users } = await import('../src/db/schema');
  const { createApp } = await import('../src/app');
  const { createSession } = await import('../src/auth/session');
  const { SERVER_CONFIG_UPLOAD_DIR } = await import('../src/middleware/upload');
  const root = process.env.LAN_NEXUS_ROOT!;
  assert(SERVER_CONFIG_UPLOAD_DIR.startsWith(root + path.sep), 'uploads must stay in the temporary fixture');
  const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Config fixture game', type: 'Game' }).returning().get();
  const owner = db.insert(servers).values({ name: 'Config owner', gameId: game.id }).returning().get();
  const other = db.insert(servers).values({ name: 'Other server', gameId: game.id }).returning().get();
  async function cookie(role: string) {
    const user = db.insert(users).values({ email: `${role}@config.test`, role }).returning().get();
    return `session=${(await createSession(user.id)).token}`;
  }
  const admin = await cookie('admin');
  const player = await cookie('user');
  const moderator = await cookie('moderator');
  // Exercise production middleware ordering, especially no-store before body
  // parsing and authentication, rather than reproducing it in a test-only app.
  const app = createApp();
  const listener = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const address = listener.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  async function fixture(bytes: string | Uint8Array = 'original\r\n') {
    const filename = `${crypto.randomUUID()}.cfg`;
    const filePath = path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
    await Bun.write(filePath, bytes);
    return db.insert(serverConfigs).values({
      serverId: owner.id, name: 'Dedicated configuration', description: 'Keep this description',
      filename, path: filePath, url: `/uploads/servers/configs/${filename}`,
      size: Buffer.byteLength(bytes),
    }).returning().get();
  }
  type Config = Awaited<ReturnType<typeof fixture>>;
  async function request(config: Config, method = 'GET', body?: unknown, session: string | null = admin, serverId = owner.id) {
    const response = await fetch(`${origin}/api/v1/servers/${serverId}/configs/${config.id}/content`, {
      method, headers: { ...(session ? { Cookie: session } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert(response.headers.get('cache-control')?.split(/\s*,\s*/).includes('no-store'), `${method} ${response.status} must disable caching`);
    return response;
  }
  async function rawPut(config: Config, body: string | Uint8Array, headers: Record<string, string> = {}, session: string | null = admin) {
    const response = await fetch(`${origin}/api/v1/servers/${owner.id}/configs/${config.id}/content`, {
      method: 'PUT',
      // Early authentication/parser rejection can leave the request unread.
      // Avoid Bun reusing that connection for the next independent assertion.
      headers: { ...(session ? { Cookie: session } : {}), 'Content-Type': 'application/json', Connection: 'close', ...headers },
      body,
    });
    assert(response.headers.get('cache-control')?.split(/\s*,\s*/).includes('no-store'), `PUT ${response.status} must disable caching`);
    return response;
  }
  async function json(response: Response, status: number) {
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  async function unchanged(config: Config, bytes: string | Uint8Array, size = config.size) {
    assert.deepEqual(await Bun.file(config.path).bytes(), new Uint8Array(typeof bytes === 'string' ? Buffer.from(bytes) : bytes));
    assert.equal(db.select().from(serverConfigs).where(eq(serverConfigs.id, config.id)).get()!.size, size);
  }
  try {
    if (scenario === 'authorization') {
      const config = await fixture();
      for (const method of ['GET', 'PUT']) {
        const body = method === 'PUT' ? { content: 'changed', revision: digest('original\r\n') } : undefined;
        for (const [session, status] of [[null, 401], ['session=invalid', 401], [player, 403]] as const) {
          await json(await request(config, method, body, session), status);
        }
      }
      // A body beyond even the route-specific limit must be rejected by auth,
      // not parsed first and reported as a payload error.
      for (const [session, status] of [[null, 401], ['session=invalid', 401], [player, 403]] as const) {
        await json(await rawPut(config, ' '.repeat(TRANSPORT_MAX_BYTES + 1), {}, session), status);
      }
      await unchanged(config, 'original\r\n');
      const read = await json(await request(config, 'GET', undefined, moderator), 200);
      const saved = await json(await request(config, 'PUT', { content: 'changed', revision: read.revision }, moderator), 200);
      assert.equal(saved.revision, digest('changed'));
      assert.equal((await json(await request(config), 200)).content, 'changed');
    }
    if (scenario === 'text') {
      for (const initial of ['', '\ufeffkey=value\r\n\tname=café 日本語\r\n', '😀'.repeat(16384)]) {
        const config = await fixture(initial);
        const read = await json(await request(config), 200);
        assert.deepEqual(read, { content: initial, revision: digest(initial), maxBytes: MAX_BYTES });
        for (const content of ['\ufeffnew=café\r\n\tvalue=😀\r\n', 'é'.repeat(32768), '']) {
          const current = await json(await request(config), 200);
          const saved = await json(await request(config, 'PUT', { content, revision: current.revision }), 200);
          assert.equal(saved.revision, digest(content));
          assert.equal(saved.config.id, config.id);
          assert.equal(saved.config.serverId, owner.id);
          assert.equal(saved.config.name, config.name);
          assert.equal(saved.config.description, config.description);
          assert.equal(saved.config.filename, config.filename);
          assert.equal(saved.config.url, config.url);
          assert.equal(saved.config.size, Buffer.byteLength(content));
          assert(!('path' in saved.config), 'filesystem paths must not be serialized');
          await unchanged(config, content, Buffer.byteLength(content));
          const download = await fetch(`${origin}${config.url}`);
          assert.equal(download.status, 200);
          assert(download.headers.get('content-disposition')?.includes('attachment'));
          assert.deepEqual(new Uint8Array(await download.arrayBuffer()), new Uint8Array(Buffer.from(content)));
          assert.deepEqual(await json(await request(config), 200), { content, revision: digest(content), maxBytes: MAX_BYTES });
        }
      }
    }
    if (scenario === 'boundary') {
      const initial = 'x'.repeat(MAX_BYTES);
      const config = await fixture(initial);
      assert.deepEqual(await json(await request(config), 200), { content: initial, revision: digest(initial), maxBytes: MAX_BYTES });
      const content = 'é'.repeat(MAX_BYTES / 2);
      assert.equal(Buffer.byteLength(content), MAX_BYTES);
      const saved = await json(await request(config, 'PUT', { content, revision: digest(initial) }), 200);
      assert.equal(saved.config.size, MAX_BYTES);
      assert.equal(saved.revision, digest(content));
      await unchanged(config, content, MAX_BYTES);
      assert.deepEqual(await json(await request(config), 200), { content, revision: digest(content), maxBytes: MAX_BYTES });
      for (const overflow of ['x'.repeat(MAX_BYTES + 1), 'é'.repeat(MAX_BYTES / 2) + 'a', '😀'.repeat(MAX_BYTES / 4 + 1)]) {
        // Multibyte payloads fit by JS character count but exceed the UTF-8 cap.
        await json(await request(config, 'PUT', { content: overflow, revision: saved.revision }), 400);
        await unchanged(config, content, MAX_BYTES);
      }
      for (const oversized of ['x'.repeat(MAX_BYTES + 1), 'é'.repeat(MAX_BYTES / 2) + 'a']) {
        const oversizedConfig = await fixture(oversized);
        const response = await request(oversizedConfig);
        assert(response.status >= 400 && response.status < 500, 'oversized files must not be editable');
        await response.text();
        const write = await request(oversizedConfig, 'PUT', { content: 'replacement', revision: digest(oversized) });
        assert(write.status >= 400 && write.status < 500, 'PUT must not bypass the existing file size cap');
        await write.text();
        await unchanged(oversizedConfig, oversized);
      }
    }
    if (scenario === 'escaped') {
      const config = await fixture('safe');
      const body = `{"content":"${'\\u0061'.repeat(MAX_BYTES)}","revision":"${digest('safe')}"}`;
      assert(Buffer.byteLength(body) > 6 * MAX_BYTES);
      assert(Buffer.byteLength(body) <= TRANSPORT_MAX_BYTES);
      const saved = await json(await rawPut(config, body), 200);
      const content = 'a'.repeat(MAX_BYTES);
      assert.equal(saved.config.size, MAX_BYTES);
      assert.equal(saved.revision, digest(content));
      await unchanged(config, content, MAX_BYTES);
      assert.deepEqual(await json(await request(config), 200), { content, revision: digest(content), maxBytes: MAX_BYTES });
    }
    if (scenario === 'transport') {
      const config = await fixture('safe');
      const valid = JSON.stringify({ content: 'changed', revision: digest('safe') });
      // Valid JSON padded past the byte bound distinguishes transport limits
      // from decoded content validation.
      await json(await rawPut(config, valid + ' '.repeat(TRANSPORT_MAX_BYTES + 1 - Buffer.byteLength(valid))), 413);
      await unchanged(config, 'safe');
      for (const body of ['{"content":', 'null', '"scalar"']) {
        await json(await rawPut(config, body), 400);
        await unchanged(config, 'safe');
      }
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/octet-stream']) {
        await json(await rawPut(config, valid, { 'Content-Type': type }), 415);
        await unchanged(config, 'safe');
      }
      await json(await rawPut(config, Bun.gzipSync(valid), { 'Content-Encoding': 'gzip' }), 415);
      await unchanged(config, 'safe');
      // Raising this one route's limit must not relax the global JSON parser.
      for (const endpoint of [`/api/v1/servers/${owner.id}`, `/api/v1/games/${game.id}`]) {
        const response = await fetch(`${origin}${endpoint}`, {
          method: 'PATCH', headers: { Cookie: admin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'x'.repeat(1024 * 1024) }),
        });
        // The existing global parser/error handler reports oversized bodies as
        // 500, unlike the config route's explicit 413 mapping. Preserve that
        // baseline while verifying the larger route limit does not leak here.
        const body = await json(response, 500);
        assert.equal(body.code, 'INTERNAL_ERROR');
      }
      assert.equal(db.select().from(servers).where(eq(servers.id, owner.id)).get()!.name, owner.name);
      assert.equal(db.select().from(games).where(eq(games.id, game.id)).get()!.name, game.name);
    }
    if (scenario === 'validation') {
      const invalidFiles = [Buffer.from([0xc3, 0x28]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xff]), Buffer.from('a\0b'), Buffer.from('a\x01b'), Buffer.from('a\x7fb')];
      for (const bytes of invalidFiles) {
        const config = await fixture(bytes);
        const read = await request(config);
        assert(read.status >= 400 && read.status < 500, `invalid file must not be editable: ${read.status}`);
        await read.text();
        const write = await request(config, 'PUT', { content: 'replacement', revision: digest(bytes) });
        assert(write.status >= 400 && write.status < 500, 'PUT must not bypass read eligibility');
        await write.text();
        await unchanged(config, bytes);
      }
      const config = await fixture('safe');
      for (const content of ['nul\0', '\x01', '\x7f', '\ud800', '\udfff']) {
        const response = await request(config, 'PUT', { content, revision: digest('safe') });
        assert(response.status >= 400 && response.status < 500, `invalid content must fail: ${response.status}`);
        await response.text();
        await unchanged(config, 'safe');
      }
      for (const body of [{ content: 'new' }, { content: 'new', revision: '' }, { content: 'new', revision: 'invalid' }, { content: 'new', revision: null }, { content: 123, revision: digest('safe') }, { revision: digest('safe') }]) {
        await json(await request(config, 'PUT', body), 400);
        await unchanged(config, 'safe');
      }
    }
    if (scenario === 'confinement') {
      const config = await fixture('safe');
      for (const method of ['GET', 'PUT']) {
        const body = method === 'PUT' ? { content: 'new', revision: digest('safe') } : undefined;
        await json(await request(config, method, body, admin, other.id), 404);
        await json(await request(config, method, body, admin, 999999), 404);
        await json(await request({ ...config, id: 999999 }, method, body), 404);
      }
      const outside = path.join(root, 'outside.cfg');
      await Bun.write(outside, 'safe');
      const symlink = path.join(SERVER_CONFIG_UPLOAD_DIR, 'symlink.cfg');
      symlinkSync(outside, symlink);
      const hardlink = path.join(SERVER_CONFIG_UPLOAD_DIR, 'hardlink.cfg');
      linkSync(outside, hardlink);
      const linkedDirectory = path.join(SERVER_CONFIG_UPLOAD_DIR, 'linked-directory');
      const outsideDirectory = path.join(root, 'outside-directory');
      mkdirSync(outsideDirectory);
      await Bun.write(path.join(outsideDirectory, 'file.cfg'), 'safe');
      symlinkSync(outsideDirectory, linkedDirectory);
      for (const unsafePath of [outside, path.join(SERVER_CONFIG_UPLOAD_DIR, '..', '..', '..', '..', 'outside.cfg'), symlink, hardlink, path.join(linkedDirectory, 'file.cfg'), SERVER_CONFIG_UPLOAD_DIR, path.join(SERVER_CONFIG_UPLOAD_DIR, 'missing.cfg')]) {
        // Matching URL/path pairs ensure link tests reach filesystem checks,
        // rather than failing only because the stored path and URL disagree.
        const relative = path.relative(SERVER_CONFIG_UPLOAD_DIR, unsafePath);
        const url = `/uploads/servers/configs/${relative.split(path.sep).join('/')}`;
        db.update(serverConfigs).set({ path: unsafePath, url }).where(eq(serverConfigs.id, config.id)).run();
        for (const method of ['GET', 'PUT']) {
          const response = await request(config, method, method === 'PUT' ? { content: 'overwrite', revision: digest('safe') } : undefined);
          assert(response.status >= 400 && response.status < 500, `unsafe path must fail: ${unsafePath}, ${method}, ${response.status}`);
          await response.text();
        }
        assert.equal(await Bun.file(outside).text(), 'safe');
        assert.equal(await Bun.file(path.join(outsideDirectory, 'file.cfg')).text(), 'safe');
      }
      db.update(serverConfigs).set({ path: config.path, url: config.url }).where(eq(serverConfigs.id, config.id)).run();
      const alias = db.insert(serverConfigs).values({ serverId: other.id, name: 'Alias', filename: config.filename, path: config.path, url: config.url, size: 4 }).returning().get();
      for (const method of ['GET', 'PUT']) {
        const response = await request(config, method, method === 'PUT' ? { content: 'overwrite', revision: digest('safe') } : undefined);
        assert(response.status >= 400 && response.status < 500, 'shared files must not be editable');
        await response.text();
      }
      await unchanged(config, 'safe');
      assert.equal(db.select().from(serverConfigs).where(eq(serverConfigs.id, alias.id)).get()!.size, 4);
      // URL aliases are unsafe even when the second row stores another path.
      const separate = await fixture('separate');
      db.update(serverConfigs).set({ path: separate.path }).where(eq(serverConfigs.id, alias.id)).run();
      for (const method of ['GET', 'PUT']) {
        const response = await request(config, method, method === 'PUT' ? { content: 'overwrite', revision: digest('safe') } : undefined);
        assert(response.status >= 400 && response.status < 500, 'shared URLs must not be editable');
        await response.text();
      }
      await unchanged(config, 'safe');
      await unchanged(separate, 'separate');
      db.delete(serverConfigs).where(eq(serverConfigs.id, alias.id)).run();
      for (const reference of ['game', 'server']) {
        if (reference === 'game') db.update(games).set({ archive: config.url }).where(eq(games.id, game.id)).run();
        else db.update(servers).set({ archive: config.url }).where(eq(servers.id, other.id)).run();
        for (const method of ['GET', 'PUT']) {
          const response = await request(config, method, method === 'PUT' ? { content: 'overwrite', revision: digest('safe') } : undefined);
          assert(response.status >= 400 && response.status < 500, `${reference} archive references must prevent editing shared bytes`);
          await response.text();
        }
        await unchanged(config, 'safe');
        if (reference === 'game') db.update(games).set({ archive: null }).where(eq(games.id, game.id)).run();
        else db.update(servers).set({ archive: null }).where(eq(servers.id, other.id)).run();
      }
    }
    if (scenario === 'concurrency') {
      const config = await fixture('original');
      const initial = await json(await request(config), 200);
      assert.equal(initial.revision, digest('original'));
      const contents = ['first writer café', 'second writer 😀'];
      const results = await Promise.all(contents.map((content) => request(config, 'PUT', { content, revision: initial.revision })));
      assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
      const winnerIndex = results.findIndex((response) => response.status === 200);
      const winner = contents[winnerIndex]!;
      for (const response of results) await response.text();
      await unchanged(config, winner, Buffer.byteLength(winner));
      assert.deepEqual(await json(await request(config), 200), { content: winner, revision: digest(winner), maxBytes: MAX_BYTES });
      await json(await request(config, 'PUT', { content: 'stale overwrite', revision: initial.revision }), 409);
      await unchanged(config, winner, Buffer.byteLength(winner));
      // Revisions must detect out-of-band changes too, not just endpoint saves.
      await Bun.write(config.path, 'external update');
      await json(await request(config, 'PUT', { content: 'overwrite external', revision: digest(winner) }), 409);
      assert.equal(await Bun.file(config.path).text(), 'external update');
    }
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
}
