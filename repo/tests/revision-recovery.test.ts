import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { deleteRevisions, listRevisions } from '@/db/revisions.repository';
import { recoverRevisions } from '@/ingest/revision-recovery';
import { revisionSnapshotPath } from '@/ingest/revision-snapshot';
import { createTestContext, type TestContext, updateForm, uploadForm } from './helpers/app';
import { makeGameZip, makeServerZip, PNG_BYTES, JPG_BYTES } from './helpers/zip';

let context: TestContext;
beforeEach(() => { context = createTestContext(); });
afterEach(() => { context.cleanup(); });

it('restores a committed game and its images from the latest snapshot', async () => {
  const zip = makeGameZip({}, { 'icon.png': PNG_BYTES });
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  await writeFile(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'), 'uncommitted');
  await writeFile(path.join(context.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'), 'uncommitted');
  await recoverRevisions(context.config, context.db);
  expect(await readFile(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'))).toEqual(Buffer.from(zip));
  expect(await readFile(path.join(context.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toEqual(Buffer.from(PNG_BYTES));
});

for (const kind of ['game', 'server'] as const) {
  const id = kind === 'game' ? 'game-1' : '7';
  const route = kind === 'game' ? '/games' : '/servers';
  const zip = (name: string) => kind === 'game'
    ? makeGameZip({ name }, { 'icon.png': PNG_BYTES }) : makeServerZip({ id: 7, name });
  const directory = () => kind === 'game' ? context.config.REPO_ZIPS_DIR : context.config.REPO_SERVER_ZIPS_DIR;
  const upload = (bytes: Uint8Array) => context.app.request(route, { method: 'POST', body: uploadForm(bytes) });
  const current = () => path.join(directory(), `${id}.zip`);

  it(`restores the latest ${kind} when current is missing and leaves metadata intact on repeated recovery`, async () => {
    const first = zip('First');
    const latest = zip('Latest');
    expect((await upload(first)).status).toBe(201);
    expect((await upload(latest)).status).toBe(201);
    expect((await context.app.request(`${route}/${id}`, { method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Manual name' }) })).status).toBe(200);
    const before = context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id);
    const old = listRevisions(context.db, kind, id)[1]!;
    await rm(revisionSnapshotPath(directory(), old.sha256));
    await rm(current());
    await recoverRevisions(context.config, context.db);
    expect(await readFile(current())).toEqual(Buffer.from(latest));
    expect(context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id)).toEqual(before);
    const files = (await readdir(directory())).sort();
    await recoverRevisions(context.config, context.db);
    expect((await readdir(directory())).sort()).toEqual(files);
    expect(listRevisions(context.db, kind, id)).toHaveLength(2);
  });

  for (const corruption of ['missing', 'changed'] as const) {
    it(`fails closed for a ${corruption} latest ${kind} snapshot without altering catalog or current`, async () => {
      const bytes = zip('Committed');
      expect((await upload(bytes)).status).toBe(201);
      const revision = listRevisions(context.db, kind, id)[0]!;
      const snapshot = revisionSnapshotPath(directory(), revision.sha256);
      if (corruption === 'missing') await rm(snapshot);
      else await writeFile(snapshot, Buffer.alloc(bytes.length, 42));
      const before = context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id);
      await writeFile(current(), 'uncommitted');
      await expect(recoverRevisions(context.config, context.db)).rejects.toThrow();
      expect(await readFile(current(), 'utf8')).toBe('uncommitted');
      expect(context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id)).toEqual(before);
    });
  }

  it(`leaves legacy ${kind} rows and their current files untouched`, async () => {
    expect((await upload(zip('Legacy'))).status).toBe(201);
    deleteRevisions(context.db, kind, id);
    await writeFile(current(), 'legacy external bytes');
    const before = context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id);
    await recoverRevisions(context.config, context.db);
    expect(await readFile(current(), 'utf8')).toBe('legacy external bytes');
    expect(context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id)).toEqual(before);
    expect(listRevisions(context.db, kind, id)).toEqual([]);
  });
}

it('preserves a manually edited icon from an interrupted ingest backup', async () => {
  const zip = makeGameZip({}, { 'icon.png': PNG_BYTES });
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  expect((await context.app.request('/games/game-1', { method: 'POST', body: updateForm('Edited', JPG_BYTES) })).status).toBe(303);
  const before = context.db.query('SELECT * FROM games WHERE id = ?').get('game-1') as { icon: string };
  const imageDir = path.join(context.config.REPO_IMAGES_DIR, 'game-1');
  await rename(imageDir, path.join(context.config.REPO_IMAGES_DIR, `.bak-game-1-${crypto.randomUUID()}`));
  await mkdir(imageDir);
  await writeFile(path.join(imageDir, 'icon.png'), 'uncommitted image');
  await writeFile(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'), 'uncommitted zip');
  await recoverRevisions(context.config, context.db);
  expect(await readFile(path.join(imageDir, before.icon.slice('images/'.length)))).toEqual(Buffer.from(JPG_BYTES));
  expect(await readFile(path.join(imageDir, 'icon.png'))).toEqual(Buffer.from(PNG_BYTES));
  expect(context.db.query('SELECT * FROM games WHERE id = ?').get('game-1')).toEqual(before);
  await recoverRevisions(context.config, context.db);
});

it('recovers an edited icon from a backup left by interrupted recovery', async () => {
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(makeGameZip()) })).status).toBe(201);
  expect((await context.app.request('/games/game-1', { method: 'POST', body: updateForm('Edited', JPG_BYTES) })).status).toBe(303);
  const row = context.db.query('SELECT icon FROM games WHERE id = ?').get('game-1') as { icon: string };
  const imageDir = path.join(context.config.REPO_IMAGES_DIR, 'game-1');
  const backup = await mkdtemp(path.join(context.config.REPO_IMAGES_DIR, '.recovery-backup-game-1-'));
  await rename(imageDir, path.join(backup, 'current'));
  await recoverRevisions(context.config, context.db);
  expect(await readFile(path.join(imageDir, row.icon.slice('images/'.length)))).toEqual(Buffer.from(JPG_BYTES));
  expect(await readFile(path.join(backup, 'current', row.icon.slice('images/'.length)))).toEqual(Buffer.from(JPG_BYTES));
});

it('fails closed if a manually edited icon cannot be recovered', async () => {
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(makeGameZip()) })).status).toBe(201);
  expect((await context.app.request('/games/game-1', { method: 'POST', body: updateForm('Edited', JPG_BYTES) })).status).toBe(303);
  const row = context.db.query('SELECT icon FROM games WHERE id = ?').get('game-1') as { icon: string };
  const imageDir = path.join(context.config.REPO_IMAGES_DIR, 'game-1');
  await rm(path.join(imageDir, row.icon.slice('images/'.length)));
  const current = path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip');
  await writeFile(current, 'uncommitted');
  await expect(recoverRevisions(context.config, context.db)).rejects.toThrow('Edited icon is unavailable');
  expect(await readFile(current, 'utf8')).toBe('uncommitted');
});

