import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { readJsonWithLimit, safeFetch, streamResponseToFile } from './remote-fetch';
import { extractRepoZip } from './zip-extract';
import { buildGameInsert, repoManifestSchema } from './manifest-map';

const GAME_ID = 'remote-game-1';
const MANIFEST_MAX_BYTES = 1_000_000;
const DOWNLOAD_MAX_BYTES = 10_000_000;
const ENTRY_MAX_BYTES = 1_000_000;

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-import-integration-'));

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const NESTED_ARCHIVE_BYTES = Buffer.from('nested-archive-contents');

const REMOTE_MANIFEST = {
  id: GAME_ID,
  name: 'Remote Game',
  type: 'fps',
  status: 'Published',
  description: 'A game imported from a remote repo',
  needsKey: true,
  icon: 'images/icon-remote.png',
  logo: null,
  headerImage: null,
  imageCard: 'images/card-remote.png',
  heroImage: 'images/hero-remote.jpg',
  executable: 'game.exe',
  executables: ['game.exe', 'launcher.exe'],
  steamAppId: '12345',
  rawgId: 'rawg-1',
  steamGridDbId: 'sgdb-1',
  archive: 'archive/remote-archive.zip',
  install: 'echo install',
  uninstall: null,
  play: 'echo play',
  stop: null,
  query: null,
  installBlockly: { blocks: [{ type: 'play' }] },
  uninstallBlockly: null,
  playBlockly: null,
  stopBlockly: null,
  queryBlockly: null,
};

function buildExportZip(): Buffer {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(REMOTE_MANIFEST)));
  zip.addFile('images/icon-remote.png', PNG_BYTES);
  zip.addFile('images/card-remote.png', PNG_BYTES);
  zip.addFile('images/hero-remote.jpg', JPG_BYTES);
  zip.addFile('archive/remote-archive.zip', NESTED_ARCHIVE_BYTES);
  zip.addFile('notes/readme.txt', 'not part of the import');
  return zip.toBuffer();
}

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let zipBytes: Buffer;
const requestedPaths: string[] = [];

beforeAll(() => {
  zipBytes = buildExportZip();
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      requestedPaths.push(url.pathname);

      if (url.pathname === `/games/${GAME_ID}/manifest`) {
        return new Response(JSON.stringify(REMOTE_MANIFEST), {
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.pathname === `/games/${GAME_ID}/download`) {
        return new Response(new Uint8Array(zipBytes), {
          headers: { 'content-type': 'application/zip' },
        });
      }

      if (/^\/games\/[^/]+\/images\/[^/]+$/.test(url.pathname)) {
        return new Response(new Uint8Array(PNG_BYTES), {
          headers: { 'content-type': 'image/png' },
        });
      }

      return new Response('not found', { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe('repo import pipeline (DB-free)', () => {
  it('fetches a manifest, downloads and extracts the export, and maps a fresh row', async () => {
    // 1. Fetch and validate the manifest.
    const manifestResponse = await safeFetch(`${baseUrl}/games/${GAME_ID}/manifest`, {
      timeoutMs: 5000,
    });
    expect(manifestResponse.status).toBe(200);
    const manifestRaw = await readJsonWithLimit(manifestResponse, MANIFEST_MAX_BYTES);
    const manifest = repoManifestSchema.parse(manifestRaw);

    // 2. Download the export zip to a temp file.
    const downloadResponse = await safeFetch(`${baseUrl}/games/${GAME_ID}/download`, {
      timeoutMs: 5000,
    });
    expect(downloadResponse.status).toBe(200);

    const tempZip = path.join(TMP_ROOT, `download-${crypto.randomUUID()}.zip`);
    await streamResponseToFile(downloadResponse, tempZip, DOWNLOAD_MAX_BYTES);
    expect(fs.existsSync(tempZip)).toBe(true);

    try {
      const dirs = {
        images: path.join(TMP_ROOT, 'images'),
        archives: path.join(TMP_ROOT, 'archives'),
      };
      const extracted = await extractRepoZip(tempZip, {
        maxEntryBytes: ENTRY_MAX_BYTES,
        dirs,
      });

      expect(extracted.images.size).toBe(3);
      expect(extracted.archives.size).toBe(1);
      expect(extracted.writtenFiles).toHaveLength(4);

      const newId = crypto.randomUUID();
      const insert = buildGameInsert(manifest, extracted, { repoId: 42, newId });

      expect(insert.id).toBe(newId);
      expect(insert.id).not.toBe(GAME_ID);
      expect(insert.sourceRepoId).toBe(42);
      expect(insert.sourceGameId).toBe(GAME_ID);
      expect(insert.name).toBe('Remote Game');
      expect(insert.type).toBe('fps');
      expect(insert.status).toBe('Published');
      expect(insert.description).toBe('A game imported from a remote repo');
      expect(insert.needsKey).toBe(true);
      expect(insert.executable).toBe('game.exe');
      expect(insert.executables).toEqual(['game.exe', 'launcher.exe']);
      expect(insert.steamAppId).toBe('12345');
      expect(insert.rawgId).toBe('rawg-1');
      expect(insert.steamGridDbId).toBe('sgdb-1');
      expect(insert.install).toBe('echo install');
      expect(insert.uninstall).toBeNull();
      expect(insert.play).toBe('echo play');
      expect(insert.stop).toBeNull();
      expect(insert.query).toBeNull();
      expect(insert.installBlockly).toEqual({ blocks: [{ type: 'play' }] });
      expect(insert.uninstallBlockly).toBeNull();

      expect(insert.icon).toMatch(/^\/uploads\/games\/[0-9a-f-]{36}\.png$/);
      expect(insert.logo).toBeNull();
      expect(insert.headerImage).toBeNull();
      expect(insert.imageCard).toMatch(/^\/uploads\/games\/[0-9a-f-]{36}\.png$/);
      expect(insert.heroImage).toMatch(/^\/uploads\/games\/[0-9a-f-]{36}\.jpg$/);
      expect(insert.archive).toMatch(/^\/uploads\/games\/archives\/[0-9a-f-]{36}\.zip$/);

      for (const field of [insert.icon, insert.imageCard, insert.heroImage]) {
        expect(fs.existsSync(path.join(dirs.images, path.basename(field!)))).toBe(true);
      }
      expect(
        fs.existsSync(path.join(dirs.archives, path.basename(insert.archive!))),
      ).toBe(true);

      // Only the manifest and download endpoints are used; images come from the zip.
      expect(requestedPaths.filter((p) => p.endsWith('/manifest'))).toHaveLength(1);
      expect(requestedPaths.filter((p) => p.endsWith('/download'))).toHaveLength(1);
      expect(requestedPaths.some((p) => p.includes('/images/'))).toBe(false);
    } finally {
      await fs.promises.rm(tempZip, { force: true });
    }

    expect(fs.existsSync(tempZip)).toBe(false);
  });
});
