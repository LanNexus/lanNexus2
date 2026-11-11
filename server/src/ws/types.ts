import type WebSocket from 'ws';
import type { Session, SessionUser } from '../auth/session';
import type { ListSessionsQuery } from '@/modules/play-sessions/play-sessions.validation';

/**
 * Extended WebSocket connection with authenticated user info.
 * Attached during the upgrade handshake.
 */
export interface AuthenticatedSocket extends WebSocket {
  user?: SessionUser;
  sessionKind?: Session['kind'];
  isAlive: boolean;
  sessionsQuery?: ListSessionsQuery;
  sessionsRevision?: number;
}
