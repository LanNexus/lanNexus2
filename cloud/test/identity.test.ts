import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cloudDir = join(import.meta.dir, '..');
const serverDir = join(cloudDir, '..', 'server');
const fixturePassword = 'initial-test-password';
const offlinePassword = 'changed-offline-password';
const cloudPassword = 'changed-in-cloud-password';
const localPassword = 'old-local-test-password';

function port() {
  const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const result = listener.port!;
  listener.stop();
  return result;
}

async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 14_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(200);
  }
  throw new Error('Cloud identity did not converge before the next polling deadline');
}

function session(origin: string) {
  let cookie: string | undefined;
  return async (path: string, method = 'GET', body?: object, status = 200) => {
    const headers = new Headers(cookie ? { Cookie: cookie } : {});
    if (body) headers.set('Content-Type', 'application/json');
    const response = await fetch(origin + path, { method, headers, body: body && JSON.stringify(body) });
    const value = response.headers.get('set-cookie')?.split(';')[0];
    if (value) cookie = value;
    expect(response.status).toBe(status);
    return status === 204 ? null : response.json();
  };
}

test('Cloud enrollment, account linking, offline edits and conflicting changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lan-cloud-test-'));
  const cloudPort = port();
  const lanPort = port();
    const cloudOrigin = `http://127.0.0.1:${cloudPort}`;
  const lanOrigin = `http://127.0.0.1:${lanPort}`;
  const cloudEnv = { ...process.env, NUXT_IDENTITY_PATH: join(root, 'cloud.sqlite'), NITRO_HOST: '127.0.0.1', NITRO_PORT: `${cloudPort}` };
  let cloudProcess: ReturnType<typeof Bun.spawn> | undefined;
  let lanProcess: ReturnType<typeof Bun.spawn> | undefined;
  async function checkHealth(origin: string) {
    await until(async () => (await fetch(origin).catch(() => null))?.ok === true);
  }
  async function startCloud() {
    cloudProcess = Bun.spawn(['bun', '.output/server/index.mjs'], { cwd: cloudDir, env: cloudEnv, stdout: 'ignore', stderr: 'inherit' });
    await checkHealth(`${cloudOrigin}/api/identity/account`);
  }
  async function stop(process: ReturnType<typeof Bun.spawn> | undefined) {
    if (process) {
      process.kill();
      await process.exited;
    }
  }
  async function identity(...args: string[]) {
    const process = Bun.spawn(['bun', 'scripts/identity.ts', ...args], { cwd: cloudDir, env: cloudEnv, stdout: 'pipe', stderr: 'inherit' });
    const result = await new Response(process.stdout).text();
    expect(await process.exited).toBe(0);
    return result.trim();
  }
  const cloud = session(cloudOrigin);
  const lan = session(lanOrigin);
  const newcomer = session(lanOrigin);
  const authConfig = () => session(lanOrigin)('/api/v1/auth/config');
  const localLogin = (username: string, password: string, status = 200) =>
    lan('/api/v1/auth/cloud/login', 'POST', { username, password }, status);
  const startDesktop = () =>
    session(lanOrigin)('/api/v1/auth/desktop/browser', 'POST', { displayName: 'Test desktop' }, 201);
  const pollDesktop = ({ requestId, pollSecret }: { requestId: string; pollSecret: string }, status = 200) =>
    session(lanOrigin)('/api/v1/auth/desktop/poll', 'POST', { requestId, pollSecret }, status);
  async function approveDesktop(url: string, cookie: string) {
    const page = await fetch(url, { headers: { Cookie: cookie }, redirect: 'manual' });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Approve desktop sign-in');
    const proof = html.match(/name="proof" value="([a-f0-9]{64})"/)?.[1];
    expect(proof).toBeDefined();
    const post = (value: string, browserCookie?: string) => fetch(url, {
      method: 'POST', headers: browserCookie ? { Cookie: browserCookie } : {},
      body: new URLSearchParams({ proof: value }),
    });
    expect((await post(proof!)).status).toBe(401);
    expect((await post('0'.repeat(64), cookie)).status).toBe(403);
    expect(await (await post(proof!, cookie)).text()).toContain('Desktop sign-in approved');
  }

  try {
    await startCloud();
    const token = await identity('pair', 'Test LAN');
    const otherToken = await identity('pair', 'Other LAN');
    const lanEnv = {
      ...process.env, PORT: `${lanPort}`, NODE_ENV: 'test', DATABASE_PATH: join(root, 'lan.sqlite'),
      APP_URL: lanOrigin, FRONTEND_URL: lanOrigin,
      CLOUD_IDENTITY_URL: cloudOrigin, CLOUD_IDENTITY_TOKEN: token, MDNS_ENABLED: 'false', UDP_DISCOVERY_ENABLED: 'false',
    };
    async function startLan(paired = true) {
      const env = paired ? lanEnv : { ...lanEnv, CLOUD_IDENTITY_URL: '', CLOUD_IDENTITY_TOKEN: '' };
      lanProcess = Bun.spawn(['bun', 'src/server.ts'], { cwd: serverDir, env, stdout: 'ignore', stderr: 'inherit' });
      await checkHealth(`${lanOrigin}/health`);
    }
    const volunteer = session(cloudOrigin);
    const newcomerDetails = { username: 'newcomer', displayName: 'Newcomer', password: fixturePassword };
    await volunteer('/api/identity/register', 'POST', newcomerDetails, 400);
    await volunteer('/api/identity/register', 'POST', { ...newcomerDetails, email: 'not-an-email' }, 400);
    const registered = await volunteer('/api/identity/register', 'POST', { ...newcomerDetails, email: 'newcomer@example.test' });
    expect(registered.email).toBe('newcomer@example.test');
    const outsider = session(cloudOrigin);
    await outsider('/api/identity/register', 'POST', {
      username: 'outsider', displayName: 'Outsider', email: 'outsider@example.test', password: fixturePassword,
    });
    await cloud('/api/identity/register', 'POST', {
      username: 'player', displayName: 'Cloud name', email: 'cloud-player@example.test', password: fixturePassword,
    });
    await identity('enroll', 'Test LAN', 'player');
    await identity('enroll', 'Test LAN', 'newcomer');
    const syncOtherLan = await fetch(`${cloudOrigin}/api/v1/identity/sync`, {
      method: 'POST', headers: { Authorization: `Bearer ${otherToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ edits: [] }),
    });
    expect(await syncOtherLan.json()).toMatchObject({ accounts: [], accepted: [] });
    await startLan(false);
    const admin = session(lanOrigin);
    await admin('/api/v1/auth/register', 'POST', { email: 'admin@example.test', password: localPassword }, 201);
    const existing = await lan('/api/v1/auth/register', 'POST', { email: 'player@example.test', password: localPassword }, 201);
    await stop(lanProcess);
    await startLan();
    await session(lanOrigin)('/api/v1/auth/register', 'POST', { email: 'blocked@example.test', password: localPassword }, 403);
    await admin('/api/v1/admin/users', 'POST', { email: 'blocked@example.test', password: localPassword }, 403);
    const recovered = await session(lanOrigin)('/api/v1/auth/login', 'POST', {
      email: 'admin@example.test', password: localPassword,
    }, 201);
    expect(recovered.role).toBe('admin');
    const { user } = await cloud('/api/identity/account');
    const { code } = await cloud('/api/identity/link-code', 'POST', { currentPassword: fixturePassword, replicaId: user.replicas[0].id });
    const linked = await lan('/api/v1/auth/cloud/link', 'POST', { code });
    expect(linked.user.id).toBe(existing.id);
    expect(linked.profile).not.toHaveProperty('verifier');
    await admin('/api/v1/auth/cloud/link', 'POST', { code }, 403);
    expect((await admin('/api/v1/admin/cloud')).signIn).toMatchObject({ enabled: true, cachedAccounts: 2 });
    await session(lanOrigin)('/api/v1/auth/login', 'POST', { email: 'player@example.test', password: localPassword }, 401);
    await localLogin('player', fixturePassword);

    const { cloudSignInUrl, desktopBrowserSignIn } = await authConfig();
    expect(cloudSignInUrl).toBe(`${lanOrigin}/api/v1/auth/cloud/start`);
    expect(desktopBrowserSignIn).toBe(true);
    const start = await fetch(cloudSignInUrl, { redirect: 'manual' });
    expect(start.status).toBe(303);
    const location = new URL(start.headers.get('location')!);
    expect(location.origin).toBe(cloudOrigin);
    const signInCookie = start.headers.getSetCookie()[0]!.split(';')[0]!;
    const requestId = location.searchParams.get('lan_sign_in');
    await session(cloudOrigin)('/api/identity/continue', 'POST', { requestId }, 401);
    const deniedAccess = await outsider('/api/identity/continue', 'POST', { requestId }, 403);
    expect(deniedAccess.statusMessage).toContain('cannot access this LAN');
    const { redirect } = await cloud('/api/identity/continue', 'POST', { requestId });
    const wrongState = new URL(redirect);
    wrongState.searchParams.set('state', 'stale-state');
    const denied = await fetch(wrongState, { redirect: 'manual', headers: { Cookie: signInCookie } });
    expect(denied.headers.get('location')).toContain('/login?cloud_error=1');
    const completed = await fetch(redirect, { redirect: 'manual', headers: { Cookie: signInCookie } });
    expect(completed.headers.get('location')).toBe(`${lanOrigin}/`);
    const handedOff = completed.headers.getSetCookie().find(value => value.startsWith('session='))!.split(';')[0]!;
    const me = await fetch(`${lanOrigin}/api/v1/auth/me`, {
      headers: { Cookie: `lan_cloud_session=cloud-session; ${handedOff}` },
    });
    expect(me.status).toBe(200);
    expect((await me.json()).id).toBe(existing.id);
    const replay = await fetch(redirect, { redirect: 'manual', headers: { Cookie: signInCookie } });
    expect(replay.headers.get('location')).toContain('/login?cloud_error=1');
    await cloud('/api/identity/continue', 'POST', { requestId }, 410);

    const desktop = await startDesktop();
    const desktopUrl = lanOrigin + desktop.verificationUrl;
    const desktopStart = await fetch(desktopUrl, { redirect: 'manual' });
    const desktopCloudStart = desktopStart.headers.get('location')!;
    expect(desktopCloudStart).toBe(`${cloudSignInUrl}?desktop=${desktop.requestId}`);
    const desktopHandoff = await fetch(desktopCloudStart, { redirect: 'manual' });
    const cloudTarget = new URL(desktopHandoff.headers.get('location')!);
    const desktopCallback = await cloud('/api/identity/continue', 'POST', {
      requestId: cloudTarget.searchParams.get('lan_sign_in'),
    });
    const handoff = await fetch(desktopCallback.redirect, {
      redirect: 'manual', headers: { Cookie: desktopHandoff.headers.getSetCookie()[0]!.split(';')[0]! },
    });
    expect(handoff.headers.get('location')).toBe(desktopUrl);
    expect(await pollDesktop(desktop)).toEqual({ status: 'pending' });
    await approveDesktop(desktopUrl, handoff.headers.getSetCookie().find(value => value.startsWith('session='))!.split(';')[0]!);
    expect(await pollDesktop({ ...desktop, pollSecret: '0'.repeat(40) }, 401)).toHaveProperty('code', 'UNAUTHORIZED');
    await Bun.sleep(desktop.pollIntervalMs);
    const approvedDesktop = await pollDesktop(desktop);
    expect(approvedDesktop).toMatchObject({ status: 'approved', user: { id: existing.id } });
    const desktopMe = await fetch(`${lanOrigin}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${approvedDesktop.token}` },
    });
    expect(desktopMe.status).toBe(200);
    expect((await desktopMe.json()).id).toBe(existing.id);
    await pollDesktop(desktop, 409);

    const silentStart = await fetch(`${cloudSignInUrl}?silent=1&landing=home`, { redirect: 'manual' });
    const silentLocation = new URL(silentStart.headers.get('location')!);
    expect(silentLocation.searchParams.get('lan_prompt')).toBe('none');
    const { redirect: skipped } = await session(cloudOrigin)('/api/identity/continue', 'POST', {
      requestId: silentLocation.searchParams.get('lan_sign_in'), silent: true,
    });
    const skippedCallback = await fetch(skipped, {
      redirect: 'manual', headers: { Cookie: silentStart.headers.getSetCookie()[0]!.split(';')[0]! },
    });
    expect(skippedCallback.headers.get('location')).toBe(`${lanOrigin}/?cloud_checked=1`);

    const { cloudShareUrl } = await authConfig();
    const sharing = await fetch(cloudShareUrl, { redirect: 'manual', headers: { Cookie: handedOff } });
    const shareTarget = new URL(sharing.headers.get('location')!);
    const shareRequestId = shareTarget.searchParams.get('lan_share');
    expect(shareTarget.origin).toBe(cloudOrigin);
    const beginShare = await fetch(`${cloudOrigin}/api/identity/share`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'begin', requestId: shareRequestId }),
    });
    expect(beginShare.status).toBe(200);
    const browserCookie = beginShare.headers.getSetCookie()[0]!.split(';')[0]!;
    const approvalUrl: string = (await beginShare.json()).redirect;
    const forgedRelay = new URL(approvalUrl);
    forgedRelay.searchParams.set('relay', 'a'.repeat(43));
    for (const [url, headers] of [[approvalUrl, {}], [forgedRelay, { Cookie: handedOff }]] as const) {
      const rejected = await fetch(url, { redirect: 'manual', headers });
      expect(rejected.headers.get('location')).toBe(`${lanOrigin}/`);
    }
    const approval = await fetch(approvalUrl, { redirect: 'manual', headers: { Cookie: handedOff } });
    const proof = new URL(approval.headers.get('location')!);
    expect(proof.origin).toBe(cloudOrigin);
    const shareBody = { action: 'finish', requestId: shareRequestId, code: proof.searchParams.get('lan_proof') };
    await session(cloudOrigin)('/api/identity/share', 'POST', shareBody, 410);
    const finishShare = () => fetch(`${cloudOrigin}/api/identity/share`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: browserCookie },
      body: JSON.stringify(shareBody),
    });
    const shared = await finishShare();
    expect(shared.status).toBe(200);
    const sharedCookie = shared.headers.getSetCookie().find(value => value.startsWith('lan_cloud_session='))!.split(';')[0]!;
    const sharedAccount = await fetch(`${cloudOrigin}/api/identity/account`, { headers: { Cookie: sharedCookie } });
    expect((await sharedAccount.json()).user.username).toBe('player');
    expect((await finishShare()).status).toBe(410);

    await stop(cloudProcess);
    cloudProcess = undefined;
    await until(async () => {
      const config = await authConfig();
      return config.cloudEnabled && !config.cloudSignInUrl;
    });
    const offlineDesktop = await startDesktop();
    const offlineDesktopUrl = lanOrigin + offlineDesktop.verificationUrl;
    expect((await fetch(offlineDesktopUrl, { redirect: 'manual' })).headers.get('location'))
      .toBe(`${lanOrigin}/login?desktop=${offlineDesktop.requestId}`);
    const offlineBrowserLogin = await fetch(`${lanOrigin}/api/v1/auth/cloud/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'newcomer', password: fixturePassword }),
    });
    expect(offlineBrowserLogin.status).toBe(200);
    await approveDesktop(offlineDesktopUrl, offlineBrowserLogin.headers.getSetCookie()[0]!.split(';')[0]!);
    expect(await pollDesktop(offlineDesktop)).toMatchObject({ status: 'approved', user: { email: 'newcomer@example.test' } });
    expect(await newcomer('/api/v1/auth/cloud/login', 'POST', { username: 'newcomer', password: fixturePassword }))
      .toMatchObject({ role: 'user', email: 'newcomer@example.test' });
    await lan('/api/v1/auth/cloud/profile', 'PUT', { username: 'new-player', displayName: 'Edited on LAN', email: 'shared@example.test' });
    await lan('/api/v1/auth/profile', 'PUT', { themeMode: 'dark', avatarOptions: { seed: 'offline-avatar' } });
    await lan('/api/v1/auth/password', 'PUT', { currentPassword: fixturePassword, newPassword: offlinePassword }, 204);
    await stop(lanProcess);
    await startLan();
    await session(lanOrigin)('/api/v1/auth/cloud/login', 'POST', { username: 'player', password: fixturePassword }, 401);
    await localLogin('player', offlinePassword);
    await session(lanOrigin)('/api/v1/auth/cloud/login', 'POST', { username: 'new-player', password: offlinePassword }, 401);
    expect((await lan('/api/v1/auth/cloud/profile')).profile).toMatchObject({
      displayName: 'Edited on LAN', email: 'shared@example.test', themeMode: 'dark', avatarOptions: { seed: 'offline-avatar' },
    });

    await startCloud();
    await until(async () => {
      const { profile } = await lan('/api/v1/auth/cloud/profile');
      return !profile.pending && profile.username === 'new-player';
    });
    expect((await authConfig()).cloudSignInUrl).toBe(`${lanOrigin}/api/v1/auth/cloud/start`);
    await cloud('/api/identity/login', 'POST', { username: 'new-player', password: offlinePassword });
    expect((await cloud('/api/identity/account')).user).toMatchObject({
      displayName: 'Edited on LAN', email: 'shared@example.test', themeMode: 'dark', avatarOptions: { seed: 'offline-avatar' },
    });

    await stop(cloudProcess);
    cloudProcess = undefined;
    await lan('/api/v1/auth/cloud/profile', 'PUT', { username: 'final-player', displayName: 'Offline conflict' });
    await lan('/api/v1/auth/password', 'PUT', { currentPassword: offlinePassword, newPassword: 'conflicting-lan-password' }, 204);
    await stop(lanProcess);
    await startCloud();
    await cloud('/api/identity/profile', 'POST', {
      displayName: 'Cloud wins', themeMode: 'light', avatar: JSON.stringify({ seed: 'cloud-avatar' }),
    });
    await cloud('/api/identity/password', 'POST', { currentPassword: offlinePassword, newPassword: cloudPassword });
    await startLan();
    await until(async () => {
      const result = await fetch(`${lanOrigin}/api/v1/auth/cloud/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'final-player', password: cloudPassword }),
      });
      return result.ok;
    });
    await lan('/api/v1/auth/me', 'GET', undefined, 401);
    await localLogin('final-player', 'conflicting-lan-password', 401);
    await localLogin('final-player', cloudPassword);
    expect((await lan('/api/v1/auth/cloud/profile')).profile).toMatchObject({
      displayName: 'Cloud wins', conflicts: ['displayName', 'password'], pending: false,
      themeMode: 'light', avatarOptions: { seed: 'cloud-avatar' },
    });

    await identity('disable', 'final-player');
    await until(async () => (await fetch(`${lanOrigin}/api/v1/auth/cloud/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'final-player', password: cloudPassword }),
    })).status === 401);
    await lan('/api/v1/auth/me', 'GET', undefined, 401);
    await admin('/api/v1/auth/me');
  } finally {
    await Promise.all([stop(lanProcess), stop(cloudProcess)]);
    await rm(root, { recursive: true, force: true });
  }
}, 65_000);
