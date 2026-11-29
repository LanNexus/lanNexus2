import { isDiscordConfigured } from '@/modules/integrations/integrations.service';
import { parseSessionCookie, validateSessionToken } from '@/auth/session';
import { UnauthorizedError } from '@/shared/errors';

export async function resolveRequestSession(headers: { authorization?: string; cookie?: string }) {
  const bearer = headers.authorization !== undefined;
  const token = bearer
    ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(headers.authorization!)?.[1]
    : parseSessionCookie(headers.cookie);
  if (!token) throw new UnauthorizedError('No valid session credential');

  const result = await validateSessionToken(token);
  const { session, user } = result;
  if (!session || !user) throw new UnauthorizedError('Invalid or expired session');
  if ((bearer && session.kind === 'web') || (!bearer && session.kind !== 'web')
    || (session.kind === 'desktop-basic' && (isDiscordConfigured() || user.role !== 'user' || user.email !== null))) {
    throw new UnauthorizedError('Sign in again using the server authentication policy');
  }
  return { ...result, session, user, bearer, token };
}
