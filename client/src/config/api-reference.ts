/**
 * Static REST API endpoint reference.
 *
 * Source of truth: `server/src/app.ts` (mount points) and the per-module
 * `*.validation.ts` files (request shapes).
 * This file is a hand-maintained mirror for the admin API Reference page.
 *
 * Conventions:
 * - `path` is the full literal path (including the `/api/v1` prefix) so it can
 *   be copied directly. `/health` is the one endpoint outside the prefix.
 * - `auth` reflects the route middleware: `public` (none), `auth` (session
 *   required), `moderator` (moderator role or higher), `admin` (admin role).
 * - `query`/`body` list only the parameters that are useful to a caller. Large
 *   bodies are summarised in `notes` instead of enumerated.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type AuthRequirement = 'public' | 'auth' | 'moderator' | 'admin';

export interface ApiParam {
  name: string;
  type: string;
  description: string;
  required?: boolean;
}

export interface EndpointDefinition {
  /** Stable unique key (e.g. "games.list"). */
  id: string;
  method: HttpMethod;
  /** Full path including the /api/v1 prefix (except /health). */
  path: string;
  category: string;
  auth: AuthRequirement;
  description: string;
  query?: ApiParam[];
  body?: ApiParam[];
  notes?: string;
}

/** Shared pagination query parameters. */
function pagination(): ApiParam[] {
  return [
    { name: 'page', type: 'number', description: 'Page number (1-based)' },
    { name: 'perPage', type: 'number', description: 'Items per page (max 100)' },
  ];
}

