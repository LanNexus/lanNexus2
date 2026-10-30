# lanNexus2 — AI Context File

> **This file is the single source of truth for AI assistants working on this project.**
> Read it before making any changes. It covers architecture, patterns, conventions, and gotchas.

## Stack

- **Runtime**: Bun 1.x (ESM only — `"type": "module"` in package.json)
- **HTTP**: Express 4
- **ORM**: Drizzle ORM with `mysql2` driver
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
- The `index.ts` at root is a Bun dev utility — real entry point is `src/server.ts`

## TypeScript Config

- `moduleResolution: "Bundler"`, `target: "ESNext"`, `strict: true`
- `types: ["bun-types"]` — Bun globals are typed
- `isolatedModules: true` — can't use `const enum` or other non-isolated features

## Path Aliases (from `tsconfig.json`)

```typescript
@/*          → ./src/*
@/config/*   → ./src/config/*
@/db/*       → ./src/db/*
@/middleware/* → ./src/middleware/*
@/modules/*  → ./src/modules/*
@/shared/*   → ./src/shared/*
```

Always use these aliases for imports within `src/`. The client uses relative imports.

## Module Pattern (how new features are added)

Every domain feature gets a folder under `src/modules/<feature>/`:

```
src/modules/<feature>/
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

The `src/shared/types/api-response.ts` file explicitly documents: "No `success` boolean. No `data` wrapper."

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

### Key functions (`src/auth/session.ts`)

- `createSession(userId)` → returns `{ session, token }`
- `validateSessionToken(token)` → returns `{ session, user, fresh }`
- `invalidateSession(sessionId)` — delete one session
- `invalidateAllSessions(userId)` — delete all sessions for a user

### Cookie helpers (`src/auth/cookie.ts`)

- `createSessionCookie(token)` → Set-Cookie header string
- `clearSessionCookie()` → Set-Cookie header to clear
- `parseSessionCookie(header)` → extract token from Cookie header

### Express Request augmentation (`src/middleware/auth.ts`)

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

### Connection

```typescript
import { db } from '@/db/client';  // Drizzle instance singleton
```

### Schema files (`src/db/schema/`)

- `users.ts` — `users` table (id, email, passwordHash, displayName, role, createdAt, updatedAt)
- `sessions.ts` — `sessions` table (id, userId, expiresAt)
- `games.ts` — `games` table (UUID id, name, description, images, type, status, needsKey, executable(s), timestamps)
- `index.ts` — barrel export of all schemas + types

### Schema conventions

- Use `varchar()`, `int()`, `text()`, `boolean()`, `timestamp()`, `json()` from `drizzle-orm/mysql-core`
- Timestamps: `.notNull().defaultNow()` for createdAt, `.notNull().defaultNow().onUpdateNow()` for updatedAt
- Types exported as `typeof table.$inferSelect` and `typeof table.$inferInsert`
- Games use UUID `varchar(36)` as primary key (generated with `crypto.randomUUID()`)

### Drizzle queries

```typescript
import { eq, and, like, sql } from 'drizzle-orm';

// Select with where
const [rows] = await db.select().from(games).where(eq(games.id, id)).limit(1);

// Insert
const [result] = await db.insert(users).values({ email, passwordHash });
const userId = result.insertId;

// Update
await db.update(games).set(input).where(eq(games.id, id));

// Delete
await db.delete(games).where(eq(games.id, id));

