# lanNexus2 — AI Context File

> **This file is the single source of truth for AI assistants working on this project.**
> Read it before making any changes. It covers architecture, patterns, conventions, and gotchas.

## General Conventions

- **No emojis** — Never use emojis in code, comments, documentation, commit messages, branch names, or any project artifacts. Keep everything plain text.

## Stack

- **Runtime**: Bun 1.x (ESM only — `"type": "module"` in server/package.json)
- **HTTP**: Express 4
- **ORM**: Drizzle ORM with Bun's built-in `bun:sqlite` driver
- **Validation**: Zod
- **Auth**: Self-rolled cookie sessions (Oslo crypto + Bun Argon2id)
- **Frontend**: Vue 3 + Pinia + Vite + TypeScript (in `client/`)

## Bun Conventions (CRITICAL)

- Use `bun <file>`, never `node` or `ts-node`
- Use `bun test` for testing (not jest/vitest)
- Use `bun run <script>` for npm scripts
- Bun auto-loads `.env` — never import `dotenv` directly (the config does it once)
- Use `Bun.file()` over `node:fs` read/write
- Use `Bun.password` for Argon2id hashing (built-in)
- The `server/index.ts` is a Bun dev utility — real entry point is `server/src/server.ts`

## TypeScript Config

- `moduleResolution: "Bundler"`, `target: "ESNext"`, `strict: true`
- `types: ["bun-types"]` — Bun globals are typed
- `isolatedModules: true` — can't use `const enum` or other non-isolated features

## Path Aliases (from `server/tsconfig.json`)

```typescript
@/*          → ./src/*
@/config/*   → ./src/config/*
@/db/*       → ./src/db/*
@/middleware/* → ./src/middleware/*
@/modules/*  → ./src/modules/*
@/shared/*   → ./src/shared/*
```

Always use these aliases for imports within `server/src/`. The client uses relative imports.

## Module Pattern (how new features are added)

Every domain feature gets a folder under `server/src/modules/<feature>/`:

```
server/src/modules/<feature>/
  ├── <feature>.routes.ts      # Route definitions using createAsyncRouter()
  ├── <feature>.controller.ts  # Async handler functions (business logic)
  ├── <feature>.validation.ts  # Zod schemas
  └── <feature>.resource.ts    # Resource<T> subclass for serialization
```

Optional: `<feature>.permissions.ts` for authorization functions.

### Routes (`*.routes.ts`)

```typescript
import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';

export const myRouter = createAsyncRouter();

// Order: authenticate → authorize → validate → controller
myRouter.post('/', authenticate, validate(mySchema), createItem);
myRouter.get('/:id', getItem);
```

`createAsyncRouter()` is NOT `express.Router()` — it wraps every method so that:
- Return values are auto-serialized to JSON
- Thrown errors / rejected promises go to the error handler
- Default status codes: GET→200, POST→201, PUT/PATCH→200, DELETE→204
- Override by calling `res.status(xxx)` before returning

### Controllers (`*.controller.ts`)

```typescript
export async function createItem(req: Request) {
  const input = req.body as CreateItemInput;   // already validated by Zod
  // ... business logic ...
  return ItemResource.make(item);              // auto-serialized to JSON
}
```

Key rules:
- Handlers are **async functions** with 0–2 args (req, res) — never use `next` directly
- **Throw** errors, don't catch them (the global error handler catches everything)
- Use `res.status(204)` for empty responses (the router will `res.end()` automatically)
- Use `res.setHeader('Set-Cookie', ...)` for cookies
- Import the Resource class and use `.make()` for single items, `.collection()` for arrays

### Validation (`*.validation.ts`)

```typescript
import { z } from 'zod';

export const createSchema = z.object({
  name: z.string().min(1).max(255),
  email: z.string().email(),
});
export type CreateInput = z.infer<typeof createSchema>;
```

- Export both the schema and the inferred type
- Use `z.coerce.number()` for query params (they arrive as strings)
- The `validate()` middleware mutates `req[target]` with the parsed value
- Target defaults to `'body'` — use `validate(schema, 'query')` or `validate(schema, 'params')` for others

### Resources (`*.resource.ts`)

```typescript
import { Resource } from '../../shared/resources/resource';

export class ItemResource extends Resource<Item> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      // Never expose sensitive fields (password_hash, etc.)
    };
  }
}
```

- Extend `Resource<T>` and implement `toArray()`
- Use `ItemResource.make(item)` for single items
- Use `ItemResource.collection(items)` for arrays
- Always strip sensitive fields (password_hash, internal IDs, etc.)

## Response Format (ACTUAL, not design doc)

**No `success` boolean. No `data` wrapper.** The actual code returns flat objects:

```json
// Success — resource directly
{ "id": 1, "email": "user@example.com", "displayName": "Sam", "role": "user" }

// Paginated list
{ "items": [...], "meta": { "page": 1, "perPage": 20, "total": 50, "totalPages": 3 } }

// Error — flat object
{ "message": "Invalid email or password", "code": "UNAUTHORIZED" }
```

The `server/src/shared/types/api-response.ts` file explicitly documents: "No `success` boolean. No `data` wrapper."

