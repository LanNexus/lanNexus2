import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, watch } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { createScanService } from '@/ingest/scan.service';
import { createServerScanService } from '@/ingest/servers-scan';
import { libraryFilesSchema } from '@/ingest/library-files';
import { validateExportEntries } from '@/ingest/zip';
import { createTestContext, uploadForm, updateForm, type TestContext } from './helpers/app';
import { makeManifest, makeServerManifest, makeZip, PNG_BYTES } from './helpers/zip';
import { attachment, ATTACHMENT_PATH, NESTED_ZIP, recordZip, type ZipRecord } from './helpers/library-zip';

const extension = (items = [attachment()]) => ({ version: 1, items });
const invalidExtensions: Array<[string, unknown]> = [
  ['explicit null', null],
  ['unsupported version', { version: 2, items: [] }],
  ['missing version', { items: [] }],
  ['unknown extension field', { ...extension(), extra: true }],
  ['unknown descriptor field', extension([attachment({ url: '/secret' })])],
  ['duplicate path', extension([attachment(), attachment({ name: 'Another' })])],
  ['absolute path', extension([attachment({ path: `/${ATTACHMENT_PATH}` })])],
  ['traversal path', extension([attachment({ path: 'library-files/../tools.zip' })])],
  ['uppercase UUID', extension([attachment({ path: ATTACHMENT_PATH.toUpperCase() })])],
  ['path trailing newline', extension([attachment({ path: `${ATTACHMENT_PATH}\n` })])],
  ['blank name', extension([attachment({ name: ' \t ' })])],
  ['overlong name', extension([attachment({ name: 'a'.repeat(256) })])],
  ['blank description', extension([attachment({ description: '\n ' })])],
  ['overlong description', extension([attachment({ description: 'a'.repeat(10001) })])],
  ['unsupported OS', extension([attachment({ os: 'bsd' })])],
  ['filename path', extension([attachment({ originalFilename: '../tools.zip' })])],
  ['filename backslash', extension([attachment({ originalFilename: 'a\\tools.zip' })])],
  ['filename NUL', extension([attachment({ originalFilename: 'tools\0.zip' })])],
  ['filename C1 control', extension([attachment({ originalFilename: 'tools\u0085.zip' })])],
  ['non ZIP filename', extension([attachment({ originalFilename: 'tools.exe' })])],
  ['zero size', extension([attachment({ size: 0 })])],
  ['negative size', extension([attachment({ size: -1 })])],
  ['fractional size', extension([attachment({ size: 1.5 })])],
  ['string size', extension([attachment({ size: '123' })])],
  ['unsafe integer size', extension([attachment({ size: Number.MAX_SAFE_INTEGER + 1 })])],
  ['257 attachments', extension(Array.from({ length: 257 }, (_, i) => attachment({
    path: `library-files/12345678-1234-4234-8234-${i.toString(16).padStart(12, '0')}.zip`,
  })))],
];

describe('library attachment descriptor validation', () => {
  for (const [name, value] of invalidExtensions) {
    it(`rejects ${name}`, () => expect(libraryFilesSchema.safeParse(value).success).toBe(false));
  }
  it('accepts all OS values, exactly 256 unique paths, and preserves metadata verbatim', () => {
    const items = Array.from({ length: 256 }, (_, i) => attachment({
      os: ['windows', 'linux', 'macos', 'any'][i % 4],
      path: `library-files/12345678-1234-4234-8234-${i.toString(16).padStart(12, '0')}.zip`,
    }));
    expect(libraryFilesSchema.parse(extension(items))).toEqual<unknown>(extension(items));
  });
});

