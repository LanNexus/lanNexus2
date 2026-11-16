import { expect, it } from 'bun:test';

it('reuses the caller import lease at full capacity and preserves it after success and cancellation', async () => {
  // Isolate the real database singleton from other suites' mock.module mappings.
  // The child uses real migrations and an in-memory SQLite database, never the
  // developer's database. Its tiny metadata-only export creates no upload files.
  const child = Bun.spawn([process.execPath, '-e', `
    import assert from 'node:assert/strict';
    import { mkdtemp, rm } from 'node:fs/promises';
    import { createWriteStream } from 'node:fs';
    import path from 'node:path';
    import { db } from './src/db/client';
    import { games, servers } from './src/db/schema';
    import { importServerFromPath } from './src/modules/servers/servers.export';
    import { writeZip } from './src/shared/utils/zip-export';
    import { acquireTransfer, acquireTransferLease, assertTransferLease } from './src/shared/utils/transfer-admission';

    const directory = await mkdtemp('/tmp/opencode/import-lease-');
    const gameId = crypto.randomUUID();
    await db.insert(games).values({ id: gameId, name: 'Lease test game', type: 'game' });
    const file = path.join(directory, 'server.zip');
    await writeZip({ filename: 'server.zip', entries: [{
      name: 'game-server.json', data: Buffer.from(JSON.stringify({ name: 'Lease test server', gameId })),
    }] }, createWriteStream(file));
    const lease = acquireTransferLease();
    const other = acquireTransfer();
    try {
      // Both slots are occupied. A nested acquisition would incorrectly fail.
      const imported = await importServerFromPath(file, { lease });
      assert.equal(imported.name, 'Lease test server');
      assertTransferLease(lease);
      assert.throws(() => acquireTransfer(), /capacity/);

      const controller = new AbortController();
      controller.abort(new Error('cancelled import'));
      await assert.rejects(importServerFromPath(file, { lease, signal: controller.signal }), /cancelled import/);
      assertTransferLease(lease);
      assert.throws(() => acquireTransfer(), /capacity/);
      assert.equal((await db.select().from(servers)).length, 1);
      assert.equal(await Bun.file(file).exists(), true);
    } finally {
      other(); lease.release();
      await rm(directory, { recursive: true, force: true });
    }
    assert.throws(() => assertTransferLease(lease), /no longer active/);
    const first = acquireTransfer();
    const second = acquireTransfer();
    first(); second();
    console.log('import lease and cancellation verified');
  `], {
    cwd: new URL('../../../', import.meta.url).pathname,
    env: { ...process.env, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
  expect(stdout).toContain('import lease and cancellation verified');
}, 15_000);