## Error Handling

Throw domain errors from controllers — the global `errorHandler` catches them:

| Error Class | Status | Code | Usage |
|---|---|---|---|
| `BadRequestError` | 400 | `BAD_REQUEST` | Generic bad request |
| `ValidationError` | 400 | `VALIDATION_ERROR` | Zod validation failure (has `details` field) |
| `UnauthorizedError` | 401 | `UNAUTHORIZED` | Missing/invalid session |
| `ForbiddenError` | 403 | `FORBIDDEN` | Insufficient permissions |
| `NotFoundError` | 404 | `NOT_FOUND` | Resource doesn't exist |
| `ConflictError` | 409 | `CONFLICT` | Duplicate resource |
| `BadGatewayError` | 502 | `BAD_GATEWAY` | Remote repo unreachable or returned a non-2xx response |
| `InternalError` | 500 | `INTERNAL_ERROR` | Unexpected errors |

Import from: `import { NotFoundError } from '@/shared/errors'`

The error handler also catches `ZodError` from the validate middleware and converts it to `ValidationError` with field-level details.

## Auth System

**Session-based** — cookie named `session`, 30-day lifetime, auto-refreshes at 15-day midpoint.

### How it works

1. `authenticate` middleware reads cookie → validates session token → sets `req.user` and `req.sessionId`
2. Session tokens are SHA-256 hashed before DB storage (DB leak ≠ session compromise)
3. Password hashing: `Bun.password` with Argon2id (memoryCost: 19456, timeCost: 2)
4. Session ID generation: `@oslojs/crypto/sha2` + `@oslojs/encoding` (Base32)

### Key functions (`server/src/auth/session.ts`)

- `createSession(userId)` → returns `{ session, token }`
- `validateSessionToken(token)` → returns `{ session, user, fresh }`
- `invalidateSession(sessionId)` — delete one session
- `invalidateAllSessions(userId)` — delete all sessions for a user

### Cookie helpers (`server/src/auth/cookie.ts`)

- `createSessionCookie(token)` → Set-Cookie header string
- `clearSessionCookie()` → Set-Cookie header to clear
- `parseSessionCookie(header)` → extract token from Cookie header

### Express Request augmentation (`server/src/middleware/auth.ts`)

```typescript
declare global {
  namespace Express {
    interface Request {
      user?: { id: number; email: string; displayName: string | null; role: string };
      sessionId?: string;
    }
  }
}
```

## Discord OAuth Login

OAuth 2.0 authorization code flow with Discord as the identity provider. Uses the `arctic` library for state/CSRF protection and PKCE. Session creation and login happen server-side; the browser never sees tokens.

### How it works

1. User clicks "Login with Discord" → `GET /api/v1/auth/discord` generates a state + PKCE code verifier, stores them in an HttpOnly cookie (`oauth_state`), and redirects to Discord's authorization URL.
2. Discord redirects back to `GET /api/v1/auth/discord/callback` with a `code` and `state`.
3. Server validates the state cookie (CSRF protection), exchanges the code for tokens, fetches the Discord user profile (`GET /users/@me`).
4. Server looks up the OAuth account, links to an existing user by email match, or creates a new user.
5. A session cookie is set and the user is redirected to the frontend.

If the user is already authenticated during the callback, Discord is linked to their existing account instead of creating a session.

### Environment variables (`server/src/config/env.ts`)

| Variable | Required | Description |
|---|---|---|
| `DISCORD_CLIENT_ID` | For OAuth | Application ID from Discord Developer Portal |
| `DISCORD_CLIENT_SECRET` | For OAuth | Client secret from Discord Developer Portal |
| `DISCORD_REDIRECT_URI` | For OAuth | Must match exactly what's registered in Discord (e.g. `http://localhost:3000/api/v1/auth/discord/callback`) |
| `FRONTEND_URL` | Yes | Where to redirect after OAuth flow completes |

OAuth is silently disabled if any of the three Discord vars are missing. `discordOAuthEnabled` is exported from `@/config` as a boolean.

### Routes (`server/src/modules/oauth/oauth.routes.ts`)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/auth/discord` | No | Redirects to Discord authorization URL |
| `GET` | `/api/v1/auth/discord/callback` | No | Handles Discord callback, creates session or links account |
| `GET` | `/api/v1/auth/discord/status` | Yes | Returns `{ linked: boolean }` |
| `DELETE` | `/api/v1/auth/discord` | Yes | Unlinks Discord account (revokes token, deletes row) |

### OAuth accounts table (`server/src/db/schema/oauth-accounts.ts`)

Separate from `users` because one user may have multiple OAuth providers in the future (Steam, etc.). Each row links one provider account to one local user.

| Column | Type | Notes |
|---|---|---|
| `id` | int autoincrement PK | |
| `user_id` | int FK → users.id | |
| `provider` | varchar(50) | e.g. `"discord"` |
| `provider_account_id` | varchar(255) | Discord's user ID (snowflake) |
| `access_token` | varchar(512) nullable | Stored for revocation on unlink |
| `refresh_token` | varchar(512) nullable | Currently unused by Discord scopes |
| `expires_at` | timestamp nullable | Token expiry |
| `created_at` / `updated_at` | timestamp | Standard |

