import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('LAN push enables Cloud Discord and linked accounts can sign in and return to the LAN', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lan-cloud-discord-'));
  const cloudDir = join(import.meta.dir, '..');
  const catalogToken = 'catalog-test-token'.repeat(3);
  const processes: ReturnType<typeof Bun.spawn>[] = [];
  async function start(cwd: string, args: string[], settings: Record<string, string>, healthPath: string, origin?: string) {
    if (!origin) {
      const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
      origin = `http://127.0.0.1:${reservation.port}`;
      reservation.stop();
    }
    const port = new URL(origin).port;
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
    async function discordLanding(response: Response) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toStartWith('text/html');
      return (await response.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
    }
    const cloud = await start(cloudDir, ['-e', `
      const fetchActual = fetch;
      globalThis.fetch = Object.assign(async (input, options) => {
        const url = String(input);
        if (url === 'https://discord.com/api/oauth2/token') {
          const form = options.body;
          if (!form.get('code_verifier')) return new Response(null, { status: 400 });
          return Response.json({ access_token: form.get('code') });
        }
        if (url === 'https://discord.com/api/users/@me') {
          const token = new Headers(options.headers).get('Authorization');
          if (token === 'Bearer existing') return Response.json({
            id: '123456789012345678', username: 'player', email: 'different@example.test', verified: true,
          });
          if (token === 'Bearer email-match') return Response.json({
            id: '123456789012345680', username: 'another-player', email: 'PLAYER@example.test', verified: true,
          });
          if (token === 'Bearer no-match') return Response.json({
            id: '123456789012345681', username: 'another-player', email: 'different@example.test', verified: true,
          });
          return Response.json({
            id: '123456789012345679', username: 'player', global_name: 'Discord Player',
            email: 'player@example.test', verified: token === 'Bearer new',
          });
        }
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
    const otherToken = await identity('pair', 'Other LAN');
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
    await identity('enroll', 'Other LAN', 'player');
    async function beginDiscord(query: string, cookieHeader?: string, code = 'existing') {
      const response = await request(`${cloud}/api/identity/discord/start?${query}`, 'GET', undefined,
        cookieHeader ? { Cookie: cookieHeader } : undefined);
      const authorize = new URL(response.headers.get('location')!);
      expect(authorize.origin).toBe('https://discord.com');
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorize.searchParams.get('scope')).toBe(new URLSearchParams(query).has('link') ? 'identify' : 'identify email');
      const state = authorize.searchParams.get('state')!;
      return {
        url: `${cloud}/api/identity/discord/callback?${new URLSearchParams({ state, code })}`,
        headers: { Cookie: cookie(response, 'lan_cloud_discord_oauth') },
      };
    }
    const unverified = await beginDiscord('', undefined, 'unverified');
    expect((await request(unverified.url, 'GET', undefined, unverified.headers)).headers.get('location')).toContain('email_required');

    const emailMatch = await beginDiscord('', undefined, 'email-match');
    const emailCollision = await request(emailMatch.url, 'GET', undefined, emailMatch.headers);
    expect(emailCollision.headers.get('location')).toContain('discord_error=account_exists');
    expect(emailCollision.headers.getSetCookie().some(value => value.startsWith('lan_cloud_session='))).toBe(false);
    const noMatch = await beginDiscord('', undefined, 'no-match');
    const autoCreated = await request(noMatch.url, 'GET', undefined, noMatch.headers);
    expect(await discordLanding(autoCreated)).toBe('/account?discord=1');
    const autoCreatedSession = { Cookie: cookie(autoCreated, 'lan_cloud_session') };
    expect(await (await request(`${cloud}/api/identity/account`, 'GET', undefined, autoCreatedSession)).json())
      .toMatchObject({ user: { username: 'another-player', discordLinked: true } });
    await identity('enroll', 'Other LAN', 'another-player');
    const sync = (token: string, body: object = { edits: [] }) =>
      request(`${cloud}/api/v1/identity/sync`, 'POST', body, { Authorization: `Bearer ${token}` });
    const otherSnapshot = await (await sync(otherToken)).json();
    const otherOnlyId = otherSnapshot.accounts.find((account: { username: string }) => account.username === 'another-player').id;
    const lanSnapshot = await (await sync(pairToken)).json();
    expect((await sync(pairToken, { pair: lanSnapshot.pair, edits: [], deletions: [otherOnlyId] })).status).toBe(200);
    expect((await (await sync(otherToken)).json()).accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: otherOnlyId }),
    ]));

    const signupHandoff = await request(`${lan}/api/v1/auth/cloud/start`);
    const signupRequestId = new URL(signupHandoff.headers.get('location')!).searchParams.get('lan_sign_in')!;
    const signup = await beginDiscord(`separate=1&lan_sign_in=${signupRequestId}`, undefined, 'new');
    const created = await request(signup.url, 'GET', undefined, signup.headers);
    expect(await discordLanding(created)).toContain(`lan_sign_in=${signupRequestId}`);
    const createdSession = { Cookie: cookie(created, 'lan_cloud_session') };
    const accountUrl = `${cloud}/api/identity/account`;
    expect(await (await request(accountUrl, 'GET', undefined, createdSession)).json()).toMatchObject({
      user: { username: 'player-2', displayName: 'Discord Player', email: account.email, discordLinked: true, hasPassword: false, replicas: [] },
    });
    expect((await request(`${cloud}/api/identity/continue`, 'POST', { requestId: signupRequestId }, createdSession)).status).toBe(403);
    expect((await request(`${cloud}/api/identity/discord-unlink`, 'POST', {}, createdSession)).status).toBe(409);
    const returning = await beginDiscord('', undefined, 'new');
    const signedInAgain = await request(returning.url, 'GET', undefined, returning.headers);
    const discordSession = { Cookie: cookie(signedInAgain, 'lan_cloud_session') };
    expect(await (await request(accountUrl, 'GET', undefined, discordSession)).json())
      .toMatchObject({ user: { username: 'player-2', hasPassword: false } });
    const newPassword = 'offline-player-password';
    expect((await request(`${cloud}/api/identity/set-password`, 'POST', { newPassword }, discordSession)).status).toBe(200);
    const passwordLogin = await request(`${cloud}/api/identity/login`, 'POST', { username: 'player-2', password: newPassword });
    expect(await passwordLogin.json()).toMatchObject({ username: 'player-2', hasPassword: true });
    const passwordSession = { Cookie: cookie(passwordLogin, 'lan_cloud_session') };
    expect((await request(`${cloud}/api/identity/set-password`, 'POST', { newPassword }, passwordSession)).status).toBe(409);
    await identity('enroll', 'Discord test LAN', 'player-2');
    const approvedSignup = await request(`${cloud}/api/identity/continue`, 'POST', { requestId: signupRequestId }, passwordSession);
    const signupRedirect = (await approvedSignup.json()).redirect;
    const firstLanSession = await request(signupRedirect, 'GET', undefined, { Cookie: cookie(signupHandoff, 'lan_cloud_sign_in') });
    expect(firstLanSession.headers.get('location')).toBe(`${lan}/`);
    expect(cookie(firstLanSession, 'session')).toBeTruthy();

    const collisionHandoff = await request(`${lan}/api/v1/auth/cloud/start`);
    const collisionRequestId = new URL(collisionHandoff.headers.get('location')!).searchParams.get('lan_sign_in')!;
    const usernameMatch = await beginDiscord(`lan_sign_in=${collisionRequestId}`);
    const usernameCollision = await request(usernameMatch.url, 'GET', undefined, usernameMatch.headers);
    const collisionUrl = new URL(usernameCollision.headers.get('location')!, cloud);
    expect(collisionUrl.searchParams.get('discord_error')).toBe('account_exists');
    expect(collisionUrl.searchParams.get('lan_sign_in')).toBe(collisionRequestId);
    const collisionPage = await request(collisionUrl.href);
    expect(await collisionPage.text()).toContain('Create a separate account with Discord');

    const linking = await beginDiscord(`link=1&lan_sign_in=${collisionRequestId}`, cloudSession);
    expect((await request(linking.url)).headers.get('location')).toContain('expired');
    const linked = await request(linking.url, 'GET', undefined, linking.headers);
    expect(await discordLanding(linked)).toBe(`/account?lan_sign_in=${collisionRequestId}&discord=1`);
    expect((await request(linking.url, 'GET', undefined, linking.headers)).headers.get('location')).toContain('expired');
    const collisionContinue = await request(`${cloud}/api/identity/continue`, 'POST', { requestId: collisionRequestId }, { Cookie: cloudSession });
    const collisionRedirect = (await collisionContinue.json()).redirect;
    const resolved = await request(collisionRedirect, 'GET', undefined, { Cookie: cookie(collisionHandoff, 'lan_cloud_sign_in') });
    expect(resolved.headers.get('location')).toBe(`${lan}/`);
    expect(cookie(resolved, 'session')).toBeTruthy();

    const handoff = await request(`${lan}/api/v1/auth/cloud/start`);
    const requestId = new URL(handoff.headers.get('location')!).searchParams.get('lan_sign_in')!;
    const signIn = await beginDiscord(`lan_sign_in=${requestId}`);
    const signedIn = await request(signIn.url, 'GET', undefined, signIn.headers);
    expect(await discordLanding(signedIn)).toContain(`lan_sign_in=${requestId}`);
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

    const playerLanSession = { Cookie: cookie(completed, 'session') };
    const sharedUser = await (await request(`${lan}/api/v1/auth/me`, 'GET', undefined, playerLanSession)).json();
    const cached = await (await sync(pairToken)).json();
    const exclusiveId = cached.accounts.find((account: { username: string }) => account.username === 'player-2').id;
    const cloudProcess = processes.shift()!;
    cloudProcess.kill();
    await cloudProcess.exited;
    const offlineLogin = await request(`${lan}/api/v1/auth/cloud/login`, 'POST', { username: 'player-2', password: newPassword });
    expect(offlineLogin.status).toBe(200);
    const exclusiveLanSession = { Cookie: cookie(offlineLogin, 'session') };
    const exclusiveUser = await offlineLogin.json();
    const deleteUser = (id: number) => request(`${lan}/api/v1/admin/users/${id}`, 'DELETE', undefined, admin);
    expect((await deleteUser(exclusiveUser.id)).status).toBe(204);
    expect((await deleteUser(sharedUser.id)).status).toBe(204);
    expect((await request(`${lan}/api/v1/auth/me`, 'GET', undefined, exclusiveLanSession)).status).toBe(401);
    expect((await request(`${lan}/api/v1/auth/cloud/login`, 'POST', { username: 'player-2', password: newPassword })).status).toBe(401);

    const lanProcess = processes.pop()!;
    lanProcess.kill();
    await lanProcess.exited;
    await start(cloudDir, ['.output/server/index.mjs'], cloudSettings, '/api/identity/account', cloud);
    expect((await (await request(accountUrl, 'GET', undefined, passwordSession)).json()).user.username).toBe('player-2');
    await start(serverDir, ['src/server.ts'], {
      ...lanSettings, CLOUD_IDENTITY_URL: cloud, CLOUD_IDENTITY_TOKEN: pairToken,
    }, '/health', lan);

    let remaining;
    for (let attempt = 0; attempt < 100; attempt++) {
      remaining = (await (await sync(pairToken)).json()).accounts;
      if (!remaining.length) break;
      await Bun.sleep(50);
    }
    expect(remaining).toEqual([]);
    expect((await (await request(accountUrl, 'GET', undefined, passwordSession)).json()).user).toBeNull();
    expect((await request(`${cloud}/api/identity/login`, 'POST', { username: 'player-2', password: newPassword })).status).toBe(401);
    expect((await (await request(accountUrl, 'GET', undefined, newSession)).json()).user)
      .toMatchObject({ username: 'player', discordLinked: true, replicas: [expect.objectContaining({ name: 'Other LAN' })] });
    const replay = await sync(pairToken, { pair: lanSnapshot.pair, edits: [], deletions: [exclusiveId] });
    expect(replay.status).toBe(200);
    expect((await replay.json()).accounts).toEqual([]);
    const databaseCheck = new Database(cloudSettings.NUXT_IDENTITY_PATH, { readonly: true });
    try {
      expect(databaseCheck.query('SELECT 1 FROM accounts WHERE id = ?').get(exclusiveId)).toBeNull();
      expect(databaseCheck.query('SELECT 1 FROM discord_links WHERE accountId = ?').get(exclusiveId)).toBeNull();
    } finally {
      databaseCheck.close();
    }
  } finally {
    for (const proc of processes.reverse()) {
      proc.kill();
      await proc.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);
