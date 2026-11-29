import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { users, oauthAccounts } from '../../db/schema';
import { initialUserRole } from '../../db/initial-user-role';
import { eq, and } from 'drizzle-orm';
import { createSession, createSessionCookie, parseSessionCookie, validateSessionToken } from '../../auth/session';
import { createOAuthStateCookie, parseOAuthStateCookie, clearOAuthStateCookie } from '../../auth/oauth-state';
import { createDiscordAuthURL, getDiscordClient } from '@/modules/oauth/discord-client';
import { env } from '../../config';
import { ConflictError, BadRequestError, InternalError } from '../../shared/errors';
import { OAuth2RequestError, type Discord, type OAuth2Tokens } from 'arctic';
import { denyDesktopLogin, finishDesktopLogin, pendingDesktopLoginByOAuthState } from '@/modules/auth/desktop.service';
import { renderDesktopSignInPage, type DesktopSignInFailure } from '@/modules/auth/desktop.view';
import { getSignInBranding } from '@/modules/admin/branding';
import { requireLocalRegistration } from '@/modules/cloud/cloud-identity.service';

const PROVIDER_DISCORD = 'discord';
const desktopApprovals = new Map<string, Promise<DesktopSignInFailure | null>>();

interface DiscordUser {
  id: string;
  username: string;
  global_name: string | null;
  email: string | null;
  emailVerified: boolean;
  avatar: string | null;
}

// Step 1: Redirect user to Discord
export async function discordLogin(_req: Request, res: Response) {
  const discord = getDiscordClient();
  if (!discord) {
    return res.redirect(`${env.FRONTEND_URL}?error=discord_not_configured`);
  }

  const { url, state, codeVerifier } = createDiscordAuthURL(discord);
  res.setHeader('Set-Cookie', createOAuthStateCookie(state, codeVerifier));
  res.redirect(url.toString());
}

// Step 2: Handle Discord callback
export async function discordCallback(req: Request, res: Response) {
  const discord = getDiscordClient();
  if (!discord) {
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    return res.redirect(`${env.FRONTEND_URL}?error=discord_not_configured`);
  }

  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const cookieState = parseOAuthStateCookie(req.headers.cookie);
  const desktopLogin = state ? pendingDesktopLoginByOAuthState(state) : null;
  const saved = cookieState?.state === state ? cookieState : null;
  const desktopRequestId = desktopLogin?.id
    ?? (saved?.desktopRequestId && saved.state === state ? saved.desktopRequestId : undefined);
  const codeVerifier = desktopLogin?.oauthCodeVerifier ?? saved?.codeVerifier;
  const fail = (reason: DesktopSignInFailure) => {
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    if (desktopRequestId && state) {
      denyDesktopLogin(desktopRequestId, state);
      res.type('html').send(renderDesktopSignInPage({ status: 'denied', reason, ...getSignInBranding() }));
      return;
    }
    return res.redirect(`${env.FRONTEND_URL}?error=${reason}`);
  };

  if (!state || (!desktopLogin && !saved)) return fail('invalid_state');
  if (!codeVerifier) return fail('invalid_state');

  // Discord may redirect with an error (e.g. user denied permission)
  const error = req.query.error as string | undefined;
  if (error) {
    return fail('discord_denied');
  }

  const code = typeof req.query.code === 'string' ? req.query.code : undefined;

  if (!code || !state) {
    return fail('invalid_callback');
  }

  // Exchange code for tokens
  try {
    if (desktopRequestId) {
      // Discord codes are single-use. Concurrent callbacks for one pending
      // approval must share the exchange and completion.
      let approval = desktopApprovals.get(state);
      if (!approval) {
        approval = approveDesktopDiscord(discord, code, codeVerifier, desktopRequestId, state)
          .finally(() => desktopApprovals.delete(state));
        desktopApprovals.set(state, approval);
      }
      const failure = await approval;
      if (failure) return fail(failure);
      res.setHeader('Set-Cookie', clearOAuthStateCookie());
      res.type('html').send(renderDesktopSignInPage({ status: 'approved', ...getSignInBranding() }));
      return;
    }

    const identity = await getDiscordIdentity(discord, code, codeVerifier);
    if ('failure' in identity) return fail(identity.failure);
    const { discordUser, tokens } = identity;

    const sessionToken = parseSessionCookie(req.headers.cookie);
    const browserSession = sessionToken ? await validateSessionToken(sessionToken) : null;
    const linkingUser = browserSession?.session?.kind === 'web' ? browserSession.user : null;

    // Check if authenticated user wants to link (already logged in)
    if (linkingUser) {
      await linkDiscordToUser(linkingUser.id, discordUser, tokens);
      res.setHeader('Set-Cookie', clearOAuthStateCookie());
      return res.redirect(`${env.FRONTEND_URL}/accounts?linked=discord`);
    }

    // Create session and log in
    const userId = await findOrCreateUser(discordUser, tokens);
    const { token } = await createSession(userId);
    res.setHeader('Set-Cookie', [clearOAuthStateCookie(), createSessionCookie(token)]);
    res.redirect(env.FRONTEND_URL);
  } catch (e) {
    console.error('Discord OAuth failed');
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    if (e instanceof OAuth2RequestError) {
      return fail(desktopRequestId ? desktopExchangeFailure(e) : 'oauth_error');
    }
    if (desktopRequestId) denyDesktopLogin(desktopRequestId, state);
    throw e;
  }
}

