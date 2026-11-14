import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

for (const policy of ['false', 'true']) {
  test(`server readiness gates process reports and respects private-address policy=${policy}`, async () => {
    const root = mkdtempSync('/tmp/opencode/server-readiness-');
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/server-readiness.ts')], {
      cwd: path.join(import.meta.dir, '..'),
      env: { ...process.env, DATABASE_PATH: path.join(root, 'controller.sqlite'),
        NODE_ENV: 'test', LOG_LEVEL: 'error', UDP_DISCOVERY_ENABLED: 'false',
        DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
        GAMEDIG_SSRF_DENY_PRIVATE: policy, SERVER_STARTING_TIMEOUT_MS: '400' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    try {
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      child.kill();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
}
