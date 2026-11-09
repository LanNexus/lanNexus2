import assert from 'node:assert/strict';
import express from 'express';
import { and, eq } from 'drizzle-orm';
import { OAuth2Tokens } from 'arctic';
import { db } from '@/db/client';
import { basicCredentials, desktopLogins, eventMembers, events, gameKeys, games, oauthAccounts, playSessions, sessions, users } from '@/db/schema';
import { authRouter } from '@/modules/auth/auth.routes';
import { desktopAuthRouter } from '@/modules/auth/desktop.routes';
import { oauthRouter } from '@/modules/oauth/oauth.routes';
import { adminRouter } from '@/modules/admin/admin.routes';
import { errorHandler } from '@/middleware/error';
import { createSession } from '@/auth/session';
import { hashToken } from '@/auth/crypto';
import { discord } from '@/modules/oauth/discord-client';
import { parseOAuthStateCookie } from '@/auth/oauth-state';
import { basicLogin } from '@/modules/auth/desktop.service';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api/v1', authRouter, desktopAuthRouter, oauthRouter);
app.use('/api/v1/admin', adminRouter);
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
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
  assert.equal((await request('/auth/desktop/approve', { requestId: start.requestId, csrf })).status, 403);
  const approval = await realFetch(`${origin}/api/v1/auth/desktop/approve`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Cookie: verify.headers.get('set-cookie')!.split(';')[0]! },
    body: JSON.stringify({ requestId: start.requestId, csrf }),
  });
  assert.equal(approval.status, 302);
  assert(approval.headers.get('location')!.startsWith('https://discord.com/'));
  const cookie = approval.headers.getSetCookie().find((value) => value.startsWith('oauth_state='))!.split(';')[0]!;
  return { cookie, saved: parseOAuthStateCookie(cookie)! };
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

    const [admin] = await db.insert(users).values({
      email: 'admin@example.test', displayName: 'Server Admin', role: 'admin',
    }).returning();
    const adminSession = await createSession(admin!.id, 'desktop-discord');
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
    const { cookie: oauthCookie, saved } = await approve(start);
    let discordAccount = { id: 'verified-discord-id', username: 'Discord Name', email: 'admin@example.test', verified: true, global_name: null, avatar: null };
    discord.validateAuthorizationCode = async () => new OAuth2Tokens({ access_token: 'test-discord-token', expires_in: 3600, token_type: 'Bearer' });
    globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://discord.com/api/users/@me') {
        return Response.json(discordAccount);
      }
      return realFetch(input, init);
    }, { preconnect: realFetch.preconnect });
    const callback = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=${saved.state}`, {
      headers: { Cookie: oauthCookie }, redirect: 'manual',
    });
    assert.equal(callback.status, 200);
    assert((await callback.text()).includes('approved'));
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
    const denial = await realFetch(`${origin}/api/v1/auth/discord/callback?error=access_denied&state=${deniedApproval.saved.state}`, {
      headers: { Cookie: deniedApproval.cookie }, redirect: 'manual',
    });
    assert.equal(denial.status, 200);
    assert.equal((await (await request('/auth/desktop/poll', { requestId: denied.requestId, pollSecret: denied.pollSecret })).json()).status, 'denied');

    const newPlayer = await (await request('/auth/desktop/start', profile)).json();
    const newApproval = await approve(newPlayer);
    discordAccount = { ...discordAccount, id: 'another-discord-id', email: 'new-player@example.test' };
    const mismatch = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=wrong`, {
      headers: { Cookie: newApproval.cookie }, redirect: 'manual',
    });
    assert.equal(mismatch.status, 302);
    assert.equal(db.select().from(desktopLogins).where(eq(desktopLogins.id, newPlayer.requestId)).get()!.status, 'pending');
    const newCallback = await realFetch(`${origin}/api/v1/auth/discord/callback?code=test-code&state=${newApproval.saved.state}`, {
      headers: { Cookie: newApproval.cookie }, redirect: 'manual',
    });
    assert.equal(newCallback.status, 200);
    const newResult = await (await request('/auth/desktop/poll', { requestId: newPlayer.requestId, pollSecret: newPlayer.pollSecret })).json();
    assert.equal(newResult.status, 'approved');
    assert.equal(newResult.user.role, 'user');
    assert.notEqual(newResult.user.id, admin!.id);
    assert.equal(db.select().from(users).all().length, 2);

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
