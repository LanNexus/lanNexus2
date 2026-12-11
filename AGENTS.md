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

The first account with an email (password signup or verified Discord signup) is assigned the admin role. Anonymous desktop player accounts do not count toward this initial account, and later signups receive the user role.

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

### Integration settings

**Admin > Integrations** stores optional Discord and Game Finder credentials in
SQLite. The first administrator sees this page on sign-in and can save or skip.
The admin-only `GET` and `PATCH /api/v1/admin/integrations` never return secrets.
Omitted settings stay unchanged; `null` clears a value. Legacy environment
values are copied once when creating the settings row.

Discord is enabled when its Application ID and Client Secret are saved. The
optional callback override must match the redirect registered with Discord;
the default is derived from `APP_URL` and `API_PREFIX` (using the API `PORT`
for the Vite development origin). `FRONTEND_URL` still controls where web
authentication redirects afterward.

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
2. Under **OAuth2** → **Redirects**, add your callback URL: `http://localhost/api/v1/auth/discord/callback` (and the production URL when deploying).
3. Paste the **Application ID** and **Client Secret** into **Admin > Integrations**.
4. If overriding the callback URL, enter the same redirect URL you registered.
5. No bot scope needed — only `identify` and `email` are requested.

### Error redirects

The callback redirects to the frontend with query params on failure:
- `?error=discord_not_configured` — Discord credentials are missing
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

The main server can register remote lanNexus2 repo APIs, browse their games and game servers, import one as a full local copy (metadata, images, nested game archive, or server archive and configs), and upload local games or servers to or remove them from a repo. Every endpoint requires an authenticated **admin** session, and the browser never talks to the remote repo directly — the server proxies game lists, details, and images.

### Module layout (`server/src/modules/repos/`)

