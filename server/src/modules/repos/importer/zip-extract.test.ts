import { afterAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { BadRequestError } from '../../../shared/errors';
import { classifyRepoEntry, extractRepoZip } from './zip-extract';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-extract-test-'));

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const NESTED_ZIP_BYTES = Buffer.from('nested-archive-contents');

function writeFixture(entries: Record<string, Buffer | string>): string {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.addFile(name, typeof content === 'string' ? Buffer.from(content) : content);
  }
  const filePath = path.join(TMP_DIR, `fixture-${crypto.randomUUID()}.zip`);
  zip.writeZip(filePath);
  return filePath;
}

function makeDirs(): { images: string; archives: string } {
  return {
    images: path.join(TMP_DIR, `images-${crypto.randomUUID()}`),
    archives: path.join(TMP_DIR, `archives-${crypto.randomUUID()}`),
  };
}

afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('classifyRepoEntry', () => {
  const accepted: Array<[string, { kind: 'image' | 'archive'; ext: string }]> = [
    ['images/a.png', { kind: 'image', ext: '.png' }],
    ['images/b.jpg', { kind: 'image', ext: '.jpg' }],
    ['images/c.jpeg', { kind: 'image', ext: '.jpeg' }],
    ['images/d.webp', { kind: 'image', ext: '.webp' }],
    ['images/e.gif', { kind: 'image', ext: '.gif' }],
    ['images/UPPER.PNG', { kind: 'image', ext: '.png' }],
    ['archive/game.zip', { kind: 'archive', ext: '.zip' }],
    ['archive/subgame.v2.zip', { kind: 'archive', ext: '.zip' }],
  ];

  const rejected = [
    '',
    'manifest.json',
    '../evil.png',
    '..\\evil.png',
    '/abs/images/a.png',
    'C:\\Windows\\a.png',
    'C:/Windows/a.png',
    'images\\a.png',
    'images/a\0b.png',
    'images/a/b.png',
    'images/x.txt',
    'images/x.svg',
    'images/x.exe',
    'images/.hidden.png',
    'images/.png',
    'images/',
    'images//a.png',
    './images/a.png',
    'images/a.png/../b.png',
    'archives/a.zip',
    'archive/a.png',
    'images/a.zip',
    'images/with space.png',
    'images/émoji.png',
  ];

  for (const [name, expected] of accepted) {
    it(`accepts ${JSON.stringify(name)}`, () => {
      expect(classifyRepoEntry(name)).toEqual(expected);
    });
  }

  for (const name of rejected) {
    it(`rejects ${JSON.stringify(name)}`, () => {
      expect(classifyRepoEntry(name)).toBeNull();
    });
  }
});

