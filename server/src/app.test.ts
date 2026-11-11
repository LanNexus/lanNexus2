import { expect, it } from 'bun:test';

it('allows provider images without weakening other image sources', async () => {
  const subprocess = Bun.spawn([process.execPath, '-e', `
    import { createApp } from './app';
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const { port } = server.address();
    const response = await fetch('http://127.0.0.1:' + port + '/health');
    console.log(response.headers.get('content-security-policy'));
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  `], {
    cwd: import.meta.dir,
    env: { ...process.env, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [policy, stderr, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
    subprocess.exited,
  ]);
  expect(stderr).toBe('');
  expect(exitCode).toBe(0);
  const directives = policy.trim().split(';').map((directive) => directive.trim());
  expect(directives).toContain(
    "img-src 'self' data: https://images.igdb.com https://cdn2.steamgriddb.com https://shared.akamai.steamstatic.com",
  );
  expect(directives).toContain("default-src 'self'");
  expect(directives).toContain("script-src 'self'");
});
