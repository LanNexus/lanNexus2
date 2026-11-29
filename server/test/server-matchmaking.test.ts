import { expect, test } from 'bun:test';
import path from 'node:path';

for (const policy of ['false', 'true']) {
  test(`read-only matchmaking HTTP contract with private-address policy=${policy}`, async () => {
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/server-matchmaking.ts')], {
      cwd: path.join(import.meta.dir, '..'),
      env: { ...process.env, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error',
        UDP_DISCOVERY_ENABLED: 'false', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
        GAMEDIG_SSRF_DENY_PRIVATE: policy },
      stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    try {
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      child.kill();
    }
  }, 25_000);
}