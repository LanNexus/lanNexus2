import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('LAN push enables Cloud Discord and linked accounts can sign in and return to the LAN', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lan-cloud-discord-'));
  const cloudDir = join(import.meta.dir, '..');
  const catalogToken = 'catalog-test-token'.repeat(3);
  const processes: ReturnType<typeof Bun.spawn>[] = [];
  async function start(cwd: string, args: string[], settings: Record<string, string>, healthPath: string) {
    const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = String(reservation.port);
    reservation.stop();
    const origin = `http://127.0.0.1:${port}`;
    processes.push(Bun.spawn(['bun', ...args], {
      cwd, env: { ...process.env, ...settings, PORT: port, NITRO_PORT: port, APP_URL: origin, FRONTEND_URL: origin },
      stdout: 'ignore', stderr: 'inherit',
    }));
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await fetch(origin + healthPath).catch(() => null);
      if (response?.ok) return origin;
      await Bun.sleep(50);
    }
    throw new Error(`Service did not start: ${healthPath}`);
  }
  const request = (url: string, method = 'GET', body?: object, headers?: Record<string, string>) =>
    fetch(url, {
      method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  const cookie = (response: Response, name: string) =>
    response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))!.split(';')[0]!;

  try {
    const cloudSettings = {
      NUXT_IDENTITY_PATH: join(root, 'cloud.sqlite'),
      NUXT_CATALOG_PATH: join(root, 'catalog.json'),
      NUXT_CATALOG_TOKEN: catalogToken,
      NITRO_HOST: '127.0.0.1',
    };
    const cloud = await start(cloudDir, ['-e', `
      const fetchActual = fetch;
      globalThis.fetch = Object.assign(async (input, options) => {
        const url = String(input);
        if (url === 'https://discord.com/api/oauth2/token') {
          const form = options.body;
          if (form.get('code') !== 'test-code' || !form.get('code_verifier')) return new Response(null, { status: 400 });
          return Response.json({ access_token: 'test-access-token' });
        }
        if (url === 'https://discord.com/api/users/@me') return Response.json({ id: '123456789012345678' });
        return fetchActual(input, options);
      }, fetchActual);
      await import('./.output/server/index.mjs');
    `], cloudSettings, '/api/identity/account');
    async function identity(...args: string[]) {
      const proc = Bun.spawn(['bun', 'scripts/identity.ts', ...args], {
        cwd: cloudDir, env: { ...process.env, ...cloudSettings }, stdout: 'pipe', stderr: 'inherit',
      });
      const output = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      return output.trim();
    }
    const pairToken = await identity('pair', 'Discord test LAN');
    const database = join(root, 'lan.sqlite');
    const lanSettings = { NODE_ENV: 'test', DATABASE_PATH: database, MDNS_ENABLED: 'false', UDP_DISCOVERY_ENABLED: 'false' };
    const serverDir = join(cloudDir, '..', 'server');
    const setupLan = await start(serverDir, ['src/server.ts'], {
      ...lanSettings, CLOUD_IDENTITY_URL: '', CLOUD_IDENTITY_TOKEN: '',
    }, '/health');
    const adminCredentials = { email: 'admin@example.test', password: 'admin-test-password' };
    expect((await request(`${setupLan}/api/v1/auth/register`, 'POST', adminCredentials)).status).toBe(201);
    const setup = processes.pop()!;
    setup.kill();
    await setup.exited;

    const lan = await start(serverDir, ['src/server.ts'], {
      ...lanSettings, CLOUD_IDENTITY_URL: cloud, CLOUD_IDENTITY_TOKEN: pairToken,
    }, '/health');
    const adminLogin = await request(`${lan}/api/v1/auth/login`, 'POST', adminCredentials);
    const admin = { Cookie: cookie(adminLogin, 'session') };
    const discordClientSecret = 'discord-test-secret';
    expect((await request(`${lan}/api/v1/admin/cloud`, 'PUT', { url: cloud, token: catalogToken }, admin)).status).toBe(200);
    const saved = await request(`${lan}/api/v1/admin/integrations`, 'PATCH', {
      cloudDiscordClientId: '987654321098765432', cloudDiscordClientSecret: discordClientSecret,
    }, admin);
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(discordClientSecret);
    const settingsEndpoint = `${cloud}/api/v1/integrations/discord`;
    const unauthenticated = await request(settingsEndpoint, 'PUT', { discord: null }, {
      'X-Cloud-Catalog-Authorization': `Bearer ${catalogToken}`,
    });
    expect(unauthenticated.status).toBe(401);
    const missingCatalogToken = await request(settingsEndpoint, 'PUT', { discord: null }, {
      Authorization: `Bearer ${pairToken}`,
    });
    expect(missingCatalogToken.status).toBe(401);
    const push = () => request(`${lan}/api/v1/admin/cloud/push`, 'POST', {}, admin);
    expect(await (await push()).json()).toMatchObject({ cloudDiscordPublished: true });
    expect(await (await request(`${cloud}/api/identity/account`)).json()).toMatchObject({ discordEnabled: true, user: null });

    const account = { username: 'player', displayName: 'Player', email: 'player@example.test', password: 'player-test-password' };
    const registered = await request(`${cloud}/api/identity/register`, 'POST', account);
    const cloudSession = cookie(registered, 'lan_cloud_session');
    await identity('enroll', 'Discord test LAN', 'player');
    async function beginDiscord(query: string, cookieHeader?: string) {
      const response = await request(`${cloud}/api/identity/discord/start?${query}`, 'GET', undefined,
        cookieHeader ? { Cookie: cookieHeader } : undefined);
      const authorize = new URL(response.headers.get('location')!);
      expect(authorize.origin).toBe('https://discord.com');
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      const state = authorize.searchParams.get('state')!;
      return {
        url: `${cloud}/api/identity/discord/callback?${new URLSearchParams({ state, code: 'test-code' })}`,
        headers: { Cookie: cookie(response, 'lan_cloud_discord_oauth') },
      };
    }
    const unlinked = await beginDiscord('');
    expect((await request(unlinked.url, 'GET', undefined, unlinked.headers)).headers.get('location')).toContain('not_linked');

    const linking = await beginDiscord('link=1', cloudSession);
    expect((await request(linking.url)).headers.get('location')).toContain('expired');
    const linked = await request(linking.url, 'GET', undefined, linking.headers);
    expect(linked.headers.get('location')).toBe('/account?discord=1');
    expect((await request(linking.url, 'GET', undefined, linking.headers)).headers.get('location')).toContain('expired');

    const handoff = await request(`${lan}/api/v1/auth/cloud/start`);
    const requestId = new URL(handoff.headers.get('location')!).searchParams.get('lan_sign_in')!;
    const signIn = await beginDiscord(`lan_sign_in=${requestId}`);
    const signedIn = await request(signIn.url, 'GET', undefined, signIn.headers);
    expect(signedIn.headers.get('location')).toContain(`lan_sign_in=${requestId}`);
    const newSession = { Cookie: cookie(signedIn, 'lan_cloud_session') };
    expect(await (await request(`${cloud}/api/identity/account`, 'GET', undefined, newSession)).json())
      .toMatchObject({ user: { username: 'player', discordLinked: true } });
    const continuation = await request(`${cloud}/api/identity/continue`, 'POST', { requestId }, newSession);
    const { redirect } = await continuation.json();
    const completed = await request(redirect, 'GET', undefined, { Cookie: cookie(handoff, 'lan_cloud_sign_in') });
    expect(completed.headers.get('location')).toBe(`${lan}/`);
    expect(cookie(completed, 'session')).toBeTruthy();

    const stale = await beginDiscord('');
    expect((await request(`${lan}/api/v1/admin/integrations`, 'PATCH', {
      cloudDiscordClientId: null, cloudDiscordClientSecret: null,
    }, admin)).status).toBe(200);
    expect(await (await push()).json()).toMatchObject({ cloudDiscordPublished: true });
    expect((await request(stale.url, 'GET', undefined, stale.headers)).headers.get('location')).toContain('expired');
    expect(await (await request(`${cloud}/api/identity/account`, 'GET', undefined, newSession)).json())
      .toMatchObject({ discordEnabled: false, user: { discordLinked: true } });
  } finally {
    for (const proc of processes.reverse()) {
      proc.kill();
      await proc.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);
