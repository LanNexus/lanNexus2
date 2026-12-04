import { expect, test } from 'bun:test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const binary = process.env.SERVER_TEST_BINARY ?? '';

test.skipIf(!binary)('standalone server boots from one executable and serves its web client', async () => {
  const root = await mkdtemp(join(tmpdir(), 'standalone server '));
  let server: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const executable = join(root, basename(binary));
    await copyFile(resolve(binary), executable);

    const portReservation = Bun.serve({ hostname: '0.0.0.0', port: 0, fetch: () => new Response() });
    const port = portReservation.port;
    const origin = `http://127.0.0.1:${port}`;
    portReservation.stop(true);

    const settings = {
      PORT: String(port),
      API_PREFIX: '/api/v1',
      DATABASE_PATH: 'data/smoke.sqlite',
      MDNS_ENABLED: 'false',
      UDP_DISCOVERY_ENABLED: 'false',
      MCP_BLOCKLY_TOKEN: 'standalone-test-token-0123456789-abcdefgh',
    };
    const childEnv = { ...process.env };
    delete childEnv.LAN_NEXUS_ROOT;
    for (const key of Object.keys(settings)) delete childEnv[key];
    const envFile = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
    await Bun.write(join(root, '.env'), envFile.join('\n') + '\n');
    server = Bun.spawn([executable], { cwd: tmpdir(), env: childEnv, stdout: 'inherit', stderr: 'inherit' });

    let ready = false;
    const deadline = Date.now() + 15_000;
    while (!ready && server.exitCode === null && Date.now() < deadline) {
      const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
      ready = response?.ok ?? false;
      await response?.body?.cancel();
      if (!ready) await Bun.sleep(50);
    }
    expect(ready).toBe(true);
    expect(await Bun.file(join(root, 'data', 'smoke.sqlite')).exists()).toBe(true);

    const page = await fetch(`${origin}/games`);
    expect(page.status).toBe(200);
    const script = (await page.text()).match(/<script\b[^>]*\bsrc="([^"]+)"/)?.[1];
    expect(script).toStartWith('/assets/');
    const asset = await fetch(new URL(script!, origin));
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('javascript');
    await asset.body?.cancel();

    const branding = await fetch(`${origin}/api/v1/branding`);
    expect(branding.status).toBe(200);
    expect(await branding.json()).toEqual({ logoUrl: null });

    const catalog = await fetch(`${origin}/api/v1/mcp/blockly`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${settings.MCP_BLOCKLY_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_block_types', arguments: { kind: 'server' } } }),
    });
    expect(catalog.status).toBe(200);
    const result = await catalog.json() as { result: { isError?: boolean; content: { text: string }[] } };
    expect(result.result.isError).toBeUndefined();
    expect(JSON.parse(result.result.content[0]!.text).some((block: { type: string }) => block.type === 'download_library_file')).toBe(true);
  } finally {
    server?.kill();
    await server?.exited;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 25_000);