export const endpointDefinitions: EndpointDefinition[] = [
  // ── Auth ────────────────────────────────────────────────────────────────
  {
    id: 'auth.register',
    method: 'POST',
    path: '/api/v1/auth/register',
    category: 'Auth',
    auth: 'public',
    description: 'Register a new local account',
    body: [
      { name: 'email', type: 'string', description: 'Email address', required: true },
      { name: 'password', type: 'string', description: 'Password (8-128 chars)', required: true },
      { name: 'displayName', type: 'string', description: 'Display name' },
      { name: 'avatarOptions', type: 'object', description: 'Avatar generation options' },
    ],
  },
  {
    id: 'auth.login',
    method: 'POST',
    path: '/api/v1/auth/login',
    category: 'Auth',
    auth: 'public',
    description: 'Log in with email and password',
    body: [
      { name: 'email', type: 'string', description: 'Email address', required: true },
      { name: 'password', type: 'string', description: 'Password', required: true },
    ],
  },
  {
    id: 'auth.logout',
    method: 'POST',
    path: '/api/v1/auth/logout',
    category: 'Auth',
    auth: 'auth',
    description: 'Log out and invalidate the current session',
  },
  {
    id: 'auth.me',
    method: 'GET',
    path: '/api/v1/auth/me',
    category: 'Auth',
    auth: 'auth',
    description: 'Get the current authenticated user profile',
  },
  {
    id: 'auth.profile',
    method: 'PUT',
    path: '/api/v1/auth/profile',
    category: 'Auth',
    auth: 'auth',
    description: 'Update the current user profile',
    body: [
      { name: 'email', type: 'string', description: 'New email address' },
      { name: 'displayName', type: 'string | null', description: 'New display name' },
      { name: 'avatarOptions', type: 'object | null', description: 'Avatar generation options' },
      { name: 'themeMode', type: "'light' | 'dark' | 'system'", description: 'Preferred theme' },
    ],
    notes: 'At least one field must be provided.',
  },
  {
    id: 'auth.password',
    method: 'PUT',
    path: '/api/v1/auth/password',
    category: 'Auth',
    auth: 'auth',
    description: 'Change the current user password',
    body: [
      { name: 'currentPassword', type: 'string', description: 'Current password', required: true },
      { name: 'newPassword', type: 'string', description: 'New password (8-128 chars)', required: true },
    ],
  },

  // ── OAuth ────────────────────────────────────────────────────────────────
  {
    id: 'oauth.discord.start',
    method: 'GET',
    path: '/api/v1/auth/discord',
    category: 'OAuth',
    auth: 'public',
    description: 'Start the Discord OAuth2 login flow',
    notes: 'Redirects to Discord. On success the browser is sent to /auth/discord/callback.',
  },
  {
    id: 'oauth.discord.callback',
    method: 'GET',
    path: '/api/v1/auth/discord/callback',
    category: 'OAuth',
    auth: 'public',
    description: 'Discord OAuth2 callback',
    query: [
      { name: 'code', type: 'string', description: 'Authorization code from Discord', required: true },
      { name: 'state', type: 'string', description: 'CSRF state value', required: true },
    ],
  },
  {
    id: 'oauth.discord.status',
    method: 'GET',
    path: '/api/v1/auth/discord/status',
    category: 'OAuth',
    auth: 'auth',
    description: 'Check whether the current user has Discord linked',
  },
  {
    id: 'oauth.discord.unlink',
    method: 'DELETE',
    path: '/api/v1/auth/discord',
    category: 'OAuth',
    auth: 'auth',
    description: 'Unlink the Discord account from the current user',
    notes: 'Requires a password to be set on the account.',
  },

  // ── Games ────────────────────────────────────────────────────────────────
  {
    id: 'games.list',
    method: 'GET',
    path: '/api/v1/games',
    category: 'Games',
    auth: 'public',
    description: 'List games with pagination, search, and filters',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name' },
      { name: 'type', type: 'string', description: 'Filter by game type' },
      { name: 'status', type: 'string', description: 'Filter by status' },
    ],
  },
  {
    id: 'games.finderStatus',
    method: 'GET',
    path: '/api/v1/games/finder/status',
    category: 'Games',
    auth: 'public',
    description: 'Report which game finder providers are configured',
  },
  {
    id: 'games.get',
    method: 'GET',
    path: '/api/v1/games/:id',
    category: 'Games',
    auth: 'public',
    description: 'Get a single game by UUID',
  },
  {
    id: 'games.status',
    method: 'GET',
    path: '/api/v1/games/:id/status',
    category: 'Games',
    auth: 'auth',
    description: 'Query a game server for live status using the game record',
    query: [
      { name: 'host', type: 'string', description: 'Server hostname or IP', required: true },
      { name: 'port', type: 'number', description: 'Server port' },
      { name: 'socketTimeout', type: 'number', description: 'Socket timeout in ms (100-30000)' },
      { name: 'attemptTimeout', type: 'number', description: 'Attempt timeout in ms (500-60000)' },
      { name: 'maxRetries', type: 'number', description: 'Retry count (1-5)' },
    ],
  },
  {
    id: 'games.export',
    method: 'GET',
    path: '/api/v1/games/:id/export',
    category: 'Games',
    auth: 'admin',
    description: 'Export a game (metadata, images, archive) as a ZIP',
  },
  {
    id: 'games.uploadImages',
    method: 'POST',
    path: '/api/v1/games/upload',
    category: 'Games',
    auth: 'admin',
    description: 'Upload game images',
    notes: 'Multipart form. Fields: icon, logo, headerImage, imageCard, heroImage. JPEG/PNG/WebP/GIF, 5 MB max each.',
  },
  {
    id: 'games.uploadArchive',
    method: 'POST',
    path: '/api/v1/games/upload-archive',
    category: 'Games',
    auth: 'admin',
    description: 'Upload a game archive',
    notes: 'Multipart form. Field: archive (ZIP). Max 15 GB; ZIP magic bytes are verified.',
  },
  {
    id: 'games.create',
    method: 'POST',
    path: '/api/v1/games',
    category: 'Games',
    auth: 'admin',
    description: 'Create a game',
    notes: 'Body follows createGameSchema: name and type are required; description, images, status, needsKey, executable(s), provider IDs, GameDig settings, run scripts, Blockly workspaces, and archive path are optional.',
  },
  {
    id: 'games.update',
    method: 'PATCH',
    path: '/api/v1/games/:id',
    category: 'Games',
    auth: 'admin',
    description: 'Update a game',
    notes: 'Body is a partial createGameSchema — only the fields to change are required.',
  },
  {
    id: 'games.delete',
    method: 'DELETE',
    path: '/api/v1/games/:id',
    category: 'Games',
    auth: 'admin',
    description: 'Delete a game',
  },
  {
    id: 'games.finderSearch',
    method: 'GET',
    path: '/api/v1/games/finder/search',
    category: 'Games',
    auth: 'admin',
    description: 'Search configured metadata providers (RAWG, IGDB)',
    query: [
      { name: 'search', type: 'string', description: 'Search query', required: true },
    ],
  },
  {
    id: 'games.finderDetailsProvider',
    method: 'GET',
    path: '/api/v1/games/finder/details/:provider/:externalId',
    category: 'Games',
    auth: 'admin',
    description: 'Get finder details from a specific provider',
    notes: 'provider is "rawg" or "igdb".',
  },
  {
    id: 'games.finderDetails',
    method: 'GET',
    path: '/api/v1/games/finder/details/:externalId',
    category: 'Games',
    auth: 'admin',
    description: 'Get RAWG finder details (legacy route)',
    notes: 'externalId must be a numeric RAWG ID.',
  },
  {
    id: 'games.finderSteamGridSearch',
    method: 'GET',
    path: '/api/v1/games/finder/steamgrid/search',
    category: 'Games',
    auth: 'admin',
    description: 'Search SteamGridDB by name',
    query: [
      { name: 'search', type: 'string', description: 'Search query', required: true },
    ],
  },
  {
    id: 'games.finderSteamSearch',
    method: 'GET',
    path: '/api/v1/games/finder/steam/search',
    category: 'Games',
    auth: 'admin',
    description: 'Search the Steam Store by name',
    query: [
      { name: 'search', type: 'string', description: 'Search query', required: true },
    ],
  },
  {
    id: 'games.finderAssets',
    method: 'GET',
    path: '/api/v1/games/finder/assets',
    category: 'Games',
    auth: 'admin',
    description: 'Get SteamGridDB artwork for a game',
    query: [
      { name: 'gameId', type: 'string', description: 'SteamGridDB game ID (numeric)', required: true },
    ],
  },
  {
    id: 'games.finderImport',
    method: 'POST',
    path: '/api/v1/games/finder/import',
    category: 'Games',
    auth: 'admin',
    description: 'Import a game from finder metadata',
    body: [
      { name: 'rawgId', type: 'string', description: 'RAWG ID' },
      { name: 'igdbId', type: 'string', description: 'IGDB ID' },
      { name: 'sgdbId', type: 'string', description: 'SteamGridDB ID' },
      { name: 'steamAppId', type: 'string', description: 'Steam App ID' },
      { name: 'assets', type: 'object', description: 'Selected artwork IDs (grid, hero, logo, icon)' },
      { name: 'overrides', type: 'object', description: 'Field overrides applied to the imported game' },
    ],
    notes: 'Either rawgId or igdbId is required.',
  },
  {
    id: 'games.finderIcon',
    method: 'GET',
    path: '/api/v1/games/finder/:gameId/icon',
    category: 'Games',
    auth: 'admin',
    description: 'Get a SteamGridDB icon for a game',
  },

  // ── Keys ─────────────────────────────────────────────────────────────────
  {
    id: 'keys.list',
    method: 'GET',
    path: '/api/v1/games/:gameId/keys',
    category: 'Keys',
    auth: 'auth',
    description: 'List keys for a game (admins see all, users see their own)',
  },
  {
    id: 'keys.add',
    method: 'POST',
    path: '/api/v1/games/:gameId/keys',
    category: 'Keys',
    auth: 'admin',
    description: 'Add a key to a game',
    body: [
      { name: 'key', type: 'string', description: 'Activation key string', required: true },
    ],
  },
  {
    id: 'keys.claim',
    method: 'POST',
    path: '/api/v1/games/:gameId/keys/claim',
    category: 'Keys',
    auth: 'auth',
    description: 'Claim an available key for the current user',
  },
  {
    id: 'keys.assign',
    method: 'POST',
    path: '/api/v1/games/:gameId/keys/:keyId/assign',
    category: 'Keys',
    auth: 'admin',
    description: 'Assign a key to a specific user',
    body: [
      { name: 'userId', type: 'number', description: 'User ID to assign the key to', required: true },
    ],
  },
  {
    id: 'keys.unassign',
    method: 'POST',
    path: '/api/v1/games/:gameId/keys/:keyId/unassign',
    category: 'Keys',
    auth: 'admin',
    description: 'Return a key to the available pool',
  },
  {
    id: 'keys.delete',
    method: 'DELETE',
    path: '/api/v1/games/:gameId/keys/:keyId',
    category: 'Keys',
    auth: 'admin',
    description: 'Delete a key',
  },

  // ── Admin ────────────────────────────────────────────────────────────────
  {
    id: 'admin.users.list',
    method: 'GET',
    path: '/api/v1/admin/users',
    category: 'Admin',
    auth: 'admin',
    description: 'List users',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name or email' },
    ],
  },
  {
    id: 'admin.users.get',
    method: 'GET',
    path: '/api/v1/admin/users/:id',
    category: 'Admin',
    auth: 'admin',
    description: 'Get a single user by ID',
  },
  {
    id: 'admin.users.create',
    method: 'POST',
    path: '/api/v1/admin/users',
    category: 'Admin',
    auth: 'admin',
    description: 'Create a user',
    body: [
      { name: 'email', type: 'string', description: 'Email address', required: true },
      { name: 'password', type: 'string', description: 'Password (8-128 chars)', required: true },
      { name: 'displayName', type: 'string | null', description: 'Display name' },
      { name: 'role', type: "'user' | 'moderator' | 'admin'", description: 'Role (defaults to user)' },
      { name: 'avatarOptions', type: 'object | null', description: 'Avatar generation options' },
    ],
  },
  {
    id: 'admin.users.update',
    method: 'PATCH',
    path: '/api/v1/admin/users/:id',
    category: 'Admin',
    auth: 'admin',
    description: 'Update a user',
    body: [
      { name: 'email', type: 'string', description: 'New email address' },
      { name: 'displayName', type: 'string | null', description: 'New display name' },
      { name: 'role', type: "'user' | 'moderator' | 'admin'", description: 'New role' },
      { name: 'avatarOptions', type: 'object | null', description: 'Avatar generation options' },
    ],
    notes: 'At least one field must be provided.',
  },
  {
    id: 'admin.users.delete',
    method: 'DELETE',
    path: '/api/v1/admin/users/:id',
    category: 'Admin',
    auth: 'admin',
    description: 'Delete a user',
  },

  // ── Avatars ──────────────────────────────────────────────────────────────
  {
    id: 'avatars.usage',
    method: 'GET',
    path: '/api/v1/avatars',
    category: 'Avatars',
    auth: 'public',
    description: 'Get avatar usage and health information',
  },
  {
    id: 'avatars.svg',
    method: 'GET',
    path: '/api/v1/avatars/:style.svg',
    category: 'Avatars',
    auth: 'public',
    description: 'Generate an avatar as SVG',
    query: [
      { name: 'q', type: 'string', description: 'Base64url-encoded JSON options' },
    ],
    notes: 'style is the avatar format name (e.g. "avataaars").',
  },
  {
    id: 'avatars.png',
    method: 'GET',
    path: '/api/v1/avatars/:style.png',
    category: 'Avatars',
    auth: 'public',
    description: 'Generate an avatar as PNG',
    query: [
      { name: 'q', type: 'string', description: 'Base64url-encoded JSON options' },
    ],
    notes: 'style is the avatar format name (e.g. "avataaars").',
  },
  {
    id: 'avatars.jpg',
    method: 'GET',
    path: '/api/v1/avatars/:style.jpg',
    category: 'Avatars',
    auth: 'public',
    description: 'Generate an avatar as JPG',
    query: [
      { name: 'q', type: 'string', description: 'Base64url-encoded JSON options' },
    ],
    notes: 'style is the avatar format name (e.g. "avataaars").',
  },

  // ── Sessions ─────────────────────────────────────────────────────────────
  {
    id: 'sessions.start',
    method: 'POST',
    path: '/api/v1/games/:gameId/sessions',
    category: 'Sessions',
    auth: 'auth',
    description: 'Start a play session for a game',
  },
  {
    id: 'sessions.end',
    method: 'PATCH',
    path: '/api/v1/games/:gameId/sessions/:id',
    category: 'Sessions',
    auth: 'auth',
    description: 'End a play session',
  },
  {
    id: 'sessions.listGame',
    method: 'GET',
    path: '/api/v1/games/:gameId/sessions',
    category: 'Sessions',
    auth: 'public',
    description: 'List play sessions for a game',
    query: [
      { name: 'active', type: 'boolean', description: 'Only return active sessions' },
    ],
  },
  {
    id: 'sessions.listAll',
    method: 'GET',
    path: '/api/v1/sessions',
    category: 'Sessions',
    auth: 'public',
    description: 'List all play sessions',
    query: [
      ...pagination(),
      { name: 'mode', type: "'active'", description: 'Filter to active sessions' },
    ],
  },
  {
    id: 'sessions.stats',
    method: 'GET',
    path: '/api/v1/sessions/stats',
    category: 'Sessions',
    auth: 'public',
    description: 'Get global play session statistics',
  },

  // ── Activities ───────────────────────────────────────────────────────────
  {
    id: 'activities.dashboard',
    method: 'GET',
    path: '/api/v1/activities/dashboard',
    category: 'Activities',
    auth: 'public',
    description: 'Get dashboard activity data',
  },
  {
    id: 'activities.list',
    method: 'GET',
    path: '/api/v1/activities',
    category: 'Activities',
    auth: 'public',
    description: 'List activities',
    query: [
      ...pagination(),
      { name: 'from', type: 'date', description: 'Start of time range' },
      { name: 'to', type: 'date', description: 'End of time range' },
    ],
  },
  {
    id: 'activities.get',
    method: 'GET',
    path: '/api/v1/activities/:id',
    category: 'Activities',
    auth: 'public',
    description: 'Get a single activity',
  },
  {
    id: 'activities.create',
    method: 'POST',
    path: '/api/v1/activities',
    category: 'Activities',
    auth: 'moderator',
    description: 'Create an activity',
    body: [
      { name: 'title', type: 'string', description: 'Activity title', required: true },
      { name: 'description', type: 'string | null', description: 'Activity description' },
      { name: 'startTime', type: 'string (ISO 8601)', description: 'Start time', required: true },
      { name: 'endTime', type: 'string (ISO 8601)', description: 'End time (must be after start)', required: true },
      { name: 'gameId', type: 'string | null', description: 'Associated game UUID' },
      { name: 'eventId', type: 'string | null', description: 'Associated event UUID' },
    ],
  },
  {
    id: 'activities.update',
    method: 'PATCH',
    path: '/api/v1/activities/:id',
    category: 'Activities',
    auth: 'moderator',
    description: 'Update an activity',
    notes: 'Partial activity body. End time must remain after start time.',
  },
  {
    id: 'activities.delete',
    method: 'DELETE',
    path: '/api/v1/activities/:id',
    category: 'Activities',
    auth: 'moderator',
    description: 'Delete an activity',
  },

  // ── Events ───────────────────────────────────────────────────────────────
  {
    id: 'events.list',
    method: 'GET',
    path: '/api/v1/events',
    category: 'Events',
    auth: 'public',
    description: 'List events',
    query: pagination(),
  },
  {
    id: 'events.get',
    method: 'GET',
    path: '/api/v1/events/:id',
    category: 'Events',
    auth: 'public',
    description: 'Get a single event',
  },
  {
    id: 'events.activities',
    method: 'GET',
    path: '/api/v1/events/:id/activities',
    category: 'Events',
    auth: 'public',
    description: 'List activities for an event',
  },
  {
    id: 'events.create',
    method: 'POST',
    path: '/api/v1/events',
    category: 'Events',
    auth: 'moderator',
    description: 'Create an event',
    body: [
      { name: 'name', type: 'string', description: 'Event name', required: true },
      { name: 'description', type: 'string | null', description: 'Event description' },
      { name: 'startDate', type: 'string', description: 'Start date/time', required: true },
      { name: 'endDate', type: 'string', description: 'End date/time (on or after start)', required: true },
    ],
  },
  {
    id: 'events.update',
    method: 'PATCH',
    path: '/api/v1/events/:id',
    category: 'Events',
    auth: 'moderator',
    description: 'Update an event',
    notes: 'Partial event body. End date must remain on or after start date.',
  },
  {
    id: 'events.delete',
    method: 'DELETE',
    path: '/api/v1/events/:id',
    category: 'Events',
    auth: 'moderator',
    description: 'Delete an event',
  },
  {
    id: 'eventMembers.list',
    method: 'GET',
    path: '/api/v1/event-members/events/:eventId/members',
    category: 'Events',
    auth: 'public',
    description: 'List members of an event',
  },
  {
    id: 'eventMembers.myEvents',
    method: 'GET',
    path: '/api/v1/event-members/my-events',
    category: 'Events',
    auth: 'auth',
    description: 'List events the current user has joined',
  },
  {
    id: 'eventMembers.join',
    method: 'POST',
    path: '/api/v1/event-members/events/:eventId/join',
    category: 'Events',
    auth: 'auth',
    description: 'Join an event as the current user',
  },
  {
    id: 'eventMembers.leave',
    method: 'DELETE',
    path: '/api/v1/event-members/events/:eventId/leave',
    category: 'Events',
    auth: 'auth',
    description: 'Leave an event as the current user',
  },
  {
    id: 'eventMembers.searchUsers',
    method: 'GET',
    path: '/api/v1/event-members/events/:eventId/users',
    category: 'Events',
    auth: 'moderator',
    description: 'Search users to add to an event (excludes existing members)',
  },
  {
    id: 'eventMembers.add',
    method: 'POST',
    path: '/api/v1/event-members/events/:eventId/members',
    category: 'Events',
    auth: 'moderator',
    description: 'Add a user to an event',
    body: [
      { name: 'userId', type: 'number', description: 'User ID to add', required: true },
    ],
  },
  {
    id: 'eventMembers.remove',
    method: 'DELETE',
    path: '/api/v1/event-members/events/:eventId/members/:userId',
    category: 'Events',
    auth: 'moderator',
    description: 'Remove a user from an event',
  },

  // ── Agents ───────────────────────────────────────────────────────────────
  {
    id: 'agents.list',
    method: 'GET',
    path: '/api/v1/agents',
    category: 'Agents',
    auth: 'admin',
    description: 'List agents',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name' },
      { name: 'status', type: "'online' | 'offline'", description: 'Filter by status' },
    ],
  },
  {
    id: 'agents.logs',
    method: 'GET',
    path: '/api/v1/agents/:id/logs',
    category: 'Agents',
    auth: 'admin',
    description: 'List logs for an agent',
    query: [
      ...pagination(),
      { name: 'level', type: "'debug' | 'info' | 'warn' | 'error'", description: 'Filter by log level' },
    ],
  },
  {
    id: 'agents.get',
    method: 'GET',
    path: '/api/v1/agents/:id',
    category: 'Agents',
    auth: 'admin',
    description: 'Get a single agent',
  },
  {
    id: 'agents.create',
    method: 'POST',
    path: '/api/v1/agents',
    category: 'Agents',
    auth: 'admin',
    description: 'Create an agent',
    body: [
      { name: 'name', type: 'string', description: 'Agent name', required: true },
      { name: 'os', type: 'string', description: 'Operating system', required: true },
      { name: 'ip', type: 'string', description: 'IP address', required: true },
      { name: 'status', type: "'online' | 'offline'", description: 'Status (defaults to offline)' },
      { name: 'version', type: 'string | null', description: 'Agent version' },
    ],
  },
  {
    id: 'agents.update',
    method: 'PATCH',
    path: '/api/v1/agents/:id',
    category: 'Agents',
    auth: 'admin',
    description: 'Update an agent',
    notes: 'Partial agent body. At least one field must be provided.',
  },
  {
    id: 'agents.delete',
    method: 'DELETE',
    path: '/api/v1/agents/:id',
    category: 'Agents',
    auth: 'admin',
    description: 'Delete an agent',
  },
  {
    id: 'agents.createLog',
    method: 'POST',
    path: '/api/v1/agents/:id/logs',
    category: 'Agents',
    auth: 'admin',
    description: 'Create a log entry for an agent',
    body: [
      { name: 'level', type: "'debug' | 'info' | 'warn' | 'error'", description: 'Log level (defaults to info)' },
      { name: 'message', type: 'string', description: 'Log message', required: true },
    ],
  },

  // ── Repos ────────────────────────────────────────────────────────────────
  {
    id: 'repos.list',
    method: 'GET',
    path: '/api/v1/repos',
    category: 'Repos',
    auth: 'admin',
    description: 'List registered remote repositories',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name' },
    ],
  },
  {
    id: 'repos.create',
    method: 'POST',
    path: '/api/v1/repos',
    category: 'Repos',
    auth: 'admin',
    description: 'Register a remote repository',
    body: [
      { name: 'name', type: 'string', description: 'Repository name', required: true },
      { name: 'baseUrl', type: 'string', description: 'Root URL (http/https, no credentials/query/hash)', required: true },
      { name: 'authToken', type: 'string | null', description: 'Optional auth token (write-only)' },
    ],
  },
  {
    id: 'repos.gamesAll',
    method: 'GET',
    path: '/api/v1/repos/games',
    category: 'Repos',
    auth: 'admin',
    description: 'List games from every registered repository',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name' },
      { name: 'type', type: 'string', description: 'Filter by game type' },
      { name: 'status', type: 'string', description: 'Filter by status' },
    ],
  },
  {
    id: 'repos.get',
    method: 'GET',
    path: '/api/v1/repos/:id',
    category: 'Repos',
    auth: 'admin',
    description: 'Get a single repository',
  },
  {
    id: 'repos.update',
    method: 'PATCH',
    path: '/api/v1/repos/:id',
    category: 'Repos',
    auth: 'admin',
    description: 'Update a repository',
    body: [
      { name: 'name', type: 'string', description: 'Repository name' },
      { name: 'baseUrl', type: 'string', description: 'Root URL' },
      { name: 'authToken', type: 'string | null', description: 'Auth token (empty string clears it)' },
    ],
  },
  {
    id: 'repos.delete',
    method: 'DELETE',
    path: '/api/v1/repos/:id',
    category: 'Repos',
    auth: 'admin',
    description: 'Delete a repository (imported games are kept)',
  },
  {
    id: 'repos.health',
    method: 'GET',
    path: '/api/v1/repos/:id/health',
    category: 'Repos',
    auth: 'admin',
    description: 'Probe the remote repository health endpoint',
  },
  {
    id: 'repos.games',
    method: 'GET',
    path: '/api/v1/repos/:id/games',
    category: 'Repos',
    auth: 'admin',
    description: 'List games from a single repository',
    query: [
      ...pagination(),
      { name: 'search', type: 'string', description: 'Search by name' },
      { name: 'type', type: 'string', description: 'Filter by game type' },
      { name: 'status', type: 'string', description: 'Filter by status' },
    ],
  },
  {
    id: 'repos.uploadGame',
    method: 'POST',
    path: '/api/v1/repos/:id/games/upload',
    category: 'Repos',
    auth: 'admin',
    description: 'Upload a local game to a repository',
    body: [
      { name: 'gameId', type: 'string', description: 'Local game ID', required: true },
    ],
  },
  {
    id: 'repos.removeGame',
    method: 'DELETE',
    path: '/api/v1/repos/:id/games/:gameId',
    category: 'Repos',
    auth: 'admin',
    description: 'Remove a game from a repository',
  },
  {
    id: 'repos.gameDetail',
    method: 'GET',
    path: '/api/v1/repos/:id/games/:gameId',
    category: 'Repos',
    auth: 'admin',
    description: 'Get a game detail from a repository',
  },
  {
    id: 'repos.imageProxy',
    method: 'GET',
    path: '/api/v1/repos/:id/games/:gameId/images/:file',
    category: 'Repos',
    auth: 'admin',
    description: 'Proxy an image from a repository',
  },
  {
    id: 'repos.import',
    method: 'POST',
    path: '/api/v1/repos/:id/games/:gameId/import',
    category: 'Repos',
    auth: 'admin',
    description: 'Import a repository game as a full local copy',
  },

  // ── Query ────────────────────────────────────────────────────────────────
  {
    id: 'query.types',
    method: 'GET',
    path: '/api/v1/query/types',
    category: 'Query',
    auth: 'admin',
    description: 'List supported GameDig protocol types',
  },
  {
    id: 'query.query',
    method: 'POST',
    path: '/api/v1/query',
    category: 'Query',
    auth: 'admin',
    description: 'Run an ad-hoc game server query',
    body: [
      { name: 'type', type: 'string', description: 'GameDig protocol type', required: true },
      { name: 'host', type: 'string', description: 'Server hostname or IP', required: true },
      { name: 'port', type: 'number', description: 'Server port' },
      { name: 'socketTimeout', type: 'number', description: 'Socket timeout in ms (100-30000)' },
      { name: 'attemptTimeout', type: 'number', description: 'Attempt timeout in ms (500-60000)' },
      { name: 'maxRetries', type: 'number', description: 'Retry count (1-5)' },
    ],
  },

  // ── System ───────────────────────────────────────────────────────────────
  {
    id: 'system.health',
    method: 'GET',
    path: '/health',
    category: 'System',
    auth: 'public',
    description: 'Health check',
    notes: 'This endpoint is outside the /api/v1 prefix.',
  },
];
