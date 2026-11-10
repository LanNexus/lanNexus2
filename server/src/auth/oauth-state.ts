const OAUTH_STATE_COOKIE_NAME = 'oauth_state';
const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes

interface OAuthState {
  state: string;
  codeVerifier: string;
  desktopRequestId?: string;
}

export function createOAuthStateCookie(state: string, codeVerifier: string, desktopRequestId?: string): string {
  const data = JSON.stringify({ state, codeVerifier, desktopRequestId } satisfies OAuthState);
  const encoded = Buffer.from(data).toString('base64url');
  return `${OAUTH_STATE_COOKIE_NAME}=${encoded}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${OAUTH_STATE_TTL_SECONDS}; ${process.env.NODE_ENV === 'production' ? 'Secure;' : ''}`;
}

export function parseOAuthStateCookie(cookieHeader: string | undefined): OAuthState | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`${OAUTH_STATE_COOKIE_NAME}=([^;]+)`));
  if (!match?.[1]) return null;
  try {
    const data = Buffer.from(match[1]!, 'base64url').toString('utf-8');
    const parsed = JSON.parse(data) as OAuthState;
    if (typeof parsed.state === 'string' && typeof parsed.codeVerifier === 'string'
      && (parsed.desktopRequestId === undefined || typeof parsed.desktopRequestId === 'string')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearOAuthStateCookie(): string {
  return `${OAUTH_STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