// Count with raw SQL
const [row] = await db.select({ total: sql<number>`count(*)` }).from(games).where(whereClause);
```

### Migrations

- `bun run db:push --force` — push schema directly (dev only)
- `bun run db:generate` — generate migration SQL files
- `bun run db:migrate` — run pending migrations

## Config

```typescript
import { env } from '@/config';
// env.PORT, env.API_PREFIX, env.DATABASE_HOST, etc.
```

Validated with Zod at startup, frozen with `Object.freeze()`. Missing/invalid env vars cause immediate process exit with clear error message.

## Uploads

```typescript
import { uploadImage, UPLOAD_BASE_URL } from '@/middleware/upload';
```

- Multer disk storage to `public/uploads/games/`
- Allowed: JPEG, PNG, WebP, GIF (5MB max)
- Files named with `crypto.randomUUID()` + original extension
- Served statically at `/uploads` via Express static middleware
- `UPLOAD_BASE_URL = '/uploads/games'`

## Client (Vue 3 + Pinia)

### API layer

```typescript
// client/src/api/axios.ts
export const api = axios.create({ baseURL: '/api/v1', withCredentials: true });
```

All API functions are in `client/src/api/` — `auth.ts`, `games.ts`.

### Stores

- `client/src/stores/auth.ts` — `useAuthStore()` with user state, login/register/logout
- `client/src/stores/games.ts` — `useGamesStore()` with games list, CRUD, pagination

### Routing

Standard Vue Router with lazy-loaded routes:
- `/` — Home
- `/login` — Login
- `/games` — Games list
- `/games/:id` — Game detail
- `/games/:id/edit` — Game edit

### Dev proxy

Vite proxy in `vite.config.ts`:
- `/api` → `http://app:3000`
- `/uploads` → `http://app:3000`

## Docker

```
docker compose up          # starts app + client + MySQL
bun run docker:db:push     # create tables
```

Services: `app` (port 3000), `client` (port 5173), `db` (MySQL 8.4, port 3306)

## Scripts Quick Reference

| Command | Purpose |
|---|---|
| `bun run dev` | Hot-reload dev server |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | Run tests with bun test |
| `bun run db:push --force` | Push schema to DB (dev) |
| `bun run db:generate` | Generate migration SQL |
| `bun run docker:up` | Start all containers |
| `bun run docker:db:push` | Push schema in container |

## Gotchas & Non-Obvious Patterns

1. **`createAsyncRouter()` is required** — If you use plain `express.Router()`, handlers must manually call `res.json()` and catch errors. Always use `createAsyncRouter()`.

2. **204 status** — Call `res.status(204)` for DELETE/logout. The router detects 204 and calls `res.end()` instead of `res.json()`.

3. **Errors go to global handler** — Never wrap controller logic in try/catch unless you're doing something specific. Just throw; the error middleware handles it.

4. **Zod coerce for query params** — Query strings arrive as strings. Use `z.coerce.number()` not `z.number()` for numeric query params.

5. **`req.body` is already parsed** — The `validate()` middleware replaces `req.body` with the Zod-parsed value. Cast it with `as MyInputType`.

6. **`req.user` is typed via global augmentation** — The type comes from `src/middleware/auth.ts`'s `declare global` block, not from a separate type file.

7. **Session token is hashed before DB storage** — The raw token goes in the cookie. Only the SHA-256 hash goes in the database. `hashToken()` before any DB operation.

8. **Password hashing uses Bun built-in** — `Bun.password.hash()` with Argon2id. No bcrypt/argon2 npm packages needed.

9. **Drizzle `insertId`** — For auto-increment tables, `db.insert().values()` returns `[result]` where `result.insertId` is the new row's ID.

10. **`noUncheckedIndexedAccess` is on** — Array index access returns `T | undefined`. Always check `.length > 0` or use optional chaining.

## Adding a New Module (Step-by-Step)

1. Create `src/modules/<name>/` directory
2. Define DB table in `src/db/schema/<name>.ts`, export from `schema/index.ts`
3. Create `<name>.validation.ts` with Zod schemas
4. Create `<name>.resource.ts` extending `Resource<T>`
5. Create `<name>.controller.ts` with async handler functions
6. Create `<name>.routes.ts` using `createAsyncRouter()`
7. Register router in `src/app.ts` with `app.use(env.API_PREFIX + '/<path>', router)`
8. Run `bun run db:push --force` to create tables
