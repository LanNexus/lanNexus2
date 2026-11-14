import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

test('dedicated server commands never inherit game scripts and scriptless lifecycle uses agent defaults', async () => {
  const root = mkdtempSync('/tmp/opencode/server-script-isolation-');
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/server-script-isolation.ts')], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, DATABASE_PATH: path.join(root, 'controller.sqlite'),
      SCRIPT_ISOLATION_TEST_ROOT: root, NODE_ENV: 'test', LOG_LEVEL: 'error',
      UDP_DISCOVERY_ENABLED: 'false', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
      AGENT_HTTP_TIMEOUT_MS: '5000' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 40_000);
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
}, 45_000);
