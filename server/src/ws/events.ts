/**
 * All WebSocket event types broadcast to clients.
 * Events are categorized by domain: game CRUD, activity CRUD, event CRUD, and key operations.
 */

/** Shape of a serialized game as returned by GameResource.make() */
export interface SerializedGame {
  id: string;
  steamGridDbId: string | null;
  steamAppId: string | null;
  rawgId: string | null;
  igdbId: string | null;
  sourceRepoId: number | null;
  sourceGameId: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  type: string;
  status: string;
  needsKey: boolean;
  executable: string | null;
  executables: string[];
  gamedigType: string | null;
  queryPort: number | null;
  install: string | null;
  uninstall: string | null;
  play: string | null;
  stop: string | null;
  query: string | null;
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Shape of a serialized key as returned by KeyResource.make() */
export interface SerializedKey {
  id: number;
  key: string;
  claimedBy: number | null;
  claimedByName: string | null;
  claimedAt: Date | string | null;
  createdAt: Date | string;
}

/** Shape of a serialized play session as returned by PlaySessionResource.make() */
export interface SerializedPlaySession {
  id: number;
  gameId: string;
  gameName: string;
  userId: number;
  userName: string;
  userEmail: string;
  startedAt: Date | string;
  endedAt: Date | string | null;
  duration: number | null;
}

/** Shape of a serialized activity as returned by ActivityResource.make() */
export interface SerializedActivity {
  id: string;
  title: string;
  description: string | null;
  startTime: Date | string;
  endTime: Date | string;
  gameId: string | null;
  eventId: string | null;
  gameName: string | null;
  gameIcon: string | null;
  gameHeroImage: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Shape of a serialized event as returned by EventResource.make() */
export interface SerializedEvent {
  id: string;
  name: string;
  description: string | null;
  startDate: string;
  endDate: string;
  activityCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export type WSEvent =
  | { type: 'connection:ready'; payload: Record<string, never> }
  | { type: 'game:created'; payload: SerializedGame }
  | { type: 'game:updated'; payload: SerializedGame }
  | { type: 'game:deleted'; payload: { id: string } }
  | { type: 'key:added'; payload: { gameId: string; key: SerializedKey } }
  | { type: 'key:claimed'; payload: { gameId: string; keyId: number; userId: number } }
  | { type: 'key:assigned'; payload: { gameId: string; key: SerializedKey } }
  | { type: 'key:unassigned'; payload: { gameId: string; keyId: number } }
  | { type: 'key:deleted'; payload: { gameId: string; keyId: number } }
  | { type: 'session:started'; payload: { gameId: string; session: SerializedPlaySession } }
  | { type: 'session:ended'; payload: { gameId: string; sessionId: number; userId: number } }
  | { type: 'activity:created'; payload: SerializedActivity }
  | { type: 'activity:updated'; payload: SerializedActivity }
  | { type: 'activity:deleted'; payload: { id: string } }
  | { type: 'event:created'; payload: SerializedEvent }
  | { type: 'event:updated'; payload: SerializedEvent }
  | { type: 'event:deleted'; payload: { id: string } };