// Step 3: Unlink Discord
export async function discordUnlink(req: Request, res: Response) {
  const userId = req.user!.id;

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new BadRequestError('User not found');

  // Prevent unlocking if user has no password
  if (!user.passwordHash) {
    throw new BadRequestError('Cannot unlink Discord — set a password first');
  }

  const [account] = await db
    .select()
    .from(oauthAccounts)
    .where(
      and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, PROVIDER_DISCORD)),
    )
    .limit(1);

  if (account?.accessToken) {
    try {
      await getDiscordClient()?.revokeToken(account.accessToken);
    } catch {
      // Ignore revocation failure — token may already be expired
    }
  }

  await db.delete(oauthAccounts).where(
    and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, PROVIDER_DISCORD)),
  );

  res.status(204);
}

// Step 4: Get Discord link status
export async function discordStatus(req: Request, res: Response) {
  const userId = req.user!.id;

  const [account] = await db
    .select({ id: oauthAccounts.id })
    .from(oauthAccounts)
    .where(
      and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, PROVIDER_DISCORD)),
    )
    .limit(1);

  res.json({ linked: Boolean(account) });
}

// --- Helper functions ---

function desktopExchangeFailure(error: OAuth2RequestError): DesktopSignInFailure {
  // Map only known values; provider descriptions can contain request data.
  if (error.code === 'invalid_client') return 'discord_client_rejected';
  const description = error.description ?? '';
  if (/\bcode_verifier\b/i.test(description)) return 'discord_verifier_rejected';
  if (/\bredirect_uri\b/i.test(description)) return 'discord_redirect_rejected';
  if (error.code === 'invalid_grant') return 'discord_grant_rejected';
  return 'oauth_error';
}

async function approveDesktopDiscord(discord: Discord, code: string, codeVerifier: string, requestId: string, state: string) {
  const identity = await getDiscordIdentity(discord, code, codeVerifier);
  if ('failure' in identity) return identity.failure;
  const userId = await findOrCreateUser(identity.discordUser, identity.tokens);
  finishDesktopLogin(requestId, state, userId);
  return null;
}

async function getDiscordIdentity(discord: Discord, code: string, codeVerifier: string): Promise<
  { failure: 'no_email' | 'email_not_verified' } | { discordUser: DiscordUser; tokens: OAuth2Tokens }
> {
  const tokens = await discord.validateAuthorizationCode(code, codeVerifier);
  const discordUser = await fetchDiscordUser(tokens.accessToken());
  if (!discordUser.email) return { failure: 'no_email' };
  // Require verified email to prevent account hijacking.
  if (!discordUser.emailVerified) return { failure: 'email_not_verified' };
  return { discordUser, tokens };
}

async function fetchDiscordUser(accessToken: string): Promise<DiscordUser> {
  const response = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new InternalError('Failed to fetch Discord user profile');
  const raw = await response.json() as Record<string, unknown>;
  return {
    id: raw.id as string,
    username: raw.username as string,
    global_name: raw.global_name as string | null,
    email: raw.email as string | null,
    emailVerified: Boolean(raw.verified),
    avatar: raw.avatar as string | null,
  };
}

async function findOrCreateUser(discordUser: DiscordUser, tokens: OAuth2Tokens): Promise<number> {
  return db.transaction((tx) => {
    const existing = tx.select().from(oauthAccounts).where(and(
      eq(oauthAccounts.provider, PROVIDER_DISCORD),
      eq(oauthAccounts.providerAccountId, discordUser.id),
    )).get();
    const values = tokenValues(tokens);
    if (existing) {
      tx.update(oauthAccounts).set(values).where(eq(oauthAccounts.id, existing.id)).run();
      return existing.userId;
    }
    const byEmail = tx.select().from(users).where(eq(users.email, discordUser.email!)).get();
    if (!byEmail) requireLocalRegistration();
    const user = byEmail ?? tx.insert(users).values({
      email: discordUser.email!,
      passwordHash: null,
      displayName: discordUser.global_name ?? discordUser.username,
      avatarOptions: discordUser.avatar ? { discordAvatar: discordUser.avatar } : null,
      role: initialUserRole(),
    }).returning().get()!;
    tx.insert(oauthAccounts).values({
      userId: user.id, provider: PROVIDER_DISCORD, providerAccountId: discordUser.id, ...values,
    }).run();
    return user.id;
  });
}

async function linkDiscordToUser(userId: number, discordUser: DiscordUser, tokens: OAuth2Tokens) {
  db.transaction((tx) => {
    const existing = tx.select().from(oauthAccounts).where(and(
      eq(oauthAccounts.provider, PROVIDER_DISCORD),
      eq(oauthAccounts.providerAccountId, discordUser.id),
    )).get();
    if (existing && existing.userId !== userId) {
      throw new ConflictError('This Discord account is already linked to another user');
    }
    tx.insert(oauthAccounts).values({
      userId, provider: PROVIDER_DISCORD, providerAccountId: discordUser.id, ...tokenValues(tokens),
    }).onConflictDoUpdate({
      target: [oauthAccounts.provider, oauthAccounts.providerAccountId],
      set: tokenValues(tokens),
    }).run();
  });
}

function tokenValues(tokens: OAuth2Tokens) {
  return {
    accessToken: tokens.accessToken(),
    refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : null,
    expiresAt: tokens.accessTokenExpiresAt(),
    updatedAt: new Date(),
  };
}