it('fails without changing current files when staging exceeds configured ZIP limits', async () => {
  const zip = makeGameZip({}, { 'icon.png': PNG_BYTES });
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  const current = path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip');
  await writeFile(current, 'uncommitted');
  const before = context.db.query('SELECT * FROM games WHERE id = ?').get('game-1');
  await expect(recoverRevisions({ ...context.config, REPO_ZIP_MAX_TOTAL_BYTES: 1 }, context.db)).rejects.toThrow();
  expect(await readFile(current, 'utf8')).toBe('uncommitted');
  expect(context.db.query('SELECT * FROM games WHERE id = ?').get('game-1')).toEqual(before);
});

it('fails on SQL errors before changing current files or catalog', async () => {
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(makeGameZip()) })).status).toBe(201);
  const current = path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip');
  await writeFile(current, 'uncommitted');
  const before = context.db.query('SELECT * FROM games WHERE id = ?').get('game-1');
  context.db.exec('ALTER TABLE repository_revisions RENAME TO inaccessible_revisions');
  await expect(recoverRevisions(context.config, context.db)).rejects.toThrow();
  expect(await readFile(current, 'utf8')).toBe('uncommitted');
  expect(context.db.query('SELECT * FROM games WHERE id = ?').get('game-1')).toEqual(before);
});

