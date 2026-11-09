import type WebSocket from 'ws';
import type { SessionUser } from '../auth/session';

/**
 * Extended WebSocket connection with authenticated user info.
 * Attached during the upgrade handshake.
 */
export interface AuthenticatedSocket extends WebSocket {
  user?: SessionUser;
  isAlive: boolean;
}