Unique index on `(provider, provider_account_id)` prevents duplicate links.

### Discord Developer Portal setup

1. Go to [Discord Developer Portal](https://discord.com/developers/applications) → New Application.
2. Under **OAuth2** → **Redirects**, add your callback URL: `http://localhost:3000/api/v1/auth/discord/callback` (and the production URL when deploying).
3. Copy the **Application ID** → `DISCORD_CLIENT_ID`.
4. Copy the **Client Secret** → `DISCORD_CLIENT_SECRET`.
5. Set `DISCORD_REDIRECT_URI` to the same redirect URL you registered.
6. No bot scope needed — only `identify` and `email` are requested.

### Error redirects

The callback redirects to the frontend with query params on failure:
- `?error=discord_not_configured` — env vars missing
- `?error=discord_denied` — user canceled the Discord prompt
- `?error=invalid_callback` — missing code/state in query
- `?error=invalid_state` — CSRF state mismatch (expired cookie or tampered request)
- `?error=no_email` — Discord account has no email
- `?error=email_not_verified` — Discord email not verified (prevents account hijacking)
- `?error=oauth_error` — `OAuth2RequestError` during code exchange

### Gotchas

1. **`passwordHash` is nullable** — Users created via OAuth have `passwordHash: null`. They cannot log in with a password until one is set. This is by design.

2. **Email verification is required** — Unverified Discord emails are rejected. This prevents someone from registering a Discord account with another person's email to hijack their lanNexus2 account.

3. **Email collision links accounts** — If a user registers locally with `alice@example.com` and later logs in via Discord with the same email, the Discord account is linked to the existing user. No duplicate user is created.

4. **Unlink requires a password** — `DELETE /auth/discord` rejects the request if `passwordHash` is null. Users must set a password before unlinking, or they would be locked out with no way to log in.

5. **State cookie is base64url JSON** — The `oauth_state` cookie stores `{ state, codeVerifier }` as base64url-encoded JSON. It expires in 10 minutes. This is separate from the session cookie.

6. **Token revocation on unlink** — When unlinking, the stored access token is revoked via Discord's revoke endpoint. Failures are silently ignored (token may already be expired).

7. **`onConflictDoUpdate` for re-linking** — `insertOAuthAccount()` uses `onConflictDoUpdate` (SQLite's upsert) so re-linking after an unlink works without a unique constraint violation.

## Remote Repo Imports

The main server can register remote lanNexus2 repo APIs, browse their games, import one as a full local copy (metadata, images, nested game archive), and upload local games to or remove them from a repo. Every endpoint requires an authenticated **admin** session, and the browser never talks to the remote repo directly — the server proxies game lists, details, and images.

### Module layout (`server/src/modules/repos/`)

```
repos.routes.ts / repos.controller.ts / repos.validation.ts / repos.resource.ts
remote-aggregate.ts        # fetch every game from every repo (paging, caps, partial failures)
proxy.service.ts          # export a local game and upload/remove it on a repo (bearer auth)
importer/
  ├── remote-fetch.ts      # safeFetch, health checks, image URL rewriting
  ├── zip-extract.ts       # yauzl streaming extraction of images/ and archive/
  ├── manifest-map.ts      # remote manifest schema + local NewGame mapping
  └── importer.service.ts  # manifest -> download -> extract -> insert
```

### Routes (`server/src/modules/repos/repos.routes.ts`)

Mounted at `${API_PREFIX}/repos` in `server/src/app.ts`. All routes use `authenticate` + `authorize(role(ROLES.ADMIN))`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/repos` | Paginated list; supports `search` |
| `POST` | `/api/v1/repos` | Register `{ name, baseUrl, authToken? }` |
| `GET` | `/api/v1/repos/games` | Aggregated, paginated list of every game from every repo (paging per repo, 5000 cap, 60s deadline, per-repo status); registered before `/:id` |
| `GET` | `/api/v1/repos/:id` | Single repo |
| `PATCH` | `/api/v1/repos/:id` | Update name/baseUrl/authToken (omit `authToken` to keep it, `null` to clear) |
| `DELETE` | `/api/v1/repos/:id` | Delete repo (imported games keep their provenance columns) |
| `GET` | `/api/v1/repos/:id/health` | Probe remote `/health`; never throws on network failure |
| `GET` | `/api/v1/repos/:id/games` | Forward page/perPage/search/type/status to the remote repo; rewrite image URLs to the local proxy |
| `POST` | `/api/v1/repos/:id/games/upload` | Upload a local game to the repo; body `{ gameId }`; returns the remote game detail; registered before `/:id/games/:gameId` |
| `DELETE` | `/api/v1/repos/:id/games/:gameId` | Remove a game from the repo |
| `GET` | `/api/v1/repos/:id/games/:gameId` | Remote game detail |
| `GET` | `/api/v1/repos/:id/games/:gameId/images/:file` | Admin-only image proxy |
| `POST` | `/api/v1/repos/:id/games/:gameId/import` | Import a full local copy; returns the new `GameResource` |

`baseUrl` must be http(s), carry no credentials/query/hash, and has trailing slashes stripped.

### Import flow

1. Fetch and validate `GET {baseUrl}/games/{id}/manifest` (Zod, 1 MB cap); the manifest id must match the requested game.
2. Download `GET {baseUrl}/games/{id}/download` to a temp zip (size cap) and verify the ZIP magic bytes.
3. Stream-extract `images/*` and `archive/*` entries with `yauzl`; all other entries are ignored and nothing is buffered in memory.
4. Insert a fresh `games` row with a new UUID, mapping remote file names to local upload URLs.
5. On any failure, delete the partially written files and the temp zip.

### Repos table (`server/src/db/schema/repos.ts`)

| Column | Type | Notes |
|---|---|---|
| `id` | int autoincrement PK | |
| `name` | varchar(255) | Indexed |
| `base_url` | varchar(500) unique | Root URL of the remote repo service |
| `auth_token` | varchar(512) nullable | Bearer token the server sends for repo writes; never returned by the API |
| `created_at` / `updated_at` | timestamp | Standard |

`games.source_repo_id` (int) and `games.source_game_id` (varchar(64)) record where an imported game came from. There is deliberately no foreign key, so deleting a repo does not mutate imported game history; index `games_source_idx` covers lookups. `GameResource` exposes both fields.

### Per-repo auth token

- `repos.auth_token` stores the bearer token the server presents to the repo for writes. It is nullable: when it is null the repo must be open (no `REPO_AUTH_TOKEN` set on the repo service), and upload/remove fail with `BadRequestError` if no token is stored.
- The token is write-only through the API: `RepoResource` exposes `hasAuthToken: boolean` and never serializes the raw token. On update, omitting `authToken` keeps it and `null` clears it.
- `proxy.service.ts` sends it as `Authorization: Bearer <token>` for upload/remove. A `401`/`403` maps to `BadRequestError` ("Repository rejected the auth token") rather than echoing the upstream response.

### Environment variables (`server/src/config/env.ts`)

All are optional:

| Variable | Default | Description |
|---|---|---|
| `REPO_HTTP_TIMEOUT_MS` | 15000 | Timeout for list/detail/image/health requests |
| `REPO_UPLOAD_TIMEOUT_MS` | 1800000 | Timeout for uploading a local game to a repo |
| `REPO_UPLOAD_MAX_BYTES` | 536870912 | Max combined size of a local game's files for upload |
| `REPO_IMPORT_TIMEOUT_MS` | 1800000 | Timeout for the archive download |
| `REPO_IMPORT_MAX_BYTES` | 21474836480 | Max size of the downloaded export zip |
| `REPO_IMPORT_MAX_ENTRY_BYTES` | 5368709120 | Max decompressed size of a single zip entry |
| `REPO_IMPORT_MAX_TOTAL_BYTES` | 21474836480 | Max combined decompressed size across accepted entries |
| `REPO_IMPORT_MAX_ENTRIES` | 1000 | Max number of accepted zip entries |
| `REPO_SSRF_DENY_PRIVATE` | false | Block repo hosts that resolve to loopback/private/reserved addresses |

All of these are read from the process environment / `server/.env`; the defaults in the table apply when they are unset.

### Gotchas

1. **Imports always create a new game** — Every import generates a fresh UUID. There is no update-in-place or dedup path; importing the same remote game twice yields two local copies.
2. **No foreign key on provenance columns** — `source_repo_id`/`source_game_id` are plain columns, so repo deletion leaves imported games untouched.
3. **Image URLs are rewritten locally** — Remote `icon`/`logo`/etc. become `/api/v1/repos/:id/games/:gameId/images/:file` proxy URLs, so browsers never depend on the remote hostname (e.g. an internal service name) resolving.
4. **`safeFetch` follows redirects manually** — Each hop re-validates the host when `REPO_SSRF_DENY_PRIVATE` is true; max 3 redirects. It accepts method/body/headers and never follows a cross-origin redirect when an `authorization` header is present, so a repo cannot replay the token to an untrusted host.

## Game Finder

The game finder searches external game databases (RAWG, IGDB, SteamGridDB) for metadata and artwork to import games. All finder routes require an authenticated **admin** session. Providers are optional — one with no API key is skipped, and search degrades gracefully when a provider fails.

### Module layout (`server/src/modules/games/finder/`)

```
finder.service.ts   # provider registry, circuit breaker, search/import orchestration
types.ts            # FinderGame, FinderGameDetails, GameFinderProvider
merge.ts            # merge/dedupe/rank pure functions
providers/
  ├── rawg.ts          # RAWG search and details
  ├── igdb.ts          # IGDB search and details (Twitch OAuth2 client credentials)
  ├── steamgriddb.ts   # SteamGridDB search and artwork
  └── steam.ts         # Steam Store name to App ID lookup
```

The provider registry in `finder.service.ts` maps names to implementations: `rawg`, `igdb`, and `steamgriddb`. `SEARCH_PROVIDERS` lists the metadata providers queried during search (`rawg`, `igdb`) in priority order.

### Routes (`server/src/modules/games/games.routes.ts`)

Mounted at `${API_PREFIX}/games`. All finder routes use `authenticate` + `authorize(role(ROLES.ADMIN))`, except `/finder/status`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/games/finder/status` | Public. Returns which providers are configured (`{ rawg: true, igdb: false, steamgriddb: true }`) |
| `GET` | `/api/v1/games/finder/search` | Search all configured metadata providers; merged and ranked |
| `GET` | `/api/v1/games/finder/details/:provider/:externalId` | Details from a specific provider (`rawg` or `igdb`) |
| `GET` | `/api/v1/games/finder/details/:externalId` | Legacy RAWG-only details (numeric RAWG ID) |
| `GET` | `/api/v1/games/finder/steamgrid/search` | SteamGridDB search by name |
| `GET` | `/api/v1/games/finder/steam/search` | Steam Store search by name |
| `GET` | `/api/v1/games/finder/assets` | SteamGridDB artwork for a game ID |
| `POST` | `/api/v1/games/finder/import` | Import a game using provider metadata and artwork |
| `GET` | `/api/v1/games/finder/:gameId/icon` | SteamGridDB icon for a game ID |

### Search and merging

`GET /games/finder/search` queries every configured metadata provider in parallel with `Promise.allSettled`, so one provider failing does not fail the whole search. Results are merged and deduped by `merge.ts`:

1. Match by Steam App ID first.
2. Otherwise match by normalized name, but only when release dates are compatible (both missing or equal) so distinct games that share a title are not collapsed.
3. Rank by name relevance, then provider priority (RAWG before IGDB), then rating, then alphabetical. Results are capped at 10.

If every queried provider fails, the endpoint returns `502 BadGatewayError`; a partial failure only logs a warning. A provider returning an empty result is not treated as a failure.

### Import flow (`POST /games/finder/import`)

The body requires `rawgId` or `igdbId` (at least one) and accepts optional `sgdbId`, `steamAppId`, `assets` (selected artwork IDs), and an `overrides` object containing any field from `createGameSchema` except the provider IDs (`rawgId`, `igdbId`, `steamGridDbId`, `steamAppId`).

1. Reject duplicate imports by checking `games.rawgId` and `games.igdbId`.
2. Fetch details from RAWG when available, falling back to IGDB.
3. Download selected (or top) SteamGridDB artwork when `sgdbId` is present and the provider is configured. Artwork failures do not block the import.
4. Apply user overrides, insert the `games` row with a new UUID, and broadcast `game:created`.
5. On any failure, delete partially downloaded artwork.

### Circuit breaker

`finder.service.ts` keeps in-process circuit state per provider. After **2 consecutive failures** a provider is skipped for **60 seconds**. `getFinderDetails` fails fast with `BadGatewayError` while a provider is on cooldown. If every provider is on cooldown, search performs a half-open probe of one provider so a cooldown never permanently blocks recovery. Circuit state resets on restart.

### Environment variables (`server/src/config/env.ts`)

All are optional. A provider is only usable when its key(s) are present.

| Variable | Default | Description |
|---|---|---|
| `RAWG_API_KEY` | — | RAWG API key (https://rawg.io/apidocs) |
| `STEAMGRIDDB_API_KEY` | — | SteamGridDB API key (https://www.steamgriddb.com) |
| `IGDB_CLIENT_ID` | — | Twitch application client ID; enables IGDB finder metadata |
| `IGDB_CLIENT_SECRET` | — | Twitch application client secret |
| `IGDB_HTTP_TIMEOUT_MS` | 10000 | Timeout for IGDB API and token requests |
| `FINDER_HTTP_TIMEOUT_MS` | 5000 | Timeout for RAWG/SteamGridDB/Steam finder requests |

IGDB requires a Twitch developer application. Create one at https://dev.twitch.tv/console/apps and set **Client Type** to **Confidential** so a client secret can be generated. The OAuth2 client-credentials token is cached in-process and refreshed a few minutes before expiry; concurrent callers share one in-flight token request. The token URL carries the client secret, so token fetch errors are never surfaced to clients.

### Gotchas

1. **Provider IDs are strings** — IGDB IDs are numeric upstream but stored and compared as strings (`z.string().max(50)`).
2. **Legacy details route stays RAWG-only** — `/finder/details/:externalId` validates a numeric RAWG ID; use `/finder/details/:provider/:externalId` for IGDB.
3. **Artwork is optional** — SteamGridDB outages are swallowed during import, and downloaded artwork that is later overridden is deleted.
4. **Circuit state is in-process** — restarting the server clears the cooldown.

## Permission System

Laravel Gates-style: plain functions `(user, ...context) => boolean | Promise<boolean>`.

### Usage in routes

```typescript
import { authorize } from '@/shared/permissions/authorize';
import { role, ROLES } from '@/shared/permissions';

// Admin-only route
const adminOnly = authorize(role(ROLES.ADMIN));
myRouter.post('/', authenticate, adminOnly, validate(schema), controller);
```

### Roles

```typescript
import { ROLES } from '@/shared/permissions';
// ROLES.USER = 'user'
// ROLES.MODERATOR = 'moderator'  
// ROLES.ADMIN = 'admin'
```

`role(minRole)` — checks if user has at least the given role (hierarchy: admin > moderator > user)

### Composers

- `anyOf(...perms)` — passes if ANY pass (short-circuits)
- `allOf(...perms)` — passes if ALL pass (short-circuits)
- `not(perm)` — inverts a permission

### Defining custom permissions

```typescript
import type { Permission } from '@/shared/permissions';
import { ROLES } from '@/shared/permissions';

export const canManageGames: Permission = (user) => {
  return user.role === ROLES.ADMIN;
};
```

## Database

SQLite via Bun's built-in `bun:sqlite` driver, accessed through Drizzle ORM. There is no database server to run — the database is a single file on disk.

### Connection

```typescript
import { db } from '@/db/client';  // Drizzle instance singleton
```

`server/src/db/client.ts` opens the SQLite file, applies pragmas (`journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 5000`), creates the Drizzle instance, and applies pending migrations on startup. Files are created with owner-only permissions (0600 for the DB, 0700 for its directory).

### Database file

- Default: `server/data/lannexus2.db`
- Configurable via `DATABASE_PATH` (relative paths resolve against `server/`; `:memory:` is supported)
- Migrations are applied automatically at server start, so a fresh checkout only needs `bun run dev`

### Schema files (`server/src/db/schema/`)

- `users.ts` — `users` table (id, email, passwordHash, displayName, role, createdAt, updatedAt)
- `sessions.ts` — `sessions` table (id, userId, expiresAt)
- `games.ts` — `games` table (UUID id, name, description, images, type, status, needsKey, executable(s), steamGridDbId/steamAppId/rawgId/igdbId, sourceRepoId/sourceGameId, timestamps)
- `repos.ts` — `repos` table (id, name, baseUrl, authToken, timestamps)
- `index.ts` — barrel export of all schemas + types

The `igdb_id` column was added by migration `0002_classy_namorita.sql` and is exposed as `igdbId` in `GameResource`, `SerializedGame` (`server/src/ws/events.ts`), and the client `Game` type. The remote repo manifest schema (`server/src/modules/repos/importer/manifest-map.ts`) also accepts `igdbId`.

### Schema conventions

- Use `sqliteTable`, `integer`, `text` from `drizzle-orm/sqlite-core`
- Auto-increment PK: `integer('id').primaryKey({ autoIncrement: true })`
- Strings: `text('name')`; booleans: `integer('flag', { mode: 'boolean' })`; JSON: `text('data', { mode: 'json' })`; dates: `integer('created_at', { mode: 'timestamp' })`
- Timestamps: `.$defaultFn(() => new Date())` for createdAt, `.$onUpdateFn(() => new Date())` for updatedAt
- Types exported as `typeof table.$inferSelect` and `typeof table.$inferInsert`
- Games use UUID `text(36)` as primary key (generated with `crypto.randomUUID()`)

### Drizzle queries

```typescript
import { eq, and, like, sql } from 'drizzle-orm';

// Select with where
const [rows] = await db.select().from(games).where(eq(games.id, id)).limit(1);

// Insert — use .returning() to get the generated id
const [user] = await db.insert(users).values({ email, passwordHash }).returning({ id: users.id });

// Update
await db.update(games).set(input).where(eq(games.id, id));

// Delete
await db.delete(games).where(eq(games.id, id));

// Count with raw SQL
const [row] = await db.select({ total: sql<number>`count(*)` }).from(games).where(whereClause);
```

SQLite-specific differences from MySQL Drizzle:

- Inserts use `.returning()` instead of `result.insertId`
- `onDuplicateKeyUpdate` is `onConflictDoUpdate`
- Duration math uses `strftime('%s','now')` instead of `TIMESTAMPDIFF`/`NOW()`
- All `like()` searches go through `server/src/shared/utils/like.ts`, which escapes `%`, `_`, and `\` and adds an explicit `ESCAPE '\'`

### Migrations

- `bun run db:generate` — generate SQL migration files into `server/src/db/migrations/`
- `bun run db:migrate` — apply pending migrations manually (`server/src/db/migrate.ts`)
- Migrations are also applied automatically on server start
- `drizzle-kit push` and `drizzle-kit studio` do NOT work with `bun:sqlite` and were removed

## Config

```typescript
import { env } from '@/config';
// env.PORT, env.API_PREFIX, env.DATABASE_PATH, env.APP_ROOT, etc.
```

Validated with Zod at startup, frozen with `Object.freeze()`. Missing/invalid env vars cause immediate process exit with clear error message.

## Uploads

```typescript
import { uploadImage, UPLOAD_BASE_URL } from '@/middleware/upload';
```

- Multer disk storage to `server/public/uploads/games/`
- Allowed: JPEG, PNG, WebP, GIF (5MB max)
- Files named with `crypto.randomUUID()` + original extension
- Served statically at `/uploads` via Express static middleware
- `UPLOAD_BASE_URL = '/uploads/games'`
- Upload and static paths resolve against `APP_ROOT` (exported from `@/config`), not `process.cwd()`

## Client (Vue 3 + Pinia)

### API layer

```typescript
// client/src/api/axios.ts
export const api = axios.create({ baseURL: '/api/v1', withCredentials: true });
```

All API functions are in `client/src/api/` — `auth.ts`, `games.ts`, `repos.ts`. The `Game` type includes `sourceRepoId`/`sourceGameId` provenance fields and `igdbId`. The `FinderGame` type carries `rawgId`, `igdbId`, and `steamAppId`; `provider` identifies the source (`'rawg'` or `'igdb'`). Shared formatting helpers live in `client/src/utils/format.ts` (`formatBytes`, `formatDate`).

### Stores

- `client/src/stores/auth.ts` — `useAuthStore()` with user state, login/register/logout
- `client/src/stores/games.ts` — `useGamesStore()` with games list, CRUD, pagination
- `client/src/stores/repos.ts` — `useReposStore()` with registered repos, health checks, remote game browsing, and imports

### Routing

Standard Vue Router with lazy-loaded routes:
- `/` — Home
- `/login` — Login
- `/games` — Games list
- `/games/:id` — Game detail
- `/games/:id/edit` — Game edit
- `/repos` — Registered remote repositories (admin)
- `/repos/new`, `/repos/:id/edit` — Repo form (admin)
- `/repos/:id/games` — Remote game browser with import, upload, and remove (admin)

### Game finder UI

- `client/src/views/FindGameView.vue` fetches details from the selected game's canonical provider and falls back to the other provider (`rawg` or `igdb`) when the canonical one fails.
- `client/src/components/GameForm.vue` has an `igdbId` field and a `submitLabel` prop for custom submit button text.

### Repo UI

- `client/src/views/RepoGamesView.vue` (`/repos/:id/games`) shows an "Upload Game" button and a per-card Remove button only when the repo has a stored token (`hasAuthToken`). The upload modal searches the local library; remove asks for confirmation.
- `client/src/views/RepoFormView.vue` has an "Upload Token" password field and, on edit, a "Remove saved token" checkbox. The token is never returned by the API, so the field always starts blank.

### Dev proxy

Vite proxy in `vite.config.ts`:
- `/api` → `http://localhost:3000`
- `/uploads` → `http://localhost:3000`
- `/ws` → `ws://localhost:3000`

## Running the App

The project runs as three plain processes — no containers.

### Services

| Service | Directory | Port | Description |
|---|---|---|---|
| `app` | `server/` | 3000 | Express API — hot-reloads via `bun --hot run src/server.ts`, auto-migrates on start |
| `client` | `client/` | 5173 | Vue 3 frontend with the Vite dev server; proxies `/api`, `/uploads`, `/ws` to `http://localhost:3000` |
| `repo` | `repo/` | 4000 | Standalone game-repo service (Bun + Hono + SQLite) — JSON API only |

### How it works

- Each service runs directly on the host with its own package manager: `bun` for `server/` and `repo/`, `npm` for `client/`.
- The API opens `server/data/lannexus2.db` (SQLite) and applies pending migrations on startup.
- The client's Vite dev server proxies `/api`, `/uploads`, and `/ws` to `http://localhost:3000`.
- The repo service serves its JSON API under `/games`. It has no HTML interface; game archives are uploaded, listed, downloaded, renamed, and deleted through the API. Write endpoints can require a bearer token (`REPO_AUTH_TOKEN`); reads stay public.

### Environment variables

Configured in `server/.env` (Bun loads it automatically). Key variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | 3000 | API port |
| `API_PREFIX` | `/api/v1` | API route prefix |
| `DATABASE_PATH` | `./data/lannexus2.db` | SQLite file path (relative to `server/`); `:memory:` is supported |
| `APP_URL` | `http://localhost:5173` | Canonical public URL. `FRONTEND_URL`, `CORS_ORIGIN`, and `DISCORD_REDIRECT_URI` are derived from it when left blank |
| `CORS_ORIGIN` | _(derived from `APP_URL`)_ | Allowed CORS origin |
| `LOG_LEVEL` | `debug` | Server log level |
| `RAWG_API_KEY` | — | RAWG API key for game finder metadata (https://rawg.io/apidocs) |
| `STEAMGRIDDB_API_KEY` | — | SteamGridDB API key for finder artwork (https://www.steamgriddb.com) |
| `IGDB_CLIENT_ID` | — | Twitch application client ID; enables IGDB finder metadata |
| `IGDB_CLIENT_SECRET` | — | Twitch application client secret (Client Type: Confidential) |
| `IGDB_HTTP_TIMEOUT_MS` | `10000` | Timeout for IGDB API/token requests |
| `FINDER_HTTP_TIMEOUT_MS` | `5000` | Timeout for RAWG/SteamGridDB/Steam finder requests |
| `REPO_HTTP_TIMEOUT_MS` | `15000` | Timeout for remote repo list/detail/image/health requests |
| `REPO_UPLOAD_TIMEOUT_MS` | `1800000` | Timeout for uploading a local game to a repo |
| `REPO_UPLOAD_MAX_BYTES` | `536870912` | Max combined size of a local game's files for upload |
| `REPO_IMPORT_TIMEOUT_MS` | `1800000` | Timeout for the remote archive download |
| `REPO_IMPORT_MAX_BYTES` | `21474836480` | Max size of a downloaded export zip |
| `REPO_IMPORT_MAX_ENTRY_BYTES` | `5368709120` | Max decompressed size of one zip entry |
| `REPO_IMPORT_MAX_TOTAL_BYTES` | `21474836480` | Max combined decompressed size across accepted entries |
| `REPO_IMPORT_MAX_ENTRIES` | `1000` | Max number of accepted zip entries |
| `REPO_SSRF_DENY_PRIVATE` | `false` | Block repo hosts that resolve to private/reserved addresses |

### First-time setup

```bash
# Terminal 1 — API
cd server && bun install && bun run dev

# Terminal 2 — web client
cd client && npm install && npm run dev

# Terminal 3 — game repo (optional)
cd repo && bun install && bun run dev
```

Open `http://localhost:5173`.

### LAN access

There is no mDNS/Avahi responder. Vite binds to `0.0.0.0`, so other devices on the LAN reach the app at `http://<host-ip>:5173` (the client proxy then talks to the API on `localhost:3000` of the host). `.local` hostnames are no longer advertised; use the host's IP address.

When using Discord login, register the callback URL that matches how you reach the server, e.g. `http://<host-ip>:3000/api/v1/auth/discord/callback` in the Discord Developer Portal.

### Gotchas

1. **`node_modules` are installed per-service** — run `bun install` in `server/` and `repo/`, `npm install` in `client/`. There are no container-managed dependency volumes.
2. **Schema changes need migrations** — after modifying schema files in `server/src/db/schema/`, run `bun run db:generate` and commit the generated SQL. `bun run db:migrate` applies pending migrations, and the server also auto-migrates on start.
3. **SQLite is a file, not a server** — stop the app before touching the DB file directly. Back it up by copying `server/data/lannexus2.db` (plus `-wal`/`-shm` if present) while the app is stopped.

## Scripts Quick Reference

Run from `server/`:

| Command | Purpose |
|---|---|
| `bun run dev` | Hot-reload dev server (auto-migrates on start) |
| `bun run start` | Run the server without hot reload |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | Run tests with bun test |
| `bun run db:generate` | Generate migration SQL into `src/db/migrations/` |
| `bun run db:migrate` | Apply pending migrations |

## Gotchas & Non-Obvious Patterns

1. **`createAsyncRouter()` is required** — If you use plain `express.Router()`, handlers must manually call `res.json()` and catch errors. Always use `createAsyncRouter()`.

2. **204 status** — Call `res.status(204)` for DELETE/logout. The router detects 204 and calls `res.end()` instead of `res.json()`.

3. **Errors go to global handler** — Never wrap controller logic in try/catch unless you're doing something specific. Just throw; the error middleware handles it.

4. **Zod coerce for query params** — Query strings arrive as strings. Use `z.coerce.number()` not `z.number()` for numeric query params.

5. **`req.body` is already parsed** — The `validate()` middleware replaces `req.body` with the Zod-parsed value. Cast it with `as MyInputType`.

6. **`req.user` is typed via global augmentation** — The type comes from `server/src/middleware/auth.ts`'s `declare global` block, not from a separate type file.

7. **Session token is hashed before DB storage** — The raw token goes in the cookie. Only the SHA-256 hash goes in the database. `hashToken()` before any DB operation.

8. **Password hashing uses Bun built-in** — `Bun.password.hash()` with Argon2id. No bcrypt/argon2 npm packages needed.

9. **Inserts use `.returning()`** — SQLite Drizzle does not expose `result.insertId`. Use `const [row] = await db.insert(...).values(...).returning({ id: table.id })`.

10. **`onConflictDoUpdate`, not `onDuplicateKeyUpdate`** — SQLite's upsert syntax maps to `onConflictDoUpdate` in Drizzle.

11. **Use `strftime('%s','now')` for time math** — there is no `NOW()` or `TIMESTAMPDIFF`.

12. **`like()` must escape** — always go through `server/src/shared/utils/like.ts`, which escapes `%`, `_`, and `\` and adds `ESCAPE '\'`.

13. **No `db:push` / `db:studio`** — `drizzle-kit push` and `studio` do not work with `bun:sqlite`. Use `db:generate` + `db:migrate`.

14. **`noUncheckedIndexedAccess` is on** — Array index access returns `T | undefined`. Always check `.length > 0` or use optional chaining.

## Adding a New Module (Step-by-Step)

1. Create `server/src/modules/<name>/` directory
2. Define DB table in `server/src/db/schema/<name>.ts`, export from `schema/index.ts`
3. Create `<name>.validation.ts` with Zod schemas
4. Create `<name>.resource.ts` extending `Resource<T>`
5. Create `<name>.controller.ts` with async handler functions
6. Create `<name>.routes.ts` using `createAsyncRouter()`
7. Register router in `server/src/app.ts` with `app.use(env.API_PREFIX + '/<path>', router)`
8. Run `bun run db:generate` to create a migration, then `bun run db:migrate` to apply it
