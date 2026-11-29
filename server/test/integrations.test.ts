import { expect, it } from 'bun:test';

if (process.env.INTEGRATIONS_TEST_CHILD !== '1') {
  it('persists optional integration setup and applies settings through the real API', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: {
        ...process.env, INTEGRATIONS_TEST_CHILD: '1', DATABASE_PATH: ':memory:', NODE_ENV: 'test',
        APP_URL: 'http://localhost:5173', PORT: '3099',
        DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '', DISCORD_REDIRECT_URI: '',
        RAWG_API_KEY: 'legacy-rawg-secret', STEAMGRIDDB_API_KEY: '', IGDB_CLIENT_ID: '', IGDB_CLIENT_SECRET: '',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill(), 10_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
    }
  }, 12_000);
} else {
  it('onboards only admins, preserves and clears secrets, and changes live provider configuration', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { users } = await import('../src/db/schema');
    const { eq } = await import('drizzle-orm');
    const server = createApp().listen(0, '127.0.0.1');
    try {
      if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP listener');
      const origin = `http://127.0.0.1:${address.port}/api/v1`;
      const request = (path: string, cookie?: string, body?: object, method = body ? 'POST' : 'GET') =>
        fetch(origin + path, {
          method, redirect: 'manual',
          headers: { ...(body && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
          body: body && JSON.stringify(body),
        });
      const password = 'test-password-123';
      const register = (email: string) => request('/auth/register', undefined, { email, password });
      const cookie = (response: Response) => response.headers.get('set-cookie')!.split(';')[0]!;
      const settingsPath = '/admin/integrations';

      expect((await request(settingsPath)).status).toBe(401);
      expect((await request('/auth/config').then(res => res.json())).mode).toBe('basic');
      expect(await request('/games/finder/status').then(res => res.json())).toMatchObject({ rawg: true, igdb: false, steamgriddb: false });
      const first = await register('admin@example.test');
      expect(first.status).toBe(201);
      const adminCookie = cookie(first);
      const admin = await first.json();
      expect(admin).toMatchObject({ role: 'admin', integrationSetupRequired: true });
      const regular = await register('player@example.test');
      const regularCookie = cookie(regular);
      expect(await regular.json()).not.toHaveProperty('integrationSetupRequired');
      expect((await request(settingsPath, regularCookie)).status).toBe(403);
      expect((await request(settingsPath, regularCookie, {}, 'PATCH')).status).toBe(403);

      const initial = await request(settingsPath, adminCookie);
      expect(initial.headers.get('cache-control')).toBe('no-store');
      const initialText = await initial.text();
      expect(initialText).not.toContain('legacy-rawg-secret');
      expect(JSON.parse(initialText)).toMatchObject({
        setupCompleted: false,
        hasRawgApiKey: true,
        defaultDiscordRedirectUri: 'http://localhost:3099/api/v1/auth/discord/callback',
      });
      const settingsPatch = (body: object) => request(settingsPath, adminCookie, body, 'PATCH');
      expect(await settingsPatch({}).then(res => res.json())).toMatchObject({ setupCompleted: true, hasRawgApiKey: true });
      expect(await request('/auth/login', undefined, { email: admin.email, password }).then(res => res.json()))
        .toMatchObject({ role: 'admin', integrationSetupRequired: false });

      expect((await settingsPatch({ discordRedirectUri: 'https://test:pass@example.test/callback' })).status).toBe(400);
      const saved = await settingsPatch({
        discordClientId: 'discord-id', discordClientSecret: 'discord-secret',
        igdbClientId: 'twitch-id', igdbClientSecret: 'twitch-secret',
        steamGridDbApiKey: 'artwork-secret', rawgApiKey: null,
      });
      expect(saved.status).toBe(200);
      const redacted = await saved.text();
      for (const secret of ['discord-secret', 'twitch-secret', 'artwork-secret', 'legacy-rawg-secret']) {
        expect(redacted).not.toContain(secret);
      }
      expect(JSON.parse(redacted)).toMatchObject({
        setupCompleted: true, discordConfigured: true, hasDiscordClientSecret: true,
        hasIgdbClientSecret: true, hasSteamGridDbApiKey: true, hasRawgApiKey: false,
      });
      expect(await request('/games/finder/status').then(res => res.json())).toMatchObject({ rawg: false, igdb: true, steamgriddb: true });
      expect((await request('/auth/config').then(res => res.json())).mode).toBe('discord');
      const redirectResponse = await request('/auth/discord');
      const redirect = new URL(redirectResponse.headers.get('location')!);
      expect(redirect.searchParams.get('client_id')).toBe('discord-id');
      expect(redirect.searchParams.get('redirect_uri')).toBe('http://localhost:3099/api/v1/auth/discord/callback');

      db.update(users).set({ passwordHash: null }).where(eq(users.id, admin.id)).run();
      expect((await settingsPatch({ discordClientSecret: null })).status).toBe(400);
      const updatePassword = await request('/auth/password', adminCookie, {
        currentPassword: '', newPassword: 'new-password-456',
      }, 'PUT');
      expect(updatePassword.status).toBe(204);
      expect(await settingsPatch({ discordClientSecret: null }).then(res => res.json()))
        .toMatchObject({ discordConfigured: false, hasDiscordClientSecret: false, hasIgdbClientSecret: true });
      expect((await request('/auth/config').then(res => res.json())).mode).toBe('basic');
      expect(await request('/auth/me', adminCookie).then(res => res.json())).toMatchObject({ integrationSetupRequired: false });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 8000);
}
