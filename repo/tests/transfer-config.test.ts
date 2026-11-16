import { describe, expect, it } from 'bun:test';

// Use a clean child environment: Bun's automatic .env loading and the developer's
// shell must not hide defaults or contaminate other tests by changing process.env.
async function configProcess(overrides: Record<string, string> = {}) {
  const child = Bun.spawn([
    process.execPath, '--no-env-file', '-e',
    `import { loadConfig } from './src/config/env.ts';
     const config = loadConfig();
     console.log(JSON.stringify({
       timeout: config.REPO_TRANSFER_TIMEOUT_MS,
       upload: config.REPO_MAX_UPLOAD_BYTES,
       entry: config.REPO_ZIP_MAX_ENTRY_BYTES,
       total: config.REPO_ZIP_MAX_TOTAL_BYTES,
     }));`,
  ], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { NODE_ENV: 'test', ...overrides },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

describe('large-transfer configuration', () => {
  it.each([undefined, '', '   '])('uses six-hour/64 GiB uploads and independent image limits for absent/blank values (%j)', async (value) => {
    const result = await configProcess(value === undefined ? {} : {
      REPO_TRANSFER_TIMEOUT_MS: value,
      REPO_MAX_UPLOAD_BYTES: value,
      REPO_ZIP_MAX_ENTRY_BYTES: value,
      REPO_ZIP_MAX_TOTAL_BYTES: value,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      timeout: 21_600_000, upload: 68_719_476_736,
      entry: 536_870_912, total: 2_147_483_648,
    });
  });

  it.each(['1000', '2147483647'])('accepts the timeout boundary %s without truncation', async (value) => {
    const result = await configProcess({ REPO_TRANSFER_TIMEOUT_MS: value });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).timeout).toBe(Number(value));
  });

  it.each(['999', '2147483648', '1000.5', 'not-a-number'])('rejects invalid timeout %s at startup', async (value) => {
    const result = await configProcess({ REPO_TRANSFER_TIMEOUT_MS: value });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('REPO_TRANSFER_TIMEOUT_MS');
  });
});