for (const kind of ['games', 'servers'] as const) {
  describe(`${kind} attachment upload, download and scan`, () => {
    let ctx: TestContext;
    const id = kind === 'games' ? 'game-1' : '1';
    const manifestName = kind === 'games' ? 'manifest.json' : 'game-server.json';
    const manifest = (overrides: Record<string, unknown> = {}) =>
      (kind === 'games' ? makeManifest : makeServerManifest)(overrides);
    const records = (libraryFiles: unknown = extension()): ZipRecord[] => [
      { name: manifestName, data: Buffer.from(JSON.stringify(manifest({ libraryFiles }))) },
      { name: 'images/icon.png', data: PNG_BYTES },
      { name: ATTACHMENT_PATH, data: NESTED_ZIP },
    ];
    const upload = (bytes: Uint8Array) => ctx.app.request(`/${kind}`, {
      method: 'POST', body: uploadForm(bytes),
    });
    const zipDir = () => kind === 'games' ? ctx.config.REPO_ZIPS_DIR : ctx.config.REPO_SERVER_ZIPS_DIR;
    const download = async () => {
      const response = await ctx.app.request(`/${kind}/${id}/download`);
      expect(response.status).toBe(200);
      return new Uint8Array(await response.arrayBuffer());
    };
    const readManifest = async () => {
      const response = await ctx.app.request(`/${kind}/${id}/manifest`);
      expect(response.status).toBe(200);
      return response.json() as Promise<Record<string, unknown>>;
    };
    const scan = () => {
      const deps = { config: ctx.config, db: ctx.db };
      return kind === 'games'
        ? createScanService({ ...deps, ingest: createIngestService(deps) }).run()
        : createServerScanService({ ...deps, ingest: createServerIngestService(deps) }).run();
    };
    function cleanStaging() {
      expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);
      for (const dir of [zipDir(), ctx.config.REPO_IMAGES_DIR]) {
        expect(readdirSync(dir).filter((name) => name.startsWith('.') && name !== '.revisions')).toEqual([]);
      }
      const snapshots = path.join(zipDir(), '.revisions');
      if (existsSync(snapshots)) expect(readdirSync(snapshots).filter((name) => name.startsWith('.stage-'))).toEqual([]);
    }
    beforeEach(() => { ctx = createTestContext(); });
    afterEach(() => ctx.cleanup());

    for (const zip64 of [false, true]) {
      it(`preserves exact Unicode metadata and original ${zip64 ? 'ZIP64' : 'ZIP'} bytes with attachments before metadata`, async () => {
        const bytes = recordZip(records().reverse(), zip64);
        expect((await upload(bytes)).status).toBe(201);
        expect((await readManifest()).libraryFiles).toEqual(extension());
        expect(await download()).toEqual<Uint8Array>(bytes);
        if (!zip64) expect(unzipSync(await download())[ATTACHMENT_PATH]).toEqual<Uint8Array>(NESTED_ZIP);
        expect((await upload(bytes)).status).toBe(200);
        cleanStaging();
      });
    }

    for (const libraryFiles of [undefined, { version: 1, items: [] }]) {
      it(`accepts ${libraryFiles === undefined ? 'legacy absent' : 'empty'} attachments`, async () => {
        const bytes = makeZip({ [manifestName]: JSON.stringify(manifest(
          libraryFiles === undefined ? {} : { libraryFiles },
        )) });
        expect((await upload(bytes)).status).toBe(201);
        expect((await readManifest()).libraryFiles).toEqual(libraryFiles);
        expect(await download()).toEqual<Uint8Array>(bytes);
      });
    }

    it('round-trips the maximum 256 distinct attachments including every supported OS', async () => {
      const items = Array.from({ length: 256 }, (_, i) => attachment({
        os: ['windows', 'linux', 'macos', 'any'][i % 4],
        path: `library-files/12345678-1234-4234-8234-${i.toString(16).padStart(12, '0')}.zip`,
      }));
      const bytes = recordZip([
        ...items.map((item) => ({ name: item.path, data: NESTED_ZIP })),
        { name: manifestName, data: Buffer.from(JSON.stringify(manifest({ libraryFiles: extension(items) }))) },
      ]);
      expect((await upload(bytes)).status).toBe(201);
      expect((await readManifest()).libraryFiles).toEqual(extension(items));
      expect(await download()).toEqual<Uint8Array>(bytes);
      cleanStaging();
    });

    for (const [name, value] of invalidExtensions) {
      it(`rejects ${name} through multipart without storing metadata or files`, async () => {
        const response = await upload(recordZip(records(value)));
        expect(response.status).toBe(400);
        expect(await response.json()).toHaveProperty('code', 'VALIDATION_ERROR');
        expect((await ctx.app.request(`/${kind}/${id}`)).status).toBe(404);
        expect(readdirSync(zipDir())).toEqual([]);
        cleanStaging();
      });
    }

    const hostile: Array<[string, (entries: ZipRecord[]) => ZipRecord[]]> = [
      ['missing declared payload', (r) => r.slice(0, 2)],
      ['extra reserved payload', (r) => [...r, { name: 'library-files/undeclared.zip', data: NESTED_ZIP }]],
      ['duplicate attachment record', (r) => [...r, r[2]!]],
      ['duplicate manifest record', (r) => [...r, r[0]!]],
      ['traversal in ignored record', (r) => [...r, { name: '../escape', data: NESTED_ZIP }]],
      ['symlink attachment', (r) => r.map((e, i) => i === 2 ? { ...e, attributes: (0xa1ff << 16) >>> 0 } : e)],
      ['encrypted attachment', (r) => r.map((e, i) => i === 2 ? { ...e, flags: 1 } : e)],
      ['wrong actual size', (r) => r.map((e, i) => i === 2 ? { ...e, data: NESTED_ZIP.slice(1) } : e)],
      ['lying central-directory size', (r) => r.map((e, i) => i === 2 ? { ...e, declaredSize: 1 } : e)],
      ['deflate expansion beyond its declared size', (r) => r.map((e, i) => i === 2 ? {
        ...e, data: new Uint8Array(64 * 1024), declaredSize: NESTED_ZIP.length, deflated: true,
      } : e)],
    ];
    for (const [name, mutate] of hostile) {
      it(`rejects ${name} and preserves the previously stored ZIP on replacement failure`, async () => {
        const original = recordZip(records());
        expect((await upload(original)).status).toBe(201);
        const before = await readManifest();
        const response = await upload(recordZip(mutate(records())));
        expect(response.status).toBe(400);
        expect(await response.json()).toHaveProperty('code', 'VALIDATION_ERROR');
        expect(await readManifest()).toEqual(before);
        expect(await download()).toEqual<Uint8Array>(original);
        cleanStaging();
      });
      it(`scanner rejects ${name} before indexing or normalizing the input filename`, async () => {
        const bytes = recordZip(mutate(records()));
        const source = path.join(zipDir(), 'scanner-input.zip');
        await Bun.write(source, bytes);
        const summary = await scan();
        expect(summary.errors).toBe(1);
        expect(summary.ingested).toBe(0);
        expect((await ctx.app.request(`/${kind}/${id}`)).status).toBe(404);
        expect(await Bun.file(source).bytes()).toEqual<Uint8Array>(bytes);
        expect(readdirSync(zipDir())).toEqual(['scanner-input.zip']);
        cleanStaging();
      });
    }

    it('rejects undeclared reserved entries even on legacy exports', async () => {
      const bytes = makeZip({ [manifestName]: JSON.stringify(manifest()), [ATTACHMENT_PATH]: NESTED_ZIP });
      expect((await upload(bytes)).status).toBe(400);
    });

    for (const mode of ['absent', 'empty', 'populated'] as const) {
      const directoryCases: Array<[string, Uint8Array]> = [
        ['library-files/extra/', new Uint8Array()],
        [`${ATTACHMENT_PATH}/`, new Uint8Array()],
        ['library-files/', new Uint8Array([1])],
      ];
      const directoryRecords = (): ZipRecord[] => mode === 'populated' ? records() : [{
        name: manifestName,
        data: Buffer.from(JSON.stringify(manifest(mode === 'absent' ? {} : { libraryFiles: extension([]) }))),
      }];
      it(`accepts the zero-byte library-files/ root directory with ${mode} descriptors`, async () => {
        const bytes = recordZip([
          { name: 'library-files/', data: new Uint8Array(), attributes: 0x41ed0010 },
          ...directoryRecords(),
        ]);
        expect((await upload(bytes)).status).toBe(201);
        expect(await download()).toEqual<Uint8Array>(bytes);
        cleanStaging();
      });
      for (const [name, data] of directoryCases) {
        const label = data.length ? 'nonempty library-files/ root' : name;
        it(`rejects reserved directory ${label} with ${mode} descriptors on upload and scan`, async () => {
          // Independent ZIP headers retain actual directory payload bytes;
          // ordinary ZIP writers often silently discard them.
          const bytes = recordZip([
            ...directoryRecords(),
            { name, data, attributes: 0x41ed0010 },
          ]);
          const response = await upload(bytes);
          expect(response.status).toBe(400);
          expect(await response.json()).toHaveProperty('code', 'VALIDATION_ERROR');
          expect(readdirSync(zipDir())).toEqual([]);
          const source = path.join(zipDir(), 'reserved-directory.zip');
          await Bun.write(source, bytes);
          const summary = await scan();
          expect(summary.errors).toBe(1);
          expect(summary.ingested).toBe(0);
          expect((await ctx.app.request(`/${kind}/${id}`)).status).toBe(404);
          expect(await Bun.file(source).bytes()).toEqual<Uint8Array>(bytes);
          cleanStaging();
        });
      }
    }

    it('shares an exact selected-byte budget across metadata, images, and attachments', async () => {
      const entries = records();
      const total = entries.reduce((n, e) => n + e.data.length, 0);
      ctx.cleanup();
      ctx = createTestContext({ REPO_ZIP_MAX_TOTAL_BYTES: total });
      const bytes = recordZip([...entries, { name: 'archive/opaque.zip', data: new Uint8Array(total * 2) }]);
      expect((await upload(bytes)).status).toBe(201);
      ctx.cleanup();
      ctx = createTestContext({ REPO_ZIP_MAX_TOTAL_BYTES: total - 1 });
      expect((await upload(bytes)).status).toBe(400);
      cleanStaging();
    });

    for (const over of [0, 1]) {
      it(`${over ? 'rejects one byte over' : 'accepts exactly'} the attachment per-entry cap`, async () => {
        ctx.cleanup();
        ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 4096 });
        const payload = makeZip({ 'padding.txt': new Uint8Array(1) });
        // Opaque nested bytes may include trailing padding; no recursive extraction.
        const nested = new Uint8Array(4096 + over);
        nested.set(payload);
        const items = extension([attachment({ size: nested.length })]);
        const entries = records(items).map((e, i) => i === 2 ? { ...e, data: nested } : e);
        expect((await upload(recordZip(entries))).status).toBe(over ? 400 : 201);
        cleanStaging();
      });
    }

    it('rejects a deflated attachment whose actual bytes exceed its declared size', async () => {
      ctx.cleanup();
      ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 4096, REPO_ZIP_MAX_TOTAL_BYTES: 8192 });
      const items = extension([attachment({ size: 4096 })]);
      const nested = new Uint8Array(16384);
      nested.set(NESTED_ZIP);
      const entries = records(items).map((entry, i) => i === 2 ? {
        ...entry, data: nested, declaredSize: 4096, deflated: true,
      } : entry);
      const bytes = recordZip(entries);
      expect(bytes.length).toBeLessThan(4096);
      const response = await upload(bytes);
      expect(response.status).toBe(400);
      expect(await response.json()).toHaveProperty('code', 'VALIDATION_ERROR');
      expect(readdirSync(zipDir())).toEqual([]);
      cleanStaging();
    });

    it('scanner indexes valid attachments, rejects missing payload, and stores no invalid metadata', async () => {
      await Bun.write(path.join(zipDir(), 'valid.zip'), recordZip(records()));
      await Bun.write(path.join(zipDir(), 'invalid.zip'), makeZip({
        [manifestName]: JSON.stringify(manifest({ id: kind === 'games' ? 'bad' : 2, libraryFiles: extension() })),
      }));
      const summary = await scan();
      expect(summary.ingested).toBe(1);
      expect(summary.errors).toBe(1);
      expect((await readManifest()).libraryFiles).toEqual(extension());
      expect((await ctx.app.request(`/${kind}/${kind === 'games' ? 'bad' : '2'}`)).status).toBe(404);
      expect((await scan()).skipped).toBe(1);
      cleanStaging();
    });

    for (const malformed of ['extension', 'payload'] as const) {
      it(`does not trust a known checksum when a scanner file has malformed ${malformed}`, async () => {
        expect((await upload(recordZip(records()))).status).toBe(201);
        const bad = malformed === 'extension'
          ? recordZip(records({ version: 999, items: [] }))
          : recordZip(records().slice(0, 2));
        await Bun.write(path.join(zipDir(), `${id}.zip`), bad);
        // Model a pre-existing catalog checksum from an older, less strict ingest.
        const checksum = createHash('sha256').update(bad).digest('hex');
        ctx.db.query(`UPDATE ${kind} SET sha256 = ? WHERE id = ?`).run(checksum, id);
        const response = await upload(bad);
        expect(response.status).toBe(400);
        const summary = await scan();
        expect(summary.errors).toBe(1);
        expect(summary.skipped).toBe(0);
        expect((await readManifest()).libraryFiles).toEqual(extension());
        cleanStaging();
      });
    }

    if (kind === 'games') {
      it('name and icon edits preserve attachment descriptors and the unchanged downloadable ZIP', async () => {
        const original = recordZip(records());
        expect((await upload(original)).status).toBe(201);
        const renamed = await ctx.app.request(`/games/${id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Renamed' }),
        });
        expect(renamed.status).toBe(200);
        const edited = await ctx.app.request(`/games/${id}`, { method: 'POST', body: updateForm('Edited', PNG_BYTES) });
        expect(edited.status).toBe(303);
        expect(edited.headers.get('location')).toBe(`/games/${id}/edit?saved=1`);
        const served = await readManifest();
        expect(served.name).toBe('Edited');
        expect(served.libraryFiles).toEqual(extension());
        expect(await download()).toEqual<Uint8Array>(original);
        expect(JSON.parse(new TextDecoder().decode(unzipSync(await download())[manifestName])).libraryFiles).toEqual(extension());
      });
    }
  });
}

describe('attachment validation cancellation', () => {
  it('cancels a real validation pass when its fresh output directory is created', async () => {
    const ctx = createTestContext();
    const abort = new AbortController();
    const reason = new Error('Attachment validation cancelled');
    const output = path.join(ctx.dir, 'validation-images');
    // An image preceding the attachment gives an observable filesystem boundary
    // during the real validation pass, without mocking the ZIP reader or IO.
    const observer = watch(ctx.dir, (_event, filename) => {
      if (filename === 'validation-images') abort.abort(reason);
    });
    try {
      const nested = makeZip({ 'opaque.txt': new Uint8Array(8 * 1024 * 1024) });
      const file = path.join(ctx.dir, 'source.zip');
      const bytes = recordZip([
        { name: 'images/icon.png', data: PNG_BYTES },
        { name: ATTACHMENT_PATH, data: nested },
      ]);
      await Bun.write(file, bytes);
      await expect(validateExportEntries(file, {
        libraryFiles: libraryFilesSchema.parse(extension([attachment({ size: nested.length })])),
        manifestBytes: 0, imagesDir: output,
      }, undefined, abort.signal)).rejects.toBe(reason);
      expect(abort.signal.aborted).toBe(true);
      expect(await Bun.file(file).bytes()).toEqual<Uint8Array>(bytes);
    } finally {
      observer.close();
      ctx.cleanup();
    }
  });

  it('preserves an aborted caller reason and leaves its scanner-owned ZIP intact', async () => {
    const ctx = createTestContext();
    try {
      const file = path.join(ctx.dir, 'source.zip');
      const bytes = recordZip([{ name: ATTACHMENT_PATH, data: NESTED_ZIP }]);
      await Bun.write(file, bytes);
      const abort = new AbortController();
      const reason = new Error('Attachment transfer cancelled');
      abort.abort(reason);
      await expect(validateExportEntries(file, {
        libraryFiles: libraryFilesSchema.parse(extension()), manifestBytes: 0,
      }, undefined, abort.signal)).rejects.toBe(reason);
      expect(await Bun.file(file).bytes()).toEqual<Uint8Array>(bytes);
    } finally { ctx.cleanup(); }
  });
});