```
repos.routes.ts / repos.controller.ts / repos.validation.ts / repos.resource.ts
repos.servers.validation.ts / repos.servers.controller.ts
remote-aggregate.ts        # fetch every game from every repo (paging, caps, partial failures)
proxy.service.ts          # export a local game and upload/remove it on a repo (bearer auth)
servers.proxy.ts          # export a local server and upload/remove it on a repo (bearer auth)
importer/
  ├── remote-fetch.ts           # safeFetch, health checks, image URL rewriting
  ├── zip-extract.ts            # yauzl streaming extraction of images/ and archive/
  ├── manifest-map.ts           # remote manifest schema + local NewGame mapping
  ├── importer.service.ts       # manifest -> download -> extract -> insert
  ├── servers.manifest-map.ts   # remote server manifest schema + id normalization
  └── servers.importer.ts       # manifest -> download -> importServerFromPath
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
| `POST` | `/api/v1/repos/:id/games/upload-jobs` | Start a background game upload; body `{ gameId }`; returns `202` with `{ instanceId, job }` |
| `GET` | `/api/v1/repos/:id/games/upload-jobs` | Snapshot of retained game upload jobs for this repo; returns `{ instanceId, items }` |
| `GET` | `/api/v1/repos/:id/upload-jobs` | Snapshot of retained game and server upload jobs for this repo; returns `{ instanceId, items }` |
| `DELETE` | `/api/v1/repos/:id/games/:gameId` | Remove a game from the repo |
| `GET` | `/api/v1/repos/:id/games/:gameId` | Remote game detail |
| `GET` | `/api/v1/repos/:id/games/:gameId/images/:file` | Admin-only image proxy |
| `POST` | `/api/v1/repos/:id/games/:gameId/import` | Import a full local copy; returns the new `GameResource` |
| `GET` | `/api/v1/repos/:id/servers` | Forward page/perPage/search/gameId to the remote repo |
| `POST` | `/api/v1/repos/:id/servers/upload` | Upload a local server to the repo; body `{ serverId }`; returns the remote server detail; registered before `/:id/servers/:serverId` |
| `POST` | `/api/v1/repos/:id/servers/upload-jobs` | Start a background server upload; body `{ serverId }`; returns `202` with `{ instanceId, job }` |
| `DELETE` | `/api/v1/repos/:id/servers/:serverId` | Remove a server from the repo |
| `GET` | `/api/v1/repos/:id/servers/:serverId` | Remote server detail |
| `POST` | `/api/v1/repos/:id/servers/:serverId/import` | Import a full local copy; returns the new `ServerResource` |

`baseUrl` must be http(s), carry no credentials/query/hash, and has trailing slashes stripped.

### Background game and server uploads

Accepted uploads continue after browser navigation, refresh, or closure.
The repository game and server lists show pending uploads and reload the job snapshot on
reconnect. Admin-only `repo:upload:updated` (games) and
`repo:server-upload:updated` (servers) WebSocket events carry
`{ instanceId, job }`. Jobs have status `running`, `succeeded`, or `failed`, with
phases `preparing`, `uploading`, and `finalizing`. The progress bar starts at
zero while checking files, then counts bytes written against the calculated
ZIP64 size. During upload it counts outgoing multipart body bytes against the
staged size. Each measured phase can report an ETA. Finalizing waits for the
repository to confirm the upload.

Admission is immediate against the shared two-transfer limit (`503` when full),
with active uploads deduplicated by repository, kind, local ID, and publication target. There is no queue or automatic
retry. Up to 100 jobs are retained in process memory. An API restart loses job
history and does not resume uploads; the remote commit may be uncertain, so
check the repository before retrying.

Both synchronous and job upload bodies optionally accept `target: { itemId,
generation, expectedLatestRevision }` to publish a new version of an existing
repo item. `itemId` is a 1-64 character repository ID using letters, digits,
underscore or hyphen; `generation` is a lowercase UUIDv4; the revision is a
positive safe integer. The generated ZIP manifest uses `itemId`, while local IDs,
attachments and records remain unchanged. The repo checks the generation and
latest revision atomically. An upstream `409` becomes a synchronous conflict or
a failed job with `error.code: "CONFLICT"` and `outcomeUnknown: false`. Jobs
include their target in snapshots and events. Omitting `target` retains normal
upload behavior. Publication has no web client controls yet.

The synchronous `/games/upload` and `/servers/upload` endpoints still return
the remote detail. Upload progress does not change streaming, temporary-disk
requirements, size caps, or deadlines.

### Import flow

Game and server repo imports first request the revision list. A list 404 falls
back to the legacy endpoints, with revision provenance null. Other list errors
fail the import. When a revision is available, both synchronous and background
imports pin its generation, revision, SHA-256 and size, fetch only its immutable
manifest and download, verify the streamed bytes and compare the complete
embedded JSON manifest before committing provenance with the imported record
and attachments. A later revision 404 fails rather than falling back. The
initial 404 cannot distinguish an old repo from a missing item; the legacy
manifest request still checks whether that item exists.

The admin history UI can start a background import with `selectedRevision`:
`{ generation, revision, sha256, size }`. Compatibility preflight accepts the
same fields as query parameters and checks the selected immutable manifest.
Both preflight and job compare the selection with the current generation and
canonical history in at most two list requests; they never fall back to latest
or legacy for a selected revision. Job snapshots and events include the
selection. Identical running selections deduplicate; a different selection or
an ordinary import of the same item conflicts until the active job finishes.
Synchronous imports remain latest-only.

1. Fetch and validate the selected revision manifest, or legacy `GET {baseUrl}/games/{id}/manifest` (Zod, 1 MB cap); the manifest id must match the requested game.
2. Download the corresponding revision ZIP, or legacy `GET {baseUrl}/games/{id}/download`, to a temp zip (size cap) and verify the ZIP magic bytes.
3. Stream-extract `images/*` and `archive/*` entries with `yauzl`; all other entries are ignored and nothing is buffered in memory.
4. Insert a fresh `games` row with a new UUID, mapping remote file names to local upload URLs.
5. On any failure, delete the partially written files and the temp zip.

Game exports and game repo uploads bundle every referenced artwork file under
`images/`, including downloads of legacy external artwork references. Missing
local artwork or unfetchable external artwork fails the operation rather than
leaving an external image dependency in the manifest. Importing older repo
archives downloads external artwork references into local uploads before saving
the new game; download failures fail the import. This does not bulk-repair
existing imports or rewrite archives already uploaded to a repo.

### Server import and upload flow

`POST /repos/:id/servers/:serverId/import`:

1. Fetch and validate `GET {baseUrl}/servers/{id}/manifest` (Zod, 1 MB cap); the manifest id must match the requested server (numeric ids are compared as strings).
2. Download `GET {baseUrl}/servers/{id}/download` to a temp zip, capped at `REPO_IMPORT_MAX_BYTES`, and verify the ZIP magic bytes.
3. Call `importServerFromPath` from `servers.export.ts` with `agentIdMode: 'ignore'` (always unassigned), the repo/server provenance, and the `REPO_IMPORT_MAX_ENTRY_BYTES` / `REPO_IMPORT_MAX_TOTAL_BYTES` extraction budgets. The ZIP also must fit `SERVER_IMPORT_MAX_BYTES`. `yauzl` streams files to disk without buffering the whole archive. The game is resolved by `gameId`, falling back to `game_name`; the import fails when the game is missing locally.
4. Insert a fresh `servers` row and broadcast `server:created`. On any failure, delete the temp zip.

`POST /repos/:id/servers/upload` stages a streaming ZIP64 export (archive + configs + `game-server.json`) to a temporary file, enforces `REPO_UPLOAD_MAX_BYTES` on the outer ZIP, then streams a file-backed multipart POST to the repo; `DELETE /repos/:id/servers/:serverId` removes it. Both use the per-repo bearer token like the game routes. Game repo uploads use the same staging path; neither buffers the whole archive in memory.

### Repos table (`server/src/db/schema/repos.ts`)

| Column | Type | Notes |
|---|---|---|
| `id` | int autoincrement PK | |
| `name` | varchar(255) | Indexed |
| `base_url` | varchar(500) unique | Root URL of the remote repo service |
| `auth_token` | varchar(512) nullable | Bearer token the server sends for repo writes; never returned by the API |
| `created_at` / `updated_at` | timestamp | Standard |

`games.source_repo_id` (int) and `games.source_game_id` (varchar(64)) record where an imported game came from. There is deliberately no foreign key, so deleting a repo does not mutate imported game history; index `games_source_idx` covers lookups. `GameResource` exposes both fields.

`servers.source_repo_id` (int) and `servers.source_server_id` (text) record where an imported server came from, added by migration `0006_superb_forge.sql` with the same no-FK treatment and index `servers_source_idx`. `ServerResource` and the `server:created` WebSocket event expose both fields.

### Per-repo auth token

- `repos.auth_token` stores the bearer token the server presents to the repo for writes. It is nullable: when it is null the repo must be open (no `REPO_AUTH_TOKEN` set on the repo service), and upload/remove fail with `BadRequestError` if no token is stored.
- The token is write-only through the API: `RepoResource` exposes `hasAuthToken: boolean` and never serializes the raw token. On update, omitting `authToken` keeps it and `null` clears it.
- `proxy.service.ts` sends it as `Authorization: Bearer <token>` for upload/remove. A `401`/`403` maps to `BadRequestError` ("Repository rejected the auth token") rather than echoing the upstream response.

### Environment variables (`server/src/config/env.ts`)

All are optional:

| Variable | Default | Description |
|---|---|---|
| `REPO_HTTP_TIMEOUT_MS` | 15000 | Timeout for list/detail/image/health requests |
| `REPO_UPLOAD_TIMEOUT_MS` | 21600000 | Export staging and repo upload deadline (6 hours) |
| `REPO_UPLOAD_MAX_BYTES` | 68719476736 | Max outer game/server export ZIP size for upload (64 GiB) |
| `REPO_IMPORT_TIMEOUT_MS` | 21600000 | Repo import deadline, including download and extraction (6 hours) |
| `REPO_IMPORT_MAX_BYTES` | 68719476736 | Max downloaded outer export ZIP size (64 GiB) |
| `REPO_IMPORT_MAX_ENTRY_BYTES` | 68719476736 | Max decompressed size of a single ZIP entry (64 GiB); nested server archives also obey `ARCHIVE_UPLOAD_MAX_BYTES` |
| `REPO_IMPORT_MAX_TOTAL_BYTES` | 68719476736 | Max combined decompressed size (64 GiB) |
| `REPO_IMPORT_MAX_ENTRIES` | 1000 | Max scanned ZIP records, including skipped entries and directories |
| `REPO_SSRF_DENY_PRIVATE` | false | Block repo hosts that resolve to loopback/private/reserved addresses |

All of these are read from the process environment / `server/.env`; the defaults in the table apply when they are unset.

Game and server exports include `appVersion`, the exporting main application's
package version, not the standalone repo service version. Before a repository
import, the web client checks the remote manifest using admin-only
`GET /repos/:id/games/:gameId/compatibility` or
`GET /repos/:id/servers/:serverId/compatibility`. An older major reports
`too_old`; a newer major or newer minor reports `newer`; patch differences and
older minors within the same major are compatible. Missing, invalid, or
prerelease versions report `unknown`. Warnings require confirmation in the UI,
but are advisory: API imports are not blocked, direct ZIP imports do not have a
preflight, and a repository item can change after the check.

### Gotchas

1. **Imports always create a new game** — Every import generates a fresh UUID. There is no update-in-place or dedup path; importing the same remote game twice yields two local copies.
2. **No foreign key on provenance columns** — `source_repo_id`/`source_game_id` are plain columns, so repo deletion leaves imported games untouched.
3. **Image URLs are rewritten locally** — Remote `icon`/`logo`/etc. become `/api/v1/repos/:id/games/:gameId/images/:file` proxy URLs, so browsers never depend on the remote hostname (e.g. an internal service name) resolving.
4. **`safeFetch` follows redirects manually** — Each hop re-validates the host when `REPO_SSRF_DENY_PRIVATE` is true; max 3 redirects. It accepts method/body/headers and never follows a cross-origin redirect when an `authorization` header is present, so a repo cannot replay the token to an untrusted host.
5. **Server ids are only unique per exporting instance** — The exported manifest id is an auto-increment integer on the source host, normalized to a string by the repo. Two different lanNexus2 instances can export servers with the same id, so a repo keyed by id holds one or the other, not both.
6. **Server imports stream, but limits remain independent** — downloads obey `REPO_IMPORT_MAX_BYTES`, server export ZIPs also obey `SERVER_IMPORT_MAX_BYTES`, and extraction uses the repo per-entry/aggregate budgets. Nested server archives additionally obey `ARCHIVE_UPLOAD_MAX_BYTES`; `game-server.json` remains capped at 1,000,000 bytes. There is no old in-memory `min(import, upload)` cap.
7. **Remote imports create a fresh, unassigned server** — `importServerFromPath` runs with `agentIdMode: 'ignore'`; remote agent ids are meaningless locally.
8. **Server import fails without the linked game** — The game is resolved by `gameId` then `game_name`; if neither matches a local game, the import throws `BadRequestError`.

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
4. Apply user overrides, downloading supplied external artwork URLs to local uploads; failures in explicitly supplied artwork fail the import. Insert the `games` row with a new UUID and broadcast `game:created`.
5. On any failure, delete partially downloaded artwork.

### Circuit breaker

`finder.service.ts` keeps in-process circuit state per provider. After **2 consecutive failures** a provider is skipped for **60 seconds**. `getFinderDetails` fails fast with `BadGatewayError` while a provider is on cooldown. If every provider is on cooldown, search performs a half-open probe of one provider so a cooldown never permanently blocks recovery. Circuit state resets on restart.

### Environment variables (`server/src/config/env.ts`)

Credentials are optional and managed under **Admin > Integrations**. Each
provider is usable when its credentials are present. Timeouts remain in the environment.

| Variable | Default | Description |
|---|---|---|
| `IGDB_HTTP_TIMEOUT_MS` | 10000 | Timeout for IGDB API and token requests |
| `FINDER_HTTP_TIMEOUT_MS` | 5000 | Timeout for RAWG/SteamGridDB/Steam finder requests |

IGDB requires a Twitch developer application. Create one at https://dev.twitch.tv/console/apps and set **Client Type** to **Confidential** so a client secret can be generated. The OAuth2 client-credentials token is cached in-process and refreshed a few minutes before expiry; concurrent callers share one in-flight token request. The token URL carries the client secret, so token fetch errors are never surfaced to clients.

### Gotchas

1. **Provider IDs are strings** — IGDB IDs are numeric upstream but stored and compared as strings (`z.string().max(50)`).
2. **Legacy details route stays RAWG-only** — `/finder/details/:externalId` validates a numeric RAWG ID; use `/finder/details/:provider/:externalId` for IGDB.
3. **Provider artwork is optional** — SteamGridDB outages are swallowed during import, and downloaded artwork that is later overridden is deleted. Explicit artwork URL overrides must download successfully; they are not silently ignored.
4. **Circuit state is in-process** — restarting the server clears the cooldown.

## mDNS/DNS-SD Responder

The API advertises `<MDNS_HOSTNAME>.<MDNS_DOMAIN>` (default `lannexus.local`) on the LAN with a pure-Bun `node:dgram` responder — no Avahi, systemd-resolved, separate service, or shelling out. Enabled by default; `MDNS_ENABLED=false` opts out.

### Module layout (`server/src/discovery/mdns/`)

```
dns-codec.ts     # DNS message encode/decode and record builders
interface.ts     # interface enumeration/selection and container detection
constants.ts     # port, group, TTL, announce, rate-limit, and size limits
responder.ts     # socket lifecycle, query handling, announcements, conflicts
index.ts         # public exports
```

`server/src/server.ts` starts the responder after the HTTP listener and closes it on server shutdown. Startup failures are logged as a warning; the HTTP API keeps running.

### Behavior

- Binds UDP `0.0.0.0:5353` with `reuseAddr`, joins multicast `224.0.0.251` on the selected interface, and sends three startup announcements one second apart (TTL 120) plus a best-effort TTL-0 goodbye on close.
- Selects the physical LAN interface: the default-route interface is preferred only when it is physical, so a VPN/tunnel default route is deprioritized. `MDNS_INTERFACE` overrides by name or IPv4 address; invalid values warn and fall back to auto-selection.
- Answers A/PTR/SRV/TXT queries only for its own names, including the optional `_http._tcp` DNS-SD records. Known-answer suppression, per-source and global rate limits, and caps on answered questions (4), answers (8), and response size (1232 bytes) bound replies.
- Non-`local` `MDNS_DOMAIN` values warn because OS mDNS resolvers only resolve `.local`.

### Gotchas

1. **IPv4 only** — no AAAA records, and there is no TCP `5353` listener.
2. **No full RFC 6762 state machine** — no probe/announce conflict resolution; two instances with the same `MDNS_HOSTNAME` both answer. Passive conflict detection only logs a warning.
3. **macOS may already own UDP 5353** — `mDNSResponder` can prevent binding.
4. **Docker bridge networks block multicast** — use `network_mode: host` or a macvlan network, or set `MDNS_INTERFACE`; the responder warns when it selects a container bridge interface.
5. **`MDNS_SERVICE_PORT` is the advertised SRV port** — defaults to `5173` for source runs and to `PORT` for packaged builds.
6. **Firewall** — allow inbound UDP `5353` on the server's private/LAN profile.

## Game Servers

A game server is a dedicated-server instance linking a game to an agent (a host machine). It carries its own archive, optional dedicated-server scripts, and downloadable config files. A game may have several servers per agent, forming a pool from which `get-or-start` can pick an instance.

### Module layout (`server/src/modules/servers/`)

```
servers.routes.ts            # route definitions (reads, admin writes, lifecycle, agent reporting)
servers.controller.ts        # CRUD, archive/config upload, live GameDig status
servers.validation.ts        # Zod schemas and status enums
servers.resource.ts          # ServerResource / ServerConfigResource
servers.service.ts           # script/gamedig/port/executable resolution, agent base URL
servers.lifecycle.ts         # install/uninstall/start/stop triggers, agent status reporting, get-or-start
servers.readiness.ts         # fresh endpoint verification and managed stop on readiness failure
servers.export.ts            # export/import zip assembly and parsing
servers.export.controller.ts # export/import HTTP handlers
agent-trigger.ts             # authenticated WebSocket command delivery; no HTTP fallback
parse-id.ts                  # numeric route-param parsing
```

### Tables (`server/src/db/schema/servers.ts`)

`servers`:

| Column | Type | Notes |
|---|---|---|
| `id` | int autoincrement PK | |
| `name` | text | |
| `name_auto` | boolean | True when `name` is derived from the game name; added by migration `0005_talented_bullseye.sql` |
| `game_id` | text FK → games.id | `onDelete: cascade` |
| `agent_id` | int FK → agents.id | Nullable; `onDelete: set null` |
| `source_repo_id` / `source_server_id` | int / text | Provenance for servers imported from a remote repo; no FK, index `servers_source_idx`; added by migration `0006_superb_forge.sql` |
| `archive` / `archive_checksum` | text | Server archive URL and SHA-256 |
| `steam_app_id` | text | Optional SteamCMD dedicated-server App ID; takes precedence over ZIP |
| `executable` / `gamedig_type` / `query_port` / `server_port` / `max_players` | | Per-server overrides |
| `server_config` | text JSON | |
| `status` | text | `stopped` / `starting` / `running` / `stopping` |
| `install_status` | text | `idle` / `installing` / `failed` |
| `is_installed` | boolean | |
| `pid` / `current_players` | int | |
| `auto_start` | boolean | |
| `install` / `uninstall` / `play` / `stop` / `query` | text | Dedicated-server scripts; never inherit game/client scripts |
| `install_blockly` / `uninstall_blockly` / `play_blockly` / `stop_blockly` / `query_blockly` | text JSON | Matching Blockly workspace JSON |
| `created_at` / `updated_at` | timestamp | Standard |

Migration `0035_known_cassandra_nova.sql` removes the unique `(game_id, agent_id)` index. Assigned instances of the same game on the same agent must have distinct known launch and query ports; cross-field overlaps are also rejected. Missing query ports inherit the game query port, and missing launch ports use the game query port for conflict checks. Unassigned instances are not checked until assigned. Unknown ports are allowed, and the controller cannot inspect ports in scripts or configuration files; administrators must ensure those do not collide. Different games are not compared. Changing a game's query port is rejected if its propagation would create a conflict. Direct server imports check assignments; remote repo imports remain unassigned.

`server_configs`:

| Column | Type | Notes |
|---|---|---|
| `id` | int autoincrement PK | |
| `server_id` | int FK → servers.id | `onDelete: cascade` |
| `name` / `description` / `filename` | text | |
| `path` / `url` | text | Filesystem path and public URL |
| `size` | int | |
| `created_at` | timestamp | |

`agents.api_port` (int, nullable) was added by migration `0004_greedy_swordsman.sql`.
It describes the agent's HTTP health listener; lifecycle delivery uses WebSocket.

### Routes (`server/src/modules/servers/servers.routes.ts`)

Mounted at `${API_PREFIX}/servers` in `server/src/app.ts`.

Reads (public):

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/servers` | Paginated list; supports `search`, `gameId`, `agentId`, `status` |
| `GET` | `/api/v1/servers/:id` | Server detail, including game, agent, and configs |
| `GET` | `/api/v1/servers/:id/configs` | Config files for the server |
| `GET` | `/api/v1/servers/:id/status` | Admin only; live GameDig query |

Admin writes:

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/servers` | Create a server |
| `PATCH` | `/api/v1/servers/:id` | Update fields |
| `DELETE` | `/api/v1/servers/:id` | Delete server, its configs, and its files |
| `POST` | `/api/v1/servers/:id/archive` | Multipart `archive` (ZIP); returns 201 |
| `DELETE` | `/api/v1/servers/:id/archive` | Remove the archive; returns 200 with the row |
| `POST` | `/api/v1/servers/:id/configs` | Multipart `file` plus optional `name`/`description`; returns 201 |
| `DELETE` | `/api/v1/servers/:id/configs/:configId` | Delete one config file |
| `GET` | `/api/v1/servers/:id/export` | Stream an export ZIP |
| `POST` | `/api/v1/servers/import` | Multipart `file`; import an export ZIP |

Moderator or admin configuration access:

| Method | Path | Description |
|---|---|---|
| `PATCH` | `/api/v1/servers/:id/configuration` | Update declared values in `{ serverConfig }`; existing undeclared values are preserved |
| `GET` | `/api/v1/servers/:id/configs/:configId/content` | Read editable UTF-8 text as `{ content, revision, maxBytes }` |
| `PUT` | `/api/v1/servers/:id/configs/:configId/content` | Save `{ content, revision }`; returns `{ config, revision }`; stale revisions conflict |

Lifecycle triggers (moderator or admin initiates, agent executes): `202` returns the current
row for accepted or uncertain delivery or when the transition is already in
progress. Start and stop require a completed installation (`400` otherwise).
An explicit agent rejection returns `409`; unavailable delivery returns `503`.
Status updates arrive over WebSocket.

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/servers/:id/install` | Requires a SteamCMD App ID, an archive, or a saved Install script |
| `POST` | `/api/v1/servers/:id/uninstall` | |
| `POST` | `/api/v1/servers/:id/start` | |
| `POST` | `/api/v1/servers/:id/stop` | |
| `POST` | `/api/v1/servers/:id/restart` | Stop a running server, then start it after the assigned agent confirms the stop |
| `POST` | `/api/v1/servers/:id/reinstall` | Uninstall a stopped installation, then install a clean copy after the assigned agent confirms removal |

Restart and reinstall require an agent advertising `lifecycle:completion:v1`.
The controller waits up to 15 minutes for the matching successful first-step
report. A controller restart drops pending follow-ups; it never replays an
already-dispatched step. Existing lifecycle commands retain `lifecycle:v1` support.
Deleting an agent unassigns its servers and resets their controller lifecycle and
installation state, readiness attempts, and pending maintenance. Startup also
repairs stale lifecycle state on previously unassigned servers. This does not
stop processes or remove installations on the old host; verify and clean up that
host before reusing its ports or installations.
Server script code and workspaces are redacted for non-admin users on server REST
reads, lifecycle responses, and user-facing WebSocket events.

Agent-facing reporting (bearer-token authentication; assigned agent only):

| Method | Path | Description |
|---|---|---|
| `PATCH` | `/api/v1/servers/:id/install-status` | Report install result |
| `PATCH` | `/api/v1/servers/:id/run-status` | Report process state/PID; configured GameDig endpoints require controller verification before `running` / `server:ready` |
| `POST` | `/api/v1/servers/:id/heartbeat` | Update player count / status |

Game clients call `POST /api/v1/games/:id/get-or-start` (authenticated, registered in `games.routes.ts`).

### Script resolution

`servers.service.ts` resolves fields at trigger time:

- Scripts and Blockly: server-only for each of `install`, `uninstall`, `play`, `stop`, `query` (all five JavaScript fields and five workspace fields). Game/client scripts are never inherited. Null or empty scripts use the agent's built-in operation defaults unless a meaningful server workspace lacks generated JavaScript, which is rejected.
- `gamedigType`: `server.gamedigType ?? game.gamedigType` only — it does not fall back to `game.type`.
- `queryPort` and `executable`: `server.<field> ?? game.<field>`.
- Install source: `server.steamAppId` takes precedence. Otherwise prefer `server.archive`; fall back to `game.archive` except for an Install script that uses Download File. A saved Install script can run archive-free. Switching to SteamCMD does not delete a saved ZIP.

No migration, automatic script copying, or stored-data changes accompany script
isolation. Administrators who relied on inheritance must review and explicitly
save the relevant dedicated-server script/workspace in the server record; do not
automatically copy game/client scripts. Already accepted commands retain their
original payload snapshots; editing records does not rewrite queued commands.

The agent executes saved generated JavaScript, never regenerates Blockly JSON,
and rejects meaningful workspaces without generated code. Runtime execution targets
native Linux and Windows with a subset of legacy helpers. Windows smoke coverage
does not establish deployed game-server compatibility or descendant cleanup.
See [agent/LIFECYCLE.md](agent/LIFECYCLE.md).

### Auto-named servers

`servers.name_auto` marks a server whose name is derived from its game rather than set manually:

- Creating a server with a blank name sets `name = "<Game name> Server"` and `name_auto = true`.
- Renaming a game rewrites the name of every server for that game with `name_auto = true` to `"<New game name> Server"`. Manually named servers are unchanged.
- Changing a server's `gameId` re-derives its name when `name_auto` is true.

### Game field propagation

When a game's `gamedigType` or `queryPort` is updated, the new value propagates to servers for that game whose stored value matches the game's previous value (or is null when the previous value was null). Servers with a deliberate per-server override (a different value) are left unchanged.

### Agent command protocol

The central server sends `agent:command` over one authenticated `/ws/agent`
socket advertising `lifecycle:v1`. Commands include a UUID, target agent/server,
operation, expiry, and the input below (plus game metadata). The agent acknowledges
durable acceptance with `agent:command:ack`; completion arrives through authenticated
status reports. There is no HTTP fallback or automatic replay. A lost acknowledgment
is ambiguous: work may already have started, so it does not roll back optimistic
state or mark the agent offline. Explicit rejection/unavailability resets state.

| Operation | Payload fields |
|---|---|
| `install` | `game_server_id`, `gamedig_type`, `query_port`, `executable`, optional `steam_app_id`, `archive`, `archive_checksum`, `server_port`, `max_players`, `server_config`, `install_script`, `install_blockly` |
| `uninstall` | `game_server_id`, `gamedig_type`, `query_port`, `executable`, `uninstall_script`, `uninstall_blockly` |
| `start` | `game_server_id`, `gamedig_type`, `query_port`, `executable`, `server_port`, `max_players`, `server_config`, `play_script`, `play_blockly` |
| `stop` | `game_server_id`, `gamedig_type`, `query_port`, `executable`, `pid`, `stop_script`, `stop_blockly` |

`archive` is an absolute URL built from `AGENT_ACCESS_URL`, which must have the
same origin as the agent's configured controller. Downloads send no bearer token,
reject redirects, and require SHA-256 verification for installation archives.
For SteamCMD, configure an absolute executable path with `--steamcmd-path` or
`AGENT_STEAMCMD_PATH` on the updated agent. It runs anonymous `app_update` into
the install tree before the saved Install script; no ZIP is downloaded. Only
anonymous apps are supported, and the 60-minute install timeout applies. SteamCMD
and its dependencies are installed separately; real Steam downloads and native
Windows SteamCMD execution have not been verified.

### get-or-start

`POST /api/v1/games/:id/get-or-start` resolves a server for a game:

1. A running server on an online agent returns `200` with `{ ipAddress, serverPort, maxPlayers, gameId, serverId, connect }` and broadcasts `server:ready` only after a fresh GameDig query when a GameDig type is configured. Pending verification returns `202`; revalidation deferred by backoff/capacity without pending work returns `503` with `Retry-After: 1`. Without GameDig, running means process-alive only; endpoint health is unverified.
2. A server in `starting`, `stopping`, or otherwise uncertain execution returns `202`; it is not reused or failed over merely because its agent is offline or startup is old. A readiness timeout requests managed stop and retains the PID until agent confirmation.
3. An installed, stopped server on an online agent is triggered to start and returns `202`.
4. An installing server has `autoStart` forced on and returns `202`.
5. Otherwise an online agent is chosen and an install is triggered; returns `202`. A game ZIP can create a server row as before; SteamCMD installs require an existing server configured with a dedicated-server App ID and assigned to that online agent.
6. If no agent can host, broadcasts `server:unavailable` and returns `503`.

The client waits for the `server:ready` WebSocket event after a `202`.
For deferred-revalidation `503`, retry after one second instead of waiting for an
unscheduled ready event. Manual starts and get-or-start starts use atomic startup
claims; get-or-start install claims likewise prevent competing requests from
dispatching duplicate work.

### Selected-server Join

Join is a separate game/client operation, not get-or-start or an agent command.
The game editor shows **Join Server** immediately after **Play**; dedicated-server
editors retain five operations. Existing Play behavior is unchanged.

Authenticated routes in `games.routes.ts` delegate to the
`servers.matchmaking.controller.ts`, `.service.ts`, `.resource.ts` and
`.validation.ts` modules in `server/src/modules/servers/`:

| Method | Path | Contract |
|---|---|---|
| `GET` | `/api/v1/games/:id/servers` | One game's servers, ordered by server ID; optional `page`, `perPage` (max 100), `search`, `status`; returns `{ items, meta }` |
| `GET` | `/api/v1/games/:id/servers/:serverId/connection` | Fresh, read-only selected-server health verification; no query parameters |

Both enforce game visibility (desktop sessions only see Published games, even
for admins), strict parameters and `Cache-Control: no-store`; connection also
enforces game/server association. Listing includes all statuses unless filtered.
Items contain `serverId`, `gameId`, `name`, `status`, `installStatus`,
`agentStatus`, `ipAddress`, `serverPort`, `currentPlayers`, `maxPlayers`,
`canAttemptJoin`. Agent/endpoint/player fields may be null. `canAttemptJoin`
checks saved running status, online assigned agent, valid IP/ports, supported
GameDig type and query policy; it is not verified health or a capacity guarantee.
Browsing performs no GameDig fanout and exposes no scripts, credentials or configs.

Connection requires a running server on an online assigned agent, valid stored
launch `serverPort`, and supported resolved GameDig type/query port. Missing type
fails closed; there is no `game.type` fallback. It queries only the assigned
agent's stored IP and resolved query port, bypassing positive cache, with 1-second
socket timeout, 2.5-second attempt timeout and zero retries. Assignment, status,
PID, IP, visibility and resolved configuration are rechecked after the probe.
The flat response is `{ gameId, serverId, ipAddress, serverPort, connect,
currentPlayers, maxPlayers, queriedAt, verified: true }`; counts come from the
query, `queriedAt` is ISO datetime text, and `connect` uses the saved launch
endpoint with IPv6 brackets, never GameDig's returned connect address.

Connection allows 60 requests/session/60 seconds (`429` with `Retry-After`).
Process-local admission allows four concurrent probes, one per server, with no
queue; busy admission or the 10,000-session limiter cap returns `503` with
`Retry-After: 1`. Other failures: `400` invalid/unsupported/policy-blocked config,
`404` hidden/missing/mismatched target, `409` not running/offline/changed selection,
`502` failed health query. `GAMEDIG_SSRF_DENY_PRIVATE=true` remains the default;
trusted-LAN operators must explicitly set it to `false` in `server/.env` and
restart. There is no automatic LAN bypass. Neither endpoint installs, starts,
stops, writes readiness attempts or broadcasts `server:ready`. Success verifies
endpoint reachability, not process identity, free slots or ongoing health.

After a player selects a server in the web or native UI, the external native
client must check immediately before launch, validate returned IDs/IP/port, then inject bare lexical
`gameServerIp: string` and `gameServerPort: number` before executing `game.join`
with existing `run`, executable, player and install-path context. Use a fresh scope
per attempt and discard it on failure or selection change. No new lookup or
acquisition helper belongs in Join; its runtime must not provide `getOrStartServer`.
Missing Join or failed health prevents launch, without Play fallback or
`server:ready` wait. Admins choose arguments with existing Run/IP/port blocks.
Legacy `game_server_address` still concatenates IP + ':' + port without IPv6
brackets; use canonical formatting where needed. The separate ClientV2 launcher
implements native selection and Join execution. Server detail has a Join link for
authenticated users when the server is running: `lannexus://join?game=<game-id>&server=<controller-uuid>&gameServer=<server-id>`.
The link contains no endpoint or credentials. ClientV2 verifies the connected
controller and catalog, gives a two-second cancellation window, then fetches the
Join script and a fresh selected-server connection, validates IDs, IP and port,
and checks its connection again before executing Join. No Play fallback. A
real end-to-end game join has not been verified by the web project.

Games persist nullable `join`/`joinBlockly` (`join`/`join_blockly` DB columns),
independent of Play. Create omission yields null; PATCH omission preserves each
field and explicit null clears it (clear both to remove the pair). API/resources,
WebSocket game payloads, exports and repo imports preserve both; older manifests
missing the pair default both to null. No scripts are copied. Normal API startup
applies the included migration; do not migrate the active database as doc
verification. See [GAME_RUN_SCRIPTS.md](GAME_RUN_SCRIPTS.md) for the runtime example.

### Game Before Launch

The game-only **Before Launch** tab precedes Play and prepares both Play and Join.
Nullable `prePlay`/`prePlayBlockly` (`pre_play`/`pre_play_blockly`) store hook source
and workspace separately; stored Play/Join source/workspace pairs remain raw.
Create omission defaults hook fields to null; PATCH omission preserves each field
and explicit null clears it. Clear both fields to remove the hook pair.
GameResource composes runtime REST/WebSocket `play`/`join` server-side: hook in the
outer invocation scope, then the raw launch command inside a block. Hook variables
are accessible to launch; local launch declarations may shadow them. Awaited hook
failure stops launch, and trusted raw `return` can end the entire script.
No hook or blank hook returns the original command unchanged; missing/blank launch
remains unavailable, never hook-only. Clients must not prepend the hook again.

Response-only `playCommand`/`joinCommand` expose raw editor commands. Honor explicit
null; fall back to runtime fields only if command fields are absent in an older
response. Write raw commands through `play`/`join`, never save composed runtime
responses as raw commands. Exports and direct/repo imports preserve raw launch
pairs and the hook pair; older manifests default hook fields to null. Apply the
included migration through normal API restart, not by migrating the active DB for
documentation checks. Native preparation-helper compatibility remains unverified.

Before Launch offers preparation categories without Run/Agent. Game Play/Join
have minimal Run/Agent/variable toolboxes while preserving existing saved blocks;
opening unchanged workspaces does not regenerate scripts. Hook Set Variable names
are offered to launch Get/Assign blocks. `get_or_start_server` is rejected in hook
and Join workspaces even nested, shadow or disabled; raw JS remains trusted.
Dedicated-server operations, toolboxes and lifecycle are unchanged.

MCP `operation: 'prePlay'` is game-only and rejected for servers before lookup/read/
write. Play/Join generation receives hook variable context, and their revision
hashes include hook source/workspace. Hook changes invalidate stale launch edits;
updates save raw generated code/workspace atomically, not other operations.

MCP `operation: 'join'` is game-only; server Join is rejected before lookup/read/
write. `list_block_types` accepts optional operation context. Join toolbox and
UI/API/headless workspace validation reject `get_or_start_server` even nested,
shadow or disabled via `client/src/blocky/operation-context.ts`. Raw admin JS is
trusted, not statically sandboxed. Join retains revisions and atomic workspace/
generated-code saves, never mapping to Play.

### Endpoint readiness

With a resolved GameDig type, process liveness alone never certifies readiness.
The controller keeps `starting` plus the reported PID until a fresh query succeeds.
Queries target only the assigned agent's stored IP and resolved query port/type;
no request host override or remote connect address can change that target.
Readiness bypasses positive query cache entries without changing ordinary
diagnostic caching. Query success verifies an endpoint, not PID ownership, and
does not establish continuous health monitoring.

The coordinator admits 64 pending attempts across all admission transitions,
retains at most 256 in-memory verified entries, probes at most four endpoints
concurrently, and keeps one physical query in flight per server. It scans every
500 ms and enforces one-second post-query backoff even across PID/configuration
generation changes or cancellation. Each probe uses one GameDig attempt
with a one-second socket timeout and at most 2.5 seconds of attempt time (bounded
by the remaining startup budget).

The private `server_readiness` table (`schema/server-readiness.ts`, migration
`0011_complete_natasha_romanoff.sql`) stores one server-keyed attempt UUID and
absolute `deadlineMs` budget. Authorized startup claims persist this budget
atomically. API restarts, PID/configuration changes, heartbeats, and polling never
renew it. Successful promotion atomically deletes only the matching attempt.
Restart rechecks running endpoints; legacy `starting` rows without a durable
attempt fail closed into managed stop rather than receiving a fresh window.
Timeout or startup-admission capacity exhaustion requests managed stop, retaining
the durable row and `stopping`/PID even when delivery fails until authenticated
agent termination confirmation. Client-driven revalidation capacity exhaustion
does not stop an otherwise healthy running server.

`GAMEDIG_SSRF_DENY_PRIVATE` defaults to `true` and applies to readiness as well as
diagnostics. Trusted-LAN administrators must explicitly choose
`GAMEDIG_SSRF_DENY_PRIVATE=false` in `server/.env` and restart; there is no automatic
private-address bypass. This is an installation policy choice, not a changed
global default. Readiness does not repair incorrect launch arguments or query
ports. For OpenTTD, use foreground dedicated mode
`await run(executable, { "-D": "" });`, not an argument-free GUI launch or `-f`
daemon mode; never automatically rewrite saved scripts. An `XDG_RUNTIME_DIR`
warning alone is not process-death evidence or a reason to forward desktop env
into the worker. See [agent/LIFECYCLE.md](agent/LIFECYCLE.md#endpoint-readiness).

### Export / import

`GET /api/v1/servers/:id/export` streams a ZIP containing `game-server.json`, `archive/server-archive.zip` (when an archive exists), and `configs/*`. `POST /api/v1/servers/import` accepts that ZIP and recreates the server with fresh UUIDs and reset runtime state (`status`, `installStatus`, `pid`, etc.). The game is resolved by `gameId`, falling back to `game_name`.

Game and server exports use streaming `yazl` with ZIP64 even for small exports;
consumers must support ZIP64. Server imports use `yauzl` and stream extracted
files to disk; only bounded metadata is buffered. Browser exports download
directly rather than building a Blob. Defaults are 50 GiB raw archives, 64 GiB
outer export ZIPs, and six-hour transfer deadlines. These do not raise image,
metadata, or the 10 MiB config-editor caps. Agent installation remains a separate
15 GiB archive limit; a stored 50 GiB archive is not thereby agent-installable.

Main-app transfer admission has two process-local slots, not a cross-process
quota. Provision disk space for source files, staged exports/uploads, and
extracted copies on both hosts. Free-space checks are snapshots, not disk-space
reservations or quotas. Normal completion/failure cleans temporary exports;
there is no crash janitor. Uploads are not resumable. Configure reverse-proxy
body limits and upload/read/send timeouts separately from application limits.
Standalone repo uploads use `REPO_MAX_UPLOAD_BYTES` and
`REPO_TRANSFER_TIMEOUT_MS` in `repo/.env`, not the main app's
`REPO_UPLOAD_MAX_BYTES` and `REPO_UPLOAD_TIMEOUT_MS`. See
[repo deployment notes](repo/README.md#large-transfer-deployment).
Full 50 GiB end-to-end transfers have not yet been verified.

### WebSocket events

`server:created`, `server:updated`, `server:deleted`, `server:status`, `server:ready`, `server:unavailable`, and `agent:offline`.

### Environment variables (`server/src/config/env.ts`)

| Variable | Default | Description |
|---|---|---|
| `AGENT_API_PORT` | 3001 | Legacy agent-port fallback; lifecycle execution uses WebSocket |
| `AGENT_ACCESS_URL` | `http://localhost` (uses `PORT`) | Archive URL base; must match the agent's configured controller origin |
| `AGENT_HTTP_TIMEOUT_MS` | 5000 | Timeout awaiting lifecycle command acknowledgment (legacy variable name) |
| `AGENT_HEARTBEAT_TIMEOUT_MS` | 90000 | Agent liveness timeout; an agent with no contact (WebSocket message, pong, or agent-authenticated HTTP request) for this long is marked offline. Keep above the contact cadences (agent heartbeat 15s default, server ping 30s) — smaller values flap healthy agents offline/online and are intended for tests |
| `SERVER_STARTING_TIMEOUT_MS` | 120000 | Startup readiness budget; expiry requests managed stop, not an unconfirmed stopped reset |
| `GAMEDIG_SSRF_DENY_PRIVATE` | true | Reject private/reserved GameDig targets, including readiness; explicitly disable only for administrator-approved trusted LAN use |

### Gotchas

1. **Server archives and configs have their own directories** — archives live under `/uploads/servers/archives`, configs under `/uploads/servers/configs`; game archives stay under `/uploads/games/archives`.
2. **Uploads are forced downloads** — both server upload trees are served with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. The generic `/uploads` mount also covers encoded-path bypasses (e.g. `/uploads//servers/configs/x.html`) with the same headers.
3. **Agent reporting requires bearer auth** — agents may only report for assigned servers; the agent's own HTTP API is health-only.
4. **Imports always create a new server** — there is no dedup or update-in-place path.
5. **`DELETE /servers/:id/archive` returns 200 with the row** — it overrides the router's 204 default so the client can update without a refetch.
6. **`agents.api_port` is nullable** — it describes HTTP health, not the lifecycle command transport.
7. **A blank server name is derived from the game** — it follows game renames when `name_auto` is set; manually named servers never change.
8. **Game gamedig type / query port updates propagate to servers** — only servers that inherited the old value are updated; deliberate per-server overrides are left alone.

### Client

- Game detail Play opens `lannexus://play?game=<game-id>&server=<server-uuid>` instead of creating a web play session. The external ClientV2 launcher must already have an authenticated session for that stable server UUID, fetch the current catalog, reject missing games or changed connections, and show a two-second cancellation window before using its existing game launch flow. Links contain no credentials; browser and desktop users may differ. Linux desktop entries and the Windows installer declare the protocol; macOS link handling is not implemented. Linux registration and Windows installation are required; end-to-end platform execution must be verified separately.
- Server detail Join opens `lannexus://join?game=<game-id>&server=<server-uuid>&gameServer=<server-id>` for authenticated users when the server is running. ClientV2 checks the connected controller and game, shows the two-second cancellation window, then verifies the selected server and passes its fresh IP and port to the Join script. The link contains no endpoint or credentials; failed verification or a missing script does not fall back to Play. See [Selected-server Join](#selected-server-join); real end-to-end game joining remains unverified.
- Repository-imported servers have a curated staff detail layout: overview, lifecycle controls, agent assignment, console, and Configuration remain available. Moderators and admins can update declared gameplay values and edit existing config files; admins can download config files and manage RCON. Uploading or deleting config files, library-file and script views, and edit/clone/export controls remain hidden until conversion. These are web presentation choices, not API authorization boundaries; known file URLs remain public.
- Admins can choose **Convert to local server** in Management. After confirmation, `POST /api/v1/servers/:id/convert` clears repository provenance and revision tracking, removes the Imported badge, and enables normal editing. The server ID, assigned agent, installation and running state, configuration, scripts, and files remain unchanged. Server repository revision status is no longer tracked; no server upgrade operation is currently available.
- **RCON:** Admins configure protocol, port, and write-only password in the Configuration tab on an existing server's detail page; moderators and admins send commands in its Console tab. `server_rcon` stores the password as plaintext separately from `servers`, so public REST/WS payloads, clones, exports and imports do not include it. Settings save independently of the server form and refresh console status. RCON must be enabled by the game and is unrelated to the GameDig query port. The controller connects directly to the assigned online agent's stored IP and configured TCP port; no request-supplied host is accepted. RCON is unencrypted and requires a trusted network or secure tunnel. Existing config files can independently expose the same password. `/servers/:id/rcon/settings` is admin-only; `/rcon/status` and `/rcon/commands` require moderator or admin. Requests are no-store; command output is browser-local, not persisted or broadcast. Commands require running status, an online agent, validated IP and configured credentials, are limited to one per server/four process-wide and 60 per session/minute, and are never automatically retried. A failed response may still mean the command ran.
- `server/src/modules/servers/rcon/protocols.ts` contains the typed allowlisted adapter registry; the initial `source-minecraft` adapter uses pinned `rcon-client` 5.0.0. `server/patches/rcon-client@5.0.0.patch` enforces a 2 MiB per-connection receive limit before buffering; retain and test this limit when updating the package. Source commands are limited to 1014 UTF-8 bytes. The library detects Source during authentication. The known upstream Source connection-close race can duplicate commands; multiple clients can also mix vanilla Minecraft responses. Fake-protocol tests do not establish compatibility with every game. Future adapters must preserve shared authorization, target and concurrency restrictions and implement bounded reads, deadlines, cleanup, validation and uncertain-execution errors.
- `client/src/api/servers.ts` — typed API functions, including lifecycle triggers and export/import.
- `client/src/stores/servers.ts` — `useServersStore()` with list/detail state and WebSocket subscriptions.
- `client/src/views/ServersView.vue`, `ServerFormView.vue`, and `ServerDetailView.vue` — list, create/edit, and detail pages (archive upload, lifecycle buttons, live status). Config uploads belong on the existing server's Edit page, not detail.
- The staff server detail view keeps state-dependent lifecycle controls beside the server title above Overview, Configuration, Files, Console, and admin-only Diagnostics and Management tabs. Config files and Reinstall are in Configuration; library attachments are in Files. Management contains edit, clone, export, and a separate delete danger zone. Deletion does not stop or uninstall the agent instance. Panels stay mounted while switching to preserve drafts and console history; the public view remains separate.
- **Config Files** on Server Edit offers upload/download/delete management. Server View/detail offers downloads and a per-file **Edit** link to a fullscreen modal at `/servers/:id/configs/:configId/edit`, not upload/delete controls. The nested route keeps server detail mounted and retains direct links and navigation guards. The contents editor handles one UTF-8 text file at a time, up to 10 MiB (10,485,760 bytes). CodeMirror 6 provides line numbers, Tab indentation, and filename-based highlighting for JSON, INI/cfg/conf, YAML, XML, TOML, and properties/env, with plain-text fallback. Escape then Tab or Shift+Tab leaves the editor. Highlighting is disabled for large documents or long lines without changing the 10 MiB editing cap. Keep on-page help minimal; do not restore verbose instructions. Larger/binary files remain upload/download only; large files may be slower to edit. The loaded BOM and uniform newline convention are preserved; mixed line endings are normalized to the first loaded convention on save, with a warning. **Save file** takes effect immediately; uploads/deletions remain immediate and independent of **Save Changes**. Stale revisions prevent overwriting concurrent edits; preserve the draft before reloading. Content saves preserve the stable URL and affect future downloads, not already installed/running copies. Known upload URLs are public, not secret storage. The modal changes no APIs or schema.
- Typing `{{` in the config file editor suggests the six built-in agent template values and saved/declared Server Configuration fields. Unique field aliases are uppercase with whitespace replaced by hyphens; ambiguous aliases use exact names. The updated agent expands these in UTF-8 files only when `downloadServerConfig` runs, using its command snapshot. Built-ins take precedence; non-string configuration values use JSON text, and empty values remain unexpanded. No format-specific escaping is applied. See [agent/LIFECYCLE.md](agent/LIFECYCLE.md).
- The dedicated config contents editor fills the viewport with a compact toolbar and a single CodeMirror scrolling area. Do not add a second page scrollbar; background page scrolling must be restored when leaving the editor.
- The "Servers" entry lives in the main navigation in `client/src/config/navigation.ts`. Players and guests see the name, description, and copyable address on detail. Moderators can manage lifecycle and update config values and existing text files. Create/edit, script previews, export, and config upload/delete remain admin-only.

## Agent Service

The agent is a Bun process that registers a host, streams logs/info, and executes
authenticated install/start/stop/uninstall commands over `/ws/agent`. Execution
requires HTTPS/WSS by default; HTTP/WS requires explicit
`--allow-insecure-execution` or `AGENT_ALLOW_INSECURE_EXECUTION=true`. This opt-in
is trusted-LAN only: tokens, scripts, downloads, and logs are exposed to network
interception/modification. Administrator scripts are trusted code, not sandboxed;
run as a dedicated unprivileged account. See [agent/README.md](agent/README.md)
and [agent/LIFECYCLE.md](agent/LIFECYCLE.md) for the runtime contract.

Native Linux uses POSIX process groups. Windows lifecycle execution runs directly
under Bun and uses `taskkill /T /F` for process-tree cleanup; this is weaker than
Job Object ownership, and detached descendants may escape cleanup. Windows
smoke coverage does not establish compatibility with deployed game servers or
guarantee cleanup of detached descendants. The agent applies Windows ACLs to
private data; POSIX file modes are not equivalent. There is no UAC elevation or
Windows service installer.

### Module layout (`agent/`)

```
agent/
  src/
    index.ts            # CLI entry point
    config.ts           # args/env/defaults, URL helpers, state persistence
    logger.ts           # console + file + WebSocket log forwarding
    api/
      lifecycle-protocol.ts # command schema and acknowledgment types
      server-client.ts  # registration, agent WebSocket, status reporting helpers
      http-server.ts    # health-only HTTP; legacy lifecycle paths return 410
    core/
      agent.ts          # lifecycle orchestration, timers, signals
      job-runner.ts     # durable authenticated queue, worker ownership, status reports
      lifecycle-commands.ts # command envelope validation and saved-workspace checks
      platform.ts       # platform support, Windows ACLs/taskkill, sanitized worker environment
      script-worker.ts  # trusted JS execution in a separate credential-free environment
      script-runtime.ts # filesystem helpers, confined paths, downloads and ZIP extraction
      script-config.ts  # exact-key reads from the accepted server_config snapshot
      log-outbox.ts     # bounded durable log delivery with server acknowledgment
      jobs.ts           # legacy storage; never used to execute historical jobs
```

### Running the agent

```bash
cd agent && bun install
bun run start -- --server https://<controller-host> --name "Living Room PC"
# Trusted LAN only: unencrypted tokens/commands; explicit execution opt-in
bun run start -- --allow-insecure-execution
```

`--server` accepts a bare IP (HTTP, port 80) or a full URL. The agent registers
with `POST /api/v1/agents/register`, saves its token in `data/agent.json` (0600),
opens the WebSocket, and serves health on port 3001. Saved tokens are reused only
for the same controller. Without `--server` or `AGENT_SERVER`, the agent uses
its saved URL or discovers a single available HTTP controller with an IPv4 UDP
broadcast to port 50000, falling back to a same-host probe if nobody replies.
A `409` means the name is taken; reuse the original
token/data directory or choose another name. One writer per data directory.
The `0600` mode describes POSIX permissions; Windows ACLs are applied by the
agent. No native supervisor build is required. See
[native Windows setup](agent/README.md#native-windows-setup).

### Agent identity and authentication

- `agents.token` stores a SHA-256 hash of the bearer token (like session tokens). The raw token is returned once by the register endpoint and never serialized by `AgentResource`.
- `POST /api/v1/agents/register` is public (trusted LAN) and rate-limited per address. With a valid token it updates the agent and returns the same token; without one it creates a new agent, rejecting duplicate names with `409 Conflict`. A tokenless admin-created agent is adopted by name and issued a token.
- `server/src/middleware/agent-auth.ts` authenticates agent-facing HTTP routes via `Authorization: Bearer <token>`. Tokens are never accepted in the query string, where they could leak through logs and proxies.
- `PATCH /servers/:id/install-status`, `PATCH /servers/:id/run-status`, and `POST /servers/:id/heartbeat` require agent auth, and an agent may only report for a server assigned to it. The request body never changes a server's assignment.

### Agent WebSocket (`/ws/agent`)

Separate from the user-facing `/ws` (session cookie). Both servers are created with `noServer: true` and routed by `server/src/ws/upgrade.ts` because the platform's built-in `ws` implementation crashes when two `WebSocketServer` instances share one HTTP server.

Agent to server messages (`{ type, payload }`):

| Type | Payload | Effect |
|---|---|---|
| `agent:hello` / `agent:info` | `{ name?, os?, hostname?, version?, ip?, apiPort?, capabilities? }` | Update fields and socket capabilities; broadcast `agent:updated` |
| `agent:log` | `{ eventId?, level, message, timestamp? }` | Insert into `agent_logs` (100/10s rate limit, 10000-char clamp); acknowledge persisted event IDs and broadcast `agent:log` |
| `agent:command:ack` | `{ version, commandId, agentId, accepted, code?, message? }` | Resolve delivery on the originating socket only |
| `agent:heartbeat` | `{}` | Counts as contact; `lastSeen` persists throttled |

Server to agent: `agent:hello` (`{ agentId }`), `agent:command` (versioned lifecycle
envelope), and `agent:log:ack` (`{ eventId }`). The agent accepts commands only
after a matching hello on the current authenticated socket, with execution enabled.

Commands are durably deduplicated before acknowledgment in a separate SQLite
journal (64 normal queued/active commands plus 32 stop/uninstall reserve slots,
two scripts at once, serialized per server, eight managed/in-flight starts).
Expiry gates admission only; accepted queued work does not expire again.
Journal admission caps command history at 1,024 records with cleanup reserves,
compacts terminal script payloads, and applies a 64 MiB database-page ceiling
(not a combined DB/WAL disk quota). Latest-per-server recovery records remain.
Status reports use a durable per-server FIFO outbox with retries capped at
30-second backoff, independent of script execution. HTTP 401 retries; HTTP
403/404, explicit reassignment, and retired identities archive undeliverable
reports as metadata (latest 256). Recovery downgrades retained run reports to
stopped and reconciles only the latest command per controller/agent/server.
Interrupted scripts are not replayed; recovery does not kill persisted PIDs.
On Windows, stopped reports and worker exit are not proof that all descendants
are gone: termination can accept an already-exited worker or an exit after a
failed `taskkill`, and restart has no durable tree-empty receipt. IPC disconnect
only attempts cleanup of a still-live tracked managed process. Verify actual
processes before reuse after interruption; do not rely on strict containment.
Historical `jobs.jsonl` and `installed.json` never authorize execution. Saved generated JS is
authoritative; registry helpers, `getOrStartServer`, and recursive `copyFolder`
are unsupported. Managed processes must remain in the foreground. `run` launches
through `cmd.exe` on Windows with literal argv and the install-root working
directory, and directly on Linux, without implicit batch-file handling. `runCommand` passes
command text to `/bin/sh -c` on Linux or `cmd.exe /d /s /c` on Windows. Saved
Linux scripts, paths, and archives are never automatically converted for Windows.
Source workers disable automatic `.env` loading with `--no-env-file`; the
standalone executable disables it at build time and re-launches itself in
worker mode. Only the standalone agent's main process reads `.env` beside the
executable. Linux receives
PATH and install-root HOME/TMPDIR plus LANG; Windows receives SystemRoot/WINDIR,
system ComSpec, System32-only PATH, install-root TEMP/TMP, and the agent account's
profile as USERPROFILE/HOME. Arbitrary parent variables and agent tokens are not
forwarded. Worker events use the fork IPC channel, separate from stdout.
Helpers normally resolve paths inside the install tree, but explicitly support
Windows `%USERPROFILE%` paths within that account's profile. Trusted scripts
retain the account's permissions; these helpers are not a sandbox.

Remote logs include debug independently of the local log level, rendered context,
and bounded Error stacks. The durable controller-scoped outbox retains at most
10,000 events / 16 MiB JSON, truncates events to 9,000 JSON bytes, evicts oldest
entries, and warns locally on drops/persistence failures. Delivery is four events
per second, including retries, until acknowledgment. Server deduplication is
bounded/in-memory, so restart or eviction can create duplicates. Logging is not
lossless. Local files rotate at approximately 5 MiB, retaining up to three files.
The controller retains at most 2,000 log rows per agent and 20,000 globally,
keeping newest receipt IDs rather than client event times. Shared WebSocket/REST
ingestion accepts at most 100 new logs per rolling second (in addition to the
WebSocket per-agent 100/10s limit). Throttled WebSocket events are not acknowledged;
REST appends return 503 for retry. Retention runs on each insert and at startup /
every 60 seconds to trim historical/inactive agents. The 10,000-character message
limit remains; row budgets do not cap SQLite/WAL bytes or shrink existing files.
Agent logging strips terminal ANSI/OSC and C0/C1 controls except newline/tab before
all sinks, repeats multiline timestamps/levels and worker labels, but does not
redact arbitrary secrets printed by trusted scripts.
Worker stdout/stderr is prefixed by server/job/operation/stream and capped at
1 MiB per worker; excess output is drained but omitted with a warning.

Agent events are broadcast to admin clients only, matching the admin-only REST endpoints. Connecting marks the agent online and broadcasts `agent:online`; the last socket closing marks it offline and broadcasts `agent:offline`. Invalid tokens are rejected with close code `4001`, which makes the agent clear its saved token and re-register.

Beyond socket open/close, status follows contact recency. Contact is anything from the agent: opening the socket, answering a protocol ping (pong), any WebSocket message, or an agent-authenticated HTTP request (the reporting routes in `servers.lifecycle.ts` call `noteAgentContact`). A liveness sweep runs every `min(15s, max(250ms, AGENT_HEARTBEAT_TIMEOUT_MS/4))` over agents marked online in the DB, comparing now against the most recent of the in-memory per-agent contact timestamp and the persisted `lastSeen`; the DB fallback gives agents one full timeout window of grace after a server restart. The sweep skips agents holding a tracked open socket — the 30s ping/pong sweep owns dead-socket detection (terminate on a missed pong → close handler → offline, within ~60s) and always fires before the liveness timeout for connected agents — so the liveness sweep is only the backstop for agents online in the DB with no connected socket. `lastSeen` means "last contact over any agent channel", persisted at most once per 30s per agent; in-memory contact is tracked per event and the throttle bounds DB writes. Contact is symmetric: any contact from an offline agent marks it online (same persist throttle) and broadcasts `agent:online`. `markAgentOffline` is guarded, so an already-offline (or deleted) agent produces no write and no duplicate `agent:offline`.

### Agent HTTP API

Unauthenticated health listener on `0.0.0.0:3001` (configurable); restrict access
with the host firewall. Lifecycle execution never enters through this listener.

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | `{ status, name, version, agentId, uptime }` |
| any | `/game-servers/:id/{install,uninstall,start,stop}` | `410 GONE`; nothing queued or executed |

Other paths return `404 NOT_FOUND`. The insecure-execution flag does not change
HTTP behavior; it only enables commands on the configured controller WebSocket.

### Data files (`agent/data/`)

`agent.json` (registration token, 0600), `authenticated-lifecycle.sqlite` (command
journal and installed state), controller-scoped `log-outbox-*.sqlite`,
`instances/` (controller/agent/server-scoped install trees), and rotating
`logs/agent.log`. Legacy `jobs.jsonl`/`installed.json` are not executed or imported.
Deleting `data/` also deletes installations and retained logs, not just identity.

### Client

- `client/src/stores/agents.ts` subscribes to `agent:online`, `agent:offline`, `agent:updated`, and `agent:log` over the existing `/ws` connection, so the Agents list, detail page, and logs update live.
- `Agent` in `client/src/api/agents.ts` includes `hostname`.

### Gotchas

1. **Two WebSocket servers cannot share an HTTP server directly** — the built-in `ws` crashes during the handshake. Both are created with `noServer: true` and routed by `ws/upgrade.ts`.
2. **Agent tokens are hashed at rest** — `agents.token` stores `SHA-256(token)`, matching the session-token pattern. A DB leak does not expose usable tokens.
3. **Agent events are admin-only** — `broadcast(event, { roles: [ROLES.ADMIN] })` keeps agent status and logs consistent with the admin-only REST endpoints.
4. **Registration is public but throttled** — self-registration is a deliberate LAN workflow; the endpoint is rate-limited per address and validates the reported IP. Treat the LAN as trusted.
5. **HTTP never executes jobs** — health is public; all legacy lifecycle paths return 410. Execution requires the authenticated controller socket, HTTPS or explicit insecure opt-in, and durable command acceptance. Helpers provide safety guards, not a sandbox for malicious administrator JS.
6. **`--server 192.168.1.10` assumes port 80** — pass a full URL for any other port. `https://` URLs keep their default port.
7. **Agent status is contact-driven, never polled** — online/offline derives purely from contact recency (socket open, pongs, WebSocket messages, agent-authenticated HTTP reports); the controller never probes the agent's HTTP health listener for liveness. `AGENT_HEARTBEAT_TIMEOUT_MS` below ~60s risks flapping healthy agents given the 30s ping cadence.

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
- `servers.ts` — `servers` table (id, name, gameId FK → games cascade, agentId FK → agents set null, archive, executable, gamedigType/queryPort/serverPort/maxPlayers, serverConfig, status/installStatus/isInstalled/pid/currentPlayers/autoStart, per-server script + blockly overrides, unique (gameId, agentId)) and `server_configs` (id, serverId FK → servers cascade, name, filename, url, size)
- `index.ts` — barrel export of all schemas + types

The `igdb_id` column was added by migration `0002_classy_namorita.sql` and is exposed as `igdbId` in `GameResource`, `SerializedGame` (`server/src/ws/events.ts`), and the client `Game` type. The remote repo manifest schema (`server/src/modules/repos/importer/manifest-map.ts`) also accepts `igdbId`.

The `agents` table (`server/src/db/schema/agents.ts`) holds host machines; its `api_port` column was added by migration `0004_greedy_swordsman.sql` and falls back to `AGENT_API_PORT` for agent HTTP calls.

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

### Game artwork URLs

Game create/PATCH and finder import overrides download external URLs supplied for
`icon`, `logo`, `headerImage`, `imageCard`, and `heroImage` into local uploads;
saved values are local URLs, not ongoing dependencies on the artwork host.
User-supplied artwork failures return an error rather than silently retaining an
external URL. Shared artwork downloads accept PNG, JPEG, GIF, and WebP up to
5 MiB (5,242,880 bytes) per image and reject hosts resolving to private/reserved
addresses. DNS validation is not connection-pinned; do not treat it as a complete
network isolation boundary. Use image uploads for artwork hosted only on a
private LAN. Omitted PATCH image fields remain unchanged; this is not a bulk
repair of legacy rows.

### Game platform

`platform` is an independent game field: `steam` or `archive`, separate from
`type`. Existing games and new games without an explicit platform default to
`archive`. Create and PATCH accept it optionally; omitting it from PATCH leaves
the stored value unchanged. Game responses, WebSocket payloads, exports, and repo
round trips preserve it; older manifests without it default to `archive`.
This is metadata only and does not change installation or launch behavior.

For ClientV2 compatibility, `GameResource` API responses serialize `type` as exactly
`"Custom"` when `archive` is nonblank. The stored `type` and singular `archive`
field remain unchanged; script-only games preserve their stored type.
The additive, response-only `storedType` field exposes the actual stored
classification in API responses and game WebSocket payloads. The web editor
uses `storedType` (falling back to `type`) and submits the existing `type` input;
the compatibility `type: "Custom"` behavior is unchanged.
`gamedigType` is unrelated and remains unchanged.

### Game file visibility and removal

- Repository-imported games use a curated detail layout with no configuration, files, scripts, or edit controls. Keys remain available and admins retain repository upgrade and delete controls. Direct web edit links redirect to the game detail. This is a presentation choice, not an API authorization boundary.
- Admins can choose **Convert to local game** in Management. After confirmation, `POST /api/v1/games/:id/take-over` clears repository provenance and revision tracking, removes the Imported badge, and enables the normal web editing interface. Existing game content, files, and ID remain unchanged; repository upgrades are no longer available. A concurrent upgrade checks tracking again before committing. Conversion does not alter admin API permissions.
- By explicit product choice, archives at known upload URLs are public, including archives for Draft games. Draft status does not protect uploaded files; game metadata visibility rules remain unchanged.
- `PATCH /api/v1/games/:id` accepts `null` to clear `archive`, `icon`, `logo`, `headerImage`, `imageCard`, or `heroImage`. Omitted fields remain unchanged. For example, `{ "archive": null, "icon": null }` clears only those two fields.
- **Remove** in the game form takes effect when **Save** succeeds, not immediately.
- Replaced or removed local files are cleaned up only when no game, server archive, or server config still references them.

## File Library

`/files` is a public library for ZIP downloads, separate from game archives and
server configs. Admins upload a file with name, description, and OS metadata;
`os` is required and accepts `windows`, `linux`, `macos`, or `any`. Admins can
edit details or replace the ZIP in place; existing download URLs and game/server
links are preserved. Public files are not secret storage.

| Method | Path | Access / behavior |
|---|---|---|
| `GET` | `/api/v1/library-files` | Public paginated list; supports `search` and `os` |
| `POST` | `/api/v1/library-files` | Admin session; multipart `file`, `name`, `description`, `os` |
| `PATCH` | `/api/v1/library-files/:id` | Admin session; multipart with at least one of `file`, `name`, `description`, `os`; omitted fields stay unchanged |
| `GET`, `HEAD` | `/api/v1/library-files/:id/download` | Public streamed attachment; byte-range support |

### Shared game and server attachments

Admins link existing library files from the **Files** section on an existing
game or server's **Edit** page; create the record first. One library file can
be linked to many games and servers. The server detail Files tab uses a grid;
admins can browse ZIP contents in the File Library archive viewer and return to
the same server tab. Moderators see attachment metadata without browse or
download actions there. Attach and
detach changes take effect immediately, independently of **Save** / **Save Changes**.
Detaching removes only the association, not the library entry or bytes, and
does not revoke public download access.

The following paths use `/api/v1/games/:id/library-files`; replace `games` with
`servers` for server associations:

| Method | Path suffix | Access / behavior |
|---|---|---|
| `GET` | (none) | Returns `{ items }`; game visibility rules apply (Draft: admin web access only); server associations follow public server-detail access |
| `PUT` | `/:fileId` | Admin session; idempotent attach; `200` with the library-file resource |
| `DELETE` | `/:fileId` | Admin session; idempotent detach; `204` |

The library and its download endpoints remain public, including files attached
to Draft games. Deleting a game or server cascades its associations, never the
shared library bytes. Associations have no inheritance, runtime, agent-install,
or config-file integration. Association join tables are created by a
generated database migration, applied automatically at server startup.

### Attachment export and import

Game and server exports include only that record's linked library ZIPs and their
metadata, not unattached library entries or another record's attachments. Direct
imports and registered-repo round trips create fresh library rows, stored copies,
and links to the new parent. There is no deduplication or sharing across separate
imports/exports; source library IDs and download URLs are not portable. Detaching
an imported file still leaves its public library download available.

The optional `libraryFiles` extension in `manifest.json` / `game-server.json` is:

```json
{
  "libraryFiles": {
    "version": 1,
    "items": [{
      "path": "library-files/12345678-1234-4234-8234-123456789abc.zip",
      "name": "Tools",
      "description": "Optional tools",
      "os": "any",
      "originalFilename": "tools.zip",
      "size": 12345
    }]
  }
}
```

Paths use `library-files/<lowercaseUUID>.zip`; `os` accepts `windows`, `linux`,
`macos`, or `any`, and `size` is the nested ZIP's byte size. New exports always
include the extension, with `items: []` when empty. Legacy manifests without it
remain valid; malformed extensions or unsupported versions are rejected. The
maximum is 256 attachments, still subject to the overall 1,000 ZIP-record and
1,000,000-byte manifest limits. Nested library ZIPs remain opaque: no recursive
extraction or malware scanning.

Admin multipart `POST /api/v1/games/import` accepts field `file` and returns
`201` with the new `GameResource`; there is no frontend game-import page.
Server direct import remains `POST /api/v1/servers/import`, field `file`.
Direct game import uses `REPO_IMPORT_MAX_BYTES` (64 GiB default) for both
multipart ingestion and the import helper, plus the existing
`REPO_IMPORT_MAX_ENTRY_BYTES`, `REPO_IMPORT_MAX_TOTAL_BYTES`, and
`REPO_IMPORT_MAX_ENTRIES` extraction budgets. Direct HTTP ingestion uses
`HTTP_TRANSFER_TIMEOUT_MS`; remote imports retain `REPO_IMPORT_TIMEOUT_MS`.
Parent, library rows, and links commit in one database transaction; failures
before commit clean up newly written files. This is compensating filesystem
cleanup, not crash-atomic storage.

The repo retains the original outer ZIP and preserves this manifest extension;
it adds no separate library-file browse API or library schema. Repo name/icon
edits may make ordinary served metadata differ from the embedded manifest, but
all attachment descriptors/metadata must match the ZIP's embedded `libraryFiles`.

Linked library source files must be complete; missing attachments fail the whole
export. This does not change legacy server-export behavior that skips missing
raw server archives/config files. Restart the main app and repo to load the new
code; this extension requires no new database migration.

Attachments consume main-app outer/export and aggregate extraction budgets
(64 GiB defaults), deadlines, disk headroom, and shared transfer admission; they
are not raw game/server archives subject to the separate 50 GiB archive cap.
An uncapped library upload can be too large to export or ingest: the whole
operation fails rather than omitting or truncating attachments.

### Storage and transfers

**The repo's selected-entry caps are independent of its 64 GiB outer ZIP cap.**
In `repo/.env`, `REPO_ZIP_MAX_ENTRY_BYTES=536870912` defaults to 512 MiB per
attachment/image and `REPO_ZIP_MAX_TOTAL_BYTES=2147483648` to 2 GiB combined
selected metadata, images, and library attachments. Opaque nested library ZIPs
count as decompressed outer-entry content even though their contents are not
recursively extracted. Larger files require explicitly raising these existing
repo settings as well as satisfying main-app limits, proxy limits, disk space,
and deadlines. There are no automatic overrides or new environment variables;
exceeding a limit fails the whole operation without dropping attachments.

Store bytes privately under `server/data/library-files`, not a static mount.
Private filesystem storage does not make the public download endpoint private.
ZIP validation is container sanity only: no extraction, full CRC verification,
or malware scanning.

Uploads are disk-streamed without full-file buffering or an application upload
byte cap. They use shared two-transfer process-local admission and the existing
`HTTP_TRANSFER_TIMEOUT_MS` (default `21600000`, six hours), not the game/server
archive byte caps. Filesystem/storage/proxy limits still apply; uncapped admin
uploads can exhaust disk. Uploads are browser-request-bound, not background or
resumable; a failed/lost response may follow persistence, so inspect the list
before retrying.

No new environment setting is required. Operators should ensure proxy body
limits, buffering, and timeouts suit large files and consider a dedicated volume,
quota, and monitoring. Do not claim very large uploads have been verified end to end.

## Client (Vue 3 + Pinia)

### Blockly editor

The optional Streamable HTTP Blockly MCP endpoint is `${API_PREFIX}/mcp/blockly`.
It is disabled unless `MCP_BLOCKLY_TOKEN` is set (minimum 32 characters). The
dedicated bearer token grants script-editing authority, rejects browser Origin
requests, and is independent of user sessions. Require HTTPS at a trusted proxy
and block direct remote access to the HTTP API. Tools list targets and block
types, read scripts with revisions, and atomically update workspace plus code
generated by the client Blockly implementation. Revisions include server config
context. Open unsaved forms are not synchronized. See [README.md](README.md#blockly-mcp).

[client/src/blocky/](client/src/blocky/) ports the ServerV2 Blockly block definitions, generators,
toolboxes, and workspace layout. Keep the original block type names, input
names, extra state, and generated runtime calls compatible with saved ServerV2
workspace JSON. The new API continues storing workspace objects in the existing
`*Blockly` fields; no database or workspace migration is required.

[BlocklyEditor.vue](client/src/components/BlocklyEditor.vue) adapts that editor to [RunScripts.vue](client/src/components/RunScripts.vue).
Opening or switching tabs does not regenerate an unchanged saved script.
Fullscreen moves the existing workspace to the page body, keeps Blockly's
floating fields and dropdowns above it, and resizes without resetting the
viewport. It restores body scrolling when closed or unmounted.
The game-server edit form supplies its uploaded config names and URLs to the
Download Config block; a new server has no uploaded configs yet.
Attached File Library ZIPs are selectable in **File > Download File** for servers.
The agent downloads the selected attachment by local library ID under its original
filename. Server exports include versioned `fileReferences` metadata linking
source IDs and config URLs to bundled entries. Direct and repo imports map these
to newly created files and regenerate Blockly only when the saved script exactly
matches generation with the source context. Imports keep scripts and workspaces
unchanged when verification fails or a reference is missing or ambiguous; those
operations require review. Older exports lack reliable library identity mappings.

Server Edit includes an admin-only Script Reference Review for all five server
operations. It lists nested Blockly library/config references and requires an
explicit selection for every reference in an operation. Existing references are
unverified until reviewed, including matching IDs on imported servers. Config
names must be unique and library files must still be attached. Repairs check a
revision of the saved script, workspace, config definitions and file context,
and save workspace and generated JavaScript together. If the saved JavaScript
differs from code generated from the old workspace and current context, the
administrator must acknowledge replacing it. A changed context makes the review
unverified again. Unsupported workspaces or references without unique block IDs
require manual attention; raw JavaScript is not rewritten automatically. Code-only
download calls are flagged for manual review. The private `server_script_reviews`
table records per-operation status and revisions, not file identity; imports
record this status transactionally with the imported server and files.

Blockly exposes composable Number/BigInt operations in Math, text length,
`charCodeAt`, uppercase/lowercase and start/end padding in Text, an indexed loop in Control, and
variable reassignment in Custom Vars. Loop index variables are scoped to their
loop; Set/Get Variable values are local to one script. The BigInt literal block
accepts exact decimal, hexadecimal, binary, or octal integers with an optional
`n` suffix. Construct large BigInts from literals or text, not Number values,
to avoid JavaScript number precision loss. Generated code
requires JavaScript BigInt; external game-client compatibility is not verified.
The legacy `text_hash_48` block remains loadable but is no longer in the toolbox.
It uses UTF-16 code units, offset `1469598103934665603`, multiplier
`1099511628211`, and the low 48 bits. It is not a cryptographic hash or standard
FNV-1a.

The Signing category provides `sha1_prefix`, which hashes prefix bytes followed
by data bytes using Web Crypto SHA-1. Both inputs accept hexadecimal text or
`Uint8Array`; the result is hexadecimal text. For Halo Linux the prefix is the
ASCII string `halo-linux content signature` including its terminating zero byte
(`68616c6f2d6c696e757820636f6e74656e74207369676e617475726500`), and the data
is the first 48 player-profile bytes or 104 variant bytes. This block calculates
the signature only; it does not assemble or write the profile. The runtime must
provide `globalThis.crypto.subtle`, which is not verified for external game
clients. `hex_to_bytes` constructs a byte array from hexadecimal text without a
runtime helper. Legacy `sign_bytes` HMAC blocks remain loadable but are no longer
in the toolbox. Set/Get Variable values are local to one script execution, not
shared across lifecycle tabs. Keys saved in blocks are not secret storage.

Run the compatibility tests from `client/` with
`bun test test/blockly-compatibility.test.ts`.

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
- `/api` and `/uploads` → `http://localhost:3000`
- `/ws` → `ws://localhost:3000`

For source development, Vite reads the API `PORT` from `server/.env`, falling
back to the repository-root `.env`. An exported `PORT` takes precedence.

`server.allowedHosts: ['.local']` lets the Vite dev server accept the mDNS `<name>.local` Host header.

## Running the App

The project runs as plain processes — no containers.

### Services

| Service | Directory | Port | Description |
|---|---|---|---|
| `app` | `server/` | 3000 | Express API — restarts on changes via `bun --watch run src/server.ts`, auto-migrates on start |
| `client` | `client/` | 5173 | Vue 3 frontend with the Vite dev server; proxies `/api`, `/uploads`, `/ws` to port 3000 by default |
| `repo` | `repo/` | 4000 | Standalone game and game-server repo service (Bun + Hono + SQLite) — JSON API only |
| `agent` | `agent/` | 3001 | Host agent (Bun) — authenticated lifecycle/logging over `/ws/agent`; HTTP health only |

### How it works

- Each service runs directly on the host with its own package manager: `bun` for `server/`, `repo/`, and `agent/`, `npm` for `client/`.
- The API opens `server/data/lannexus2.db` (SQLite) and applies pending migrations on startup.
- The client's Vite dev server proxies `/api`, `/uploads`, and `/ws` to API port 3000 by default.
- The repo service serves its JSON API under `/games` and `/servers`. It has no HTML interface; game and game-server export archives are uploaded, listed, downloaded, renamed, and deleted through the API. Write endpoints can require a bearer token (`REPO_AUTH_TOKEN`); reads stay public.

### Environment variables

Configured in `server/.env` (Bun loads it automatically). Key variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | 3000 in source runs; 80 in the standalone build | API port |
| `API_PREFIX` | `/api/v1` | API route prefix |
| `MDNS_ENABLED` | `true` | Enable the built-in mDNS/DNS-SD responder |
| `MDNS_HOSTNAME` | `lannexus` | Single DNS label advertised as `<hostname>.<domain>` |
| `MDNS_DOMAIN` | `local` | Dotted DNS domain; non-`local` values warn because OS mDNS resolvers only resolve `.local` |
| `MDNS_INTERFACE` | unset | Optional interface name or IPv4 address override; invalid values fall back to auto-selection |
| `MDNS_SERVICE_NAME` | `lanNexus2` | DNS-SD instance name; no leading/trailing/consecutive dots |
| `MDNS_SERVICE_PORT` | `5173` in source runs; API `PORT` in packaged builds | Advertised SRV port |
| `ARCHIVE_UPLOAD_MAX_BYTES` | `53687091200` | Raw game/server archive upload limit (50 GiB); agent install limit is unchanged |
| `SERVER_IMPORT_MAX_BYTES` | `68719476736` | Server export ZIP import limit (64 GiB) |
| `HTTP_TRANSFER_TIMEOUT_MS` | `21600000` | Incoming HTTP upload/response deadline (6 hours) |
| `DATABASE_PATH` | `./data/lannexus2.db` | SQLite file path (relative to `server/`); `:memory:` is supported |
| `APP_URL` | `http://localhost:5173` in source runs; local API URL in packaged builds | Canonical public URL; used for `FRONTEND_URL`, `CORS_ORIGIN`, and the default Discord callback |
| `CORS_ORIGIN` | _(derived from `APP_URL`)_ | Allowed CORS origin |
| `LOG_LEVEL` | `debug` | Server log level |
| `IGDB_HTTP_TIMEOUT_MS` | `10000` | Timeout for IGDB API/token requests |
| `FINDER_HTTP_TIMEOUT_MS` | `5000` | Timeout for RAWG/SteamGridDB/Steam finder requests |
| `REPO_HTTP_TIMEOUT_MS` | `15000` | Timeout for remote repo list/detail/image/health requests |
| `REPO_UPLOAD_TIMEOUT_MS` | `21600000` | Export staging and repo upload deadline (6 hours) |
| `REPO_UPLOAD_MAX_BYTES` | `68719476736` | Max outer game/server export ZIP size for upload (64 GiB) |
| `REPO_IMPORT_TIMEOUT_MS` | `21600000` | Repo import deadline, including download and extraction (6 hours) |
| `REPO_IMPORT_MAX_BYTES` | `68719476736` | Max downloaded outer export ZIP size (64 GiB) |
| `REPO_IMPORT_MAX_ENTRY_BYTES` | `68719476736` | Max decompressed size of one ZIP entry (64 GiB); nested server archives also obey `ARCHIVE_UPLOAD_MAX_BYTES` |
| `REPO_IMPORT_MAX_TOTAL_BYTES` | `68719476736` | Max combined decompressed size (64 GiB) |
| `REPO_IMPORT_MAX_ENTRIES` | `1000` | Max scanned ZIP records, including skipped entries and directories |
| `REPO_SSRF_DENY_PRIVATE` | `false` | Block repo hosts that resolve to private/reserved addresses |

### First-time setup

```bash
# Terminal 1 — API
cd server && bun install && bun run dev

# Terminal 2 — web client
cd client && npm install && npm run dev

# Terminal 3 — game repo (optional)
cd repo && bun install && bun run dev

# Terminal 4 — host agent (optional, trusted LAN only: unencrypted execution)
cd agent && bun install && bun run start -- --server http://localhost --allow-insecure-execution
```

Open `http://localhost:5173`.

### LAN access

The API runs a native client UDP discovery responder on `0.0.0.0:50000`. It accepts only `lannexus://get_ip` and unicasts JSON (`protocol`, `port`, `serverName`, `version`, `maintenance`) to the sender's IP and source port. The native client binds port `0` for an OS-assigned reply port. It advertises HTTP on `PORT`, not the Vite port. `SERVER_NAME` defaults to `LAN Nexus Server`; set `UDP_DISCOVERY_ENABLED=false` to disable discovery. Allow server UDP `50000`, client application UDP replies, and the API's TCP port through LAN firewalls. Startup/socket failures are logged without stopping HTTP.

The API runs a built-in mDNS/DNS-SD responder (no Avahi or systemd-resolved) that advertises `<MDNS_HOSTNAME>.<MDNS_DOMAIN>` (default `lannexus.local`). The advertised `MDNS_SERVICE_PORT` defaults to the Vite port (`5173`) in source runs and the API `PORT` in packaged builds. Set `MDNS_INTERFACE` when the host has multiple LAN interfaces and `MDNS_ENABLED=false` to opt out.

When using Discord login, register the callback URL that matches how you reach the server, e.g. `http://<host-ip>/api/v1/auth/discord/callback` in the Discord Developer Portal.

### Gotchas

1. **`node_modules` are installed per-service** — run `bun install` in `server/`, `repo/`, and `agent/`, `npm install` in `client/`. There are no container-managed dependency volumes.
2. **Schema changes need migrations** — after modifying schema files in `server/src/db/schema/`, run `bun run db:generate` and commit the generated SQL. `bun run db:migrate` applies pending migrations, and the server also auto-migrates on start.
3. **SQLite is a file, not a server** — stop the app before touching the DB file directly. Back it up by copying `server/data/lannexus2.db` (plus `-wal`/`-shm` if present) while the app is stopped.

## Scripts Quick Reference

Run from `server/`:

| Command | Purpose |
|---|---|
| `bun run dev` | Restart the dev server on changes (auto-migrates on start) |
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