describe('extractRepoZip', () => {
  it('extracts images and the nested archive, ignoring everything else', async () => {
    const dirs = makeDirs();
    const manifestJson = JSON.stringify({
      id: 'remote-game',
      name: 'Remote Game',
      type: 'fps',
      icon: 'images/icon-remote.png',
      heroImage: 'images/hero-remote.jpg',
      archive: 'archive/remote-archive.zip',
    });
    const zipPath = writeFixture({
      'manifest.json': manifestJson,
      'images/icon-remote.png': PNG_BYTES,
      'images/hero-remote.jpg': JPG_BYTES,
      'archive/remote-archive.zip': NESTED_ZIP_BYTES,
      'readme.txt': 'ignored',
    });

    const result = await extractRepoZip(zipPath, { maxEntryBytes: 1_000_000, dirs });

    expect(result.images.size).toBe(2);
    expect(result.archives.size).toBe(1);
    expect(result.images.has('images/icon-remote.png')).toBe(true);
    expect(result.images.has('images/hero-remote.jpg')).toBe(true);
    expect(result.archives.has('archive/remote-archive.zip')).toBe(true);

    const iconUrl = result.images.get('images/icon-remote.png')!;
    expect(iconUrl).toMatch(/^\/uploads\/games\/[0-9a-f-]{36}\.png$/);
    const iconPath = path.join(dirs.images, path.basename(iconUrl));
    expect(fs.existsSync(iconPath)).toBe(true);
    expect(fs.readFileSync(iconPath).equals(PNG_BYTES)).toBe(true);

    const heroUrl = result.images.get('images/hero-remote.jpg')!;
    const heroPath = path.join(dirs.images, path.basename(heroUrl));
    expect(fs.readFileSync(heroPath).equals(JPG_BYTES)).toBe(true);

    const archiveUrl = result.archives.get('archive/remote-archive.zip')!;
    expect(archiveUrl).toMatch(/^\/uploads\/games\/archives\/[0-9a-f-]{36}\.zip$/);
    const archivePath = path.join(dirs.archives, path.basename(archiveUrl));
    expect(fs.existsSync(archivePath)).toBe(true);
    expect(fs.readFileSync(archivePath).equals(NESTED_ZIP_BYTES)).toBe(true);

    expect(result.writtenFiles).toHaveLength(3);
    for (const file of result.writtenFiles) {
      expect(fs.existsSync(file)).toBe(true);
    }

    const allFiles = [...fs.readdirSync(dirs.images), ...fs.readdirSync(dirs.archives)];
    expect(allFiles.some((file) => file.includes('manifest'))).toBe(false);
    expect(allFiles.some((file) => file.includes('readme'))).toBe(false);
  });

  it('skips traversal entries without writing outside the destination', async () => {
    const dirs = makeDirs();
    const zipPath = writeFixture({
      '../evil.png': PNG_BYTES,
      'images/..\\evil2.png': PNG_BYTES,
      'images/good.png': PNG_BYTES,
    });

    // AdmZip normalizes `../` segments when writing, so assert the classifier
    // rejects traversal names directly; the extraction below proves no escape.
    expect(classifyRepoEntry('../evil.png')).toBeNull();
    expect(classifyRepoEntry('images/..\\evil2.png')).toBeNull();

    const result = await extractRepoZip(zipPath, { maxEntryBytes: 1_000_000, dirs });

    expect(result.images.size).toBe(1);
    expect(result.images.has('images/good.png')).toBe(true);
    expect(result.writtenFiles).toHaveLength(1);
    expect(fs.existsSync(path.join(TMP_DIR, 'evil.png'))).toBe(false);
    expect(fs.readdirSync(dirs.images)).toHaveLength(1);
    expect(fs.readdirSync(dirs.archives)).toHaveLength(0);
  });

  it('rejects entries above the per-entry cap and cleans up earlier files', async () => {
    const dirs = makeDirs();
    const small = Buffer.from('small-png');
    const big = Buffer.alloc(8 * 1024, 7);
    const zipPath = writeFixture({
      'images/small.png': small,
      'images/big.png': big,
    });

    let caught: unknown;
    try {
      await extractRepoZip(zipPath, { maxEntryBytes: 2 * 1024, dirs });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BadRequestError);
    expect((caught as Error).message).toBe(
      'Repository archive contains an entry that is too large',
    );
    expect(fs.readdirSync(dirs.images)).toHaveLength(0);
    expect(fs.readdirSync(dirs.archives)).toHaveLength(0);
  });

  it('rejects archives above the aggregate extracted-size cap', async () => {
    const dirs = makeDirs();
    const zipPath = writeFixture({
      'images/a.png': Buffer.alloc(4 * 1024, 1),
      'images/b.png': Buffer.alloc(4 * 1024, 2),
    });

    let caught: unknown;
    try {
      await extractRepoZip(zipPath, {
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 5 * 1024,
        dirs,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BadRequestError);
    expect((caught as Error).message).toBe(
      'Repository archive exceeds the maximum total extracted size',
    );
    expect(fs.readdirSync(dirs.images)).toHaveLength(0);
    expect(fs.readdirSync(dirs.archives)).toHaveLength(0);
  });

  it('rejects archives with too many entries', async () => {
    const dirs = makeDirs();
    const zipPath = writeFixture({
      'images/a.png': Buffer.from('a'),
      'images/b.png': Buffer.from('b'),
      'images/c.png': Buffer.from('c'),
    });

    let caught: unknown;
    try {
      await extractRepoZip(zipPath, { maxEntryBytes: 1024, maxEntryCount: 2, dirs });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BadRequestError);
    expect((caught as Error).message).toBe('Repository archive contains too many entries');
    expect(fs.readdirSync(dirs.images)).toHaveLength(0);
  });

  it('rejects an unreadable archive', async () => {
    const dirs = makeDirs();
    const badPath = path.join(TMP_DIR, `not-a-zip-${crypto.randomUUID()}.zip`);
    fs.writeFileSync(badPath, 'this is not a zip file');

    let caught: unknown;
    try {
      await extractRepoZip(badPath, { maxEntryBytes: 1_000_000, dirs });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BadRequestError);
    expect((caught as Error).message).toBe('Unable to read the repository archive');
  });
});