it('fails on a late SQL error after staging and before publication', async () => {
  expect((await context.app.request('/servers', { method: 'POST', body: uploadForm(makeServerZip({ id: 7 })) })).status).toBe(201);
  const current = path.join(context.config.REPO_SERVER_ZIPS_DIR, '7.zip');
  await writeFile(current, 'uncommitted');
  const original = context.db.query.bind(context.db);
  const spy = spyOn(context.db, 'query').mockImplementation(((sql: string) => {
    if (sql.startsWith('SELECT * FROM repository_revisions WHERE kind')) throw new Error('forced SQL failure');
    return original(sql);
  }) as typeof context.db.query);
  try {
    await expect(recoverRevisions(context.config, context.db)).rejects.toThrow('forced SQL failure');
    expect(await readFile(current, 'utf8')).toBe('uncommitted');
  } finally {
    spy.mockRestore();
  }
});

it('rolls back a ZIP swap if image publication fails', async () => {
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(makeGameZip({}, { 'icon.png': PNG_BYTES })) })).status).toBe(201);
  const current = path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip');
  const imageRoot = context.config.REPO_IMAGES_DIR;
  const savedRoot = `${imageRoot}-saved`;
  await writeFile(current, 'uncommitted zip');
  await writeFile(path.join(imageRoot, 'game-1', 'icon.png'), 'uncommitted image');
  const original = context.db.query.bind(context.db);
  const spy = spyOn(context.db, 'query').mockImplementation(((sql: string) => {
    const statement = original(sql);
    if (sql.startsWith('SELECT * FROM repository_revisions WHERE kind')) {
      renameSync(imageRoot, savedRoot);
      writeFileSync(imageRoot, 'blocked');
    }
    return statement;
  }) as typeof context.db.query);
  try {
    await expect(recoverRevisions(context.config, context.db)).rejects.toThrow();
    expect(await readFile(current, 'utf8')).toBe('uncommitted zip');
    expect(await readFile(path.join(savedRoot, 'game-1', 'icon.png'), 'utf8')).toBe('uncommitted image');
  } finally {
    spy.mockRestore();
    await rm(imageRoot, { force: true });
    await rename(savedRoot, imageRoot);
  }
});

function childEnv(): Record<string, string> {
  return {
    ...process.env as Record<string, string>,
    REPO_DB_PATH: context.config.REPO_DB_PATH,
    REPO_ZIPS_DIR: context.config.REPO_ZIPS_DIR,
    REPO_SERVER_ZIPS_DIR: context.config.REPO_SERVER_ZIPS_DIR,
    REPO_IMAGES_DIR: context.config.REPO_IMAGES_DIR,
    REPO_TMP_DIR: context.config.REPO_TMP_DIR,
    REPO_AUTH_TOKEN: '', NODE_ENV: 'test', LOG_LEVEL: 'info',
  };
}

