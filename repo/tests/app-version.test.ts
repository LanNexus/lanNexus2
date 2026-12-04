import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { unzipSync } from 'fflate';
import { createTestContext, uploadForm, type TestContext } from './helpers/app';
import { makeManifest, makeServerManifest, makeZip } from './helpers/zip';

for (const kind of ['games', 'servers'] as const) {
  describe(`${kind} appVersion export round trip`, () => {
    let ctx: TestContext;
    const id = kind === 'games' ? 'game-1' : '1';
    const manifestName = kind === 'games' ? 'manifest.json' : 'game-server.json';
    const makeExportManifest = kind === 'games' ? makeManifest : makeServerManifest;

    beforeEach(() => { ctx = createTestContext(); });
    afterEach(() => ctx.cleanup());

    for (const appVersion of ['2.3.4-beta.1+build.567', undefined]) {
      it(`preserves ${appVersion === undefined ? 'legacy absence of appVersion' : 'appVersion unchanged'}`, async () => {
        const sourceManifest = makeExportManifest(appVersion === undefined ? {} : { appVersion });
        expect(Object.hasOwn(sourceManifest, 'appVersion')).toBe(appVersion !== undefined);
        const zip = makeZip({ [manifestName]: JSON.stringify(sourceManifest) });

        const upload = await ctx.app.request(`/${kind}`, { method: 'POST', body: uploadForm(zip) });
        expect(upload.status).toBe(201);

        const manifestResponse = await ctx.app.request(`/${kind}/${id}/manifest`);
        expect(manifestResponse.status).toBe(200);
        const manifest = await manifestResponse.json() as Record<string, unknown>;
        expect(manifest.appVersion).toBe(appVersion);
        expect(Object.hasOwn(manifest, 'appVersion')).toBe(appVersion !== undefined);

        const download = await ctx.app.request(`/${kind}/${id}/download`);
        expect(download.status).toBe(200);
        const downloadedZip = new Uint8Array(await download.arrayBuffer());
        expect(downloadedZip).toEqual<Uint8Array>(zip);
        const manifestBytes = unzipSync(downloadedZip)[manifestName];
        expect(manifestBytes).toBeDefined();
        const downloadedManifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Record<string, unknown>;
        expect(downloadedManifest.appVersion).toBe(appVersion);
        expect(Object.hasOwn(downloadedManifest, 'appVersion')).toBe(appVersion !== undefined);
      });
    }
  });
}