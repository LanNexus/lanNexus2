import { describe, it, expect, afterEach, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { exportGame, resolveUploadPath } from './games.export';
import type { Game } from '../../db/schema';
import { bufferZip } from '@/shared/utils/zip-export.test-helper';
import { version as appVersion } from '../../../package.json';

// Use a temp directory for test files so we don't touch the real uploads dir
const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'game-export-test-'));
const UPLOADS_DIR = path.join(TEST_DIR, 'uploads');

function cleanupUploadFile(subdir: string, filename: string) {
  try {
    fs.unlinkSync(path.join(UPLOADS_DIR, subdir, filename));
  } catch { /* ignore */ }
}

describe('exportGame', () => {
  const createdFiles: Array<{ subdir: string; filename: string }> = [];

  /** Export a game using the test uploads directory */
  function exportTest(game: Game & Record<string, unknown>) {
    return bufferZip(exportGame(game, { uploadsDir: UPLOADS_DIR }));
  }

  function track(subdir: string, filename: string, content: string = 'test'): string {
    const fullDir = path.join(UPLOADS_DIR, subdir);
    fs.mkdirSync(fullDir, { recursive: true });
    fs.writeFileSync(path.join(fullDir, filename), content);
    createdFiles.push({ subdir, filename });
    return `/uploads/${subdir}/${filename}`;
  }

  afterEach(() => {
    for (const { subdir, filename } of createdFiles) {
      cleanupUploadFile(subdir, filename);
    }
    createdFiles.length = 0;
  });

  afterAll(() => {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  });

  it('exports game data as a ZIP with manifest.json', async () => {
    const game = {
      id: 'test-uuid',
      name: 'Test Game',
      type: 'FPS',
      platform: 'steam',
      status: 'Draft',
      description: 'A test game',
      icon: null,
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest',
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    const { buffer, filename } = await exportTest(game);
    expect(buffer.length).toBeGreaterThan(0);
    expect(filename).toContain('test-uuid');

    const zip = new AdmZip(buffer);
    const manifestEntry = zip.getEntry('manifest.json');
    expect(manifestEntry).not.toBeNull();

    const manifest = JSON.parse(manifestEntry!.getData().toString());
    expect(manifest.id).toBe('test-uuid');
    expect(manifest.appVersion).toBe(appVersion);
    expect(manifest.name).toBe('Test Game');
    expect(manifest.type).toBe('FPS');
    expect(manifest.platform).toBe('steam');
    expect(manifest.status).toBe('Draft');
    expect(manifest).not.toHaveProperty('sourceRepoGeneration');
    expect(manifest).not.toHaveProperty('sourceRevision');
    expect(manifest).not.toHaveProperty('sourceRevisionDigest');
    expect(manifest.libraryFiles).toEqual({ version: 1, items: [] });
  });

  it('can omit status for repository exports', async () => {
    const game = {
      id: 'test-uuid', name: 'Test Game', type: 'FPS', platform: 'steam', status: 'Draft',
      description: null, icon: null, logo: null, headerImage: null, imageCard: null,
      heroImage: null, needsKey: false, executable: null, executables: null, archive: null,
      steamGridDbId: null, steamAppId: null, rawgId: null, igdbId: null, sourceRepoId: null,
      sourceGameId: null, sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null, queryPort: null, install: null, uninstall: null,
      play: null, stop: null, query: null, installBlockly: null, uninstallBlockly: null,
      playBlockly: null, stopBlockly: null, queryBlockly: null, join: null, joinBlockly: null,
      prePlay: null, prePlayBlockly: null,
      createdAt: new Date(), updatedAt: new Date(),
    } satisfies Game;

    const { buffer } = await bufferZip(exportGame(game, { uploadsDir: UPLOADS_DIR, omitStatus: true }));
    const zip = new AdmZip(buffer);
    const manifest = JSON.parse(zip.getEntry('manifest.json')!.getData().toString());
    expect(manifest).not.toHaveProperty('status');
  });

  it('includes image files in the zip', async () => {
    const iconUrl = track('games', 'icon.png');
    const logoUrl = track('games', 'logo.jpg');

    const game = {
      id: 'img-test',
      name: 'Image Game',
      type: 'RPG',
      platform: 'archive',
      status: 'Draft',
      description: null,
      icon: iconUrl,
      logo: logoUrl,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    const { buffer } = await exportTest(game);
    const zip = new AdmZip(buffer);

    const manifestEntry = zip.getEntry('manifest.json');
    const manifest = JSON.parse(manifestEntry!.getData().toString());

    // Images should be referenced with relative paths in the manifest
    expect(manifest.icon).toMatch(/^images\//);
    expect(manifest.logo).toMatch(/^images\//);

    // Image files should exist in the zip
    const entries = zip.getEntries();
    const imageEntries = entries.filter((e) => e.entryName.startsWith('images/'));
    expect(imageEntries.length).toBe(2);
  });

  it('includes archive file in the zip', async () => {
    const archiveUrl = track('games/archives', 'my-archive.zip');

    const game = {
      id: 'archive-test',
      name: 'Archive Game',
      type: 'Action',
      platform: 'archive',
      status: 'Draft',
      description: null,
      icon: null,
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: archiveUrl,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    const { buffer } = await exportTest(game);
    const zip = new AdmZip(buffer);

    const manifestEntry = zip.getEntry('manifest.json');
    const manifest = JSON.parse(manifestEntry!.getData().toString());

    expect(manifest.archive).toBe('archive/my-archive.zip');

    const entries = zip.getEntries();
    const archiveEntries = entries.filter((e) => e.entryName.startsWith('archive/'));
    expect(archiveEntries.length).toBe(1);
  });

  it('is dynamic — includes new columns without code changes', async () => {
    const game = {
      id: 'dynamic-test',
      name: 'Dynamic Game',
      type: 'Strategy',
      platform: 'archive',
      status: 'Draft',
      description: null,
      icon: null,
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      // Simulate a new column added to the schema
      someNewField: 'new value',
      anotherNewField: 42,
    } as Game & Record<string, unknown>;

    const { buffer } = await exportTest(game);
    const zip = new AdmZip(buffer);

    const manifestEntry = zip.getEntry('manifest.json');
    const manifest = JSON.parse(manifestEntry!.getData().toString());

    // New fields are automatically included
    expect(manifest.someNewField).toBe('new value');
    expect(manifest.anotherNewField).toBe(42);
  });

  it('fails when a referenced file is missing', async () => {
    const game = {
      id: 'missing-test',
      name: 'Missing File Game',
      type: 'Puzzle',
      platform: 'archive',
      status: 'Draft',
      description: null,
      icon: '/uploads/games/nonexistent.png',
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    expect(() => exportTest(game)).toThrow('Export source file is missing: icon');
  });

  it('never reads files outside the uploads directory', async () => {
    const game = {
      id: 'traversal-test',
      name: 'Traversal Game',
      type: 'Other',
      platform: 'archive',
      status: 'Draft',
      // Not a file column: must never be treated as a path.
      description: '/uploads/../../../../etc/passwd',
      icon: '/uploads/../secret.png',
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    expect(() => exportTest(game)).toThrow('Export source file is missing: icon');
  });

  it('sanitizes game name in filename', async () => {
    const game = {
      id: 'sanitize-test',
      name: 'Game With Spaces & Special!@#Chars',
      type: 'Other',
      platform: 'archive',
      status: 'Draft',
      description: null,
      icon: null,
      logo: null,
      headerImage: null,
      imageCard: null,
      heroImage: null,
      needsKey: false,
      executable: null,
      executables: null,
      archive: null,
      steamGridDbId: null,
      steamAppId: null,
      rawgId: null,
      igdbId: null,
      sourceRepoId: null,
      sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
      gamedigType: null,
      queryPort: null,
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
      join: null,
      joinBlockly: null,
      prePlay: null,
      prePlayBlockly: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies Game;

    const { filename } = await exportTest(game);
    expect(filename).not.toMatch(/[ &!@#]/);
    expect(filename).toContain('sanitize-test');
  });
});

describe('resolveUploadPath', () => {
  const dir = path.join(TEST_DIR, 'uploads');

  it('resolves a nested upload path', () => {
    expect(resolveUploadPath('/uploads/games/icon.png', dir)).toBe(
      path.join(dir, 'games', 'icon.png'),
    );
  });

  it('returns null for URLs outside the /uploads/ prefix', () => {
    expect(resolveUploadPath('/uploads-evil/secret.png', dir)).toBeNull();
    expect(resolveUploadPath('/other/secret.png', dir)).toBeNull();
    expect(resolveUploadPath('https://evil.test/uploads/secret.png', dir)).toBeNull();
  });

  it('returns null for paths that escape the uploads directory', () => {
    expect(resolveUploadPath('/uploads/../secret.png', dir)).toBeNull();
    expect(resolveUploadPath('/uploads/../../etc/passwd', dir)).toBeNull();
  });

  it('returns null for a sibling directory that shares the uploads prefix', () => {
    // A bare startsWith(base) check would wrongly accept this; the separator
    // is what keeps /uploads-evil out.
    expect(resolveUploadPath('/uploads/../uploads-evil/secret.png', dir)).toBeNull();
  });

  it('rejects the uploads directory itself (resolved === base)', () => {
    // Reading the directory would fail with EISDIR; treat it as not-a-file.
    expect(resolveUploadPath('/uploads/', dir)).toBeNull();
  });
});