it('CLI scan recovers committed content before indexing', async () => {
  const zip = makeServerZip({ id: 7, name: 'Committed' });
  expect((await context.app.request('/servers', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  expect((await context.app.request('/servers/7', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Manual name' }) })).status).toBe(200);
  const before = context.db.query('SELECT * FROM servers WHERE id = ?').get('7');
  await writeFile(path.join(context.config.REPO_SERVER_ZIPS_DIR, '7.zip'), makeServerZip({ id: 7, name: 'Uncommitted' }));
  const child = Bun.spawn([process.execPath, '--no-env-file', 'src/cli/scan.ts', '--no-prune'], {
    cwd: path.resolve(import.meta.dir, '..'), env: childEnv(), stdout: 'pipe', stderr: 'pipe',
  });
  const [exit, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ exit, error }).toEqual({ exit: 0, error: '' });
  expect(await readFile(path.join(context.config.REPO_SERVER_ZIPS_DIR, '7.zip'))).toEqual(Buffer.from(zip));
  expect(context.db.query('SELECT * FROM servers WHERE id = ?').get('7')).toEqual(before);
  expect(listRevisions(context.db, 'server', '7')).toHaveLength(1);
});

it('real startup fails closed before listening when the latest snapshot is corrupt', async () => {
  const zip = makeGameZip();
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  const revision = listRevisions(context.db, 'game', 'game-1')[0]!;
  await writeFile(revisionSnapshotPath(context.config.REPO_ZIPS_DIR, revision.sha256), 'corrupt');
  const child = Bun.spawn([process.execPath, '--no-env-file', 'src/server.ts'], {
    cwd: path.resolve(import.meta.dir, '..'), env: childEnv(), stdout: 'pipe', stderr: 'pipe',
  });
  const [exit, output, error] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  expect(exit).not.toBe(0);
  expect(output + error).not.toContain('Repo server listening');
  expect(context.db.query('SELECT name FROM games WHERE id = ?').get('game-1')).toEqual({ name: 'Test Game' });
  expect(await readFile(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'))).toEqual(Buffer.from(zip));
});

it('real startup does not automatically index an uncommitted ZIP', async () => {
  await writeFile(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'), makeGameZip());
  const reservation = Bun.serve({ port: 0, fetch: () => new Response('reserved') });
  const port = reservation.port;
  reservation.stop();
  const child = Bun.spawn([process.execPath, '--no-env-file', 'src/server.ts'], {
    cwd: path.resolve(import.meta.dir, '..'), env: { ...childEnv(), PORT: String(port) }, stdout: 'pipe', stderr: 'pipe',
  });
  const reader = child.stdout.getReader();
  let output = '';
  const timer = setTimeout(() => child.kill(), 5000);
  try {
    while (!output.includes('Repo server listening')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`Server exited before listening: ${output}`);
      output += new TextDecoder().decode(chunk.value);
    }
    const response = await fetch(`http://localhost:${port}/games`);
    expect(response.status).toBe(200);
    expect(context.db.query('SELECT COUNT(*) AS count FROM games').get()).toEqual({ count: 0 });
  } finally {
    clearTimeout(timer);
    child.kill();
    await child.exited;
    reader.releaseLock();
  }
});

it('real startup restores committed files before listening', async () => {
  const zip = makeGameZip({}, { 'icon.png': PNG_BYTES });
  expect((await context.app.request('/games', { method: 'POST', body: uploadForm(zip) })).status).toBe(201);
  await rm(path.join(context.config.REPO_ZIPS_DIR, 'game-1.zip'));
  await writeFile(path.join(context.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'), 'uncommitted');
  const reservation = Bun.serve({ port: 0, fetch: () => new Response('reserved') });
  const port = reservation.port;
  reservation.stop();
  const child = Bun.spawn([process.execPath, '--no-env-file', 'src/server.ts'], {
    cwd: path.resolve(import.meta.dir, '..'), env: { ...childEnv(), PORT: String(port) }, stdout: 'pipe', stderr: 'pipe',
  });
  const reader = child.stdout.getReader();
  let output = '';
  const timer = setTimeout(() => child.kill(), 5000);
  try {
    while (!output.includes('Repo server listening')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`Server exited before listening: ${output}`);
      output += new TextDecoder().decode(chunk.value);
    }
    const response = await fetch(`http://localhost:${port}/games/game-1/download`);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(zip));
    expect(await readFile(path.join(context.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toEqual(Buffer.from(PNG_BYTES));
  } finally {
    clearTimeout(timer);
    child.kill();
    await child.exited;
    reader.releaseLock();
  }
});