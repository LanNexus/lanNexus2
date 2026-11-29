import assert from 'node:assert/strict';
import express from 'express';
import { and, eq } from 'drizzle-orm';
import { Discord, OAuth2RequestError, OAuth2Tokens } from 'arctic';
import { db } from '@/db/client';
import { basicCredentials, desktopLogins, eventMembers, events, gameKeys, games, oauthAccounts, playSessions, sessions, users } from '@/db/schema';
import { authRouter } from '@/modules/auth/auth.routes';
import { desktopAuthRouter } from '@/modules/auth/desktop.routes';
import { oauthRouter } from '@/modules/oauth/oauth.routes';
import { adminRouter } from '@/modules/admin/admin.routes';
import { brandingRouter } from '@/modules/admin/branding.routes';
import { errorHandler } from '@/middleware/error';
import { createSession } from '@/auth/session';
import { hashToken } from '@/auth/crypto';
import { parseOAuthStateCookie } from '@/auth/oauth-state';
import { basicLogin } from '@/modules/auth/desktop.service';

const app = express();
let onDuplicateCallback: (() => void) | undefined;
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api/v1/auth/discord/callback', (req, _res, next) => {
  if (req.headers['x-test-duplicate-callback']) onDuplicateCallback?.();
  next();
});
app.use('/api/v1', authRouter, desktopAuthRouter, oauthRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/api/v1/branding', brandingRouter);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address === 'object');
const origin = `http://127.0.0.1:${address.port}`;
const realFetch = globalThis.fetch;

async function request(path: string, body?: unknown, token?: string) {
  return realFetch(`${origin}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
}

async function approve(start: { verificationUrl: string; requestId: string }) {
  const verify = await realFetch(new URL(start.verificationUrl, origin));
  const html = await verify.text();
  assert.equal(verify.status, 200);
  assert(!html.includes('<form'));
  const href = /<a class="button" href="([^"]+)">Continue with Discord<\/a>/.exec(html)?.[1];
  assert(href);
  const authorizationUrl = new URL(href.replace(/&amp;/g, '&'));
  assert.equal(authorizationUrl.origin, 'https://discord.com');
  return { state: authorizationUrl.searchParams.get('state')! };
}

try {
  const config = await (await request('/auth/config')).json();
  assert.equal(config.mode, process.argv[2]);
  assert.equal(config.serverId, (await (await request('/auth/config')).json()).serverId);
  assert.equal(config.protocolVersion, 1);
  assert(!JSON.stringify(config).includes('secret'));

  const profile = { displayName: 'Local Player', avatarOptions: { seed: 'local-avatar' } };
  const reconnectToken = 'a'.repeat(64);
  const basic = await basicLogin({ ...profile, reconnectToken });
  const basicUser = db.select().from(users).where(eq(users.displayName, profile.displayName)).get()!;
  assert.equal(basicUser.email, null);
  assert.equal(basicUser.role, 'user');
  const again = await basicLogin({ ...profile, reconnectToken });
  assert.equal(again.user.id, basic.user.id);
  assert.notEqual(again.token, basic.token);
  assert.equal(db.select().from(basicCredentials).get()!.hash, hashToken(reconnectToken));

  if (process.argv[2] === 'basic') {
    assert.equal((await request('/auth/me', undefined, basic.token)).status, 200);
    db.update(sessions).set({ expiresAt: new Date(Date.now() + 60_000) }).where(eq(sessions.id, hashToken(again.token))).run();
    assert.equal((await request('/auth/me', undefined, again.token)).status, 200);
    assert(db.select().from(sessions).where(eq(sessions.id, hashToken(again.token))).get()!.expiresAt.getTime() > Date.now() + 20 * 86400_000);
    db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, hashToken(again.token))).run();
    assert.equal((await request('/auth/me', undefined, again.token)).status, 401);
    assert.equal((await request('/auth/me', undefined, 'invalid')).status, 401);
    assert.equal((await request('/auth/desktop/start', profile)).status, 403);
    assert.equal((await request('/auth/desktop/basic', { ...profile, reconnectToken: 'machine-id' })).status, 400);
    const login = await request('/auth/desktop/basic', { ...profile, reconnectToken });
    assert.equal(login.status, 201);
    assert.equal((await login.json()).user.id, basicUser.id);

    const update = await realFetch(`${origin}/api/v1/auth/profile`, {
      method: 'PUT', headers: { Authorization: `Bearer ${basic.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test' }),
    });
    assert.equal(update.status, 403);
    db.update(users).set({ role: 'admin' }).where(eq(users.id, basicUser.id)).run();
    assert.equal((await request('/auth/me', undefined, basic.token)).status, 401);
    assert.equal((await request('/auth/desktop/basic', { ...profile, reconnectToken })).status, 401);
    db.update(users).set({ role: 'user' }).where(eq(users.id, basicUser.id)).run();

    const forgotten = await request('/auth/desktop/forget', { reconnectToken }, basic.token);
    assert.equal(forgotten.status, 204);
    assert.equal((await request('/auth/me', undefined, basic.token)).status, 401);
    assert.equal((await request('/auth/desktop/basic', { ...profile, reconnectToken })).status, 401);
    assert.equal(db.select().from(users).all().length, 1);

    const [web] = await db.insert(users).values({ email: 'web@example.test', displayName: 'Web' }).returning();
    const session = await createSession(web!.id);
    assert.equal((await request('/auth/me', undefined, session.token)).status, 401);
    const cookieMe = await realFetch(`${origin}/api/v1/auth/me`, { headers: { Cookie: `session=${session.token}` } });
    assert.equal(cookieMe.status, 200);

    const register = await request('/auth/register', { email: 'register@example.test', password: 'testing-password' });
    assert.equal(register.status, 201);
    assert(register.headers.get('set-cookie')?.includes('session='));
    const passwordLogin = await request('/auth/login', { email: 'register@example.test', password: 'testing-password' });
    assert.equal(passwordLogin.status, 201);
    assert(passwordLogin.headers.get('set-cookie')?.includes('session='));
    let limited: Response | undefined;
    for (let attempt = 0; attempt < 65; attempt++) {
      limited = await request('/auth/desktop/basic', { ...profile, reconnectToken: 'b'.repeat(64) });
      await limited.text();
      if (limited.status === 429) break;
    }
    assert.equal(limited?.status, 429);
    assert.equal(limited?.headers.get('retry-after'), '60');
  } else {
    assert.equal((await request('/auth/me', undefined, basic.token)).status, 401);
    assert.equal((await request('/auth/desktop/basic', { ...profile, reconnectToken })).status, 403);

    const aliasStart = await realFetch(`${origin}/api/v1/auth/desktop/start`, {
      method: 'POST',
      headers: { Host: 'localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    assert.equal(aliasStart.status, 201);
    const aliasLogin = await aliasStart.json();
    assert.equal((await request('/auth/desktop/cancel', {
      requestId: aliasLogin.requestId,
      pollSecret: aliasLogin.pollSecret,
    })).status, 204);

    const [admin] = await db.insert(users).values({
      email: 'admin@example.test', displayName: 'Server Admin', role: 'admin',
    }).returning();
    const adminSession = await createSession(admin!.id, 'desktop-discord');
    const brandingUrl = `${origin}/api/v1/admin/branding`;
    assert.equal((await realFetch(brandingUrl)).status, 401);
    const player = await db.insert(users).values({ email: 'branding-player@example.test' }).returning().get();
    const playerSession = await createSession(player.id, 'desktop-discord');
    assert.equal((await realFetch(brandingUrl, {
      headers: { Authorization: `Bearer ${playerSession.token}` },
    })).status, 403);
    for (const method of ['POST', 'DELETE']) {
      assert.equal((await realFetch(`${brandingUrl}/logo`, { method })).status, 401);
      assert.equal((await realFetch(`${brandingUrl}/logo`, {
        method, headers: { Authorization: `Bearer ${playerSession.token}` },
      })).status, 403);
    }
    await db.delete(users).where(eq(users.id, player.id));
    const brandingHeaders = { Authorization: `Bearer ${adminSession.token}` };
    const emptyBranding = { logoUrl: null, signInName: null, slogan: null, description: null };
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), emptyBranding);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    async function uploadLogo(bytes: Uint8Array, name = 'logo.png') {
      const body = new FormData();
      body.append('logo', new Blob([bytes], { type: 'image/png' }), name);
      return realFetch(`${brandingUrl}/logo`, { method: 'POST', headers: brandingHeaders, body });
    }
    assert.equal((await uploadLogo(new TextEncoder().encode('<svg broken'))).status, 400);
    const svgUpload = await uploadLogo(new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" onload="alert(1)"><script>alert(1)</script><rect width="100" height="40" fill="red"/></svg>',
    ), 'logo.svg');
    assert.equal(svgUpload.status, 200);
    const svgLogo = await svgUpload.json();
    assert(svgLogo.logoUrl.startsWith('data:image/png;base64,'));
    assert(Buffer.from(svgLogo.logoUrl.split(',')[1], 'base64').subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    assert.equal((await uploadLogo(new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"><rect width="100" height="100"/></svg>',
    ), 'huge.svg')).status, 400);
    assert.equal((await uploadLogo(new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><image href="https://example.invalid/logo.png" width="100" height="40"/></svg>',
    ), 'external.svg')).status, 400);
    assert.equal((await uploadLogo(new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect></svg>',
    ), 'invalid.svg')).status, 400);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), svgLogo);
    assert.equal((await uploadLogo(new Uint8Array(2 * 1024 * 1024 + 1))).status, 400);
    const uploaded = await uploadLogo(png);
    assert.equal(uploaded.status, 200);
    const expectedLogo = `data:image/png;base64,${png.toString('base64')}`;
    assert.deepEqual(await uploaded.json(), { ...emptyBranding, logoUrl: expectedLogo });
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    assert.equal((await uploadLogo(gif, 'replacement.gif')).status, 200);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), {
      ...emptyBranding,
      logoUrl: `data:image/gif;base64,${gif.toString('base64')}`,
    });
    assert.equal((await uploadLogo(png)).status, 200);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), { ...emptyBranding, logoUrl: expectedLogo });
    const brandedLogin = await (await request('/auth/desktop/start', profile)).json();
    const brandedPage = await (await realFetch(new URL(brandedLogin.verificationUrl, origin))).text();
    assert(brandedPage.includes(`class="server-logo" src="${expectedLogo}"`));
    assert(!brandedPage.includes('<span class="server">'));
    assert.equal((await realFetch(`${brandingUrl}/logo`, { method: 'DELETE', headers: brandingHeaders })).status, 204);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), emptyBranding);
    const unbrandedPage = await (await realFetch(new URL(brandedLogin.verificationUrl, origin))).text();
    assert(unbrandedPage.includes('<span class="server">'));
    async function saveBranding(settings: object, token = adminSession.token) {
      return realFetch(brandingUrl, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
    }
    const savedName = await saveBranding({ signInName: '  My <LAN>  ' });
    assert.equal(savedName.status, 200);
    assert.deepEqual(await savedName.json(), { ...emptyBranding, signInName: 'My <LAN>' });
    assert.equal((await saveBranding({ signInName: 'Not allowed' }, basic.token)).status, 401);
    assert.equal((await saveBranding({ signInName: 'a'.repeat(256) })).status, 400);
    assert.equal((await saveBranding({ signInName: 123 })).status, 400);
    const namedPage = await (await realFetch(new URL(brandedLogin.verificationUrl, origin))).text();
    assert(namedPage.includes('sign in to <strong>My &lt;LAN&gt;</strong>'));
    assert(namedPage.includes('<span class="server">My &lt;LAN&gt;</span>'));
    assert.equal((await (await request('/auth/config')).json()).serverName, 'My <LAN>');
    assert.equal((await uploadLogo(png)).status, 200);
    const savedText = await saveBranding({ slogan: '  Play together  ', description: '  A local LAN.\nAll welcome.  ' });
    const brandingText = { slogan: 'Play together', description: 'A local LAN.\nAll welcome.' };
    assert.equal(savedText.status, 200);
    assert.deepEqual(await savedText.json(), { logoUrl: expectedLogo, signInName: 'My <LAN>', ...brandingText });
    const publicBrandingText = `${origin}/api/v1/branding/text`;
    assert.deepEqual(await (await realFetch(publicBrandingText)).json(), brandingText);
    assert.equal((await saveBranding({ slogan: 'Not allowed' }, basic.token)).status, 401);
    assert.equal((await saveBranding({ slogan: 'a'.repeat(121) })).status, 400);
    assert.equal((await saveBranding({ description: 'a'.repeat(2001) })).status, 400);
    assert.equal((await realFetch(`${brandingUrl}/logo`, { method: 'DELETE', headers: brandingHeaders })).status, 204);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), {
      logoUrl: null, signInName: 'My <LAN>', ...brandingText,
    });
    assert.equal((await saveBranding({ signInName: '   ' })).status, 200);
    assert.deepEqual(await (await realFetch(publicBrandingText)).json(), brandingText);
    assert.equal((await saveBranding({ slogan: null, description: '  ' })).status, 200);
    assert.deepEqual(await (await realFetch(brandingUrl, { headers: brandingHeaders })).json(), emptyBranding);
    assert.equal((await (await request('/auth/config')).json()).serverName, config.serverName);
    assert.equal((await request('/auth/desktop/cancel', {
      requestId: brandedLogin.requestId, pollSecret: brandedLogin.pollSecret,
    })).status, 204);
    const promotion = await realFetch(`${origin}/api/v1/admin/users/${basicUser.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminSession.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(promotion.status, 403);
    assert.equal(db.select().from(users).where(eq(users.id, basicUser.id)).get()!.role, 'user');
    await db.insert(games).values({ id: 'test-game', name: 'Test Game', type: 'fps' });
    await db.insert(events).values({ id: 'event', name: 'LAN', startDate: new Date(), endDate: new Date() });
    await db.insert(eventMembers).values([{ eventId: 'event', userId: basicUser.id }, { eventId: 'event', userId: admin!.id }]);
    await db.insert(playSessions).values({ gameId: 'test-game', userId: basicUser.id });
    await db.insert(playSessions).values({ gameId: 'test-game', userId: admin!.id });
    await db.insert(gameKeys).values({ gameId: 'test-game', key: 'test-key', claimedBy: basicUser.id });

    const start = await (await request('/auth/desktop/start', { ...profile, reconnectToken })).json();
    assert.equal(new URL(start.verificationUrl, origin).origin, origin);
    const pending = await request('/auth/desktop/poll', { requestId: start.requestId, pollSecret: start.pollSecret });
    assert.equal((await pending.json()).status, 'pending');
    assert.equal((await request('/auth/desktop/poll', { requestId: start.requestId, pollSecret: 'wrong'.repeat(8) })).status, 401);
    const { state } = await approve(start);
    const oauthState = db.select().from(desktopLogins).where(eq(desktopLogins.id, start.requestId)).get()!;
    assert.equal(oauthState.oauthState, state);
    assert(oauthState.oauthCodeVerifier);
    let discordAccount = { id: 'verified-discord-id', username: 'Discord Name', email: 'admin@example.test', verified: true, global_name: null, avatar: null };
    const testTokens = new OAuth2Tokens({ access_token: 'test-discord-token', expires_in: 3600, token_type: 'Bearer' });
    const exchangeStarted = Promise.withResolvers<void>();
    const releaseExchange = Promise.withResolvers<void>();
    const duplicateArrived = Promise.withResolvers<void>();
    onDuplicateCallback = duplicateArrived.resolve;
    let exchangeCount = 0;
    Discord.prototype.validateAuthorizationCode = async (_code, verifier) => {
      assert.equal(verifier, oauthState.oauthCodeVerifier);
      if (++exchangeCount > 1) throw new OAuth2RequestError('invalid_grant', null, null, null);
      exchangeStarted.resolve();
      await releaseExchange.promise;
      return testTokens;
    };
    globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://discord.com/api/users/@me') {
        return Response.json(discordAccount);
      }
      return realFetch(input, init);
    }, { preconnect: realFetch.preconnect });
    const callbackUrl = `${origin}/api/v1/auth/discord/callback?code=test-code&state=${state}`;
    const firstCallback = realFetch(callbackUrl, {
      headers: { Host: 'localhost' }, redirect: 'manual',
    });
    await exchangeStarted.promise;
    const duplicateCallback = realFetch(callbackUrl, {
      headers: { 'X-Test-Duplicate-Callback': '1' }, redirect: 'manual',
    });
    await duplicateArrived.promise;
    releaseExchange.resolve();
    for (const callback of await Promise.all([firstCallback, duplicateCallback])) {
      assert.equal(callback.status, 200);
      assert.match(await callback.text(), /Desktop sign-in approved/);
    }
    assert.equal(exchangeCount, 1);
    Discord.prototype.validateAuthorizationCode = async () => testTokens;
    const completedLogin = db.select().from(desktopLogins).where(eq(desktopLogins.id, start.requestId)).get()!;
    assert.equal(completedLogin.oauthState, null);
    assert.equal(completedLogin.oauthCodeVerifier, null);
    assert.equal(db.select().from(users).all().length, 1);
    assert.equal(db.select().from(oauthAccounts).get()!.userId, admin!.id);
    assert.equal(db.select().from(playSessions).get()!.userId, admin!.id);
    const mergedSessions = db.select().from(playSessions).all();
    assert.equal(mergedSessions.length, 2);
    assert.equal(mergedSessions.filter((session) => session.endedAt === null).length, 1);
    assert.equal(db.select().from(gameKeys).get()!.claimedBy, admin!.id);
    assert.equal(db.select().from(eventMembers).all().length, 1);
    assert.equal(db.select().from(basicCredentials).get()!.revoked, true);

    db.update(desktopLogins).set({ lastPollAt: null }).where(eq(desktopLogins.id, start.requestId)).run();
    const result = await (await request('/auth/desktop/poll', { requestId: start.requestId, pollSecret: start.pollSecret })).json();
    assert.equal(result.status, 'approved');
    assert.equal(result.user.id, admin!.id);
    assert.equal(result.user.role, 'admin');
    assert.equal(result.user.displayName, 'Server Admin');
    assert.equal((await request('/auth/me', undefined, result.token)).status, 200);
    assert.equal((await request('/auth/desktop/poll', { requestId: start.requestId, pollSecret: start.pollSecret })).status, 409);

    const denied = await (await request('/auth/desktop/start', profile)).json();
    const deniedApproval = await approve(denied);
    const denial = await realFetch(`${origin}/api/v1/auth/discord/callback?error=access_denied&state=${deniedApproval.state}`, {
      redirect: 'manual',
    });
    assert.equal(denial.status, 200);
    assert.match(await denial.text(), /Discord authorization was not granted/);
    assert.equal((await (await request('/auth/desktop/poll', { requestId: denied.requestId, pollSecret: denied.pollSecret })).json()).status, 'denied');

    const unverified = await (await request('/auth/desktop/start', profile)).json();
    const unverifiedApproval = await approve(unverified);
    discordAccount = { ...discordAccount, verified: false };
    const unverifiedCallback = await request(`/auth/discord/callback?code=test-code&state=${unverifiedApproval.state}`);
    assert.equal(unverifiedCallback.status, 200);
    assert.match(await unverifiedCallback.text(), /Your Discord email address is not verified/);
    assert.equal((await (await request('/auth/desktop/poll', { requestId: unverified.requestId, pollSecret: unverified.pollSecret })).json()).status, 'denied');
    discordAccount = { ...discordAccount, verified: true };

    const rejected = await (await request('/auth/desktop/start', profile)).json();
    const rejectedApproval = await approve(rejected);
    const validateAuthorizationCode = Discord.prototype.validateAuthorizationCode;
    Discord.prototype.validateAuthorizationCode = async () => {
      throw new OAuth2RequestError('invalid_grant', 'private-provider-details', null, null);
    };
    const rejectedCallback = await request(`/auth/discord/callback?code=test-code&state=${rejectedApproval.state}`);
    Discord.prototype.validateAuthorizationCode = validateAuthorizationCode;
    assert.equal(rejectedCallback.status, 200);
    const rejectionPage = await rejectedCallback.text();
    assert.match(rejectionPage, /Discord rejected the one-time sign-in code \(invalid_grant\)/);
    assert(!rejectionPage.includes('private-provider-details'));

    const newPlayer = await (await request('/auth/desktop/start', profile)).json();
    const newApproval = await approve(newPlayer);
    discordAccount = { ...discordAccount, id: 'another-discord-id', email: 'new-player@example.test' };
    const mismatch = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=wrong`, { redirect: 'manual' });
    assert.equal(mismatch.status, 302);
    assert.equal(db.select().from(desktopLogins).where(eq(desktopLogins.id, newPlayer.requestId)).get()!.status, 'pending');
    const newCallback = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=${newApproval.state}`, { redirect: 'manual' });
    assert.equal(newCallback.status, 200);
    const newResult = await (await request('/auth/desktop/poll', { requestId: newPlayer.requestId, pollSecret: newPlayer.pollSecret })).json();
    assert.equal(newResult.status, 'approved');
    assert.equal(newResult.user.role, 'user');
    assert.notEqual(newResult.user.id, admin!.id);
    assert.equal(db.select().from(users).all().length, 2);
    async function listedUsers(query = '') {
      const response = await realFetch(`${origin}/api/v1/admin/users${query}`, {
        headers: { Authorization: `Bearer ${result.token}` },
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const userList = await listedUsers();
    assert(userList.items.some((user: { id: number }) => user.id === newResult.user.id));
    const filteredUsers = await listedUsers('?search=new-player%40example.test');
    assert.equal(filteredUsers.items.length, 1);
    assert.equal(filteredUsers.items[0].id, newResult.user.id);
    const secondPage = await listedUsers('?page=2&perPage=1');
    assert.equal(secondPage.meta.page, 2);
    assert.equal(secondPage.meta.perPage, 1);
    assert.equal(secondPage.items.length, 1);
    assert.equal(secondPage.items[0].id, newResult.user.id);

    const browserStart = await request('/auth/discord');
    const browserCookie = browserStart.headers.get('set-cookie')!.split(';')[0]!;
    const browserState = parseOAuthStateCookie(browserCookie)!;
    const browserSession = await createSession(admin!.id);
    discordAccount = { ...discordAccount, id: 'web-linked-discord', email: 'another-verified-email@example.test' };
    const linked = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=${browserState.state}`, {
      headers: { Cookie: `${browserCookie}; session=${browserSession.token}` }, redirect: 'manual',
    });
    assert.equal(linked.status, 302);
    assert(linked.headers.get('location')!.includes('linked=discord'));
    assert.equal(db.select().from(users).all().length, 2);
    assert.equal(db.select().from(oauthAccounts).where(eq(oauthAccounts.providerAccountId, discordAccount.id)).get()!.userId, admin!.id);

    const webLogin = await request('/auth/discord');
    const webCookie = webLogin.headers.get('set-cookie')!.split(';')[0]!;
    const webState = parseOAuthStateCookie(webCookie)!;
    const loggedIn = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=${webState.state}`, {
      headers: { Cookie: webCookie }, redirect: 'manual',
    });
    assert.equal(loggedIn.status, 302);
    assert(loggedIn.headers.getSetCookie().some((cookie) => cookie.startsWith('session=')));
    assert(loggedIn.headers.getSetCookie().some((cookie) => cookie.startsWith('oauth_state=;')));

    const cancel = await (await request('/auth/desktop/start', profile)).json();
    assert.equal((await request('/auth/desktop/cancel', { requestId: cancel.requestId, pollSecret: cancel.pollSecret })).status, 204);
    assert.equal((await (await request('/auth/desktop/poll', { requestId: cancel.requestId, pollSecret: cancel.pollSecret })).json()).status, 'denied');
    const expired = await (await request('/auth/desktop/start', profile)).json();
    db.update(desktopLogins).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(desktopLogins.id, expired.requestId)).run();
    assert.equal((await (await request('/auth/desktop/poll', { requestId: expired.requestId, pollSecret: expired.pollSecret })).json()).status, 'expired');
    assert.equal(db.select().from(basicCredentials).where(and(eq(basicCredentials.hash, hashToken(reconnectToken)), eq(basicCredentials.revoked, false))).all().length, 0);
  }
  console.log(`Desktop auth ${process.argv[2]} integration passed`);
} finally {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
