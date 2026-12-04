import { afterAll, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import path from 'node:path';

if (process.env.SCRIPT_REVIEW_TEST_CHILD !== '1') {
  it('exercises script review over isolated authenticated HTTP routes', async () => {
    const root = await mkdtemp('/tmp/script-review-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: { ...process.env, SCRIPT_REVIEW_TEST_CHILD: '1', LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', API_PREFIX: '/api/v1' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 30_000);
} else {
  const { default: express } = await import('express');
  const { serversRouter } = await import('../src/modules/servers/servers.routes');
  const { errorHandler } = await import('../src/middleware/error');
  const { db } = await import('../src/db/client');
  const { games, servers, serverConfigs, serverLibraryFiles, serverScriptReviews, libraryFiles, users } = await import('../src/db/schema');
  const { createSession } = await import('../src/auth/session');
  const { scriptReferences, mapScriptReferences, recordImportedScriptReview } = await import('../src/modules/servers/servers.script-review');
  const { eq, and } = await import('drizzle-orm');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/servers', serversRouter);
  app.use(errorHandler);
  const listener = app.listen(0, '127.0.0.1');
  if (!listener.listening) await new Promise<void>(resolve => listener.once('listening', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const origin = `http://127.0.0.1:${address.port}`;
  afterAll(async () => { listener.closeAllConnections(); await new Promise<void>(resolve => listener.close(() => resolve())); });

  async function credential(role: string) {
    const user = db.insert(users).values({ email: `${crypto.randomUUID()}@review.test`, role }).returning().get()!;
    const { token } = await createSession(user.id);
    return `session=${token}`;
  }
  const admin = await credential('admin');
  const moderator = await credential('moderator');
  const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Game', type: 'Custom' }).returning().get()!;
  const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', id: 'start', next: { block: { type: 'download_library_file', id: 'file', fields: { LIBRARY_FILE_ID: '1' }, next: { block: { type: 'download_server_config', id: 'config', fields: { CONFIG_NAME: 'old.cfg' } } } } } }] } };
  const host = db.insert(servers).values({ gameId: game.id, name: 'Host', sourceRepoId: 99, install: 'custom code', installBlockly: workspace, stop: 'untouched' }).returning().get()!;
  const file = db.insert(libraryFiles).values({ name: 'Tools', description: '', os: 'any', storedFilename: 'test.zip', originalFilename: 'tools.zip', size: 1 }).returning().get()!;
  db.insert(serverLibraryFiles).values({ serverId: host.id, libraryFileId: file.id }).run();
  db.insert(serverConfigs).values({ serverId: host.id, name: 'server.cfg', filename: 'server.cfg', path: '/test', url: '/uploads/config' }).run();
  db.insert(serverScriptReviews).values({ serverId: host.id, operation: 'install', needsReview: true }).run();
  db.insert(serverScriptReviews).values({ serverId: host.id, operation: 'stop', needsReview: true }).run();
  const url = `${origin}/api/v1/servers/${host.id}/script-review`;
  async function request(cookie?: string, body?: unknown) {
    return fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  async function read() { return (await request(admin)).json() as Promise<any>; }

  it('restricts review and repair to administrators', async () => {
    expect((await request()).status).toBe(401);
    expect((await request(moderator)).status).toBe(403);
    expect((await request(moderator, {})).status).toBe(403);
    expect((await request(admin)).headers.get('cache-control')).toContain('no-store');
  });

  it('requires explicit valid mappings and acknowledgement and retains unrelated issues', async () => {
    const review = await read();
    const install = review.operations.find((item: any) => item.operation === 'install');
    expect(review.sourceRepoId).toBe(99);
    expect(install.needsReview).toBe(true);
    expect(install.overwriteRequired).toBe(true);
    expect(install.references.map((reference: any) => reference.blockId).sort()).toEqual(['config', 'file']);
    const input = { operation: 'install', revision: install.revision, mappings: [{ blockId: 'file', value: String(file.id) }, { blockId: 'config', value: 'server.cfg' }], acknowledgeOverwrite: false };
    expect((await request(admin, input)).status).toBe(409);
    expect((await request(admin, { ...input, acknowledgeOverwrite: true, mappings: [{ blockId: 'file', value: '999999' }, input.mappings[1]] })).status).toBe(400);
    expect((await request(admin, { ...input, acknowledgeOverwrite: true, mappings: [input.mappings[0]] })).status).toBe(400);
    expect(db.select().from(servers).where(eq(servers.id, host.id)).get()!.install).toBe('custom code');
    const response = await request(admin, { ...input, acknowledgeOverwrite: true });
    expect(response.status).toBe(201);
    const result = await response.json() as any;
    expect(result.script).toContain(`downloadLibraryFile("${file.id}"`);
    expect(result.script).toContain('/uploads/config');
    const current = await read();
    expect(current.operations.find((item: any) => item.operation === 'install').needsReview).toBe(false);
    expect(current.operations.find((item: any) => item.operation === 'stop').needsReview).toBe(true);
    expect(db.select().from(servers).where(eq(servers.id, host.id)).get()!.stop).toBe('untouched');
    expect(db.select().from(serverScriptReviews).where(and(eq(serverScriptReviews.serverId, host.id), eq(serverScriptReviews.operation, 'stop'))).get()!.needsReview).toBe(true);
    expect((await request(admin, { ...input, acknowledgeOverwrite: true })).status).toBe(409);
    db.delete(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, host.id)).run();
    expect((await read()).operations.find((item: any) => item.operation === 'install').needsReview).toBe(true);
  });

  it('handles nested disabled and shadow references without guessing ambiguous config names', () => {
    const nested = { blocks: { blocks: [{ type: 'parent', inputs: { VALUE: { shadow: { type: 'download_library_file', id: 'shadow', disabled: true, fields: { LIBRARY_FILE_ID: '7' } } }, OTHER: { block: { type: 'download_server_config', id: 'nested', fields: { CONFIG_NAME: 'old' } } } } }] } };
    const references = scriptReferences(nested);
    expect(references.map(reference => reference.blockId).sort()).toEqual(['nested', 'shadow']);
    const mappings = [{ blockId: 'shadow', value: '4' }, { blockId: 'nested', value: 'same' }];
    const context = { serverLibraryFiles: [{ id: 4, name: 'File', originalFilename: 'file.zip' }], serverConfigs: [{ name: 'same', url: '/a' }, { name: 'same', url: '/b' }] };
    expect(() => mapScriptReferences(nested, mappings, context)).toThrow('unique');
    expect(JSON.stringify(nested)).toContain('"LIBRARY_FILE_ID":"7"');
    expect(() => mapScriptReferences(nested, [{ blockId: 'shadow', value: '4' }, { blockId: 'shadow', value: '4' }], context)).toThrow('unique block ID');
    const mapped = mapScriptReferences(nested, mappings, { ...context, serverConfigs: [{ name: 'same', url: '/a' }] });
    expect(scriptReferences(mapped).map(reference => reference.value).sort()).toEqual(['4', 'same']);
    expect(JSON.stringify(nested)).toContain('"LIBRARY_FILE_ID":"7"');
  });

  it('records imported operation state in the caller transaction and rolls back on failure', async () => {
    try {
      db.transaction(transaction => {
        recordImportedScriptReview(transaction, host.id, 'query', true);
        throw new Error('rollback');
      });
    } catch { /* expected rollback */ }
    expect(db.select().from(serverScriptReviews).where(and(eq(serverScriptReviews.serverId, host.id), eq(serverScriptReviews.operation, 'query'))).get()).toBeUndefined();
    db.transaction(transaction => recordImportedScriptReview(transaction, host.id, 'query', true));
    expect((await read()).operations.find((item: any) => item.operation === 'query').needsReview).toBe(true);
  });

  it('records each operation independently and invalidates verified snapshots when context changes', async () => {
    for (const operation of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
      db.transaction(transaction => recordImportedScriptReview(transaction, host.id, operation, false));
    }
    const reviewed = await read();
    expect(reviewed.operations.every((item: any) => item.needsReview === false)).toBe(true);
    db.insert(serverLibraryFiles).values({ serverId: host.id, libraryFileId: file.id }).run();
    const changed = await read();
    expect(changed.operations.find((item: any) => item.operation === 'install').needsReview).toBe(true);
    const original = reviewed.operations.find((item: any) => item.operation === 'install');
    expect((await request(admin, { operation: 'install', revision: original.revision, mappings: [], acknowledgeOverwrite: true })).status).toBe(409);
  });
}