import { expect, test } from 'bun:test';
import path from 'node:path';

for (const mode of ['basic', 'discord']) {
  test(`WebSocket authentication and live game CRUD: ${mode}`, async () => {
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures', 'websocket.ts'), mode], {
      cwd: path.join(import.meta.dir, '..'),
      env: {
        ...process.env,
        DATABASE_PATH: ':memory:',
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DISCORD_CLIENT_ID: mode === 'discord' ? 'test-client' : '',
        DISCORD_CLIENT_SECRET: mode === 'discord' ? 'test-secret' : '',
        DISCORD_REDIRECT_URI: 'http://127.0.0.1/api/v1/auth/discord/callback',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : `${stdout}\n${stderr}` }).toEqual({ exitCode: 0, output: '' });
  }, 30_000);
}
