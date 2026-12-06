import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { getLatestRevision, type RevisionRow } from '@/db/revisions.repository';
import { isSafeImageName } from '@/shared/images';
import { MAX_ICON_BYTES } from '@/shared/image-upload';
import { hashFile } from './hash';
import { parseManifest } from './manifest';
import { parseServerManifest } from './server-manifest';
import { isValidId } from './paths';
import { revisionSnapshotPath } from './revision-snapshot';
import { readJsonEntry, validateExportEntries, type ZipLimits } from './zip';

type RecoveryRow = RevisionRow & { catalog_sha256: string; catalog_size: number; icon: string | null };

async function copyBounded(source: string, destination: string, size: number): Promise<void> {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid recovery size');
  let bytes = 0;
  const guard = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length;
    callback(bytes > size ? new Error('Recovery source exceeds expected size') : null, chunk);
  } });
  await pipeline(createReadStream(source), guard, createWriteStream(destination, { flags: 'wx' }));
  if (bytes !== size) throw new Error('Recovery source size mismatch');
}

async function exists(target: string): Promise<boolean> {
  try { await lstat(target); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function matchingFile(target: string, expected: { sha256: string; size: number }): Promise<boolean> {
  if (!await exists(target)) return false;
  const info = await lstat(target);
  if (!info.isFile() || info.size !== expected.size) return false;
  const actual = await hashFile(target);
  return actual.size === expected.size && actual.sha256 === expected.sha256;
}

async function preserveEditedIcon(config: AppConfig, row: RecoveryRow, embeddedIcon: string | null | undefined, staged: string): Promise<void> {
  if (!row.icon || row.icon === embeddedIcon || !row.icon.startsWith('images/')) return;
  const name = row.icon.slice('images/'.length);
  if (!isSafeImageName(name)) throw new Error('Invalid edited icon reference');
  const entries = await readdir(config.REPO_IMAGES_DIR);
  const prefix = `.bak-${row.item_id}-`;
  const backups = entries.filter((entry) => entry.startsWith(prefix) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(entry.slice(prefix.length)));
  const recoveryPrefix = `.recovery-backup-${row.item_id}-`;
  const recoveryBackups = entries.filter((entry) => entry.startsWith(recoveryPrefix) &&
    /^[A-Za-z0-9]{6}$/.test(entry.slice(recoveryPrefix.length)));
  const candidates = [
    ...[row.item_id, ...backups].map((dir) => path.join(config.REPO_IMAGES_DIR, dir, name)),
    ...recoveryBackups.map((dir) => path.join(config.REPO_IMAGES_DIR, dir, 'current', name)),
  ];
  let selected: string | undefined;
  let expected: { sha256: string; size: number } | undefined;
  for (const candidate of candidates) {
    const parent = path.dirname(candidate);
    if (!await exists(parent)) continue;
    if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid edited icon directory');
    if (!await exists(candidate)) continue;
    const info = await lstat(candidate);
    if (!info.isFile() || info.size > MAX_ICON_BYTES) throw new Error('Invalid edited icon file');
    const digest = await hashFile(candidate);
    if (expected && (expected.sha256 !== digest.sha256 || expected.size !== digest.size)) {
      throw new Error('Conflicting edited icon backups');
    }
    selected = candidate;
    expected = digest;
  }
  if (!selected || !expected) throw new Error('Edited icon is unavailable for recovery');
  const destination = path.join(staged, name);
  if (await exists(destination)) {
    if (!await matchingFile(destination, expected)) throw new Error('Edited icon conflicts with ZIP image');
  } else {
    await copyBounded(selected, destination, expected.size);
    if (!await matchingFile(destination, expected)) throw new Error('Edited icon changed during recovery');
  }
}

async function imagesMatch(current: string, staged: string): Promise<boolean> {
  if (!await exists(current) || !(await lstat(current)).isDirectory()) return false;
  const expected = (await readdir(staged)).sort();
  const actual = (await readdir(current)).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) return false;
  for (const name of expected) {
    const stagedHash = await hashFile(path.join(staged, name));
    if (!await matchingFile(path.join(current, name), stagedHash)) return false;
  }
  return true;
}

async function recoverRow(config: AppConfig, db: Database, row: RecoveryRow): Promise<void> {
  if (!isValidId(row.item_id) || row.catalog_sha256 !== row.sha256 || row.catalog_size !== row.size) {
    throw new Error(`Inconsistent ${row.kind} revision ledger: ${row.item_id}`);
  }
  const directory = row.kind === 'game' ? config.REPO_ZIPS_DIR : config.REPO_SERVER_ZIPS_DIR;
  const finalZip = path.join(directory, `${row.item_id}.zip`);
  const finalImages = path.join(config.REPO_IMAGES_DIR, row.item_id);
  const limits: ZipLimits = { maxEntryBytes: config.REPO_ZIP_MAX_ENTRY_BYTES,
    maxTotalBytes: config.REPO_ZIP_MAX_TOTAL_BYTES, maxEntries: config.REPO_ZIP_MAX_ENTRIES };
  const changes: Array<{ final: string; backup: string | null; installed: boolean }> = [];
  let zipStageDir: string | undefined;
  let stagedImages: string | undefined;
  try {
    await mkdir(directory, { recursive: true });
    await mkdir(config.REPO_IMAGES_DIR, { recursive: true });
    zipStageDir = await mkdtemp(path.join(directory, '.recovery-'));
    const stagedZip = path.join(zipStageDir, 'snapshot.zip');
    if (row.kind === 'game') stagedImages = await mkdtemp(path.join(config.REPO_IMAGES_DIR, '.recovery-'));
    await copyBounded(revisionSnapshotPath(directory, row.sha256), stagedZip, row.size);
    if (!await matchingFile(stagedZip, row)) throw new Error('Retained snapshot digest or size mismatch');
    const raw = await readJsonEntry(stagedZip, row.kind === 'game' ? 'manifest.json' : 'game-server.json', limits);
    if (!raw || raw.toString('utf8') !== row.manifest) throw new Error('Retained snapshot manifest mismatch');
    const manifest = row.kind === 'game' ? parseManifest(raw) : parseServerManifest(raw.toString('utf8'));
    if (manifest.id !== row.item_id) throw new Error('Retained snapshot item mismatch');
    await validateExportEntries(stagedZip, { libraryFiles: manifest.libraryFiles, manifestBytes: raw.length,
      ...(stagedImages ? { imagesDir: stagedImages } : {}) }, limits);
    if (stagedImages) await preserveEditedIcon(config, row, parseManifest(raw).icon, stagedImages);
    const zipMatches = await matchingFile(finalZip, row);
    const imageMatches = !stagedImages || await imagesMatch(finalImages, stagedImages);
    const latest = getLatestRevision(db, row.kind, row.item_id);
    if (!latest || latest.generation !== row.generation || latest.revision !== row.revision ||
        latest.sha256 !== row.sha256 || latest.size !== row.size || latest.manifest !== row.manifest) {
      throw new Error('Revision changed during recovery');
    }
    for (const [needed, staged, final] of [
      [!zipMatches, stagedZip, finalZip],
      [!imageMatches, stagedImages ?? '', finalImages],
    ] as Array<[boolean, string, string]>) {
      if (!needed) continue;
      const backupDirectory = await exists(final)
        ? await mkdtemp(path.join(path.dirname(final), `.recovery-backup-${row.item_id}-`)) : null;
      const backup = backupDirectory ? path.join(backupDirectory, 'current') : null;
      const change = { final, backup, installed: false };
      if (backup) await rename(final, backup);
      changes.push(change);
      await rename(staged, final);
      change.installed = true;
    }
  } catch (error) {
    for (const change of changes.reverse()) {
      if (change.installed) await rm(change.final, { recursive: true, force: true });
      if (change.backup) await rename(change.backup, change.final);
    }
    throw error;
  } finally {
    if (zipStageDir) await rm(zipStageDir, { recursive: true, force: true });
    if (stagedImages) await rm(stagedImages, { recursive: true, force: true });
  }
}

export async function recoverRevisions(config: AppConfig, db: Database): Promise<void> {
  const rows: RecoveryRow[] = [];
  for (const [kind, table] of [['game', 'games'], ['server', 'servers']] as const) {
    rows.push(...db.query(`SELECT r.*, c.sha256 AS catalog_sha256, c.size AS catalog_size,
      ${kind === 'game' ? 'c.icon' : 'NULL'} AS icon FROM ${table} c
      JOIN repository_items i ON i.kind = ? AND i.item_id = c.id
      JOIN repository_revisions r ON r.kind = i.kind AND r.item_id = i.item_id AND r.generation = i.generation
      WHERE r.revision = (SELECT MAX(revision) FROM repository_revisions
        WHERE kind = i.kind AND item_id = i.item_id AND generation = i.generation)`)
      .all(kind) as RecoveryRow[]);
  }
  for (const row of rows) await recoverRow(config, db, row);
}