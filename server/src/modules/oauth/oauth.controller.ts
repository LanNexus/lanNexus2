import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { users, oauthAccounts } from '../../db/schema';
import { eq, and } from 'drizzle-orm';
import { createSession, createSessionCookie } from '../../auth/session';
import { createOAuthStateCookie, parseOAuthStateCookie, clearOAuthStateCookie } from '../../auth/oauth-state';
import { discord, createDiscordAuthURL, discordOAuthEnabled } from './discord-client';
import { env } from '../../config';
import { ConflictError, BadRequestError, InternalError } from '../../shared/errors';
import { OAuth2RequestError, type OAuth2Tokens } from 'arctic';

const PROVIDER_DISCORD = 'discord';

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
  if (!discordOAuthEnabled) {
    return res.redirect(`${env.FRONTEND_URL}?error=discord_not_configured`);
  }

  const { url, state, codeVerifier } = createDiscordAuthURL();
  res.setHeader('Set-Cookie', createOAuthStateCookie(state, codeVerifier));
  res.redirect(url.toString());
}

// Step 2: Handle Discord callback
export async function discordCallback(req: Request, res: Response) {
  if (!discordOAuthEnabled) {
    return res.redirect(`${env.FRONTEND_URL}?error=discord_not_configured`);
  }

  // Discord may redirect with an error (e.g. user denied permission)
  const error = req.query.error as string | undefined;
  if (error) {
    return res.redirect(`${env.FRONTEND_URL}?error=discord_denied`);
  }

  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;

  if (!code || !state) {
    return res.redirect(`${env.FRONTEND_URL}?error=invalid_callback`);
  }

  // Validate state (CSRF protection)
  const saved = parseOAuthStateCookie(req.headers.cookie);
  if (!saved || saved.state !== state) {
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    return res.redirect(`${env.FRONTEND_URL}?error=invalid_state`);
  }

  // Exchange code for tokens
  try {
    const tokens = await discord.validateAuthorizationCode(code, saved.codeVerifier);

    // Fetch Discord user profile
    const discordUser = await fetchDiscordUser(tokens.accessToken());
    if (!discordUser.email) {
      res.setHeader('Set-Cookie', clearOAuthStateCookie());
      return res.redirect(`${env.FRONTEND_URL}?error=no_email`);
    }

    // Require verified email to prevent account hijacking
    if (!discordUser.emailVerified) {
      res.setHeader('Set-Cookie', clearOAuthStateCookie());
      return res.redirect(`${env.FRONTEND_URL}?error=email_not_verified`);
    }

    // Find or create user
    const userId = await findOrCreateUser(discordUser, tokens);

    // Check if authenticated user wants to link (already logged in)
    if (req.user) {
      await linkDiscordToUser(req.user.id, discordUser, tokens);
      res.setHeader('Set-Cookie', clearOAuthStateCookie());
      return res.redirect(`${env.FRONTEND_URL}/accounts?linked=discord`);
    }

    // Create session and log in
    const { token } = await createSession(userId);
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    res.setHeader('Set-Cookie', createSessionCookie(token));
    res.redirect(env.FRONTEND_URL);
  } catch (e) {
    console.error('Discord OAuth error:', e);
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    if (e instanceof OAuth2RequestError) {
      console.error('OAuth2RequestError details:', (e as Error).message, (e as any).code, (e as any).description);
      return res.redirect(`${env.FRONTEND_URL}?error=oauth_error`);
    }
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
      await discord.revokeToken(account.accessToken);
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
  // 1. Check if oauth_account already exists
  const [existing] = await db
    .select()
    .from(oauthAccounts)
    .where(
      and(
        eq(oauthAccounts.provider, PROVIDER_DISCORD),
        eq(oauthAccounts.providerAccountId, discordUser.id),
      ),
    )
    .limit(1);

  if (existing) {
    // Update tokens
    await db.update(oauthAccounts).set({
      accessToken: tokens.accessToken(),
      refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : null,
      expiresAt: tokens.accessTokenExpiresAt(),
    }).where(eq(oauthAccounts.id, existing.id));
    return existing.userId;
  }

  // 2. Check if user with same email exists
  const [byEmail] = await db
    .select()
    .from(users)
    .where(eq(users.email, discordUser.email!))
    .limit(1);

  if (byEmail) {
    // Link Discord to existing user
    await insertOAuthAccount(byEmail.id, discordUser, tokens);
    return byEmail.id;
  }

  // 3. Create new user
  const [newUser] = await db.insert(users).values({
    email: discordUser.email!,
    passwordHash: null,
    displayName: discordUser.global_name ?? discordUser.username,
    avatarOptions: discordUser.avatar ? { discordAvatar: discordUser.avatar } : null,
  }).returning({ id: users.id });

  const userId = newUser!.id;
  await insertOAuthAccount(userId, discordUser, tokens);

  return userId;
}

async function linkDiscordToUser(userId: number, discordUser: DiscordUser, tokens: OAuth2Tokens) {
  const [existing] = await db
    .select()
    .from(oauthAccounts)
    .where(
      and(
        eq(oauthAccounts.provider, PROVIDER_DISCORD),
        eq(oauthAccounts.providerAccountId, discordUser.id),
      ),
    )
    .limit(1);

  if (existing && existing.userId !== userId) {
    throw new ConflictError('This Discord account is already linked to another user');
  }

  await insertOAuthAccount(userId, discordUser, tokens);
}

async function insertOAuthAccount(userId: number, discordUser: DiscordUser, tokens: OAuth2Tokens) {
  await db.insert(oauthAccounts).values({
    userId,
    provider: PROVIDER_DISCORD,
    providerAccountId: discordUser.id,
    accessToken: tokens.accessToken(),
    refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : null,
    expiresAt: tokens.accessTokenExpiresAt(),
  }).onConflictDoUpdate({
    target: [oauthAccounts.provider, oauthAccounts.providerAccountId],
    set: {
      accessToken: tokens.accessToken(),
      refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : null,
      expiresAt: tokens.accessTokenExpiresAt(),
      updatedAt: new Date(),
    },
  });
}
