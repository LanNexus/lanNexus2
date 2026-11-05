# lanNexus2 — Technical Design Document

> **Version**: 1.5
> **Status**: Approved for implementation
> **Stack**: Bun + Express + Drizzle ORM + Zod + SQLite + TypeScript (ESM)

---

## Table of Contents

1. Project Directory Structure
2. TypeScript Configuration
3. Dependency List
4. Environment / Config Strategy
5. Database Layer
6. Express App Structure
7. Auth System
8. Permission / Authorization System
9. Request Validation
10. Error Handling
11. API Response Format
12. Bun-Specific Patterns
13. Logging Strategy
14. CORS & Security
15. Testing Strategy
16. Future-Proofing

---

## 1. Project Directory Structure

```
lanNexus2/
├── src/
│   ├── auth/
│   │   ├── crypto.ts            # Session token generation + password hashing
│   │   ├── session.ts           # Session CRUD + validation
│   │   └── cookie.ts            # Cookie creation/parsing helpers
│   ├── config/                  # Environment config, constants
│   │   ├── env.ts               # Zod-validated env loader
│   │   └── index.ts             # Re-exports, frozen config object
│   ├── db/
│   │   ├── client.ts            # Drizzle connection singleton
│   │   ├── schema/              # Drizzle table definitions
│   │   │   ├── users.ts
│   │   │   ├── sessions.ts      # Session table schema
│   │   │   └── index.ts         # barrel export of all schemas
│   │   ├── migrations/          # Generated SQL migration files
│   │   └── seed.ts              # Dev seed script (optional)
│   ├── middleware/
│   │   ├── auth.ts              # Session-based auth middleware
│   │   ├── validate.ts          # Zod request validation middleware
│   │   ├── error.ts             # Global error handler
│   │   ├── request-logger.ts    # Inbound request logger
│   │   └── rate-limit.ts        # Rate limiting (future)
│   ├── modules/                 # Feature modules (one per domain)
│   │   └── auth/                # Auth module (register, login, logout, me)
│   │       ├── auth.routes.ts
│   │       ├── auth.controller.ts
│   │       ├── auth.validation.ts
│   │       ├── auth.permissions.ts
│   │       └── auth.types.ts
│   ├── shared/
│   │   ├── errors/              # Custom error classes
│   │   │   ├── base.ts
│   │   │   ├── http-errors.ts
│   │   │   └── index.ts
│   │   ├── permissions/         # Permission system (authorize middleware + composers)
│   │   │   ├── types.ts         # AuthUser, Permission, ContextValue types
│   │   │   ├── roles.ts         # Role type + type guard
│   │   │   ├── authorize.ts     # authorize() middleware + anyOf/allOf/not composers
│   │   │   └── index.ts         # Barrel export
│   │   ├── utils/               # Pure utility functions
│   │   │   └── pagination.ts
│   │   └── types/               # Shared TypeScript types
│   │       └── api-response.ts
│   ├── app.ts                   # Express app factory
│   └── server.ts                # Entry point: starts the HTTP server
├── drizzle.config.ts            # Drizzle Kit configuration
├── tsconfig.json                # TypeScript configuration
├── package.json                 # Dependencies and scripts
├── .env.example                 # Template for environment variables
├── .env                         # Local environment (gitignored)
├── .gitignore
└── bunfig.toml                  # Bun-specific configuration
```

### Rationale

- **`src/config/`** — Single source of truth for environment variables. Loaded once at startup, validated with Zod, frozen into an immutable object.
- **`src/db/`** — All database concerns isolated here. Schema files are per-domain, barrel-exported for Drizzle's migration generator.
- **`src/modules/`** — Each domain feature gets its own folder with routes, controller, validation, and permissions files. This is the primary organizational unit. As the project grows, new modules slot in without touching existing ones.
- **`src/shared/permissions/`** — Cross-cutting authorization infrastructure: the `authorize()` middleware factory, composer functions (`anyOf`/`allOf`/`not`), and shared types. Per-module permission functions live alongside the routes they protect (e.g., `src/modules/posts/posts.permissions.ts`).
- **`src/shared/`** — Cross-cutting concerns: error classes, response envelope types, reusable utilities. Nothing here is specific to a single module.
- **`app.ts` vs `server.ts`** — `app.ts` exports a factory function that wires middleware and routes. `server.ts` imports that factory and starts Bun's HTTP server. This separation makes testing easy (import `app` without starting a port).
- **`drizzle.config.ts`** at root — Drizzle Kit expects it here for CLI commands.

---

## 2. TypeScript Configuration

**`tsconfig.json`**:
```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ESNext"],
    "types": ["bun-types"],

    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "exactOptionalPropertyTypes": false,

    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": false,
    "sourceMap": true,

    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "skipLibCheck": true,

    "baseUrl": ".",
    "paths": {
      "@/*": ["./src/*"],
      "@/config/*": ["./src/config/*"],
      "@/db/*": ["./src/db/*"],
      "@/middleware/*": ["./src/middleware/*"],
      "@/modules/*": ["./src/modules/*"],
      "@/shared/*": ["./src/shared/*"]
    }
  },
  "include": ["src/**/*.ts", "drizzle.config.ts"],
  "exclude": ["node_modules", "dist"]
}
```

### Key Decisions

| Setting | Value | Rationale |
|---------|-------|-----------|
| `module` | `ESNext` | Bun is natively ESM. No CommonJS interop needed. |
| `moduleResolution` | `Bundler` | Required for Bun. Resolves package exports correctly. |
| `target` | `ESNext` | Bun supports modern syntax natively — no down-compilation. |
| `types` | `["bun-types"]` | Provides `Bun`, `BunFile`, and Bun's global types. |
| `strict` | `true` | Non-negotiable. Catches the entire category of null/undefined bugs. |
| `paths` | See above | Absolute imports without relative `../../../` chains. |

> **Note**: With Bun, you can run `.ts` files directly without compiling. `tsconfig.json` is for the editor, Drizzle Kit, and production builds only.

---

## 3. Dependency List

### Production Dependencies

| Package | Version (latest) | Purpose |
|---------|-------------------|---------|
| `express` | ^4.21 | HTTP framework. Mature middleware ecosystem. |
| `drizzle-orm` | ^0.38 | Type-safe ORM with SQLite support via `bun:sqlite`. |
| `zod` | ^3.24 | Runtime validation — requests, env vars, config. |
| `@oslojs/encoding` | ^1.1 | Session ID generation (Base32 encoding). |
| `@oslojs/crypto` | ^1.0 | SHA-256 hashing for token hashing. |
| `arctic` | ^3.0 | OAuth 2.0 client (for future Google/GitHub login). |
| `cors` | ^2.8 | CORS middleware for cross-origin requests. |
| `helmet` | ^8.0 | Security headers middleware. |

### Dev Dependencies

| Package | Version (latest) | Purpose |
|---------|-------------------|---------|
| `bun-types` | latest | TypeScript types for Bun runtime. |
| `typescript` | ^5.7 | Type checking and editor support. |
| `drizzle-kit` | ^0.30 | CLI for generating migrations and introspecting schema. |
| `@types/express` | ^5.0 | Type definitions for Express. |
| `@types/cors` | ^2.8 | Type definitions for CORS. |

### Why These Choices

- **Express over Fastify/Koa**: Largest middleware ecosystem, most developers know it, easy to add WebSocket later (express + `ws` or `socket.io`).
- **Drizzle ORM over Prisma**: Lighter, closer to SQL, better TypeScript inference, no generated client to manage, migration control is explicit.
- **Self-rolled sessions over Lucia**: Lucia v3 was deprecated March 2025 with no security patches. The author now recommends implementing sessions yourself — the code is simple (~100 lines). We use Oslo (same author, still maintained) for crypto primitives and Bun's built-in Argon2id for password hashing. This gives us full control, zero vendor risk, and patterns that are proven by Lucia's own migration guides.
- **`arctic` for future OAuth**: Same ecosystem as Oslo, maintained by Lucia's author. When we add Google/GitHub login later, it's a drop-in.
- **SQLite via `bun:sqlite` over MySQL**: The database is a single file managed by the runtime — no separate server process, no connection pool, no container. WAL mode plus `busy_timeout` handles concurrent readers, and migrations apply at startup.

---

## 4. Environment / Config Strategy

### `.env.example` (template, committed to repo)

```env
# Server
NODE_ENV=development
PORT=3000
API_PREFIX=/api/v1

# Database
DATABASE_PATH=./data/lannexus2.db

# Auth (session cookies — no secrets needed in env)

# CORS
CORS_ORIGIN=http://localhost:5173

# Logging
LOG_LEVEL=debug
```

### `src/config/env.ts`

```typescript
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),

  // SQLite database file. Relative paths resolve against the server/ directory.
  // The special value ':memory:' is passed through untouched.
  DATABASE_PATH: z.string().min(1).default('./data/lannexus2.db'),

  // Canonical public URL. FRONTEND_URL, CORS_ORIGIN and DISCORD_REDIRECT_URI
  // are derived from it when they are not set explicitly.
  APP_URL: z.string().url().optional(),
  CORS_ORIGIN: z.string().url().or(z.literal('*')).optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = Object.freeze(parsed.data);
export type Env = typeof env;
```

### `src/config/index.ts`

```typescript
export { env } from './env';
```

### Key Decisions

1. **Validate at startup, fail fast** — If env vars are missing or invalid, the process exits immediately with a clear error. No silent misconfigurations.
2. **`Object.freeze()`** — Prevents accidental mutation of config at runtime.
3. **`safeParse` not `parse`** — Gives structured Zod error output instead of throwing, so we can print all invalid fields at once.
4. **Bun auto-loads `.env`** — Bun reads `.env` before any other code runs, so no `dotenv` import is needed.
5. **`NODE_ENV=test`** — Allows test-specific behavior (e.g., use a separate test database).

---

## 5. Database Layer

### Connection Setup — `src/db/client.ts`

```typescript
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { env } from '../config';
import * as schema from './schema';

// The database stores password hashes, session tokens, and OAuth tokens, so
// create files with owner-only permissions.
process.umask(0o077);

const isMemory = env.DATABASE_PATH === ':memory:';

if (!isMemory) {
  mkdirSync(path.dirname(env.DATABASE_PATH), { recursive: true });
  chmodSync(path.dirname(env.DATABASE_PATH), 0o700);
}

const sqlite = new Database(env.DATABASE_PATH);

if (!isMemory) chmodSync(env.DATABASE_PATH, 0o600);

sqlite.run('PRAGMA journal_mode = WAL;');
sqlite.run('PRAGMA foreign_keys = ON;');
sqlite.run('PRAGMA synchronous = NORMAL;');
sqlite.run('PRAGMA busy_timeout = 5000;');

export const db = drizzle(sqlite, { schema });
export type DB = typeof db;

// Apply pending migrations on startup so a fresh checkout only needs
// `bun run dev`. The generated migrations ship with the source.
const migrationsFolder = path.join(import.meta.dir, 'migrations');
if (existsSync(migrationsFolder)) {
  migrate(db, { migrationsFolder });
}
```

### Schema Organization

**Per-table files** inside `src/db/schema/`, each exporting its table definition:

**`src/db/schema/users.ts`**:
```typescript
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';
import type { Role } from '@/shared/permissions';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('user'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
```

**`src/db/schema/sessions.ts`**:
```typescript
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: integer('user_id').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
});

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
```

> **Note**: The session table is managed by our session service (`src/auth/session.ts`). Do not manually insert or update rows — use `createSession()`, `invalidateSession()`, etc.

**`src/db/schema/index.ts`** (barrel):
```typescript
export * from './users';
export * from './sessions';
```

### `drizzle.config.ts` (at project root)

```typescript
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema',
  out: './src/db/migrations',
  dialect: 'sqlite',
  dbCredentials: {
    url: process.env.DATABASE_PATH ?? './data/lannexus2.db',
  },
  verbose: true,
  strict: true,
});
```

### Migration Strategy

1. **Generate**: `bun run db:generate` — creates SQL files in `src/db/migrations/`.
2. **Apply**: `bun run db:migrate` — runs pending migrations against the database.
3. **Workflow**:
   - After editing schema → run `bun run db:generate`
   - Commit the generated SQL
   - On deploy → run `bun run db:migrate`
4. **Never edit generated SQL by hand** — always regenerate from schema.
5. Migrations are also applied automatically at server startup (`src/db/client.ts`).
6. **`drizzle-kit push` and `drizzle-kit studio` do not work with `bun:sqlite`** — they are not available.

---

## 6. Express App Structure

### `src/app.ts` — App Factory

```typescript
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config';
import { requestLogger } from './middleware/request-logger';
import { errorHandler } from './middleware/error';
import { authRouter } from './modules/auth/auth.routes';

export function createApp() {
  const app = express();

  // Security
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));

  // Body parsing
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Logging
  app.use(requestLogger);

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Routes
  app.use(env.API_PREFIX, authRouter);

  // Error handler (must be last)
  app.use(errorHandler);

  return app;
}
```

### `src/server.ts` — Entry Point

```typescript
import { createApp } from './app';
import { env } from './config';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);
});
```

### Controller Pattern

Each module follows a two-layer pattern:

| Layer | Responsibility | Test approach |
|-------|---------------|---------------|
| **Route** | URL pattern, method, attaches validation + middleware + controller | Integration test |
| **Controller** | Business logic, DB calls, session management, sends response | Unit test (mock db) |

Controllers are **async functions** (not classes). They handle the full request lifecycle: check constraints, perform DB operations, set cookies, and send responses. Errors are forwarded to the global handler via `next(err)`.

**Why no separate service layer?** For this stack, a separate service layer adds indirection without meaningful benefit. Controllers are already transport-agnostic (they receive `req`/`res`, not Express-specific types). When WebSocket is added, we can extract shared logic into plain functions if needed — but premature abstraction is worse than duplication.

### Key Decisions

- **Routes are declarative** — they only wire HTTP concerns (method, path, middleware) and delegate to controller functions.
- **Controllers own the full request lifecycle** — DB operations, cookie setting, response formatting.
- **Error forwarding via `next(err)`** — controllers never catch-and-format errors. The global error handler does that uniformly.

---

## 7. Auth System (Self-Rolled Sessions)

We implement sessions ourselves using Oslo crypto primitives for token generation and Bun's built-in Argon2id for password hashing. This approach is the **official recommendation from Lucia's author** (who deprecated Lucia v3 in March 2025 for this exact reason — the code is simple enough that a library adds unnecessary overhead).

### Why Self-Rolled

- **Lucia v3 deprecated** (March 2025) — no security patches, no updates
- **Official recommendation**: The Lucia author now teaches implementing sessions yourself
- **~100 lines of code**: Session creation, validation, and invalidation are trivial
- **Full control**: No abstraction fighting, no adapter limitations
- **Oslo maintained**: The crypto primitives (`@oslojs/encoding`, `@oslojs/crypto`) are still actively maintained by the same author
- **Proven patterns**: Based on Lucia's official migration guides

### Session ID Generation — `src/auth/crypto.ts`

```typescript
import { sha256 } from '@oslojs/crypto/sha2';
import { encodeBase32LowerCaseNoPadding, encodeHexLowerCase } from '@oslojs/encoding';

/**
 * Generate a cryptographically random session token.
 * 25 bytes → 40 chars in Base32 → ~200 bits of entropy.
 */
export function generateSessionToken(): string {
  const bytes = new Uint8Array(25);
  crypto.getRandomValues(bytes);
  return encodeBase32LowerCaseNoPadding(bytes);
}

/**
 * Hash a session token for database storage.
 * We store the hash, not the raw token — so a DB leak doesn't compromise sessions.
 */
export function hashToken(token: string): string {
  return encodeHexLowerCase(sha256(new TextEncoder().encode(token)));
}
```

### Password Hashing

Uses **Bun's built-in `Bun.password`** — Argon2id with secure defaults:

```typescript
import { env } from '../config';

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, {
    algorithm: 'argon2id',
    memoryCost: 19456,  // 19 MiB
    timeCost: 2,
  });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}
```

### Session Lifecycle

| Phase | What Happens |
|-------|-------------|
| **Register** | Hash password with Argon2id (Bun built-in), create user row, create session, set session cookie |
| **Login** | Verify password, create session, set session cookie |
| **Request** | Read session cookie → validate via `validateSession()` → attach user to `req.user` |
| **Refresh** | Session auto-extends if past the 15-day halfway point of its 30-day lifetime |
| **Logout** | Delete session from DB, clear session cookie |

### Constants

```typescript
const SESSION_REFRESH_INTERVAL_MS = 1000 * 60 * 60 * 24 * 15; // 15 days
const SESSION_MAX_DURATION_MS = SESSION_REFRESH_INTERVAL_MS * 2; // 30 days
const SESSION_COOKIE_NAME = "session";
```

### Auth Service — `src/auth/session.ts`

```typescript
import { db } from '../db/client';
import { sessions, users } from '../db/schema';
import { eq } from 'drizzle-orm';
import { generateSessionToken, hashToken } from './crypto';
import { hashPassword, verifyPassword } from './crypto';
import type { Role } from '../shared/permissions/roles';

export type SessionValidationResult =
  | { session: Session; user: User; fresh: boolean }
  | { session: null; user: null; fresh: boolean };

export interface Session {
  id: string;
  userId: number;
  expiresAt: Date;
}

export interface User {
  id: number;
  email: string;
  displayName: string | null;
  role: Role;
}

export async function createSession(userId: number): Promise<{ session: Session; token: string }> {
  const token = generateSessionToken();
  const sessionId = hashToken(token);
  const session: Session = {
    id: sessionId,
    userId,
    expiresAt: new Date(Date.now() + SESSION_MAX_DURATION_MS),
  };

  await db.insert(sessions).values({
    id: session.id,
    userId: session.userId,
    expiresAt: session.expiresAt,
  });

  return { session, token };
}

export async function validateSessionToken(token: string): Promise<SessionValidationResult> {
  const sessionId = hashToken(token);

  const result = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (result.length < 1) {
    return { session: null, user: null, fresh: false };
  }

  const { session: sessionRow, user: userRow } = result[0];

  // If expired, delete it and return null
  if (Date.now() >= sessionRow.expiresAt.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    return { session: null, user: null, fresh: false };
  }

  // Refresh if past halfway point (15 days into a 30-day session)
  const fresh = Date.now() >= sessionRow.expiresAt.getTime() - SESSION_REFRESH_INTERVAL_MS;
  if (fresh) {
    sessionRow.expiresAt = new Date(Date.now() + SESSION_MAX_DURATION_MS);
    await db.update(sessions)
      .set({ expiresAt: sessionRow.expiresAt })
      .where(eq(sessions.id, sessionId));
  }

  return {
    session: { id: sessionRow.id, userId: sessionRow.userId, expiresAt: sessionRow.expiresAt },
    user: { id: userRow.id, email: userRow.email, displayName: userRow.displayName, role: userRow.role as Role },
    fresh,
  };
}

export async function invalidateSession(sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function invalidateAllSessions(userId: number): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

### Cookie Helpers — `src/auth/cookie.ts`

export function createSessionCookie(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_MAX_DURATION_MS / 1000)}; ${process.env.NODE_ENV === 'production' ? 'Secure;' : ''}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function parseSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? match[1] : null;
}
```

### Auth Middleware — `src/middleware/auth.ts`

```typescript
import type { Request, Response, NextFunction } from 'express';
import { validateSessionToken, parseSessionCookie, createSessionCookie, clearSessionCookie } from '../auth';
import { UnauthorizedError } from '../shared/errors';
import { hashToken } from '../auth/crypto';
import type { Role } from '../shared/permissions/roles';

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = parseSessionCookie(req.headers.cookie);
  if (!token) {
    return next(new UnauthorizedError('No session cookie'));
  }

  const { session, user, fresh } = await validateSessionToken(token);
  if (!session || !user) {
    res.setHeader('Set-Cookie', clearSessionCookie());
    return next(new UnauthorizedError('Invalid or expired session'));
  }

  // If session was refreshed, update the cookie
  if (fresh) {
    res.setHeader('Set-Cookie', createSessionCookie(token));
  }

  req.user = user;
  req.sessionId = session.id;
  next();
}

// Augment Express Request
declare global {
  namespace Express {
    interface Request {
      user?: { id: number; email: string; displayName: string | null; role: Role };
      sessionId?: string;
    }
  }
}
```

### Auth Controller — `src/modules/auth/auth.controller.ts`

```typescript
import type { Request, Response, NextFunction } from 'express';
import { db } from '../../db/client';
import { users } from '../../db/schema';
import { eq } from 'drizzle-orm';
import { ConflictError, UnauthorizedError } from '../../shared/errors';
import { hashPassword, verifyPassword } from '../../auth/crypto';
import { createSession, createSessionCookie, clearSessionCookie, invalidateSession } from '../../auth';
import type { RegisterInput, LoginInput } from './auth.validation';

export async function register(req: Request, res: Response, next: NextFunction) {
  try {
    const input = req.body as RegisterInput;

    const existing = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (existing.length > 0) {
      throw new ConflictError('Email already registered');
    }

    const passwordHash = await hashPassword(input.password);

    const [user] = await db.insert(users).values({
      email: input.email,
      passwordHash,
      displayName: input.displayName ?? null,
    }).returning({ id: users.id });

    const { token } = await createSession(user.id);

    res.setHeader('Set-Cookie', createSessionCookie(token));
    res.status(201).json({
      success: true,
      data: { id: user.id, email: input.email, displayName: input.displayName ?? null },
    });
  } catch (err) {
    next(err);
  }
}

export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    const input = req.body as LoginInput;

    const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!user) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const { token } = await createSession(user.id);

    res.setHeader('Set-Cookie', createSessionCookie(token));
    res.status(200).json({
      success: true,
      data: { id: user.id, email: user.email, displayName: user.displayName },
    });
  } catch (err) {
    next(err);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.sessionId) {
      await invalidateSession(req.sessionId);
    }
    res.setHeader('Set-Cookie', clearSessionCookie());
    res.status(200).json({ success: true, data: null });
  } catch (err) {
    next(err);
  }
}

export async function me(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json({
      success: true,
      data: req.user,
    });
  } catch (err) {
    next(err);
  }
}
```

### Session Refresh Strategy

1. Session lifetime: **30 days** total.
2. Refresh window: at **15 days** (halfway point), the session is silently extended to a fresh 30 days.
3. If the session is **expired**, it's deleted from the DB and the cookie is cleared.
4. On **password change**: call `invalidateAllSessions(userId)` to force re-login everywhere.
5. On **logout**: call `invalidateSession(sessionId)` + clear cookie.

> No JWT tokens. No refresh token rotation. The session cookie is the credential. The DB stores only a SHA-256 hash of the session token — a database leak does not compromise active sessions.

---

## 8. Permission / Authorization System

The permission system follows the **Laravel Gates pattern**: named functions `(user, ...context) => boolean | Promise<boolean>` that determine whether a user can perform an action. Permissions work as Express route middleware via the `authorize()` factory, and are co-located with the module they govern.

### Design Goals

| Goal | How |
|------|-----|
| **Simple** | A permission is a plain function — no classes, no registration, no framework |
| **Composable** | `anyOf()`, `allOf()`, `not()` composers combine permissions with short-circuit evaluation |
| **Middleware-native** | `authorize(permission, ...context)` chains after `authenticate` as route middleware |
| **Co-located** | Each module defines its own `permissions.ts` — authorization logic lives next to the routes it protects |
| **Transport-agnostic** | Permission functions take `(user, ...context)`, not `req`/`res` — reusable across HTTP, WebSocket, GraphQL |
| **Type-safe** | TypeScript overloads on `authorize()` infer context types from the permission signature |

### Core Types — `src/shared/permissions/types.ts`

```typescript
import type { Request } from 'express';

/**
 * The authenticated user shape — mirrors the augmentation in src/middleware/auth.ts.
 * The `role` field is included because the users table has a role column.
 */
export type AuthUser = NonNullable<Request['user']>;

/**
 * A permission is a named function that decides if a user can do something.
 *
 * - Zero context:    (user) => boolean          — global ability (e.g., "can manage settings")
 * - With context:    (user, postId) => boolean  — resource-level (e.g., "can edit this post")
 * - Async allowed:   (user, postId) => Promise<boolean> — DB-backed checks
 *
 * Returns `true` = allowed, `false` = denied.
 */
export type Permission<Ctx extends readonly unknown[] = []> = (
  user: AuthUser,
  ...context: Ctx
) => boolean | Promise<boolean>;

/**
 * A context value that can be static or extracted from the request.
 * `authorize(canEditPost, (req) => Number(req.params.id))`
 */
export type ContextValue<T> = T | ((req: Request) => T);
```

**Key design decision**: `AuthUser` is derived from the existing `Express.Request` augmentation in `src/middleware/auth.ts`, not a separate type. Since the users table has a `role` column and the session validation projects it into `req.user`, all permission functions get `user.role` with full type safety — no separate type to keep in sync.

### Middleware Factory + Composers — `src/shared/permissions/authorize.ts`

```typescript
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { Permission, ContextValue, AuthUser } from './types';
import { ForbiddenError, UnauthorizedError } from '../errors';

// ─── Resolve context (static value or extractor function) ───────────────────

function resolveContext<T>(value: ContextValue<T>, req: Request): T {
  return typeof value === 'function' ? (value as (req: Request) => T)(req) : value;
}

// ─── authorize() ────────────────────────────────────────────────────────────
//
// Chains after `authenticate`. Evaluates a permission function. On failure: 403 Forbidden.
//
// Usage:
//   authorize(canManageSettings)                              // global, no context
//   authorize(canEditPost, (req) => Number(req.params.id))  // resource-level
//   authorize(anyOf(canEditPost, canManagePosts), resourceId) // composed

function authorize(permission: Permission): RequestHandler;

function authorize<T1>(
  permission: Permission<[T1]>,
  arg1: ContextValue<T1>,
): RequestHandler;

function authorize<T1, T2>(
  permission: Permission<[T1, T2]>,
  arg1: ContextValue<T1>,
  arg2: ContextValue<T2>,
): RequestHandler;

function authorize(
  permission: (user: AuthUser, ...args: unknown[]) => boolean | Promise<boolean>,
  ...args: ContextValue<unknown>[]
): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required'));
    }

    try {
      const resolved = args.map(a => resolveContext(a, req));
      const allowed = await permission(req.user, ...resolved);

      if (!allowed) {
        return next(new ForbiddenError(
          'You do not have permission to perform this action'
        ));
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

// ─── Composers ──────────────────────────────────────────────────────────────

/** Passes if ANY permission passes (short-circuits on first `true`). */
export function anyOf<Ctx extends readonly unknown[]>(
  ...permissions: Permission<Ctx>[]
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    for (const perm of permissions) {
      if (await perm(user, ...context)) return true;
    }
    return false;
  };
}

/** Passes only if ALL permissions pass (short-circuits on first `false`). */
export function allOf<Ctx extends readonly unknown[]>(
  ...permissions: Permission<Ctx>[]
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    for (const perm of permissions) {
      if (!(await perm(user, ...context))) return false;
    }
    return true;
  };
}

/** Inverts a permission. */
export function not<Ctx extends readonly unknown[]>(
  permission: Permission<Ctx>,
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    return !(await permission(user, ...context));
  };
}

export { authorize };
```

**Why function overloads?** They give full type inference at the call site. When you write `authorize(canEditPost, (req) => Number(req.params.id))`, TypeScript knows `canEditPost` expects `(user, postId: number)` and will error if you pass the wrong context type. The implementation signature handles the runtime.

### Barrel Export — `src/shared/permissions/index.ts`

```typescript
export type { AuthUser, Permission, ContextValue } from './types';
export { authorize, anyOf, allOf, not } from './authorize';
export { ROLES, isRole, hasRole } from './roles';
export type { Role } from './roles';
```

### Roles — `src/shared/permissions/roles.ts`

```typescript
/**
 * User roles. Backed by the `role` VARCHAR column on the `users` table.
 *
 * The Role type is derived from ROLES values — so the type and the runtime
 * object can never drift apart.
 */
export const ROLES = {
  USER: 'user',
  MODERATOR: 'moderator',
  ADMIN: 'admin',
} as const;

/** Derived from ROLES — 'user' | 'moderator' | 'admin' */
export type Role = typeof ROLES[keyof typeof ROLES];

/** All valid role values — useful for validation or iteration */
export const ROLE_VALUES: readonly Role[] = Object.values(ROLES);

/** Type guard — check if a string is a valid role */
export function isRole(value: string): value is Role {
  return (ROLE_VALUES as readonly string[]).includes(value);
}

/** Has at least the given role (admin > moderator > user) */
export function hasRole(user: { role: Role }, minRole: Role): boolean {
  const hierarchy: Record<Role, number> = {
    [ROLES.USER]: 0,
    [ROLES.MODERATOR]: 1,
    [ROLES.ADMIN]: 2,
  };
  return hierarchy[user.role] >= hierarchy[minRole];
}
```

### Defining Per-Module Permissions

Each module defines a `permissions.ts` file alongside its routes. Permissions are plain exported functions — no classes, no registration, no framework boilerplate.

**`src/modules/posts/posts.permissions.ts`** (example):

```typescript
import type { Permission } from '@/shared/permissions';
import { ROLES } from '@/shared/permissions';
import { db } from '@/db/client';
import { posts } from '@/db/schema/posts';
import { eq } from 'drizzle-orm';

// ─── Global (no context) ───────────────────────────────────────────────────

export const canManagePosts: Permission = (user) => {
  return user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR;
};

export const canCreatePosts: Permission = (user) => {
  return true;
};

// ─── Resource-level (context = postId) ──────────────────────────────────────

export const canEditPost: Permission<[number]> = async (user, postId) => {
  // Pure-logic check first (no DB hit)
  if (user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR) return true;

  // DB-backed: look up the post, check ownership
  const [post] = await db
    .select({ authorId: posts.authorId })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);

  return post?.authorId === user.id;
};

export const canDeletePost: Permission<[number]> = async (user, postId) => {
  if (user.role === ROLES.ADMIN) return true;

  const [post] = await db
    .select({ authorId: posts.authorId })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);

  return post?.authorId === user.id;
};
```

**Pattern**: Pure-logic checks (`user.role === ROLES.ADMIN`) are instant — no DB query. Resource-level checks query the DB only when needed. Short-circuit evaluation means admins skip the DB lookup entirely.

### Composing Permissions

```typescript
import type { Permission } from '@/shared/permissions';
import { anyOf, ROLES } from '@/shared/permissions';

// User can view the post if it's published OR they own it OR they're admin/moderator
export const canViewPost: Permission<[number]> = async (user, postId) => {
  // Short-circuit: staff can view everything
  if (user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR) return true;

  const [post] = await db
    .select({ authorId: posts.authorId, published: posts.published })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);

  if (!post) return false;

  return anyOf(
    () => post.published,            // published posts are visible to all
    (u) => post.authorId === u.id,   // owner can see own posts
  )(user, postId);
};
```

**Short-circuit behavior**:
- `anyOf(a, b, c)` — stops at the first `true` (efficient when common case is first)
- `allOf(a, b, c)` — stops at the first `false` (efficient when common case is first)
- `not(a)` — inverts a single permission

### Route Integration

Permissions chain as middleware between `authenticate` and `validate`:

**`src/modules/posts/posts.routes.ts`** (example):

```typescript
import { Router } from 'express';
import { authenticate } from '@/middleware/auth';
import { validate } from '@/middleware/validate';
import { authorize } from '@/shared/permissions';
import {
  canManagePosts, canCreatePosts, canEditPost,
  canDeletePost, canViewPost,
} from './posts.permissions';
import { createPostSchema, updatePostSchema } from './posts.validation';
import * as postsController from './posts.controller';

export const postsRouter = Router();

// List — any authenticated user
postsRouter.get('/', authenticate, postsController.list);

// Create — must not be banned
postsRouter.post(
  '/',
  authenticate,
  authorize(canCreatePosts),
  validate(createPostSchema),
  postsController.create,
);

// View — published OR owner OR admin/moderator
postsRouter.get(
  '/:id',
  authenticate,
  authorize(canViewPost, (req) => Number(req.params.id)),
  postsController.get,
);

// Edit — owner OR admin/moderator
postsRouter.put(
  '/:id',
  authenticate,
  authorize(canEditPost, (req) => Number(req.params.id)),
  validate(updatePostSchema),
  postsController.update,
);

// Delete — owner OR admin
postsRouter.delete(
  '/:id',
  authenticate,
  authorize(canDeletePost, (req) => Number(req.params.id)),
  postsController.remove,
);

// Moderation — admin/moderator only
postsRouter.post(
  '/:id/moderate',
  authenticate,
  authorize(canManagePosts),
  postsController.moderate,
);
```

**Chaining order**: `authenticate` → `authorize(...)` → `validate(...)` → `controller`. Each layer does one thing. Authorization runs *before* validation — if the user can't access the endpoint, there's no point parsing their request body.

### Integration with Auth + Errors

| Layer | What it does | Error on failure |
|-------|-------------|------------------|
| `authenticate` | Validates session cookie, sets `req.user` | `401 UnauthorizedError` |
| `authorize(perm, ...ctx)` | Runs permission function with user + context | `403 ForbiddenError` |
| `validate(schema)` | Zod parse request body | `400 ValidationError` |
| controller | Business logic | domain-specific errors |
| `errorHandler` | Catches all `AppError` subclasses | uniform JSON response |

**No changes needed** to `src/middleware/auth.ts`, `src/shared/errors/`, or `src/middleware/error.ts` — `ForbiddenError` already exists in the error hierarchy and the global handler already renders it as `403`.

### Using Permissions Outside Routes

Since permission functions are plain `(user, ...context) => boolean | Promise<boolean>`, they work anywhere — not just middleware:

### Using Roles in Permissions

With the `role` column and `ROLES` const, you can write pure-logic permissions that don't need DB calls:

```typescript
import type { Permission } from '@/shared/permissions';
import { ROLES } from '@/shared/permissions';

export const canManagePosts: Permission = (user) => {
  return user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR;
};

export const canCreatePosts: Permission = (_user) => {
  return true;
};
```

No raw strings — `'admin'` only lives in `ROLES.ADMIN` inside `roles.ts`. If you add a new role, you update `ROLES` and the `Role` type derives itself.

### Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Permission shape | `(user, ...context) => boolean \| Promise<boolean>` | Laravel Gates pattern — simple, composable, testable |
| Permission location | Co-located: `modules/posts/posts.permissions.ts` | Follows existing module-per-domain pattern; read alongside routes |
| Composers | `anyOf()`, `allOf()`, `not()` | Standard boolean composition; short-circuit for efficiency |
| Context passing | `authorize(perm, (req) => extract)` explicit extractor | Type-safe via overloads; testable without mocking `req` |
| Pure vs DB-backed | Both supported — permission function decides | No forced overhead; global checks are instant, resource checks query |
| No central registry | Permissions discovered by import | Functions are imported where needed — no ceremony, no indirection |
| Middleware vs inline check | `authorize()` middleware in route definition | Keeps controllers clean; authZ at HTTP layer; runs before validation |
| Function overloads on `authorize()` | 0–3 typed args + fallback | Full type inference for common cases; handles 99% of real permissions |

### What This Is NOT

- **No RBAC framework** — no permission tables, no role hierarchies, no database-driven assignments. If you need that later, permissions can query those tables internally.
- **No attribute-based access control (ABAC)** — no complex policy engines, no JSON rules. Keep it to functions.
- **No caching layer** — permissions run fresh per request. If a permission does expensive DB work, add a caching decorator at the permission level, not the framework level.

---

## 9. Request Validation

### Zod Schema Definition — `modules/auth/auth.validation.ts`

```typescript
import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(100).optional(),
});

export const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
```

### Validation Middleware — `src/middleware/validate.ts`

```typescript
import type { Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import { ValidationError } from '../shared/errors';

type SchemaTarget = 'body' | 'query' | 'params';

export function validate(schema: z.ZodSchema, target: SchemaTarget = 'body') {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      req[target] = schema.parse(req[target]);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(new ValidationError('Request validation failed', err.flatten().fieldErrors));
      } else {
        next(err);
      }
    }
  };
}
```

### Route Integration

```typescript
import { Router } from 'express';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { registerSchema, loginSchema } from './auth.validation';
import { register, login, logout, me } from './auth.controller';

export const authRouter = Router();

authRouter.post('/auth/register', validate(registerSchema), register);
authRouter.post('/auth/login', validate(loginSchema), login);
authRouter.post('/auth/logout', authenticate, logout);
authRouter.get('/auth/me', authenticate, me);
```

### Key Decisions

- **Zod, not Joi/class-validator** — Zod provides automatic type inference (`z.infer<>`) so types and validation never diverge.
- **Middleware factory** — `validate(schema, target)` returns middleware, so it's composable and declarative in route definitions.
- **Mutate `req[target]`** — After validation, the typed/parsed value replaces the raw input. Controllers receive clean, typed data.

---

## 10. Error Handling

### Custom Error Classes — `src/shared/errors/`

**`src/shared/errors/base.ts`**:
```typescript
export abstract class AppError extends Error {
  abstract readonly statusCode: number;
  abstract readonly code: string;
  readonly isOperational = true;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }
}
```

**`src/shared/errors/http-errors.ts`**:
```typescript
import { AppError } from './base';

export class BadRequestError extends AppError {
  readonly statusCode = 400;
  readonly code = 'BAD_REQUEST';
  constructor(message = 'Bad request', public details?: unknown) {
    super(message);
  }
}

export class ValidationError extends BadRequestError {
  readonly code = 'VALIDATION_ERROR';
  constructor(message = 'Validation failed', details?: unknown) {
    super(message, details);
  }
}

export class UnauthorizedError extends AppError {
  readonly statusCode = 401;
  readonly code = 'UNAUTHORIZED';
  constructor(message = 'Unauthorized') {
    super(message);
  }
}

export class ForbiddenError extends AppError {
  readonly statusCode = 403;
  readonly code = 'FORBIDDEN';
  constructor(message = 'Forbidden') {
    super(message);
  }
}

export class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = 'NOT_FOUND';
  constructor(message = 'Resource not found') {
    super(message);
  }
}

export class ConflictError extends AppError {
  readonly statusCode = 409;
  readonly code = 'CONFLICT';
  constructor(message = 'Resource already exists') {
    super(message);
  }
}

export class InternalError extends AppError {
  readonly statusCode = 500;
  readonly code = 'INTERNAL_ERROR';
  constructor(message = 'Internal server error') {
    super(message);
  }
}
```

### Global Error Handler — `src/middleware/error.ts`

```typescript
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config';
import { AppError } from '../shared/errors';

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err instanceof BadRequestError && err.details ? { details: err.details } : {}),
      },
    });
    return;
  }

  console.error('Unexpected error:', err);
  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    },
  });
}
```

### Key Decisions

- **Operational vs programming errors** — `isOperational` flag distinguishes expected domain errors (validation, auth, not found) from bugs. The handler responds accordingly.
- **Never leak stack traces in production** — Error details are only exposed in development/test.
- **Centralized** — One error handler catches everything. Controllers only need `next(err)`.

---

## 11. API Response Format

### Envelope Structure

Every API response follows a consistent JSON envelope:

**Success (single resource)**:
```json
{
  "success": true,
  "data": { "id": 1, "email": "user@example.com" }
}
```

**Success (list with pagination)**:
```json
{
  "success": true,
  "data": [ { "id": 1 }, { "id": 2 } ],
  "meta": {
    "page": 1,
    "perPage": 20,
    "total": 100,
    "totalPages": 5
  }
}
```

**Error**:
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": { "email": ["Invalid email"] }
  }
}
```

### Type Definitions — `src/shared/types/api-response.ts`

```typescript
export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;
```

### Helper for pagination — `src/shared/utils/pagination.ts`

```typescript
export interface PaginationOptions {
  page?: number;
  perPage?: number;
}

export const DEFAULT_PAGE = 1;
export const DEFAULT_PER_PAGE = 20;
export const MAX_PER_PAGE = 100;

export function parsePagination(query: PaginationOptions) {
  const page = Math.max(1, query.page ?? DEFAULT_PAGE);
  const perPage = Math.min(MAX_PER_PAGE, Math.max(1, query.perPage ?? DEFAULT_PAGE));
  return { page, perPage, offset: (page - 1) * perPage };
}

export function buildMeta(total: number, page: number, perPage: number) {
  return { page, perPage, total, totalPages: Math.ceil(total / perPage) };
}
```

---

## 12. Bun-Specific Patterns

### Running the App

```bash
# Development (hot reload)
bun --hot run src/server.ts

# Production
bun run src/server.ts
```

### `package.json` Scripts

```json
{
  "scripts": {
    "dev": "bun --hot run src/server.ts",
    "start": "bun run src/server.ts",
    "db:generate": "drizzle-kit generate",
    "db:migrate": "bun run src/db/migrate.ts",
    "typecheck": "tsc --noEmit",
    "test": "bun test"
  }
}
```

### Bun.serve vs Express

**Decision: Use Express for now, not `Bun.serve`**.

| Factor | Express | Bun.serve |
|--------|---------|-----------|
| Middleware ecosystem | Rich (helmet, cors, etc.) | Minimal — write your own |
| WebSocket upgrade | Works with `ws` / `socket.io` | Native support |
| Familiarity | High | Low |
| Performance | Fast enough for REST | ~2-3x faster |

**Why Express**: The middleware ecosystem saves enormous effort, and the performance difference doesn't matter for a REST API. When WebSocket is added later, we can either:
- Keep Express and add `ws` alongside it for the WS upgrade path, or
- Migrate to `Bun.serve` with an adapter layer — the modular architecture (separate services) makes this feasible.

### Bun Build Considerations

- Bun's bundler (`bun build`) can compile the entire app to a single `dist/server.js`.
- For production deployment, `bun build --minify --target bun` creates an optimized output.
- Bun handles TypeScript natively — no separate `tsc` build step needed for running.

### `bunfig.toml`

```toml
[install]
cache = true

[test]
preload = ["./test/setup.ts"]
```

---

## 13. Logging Strategy

### What to Use

**No external logger dependency for now.** Use a thin JSON wrapper around `console`:

**`src/shared/utils/logger.ts`**:
```typescript
import { env } from '../config';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const currentLevel = LEVELS[env.LOG_LEVEL] ?? LEVELS.info;

function log(level: LogLevel, message: string, meta?: Record<string, unknown>) {
  if (LEVELS[level] < currentLevel) return;
  const entry = { level, timestamp: new Date().toISOString(), message, ...meta };
  const output = JSON.stringify(entry);
  if (level === 'error') console.error(output);
  else if (level === 'warn') console.warn(output);
  else console.log(output);
}

export const logger = {
  debug: (msg: string, meta?: Record<string, unknown>) => log('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => log('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => log('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => log('error', msg, meta),
};
```

### Request Logger Middleware — `src/middleware/request-logger.ts`

```typescript
import type { Request, Response, NextFunction } from 'express';
import { logger } from '../shared/utils/logger';

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const start = performance.now();

  res.on('finish', () => {
    const duration = (performance.now() - start).toFixed(1);
    logger.info(`${req.method} ${req.path}`, {
      status: res.statusCode,
      duration: `${duration}ms`,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  });

  next();
}
```

### What to Log

| Event | Level | Data |
|-------|-------|------|
| Incoming request | `info` | method, path, status, duration, IP |
| Auth failures | `warn` | reason, IP, attempted email |
| Validation errors | `info` | field, reason |
| Unexpected errors | `error` | stack, request context |
| DB query performance (dev) | `debug` | query, duration |

### Key Decisions

- **JSON-structured logs** — Easy to ingest into any log aggregator later (no format change needed).
- **`performance.now()`** — High-resolution timing for request duration.
- **No `pino`/`winston` yet** — The thin wrapper is sufficient. Swap to Pino later if performance becomes a concern (Pino is ~5x faster than `console` under high throughput).

---

## 14. CORS & Security

### Helmet Configuration

```typescript
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
}));
```

### CORS Configuration

```typescript
import cors from 'cors';
import { env } from './config';

app.use(cors({
  origin: env.CORS_ORIGIN === '*'
    ? true
    : env.CORS_ORIGIN.split(',').map(s => s.trim()),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
}));
```

### Rate Limiting (Planned, Not Implemented)

For production, add `express-rate-limit` or a Redis-backed solution:

```typescript
import rateLimit from 'express-rate-limit';

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many attempts' } },
});

authRouter.use('/auth/login', authLimiter);
```

### Security Checklist

- [x] Helmet for security headers
- [x] CORS with explicit origin allowlist
- [x] Session cookies: HttpOnly, SameSite=Lax, Secure in production
- [x] Argon2id password hashing via Bun built-in (memoryCost: 19456, timeCost: 2)
- [x] Session tokens stored as SHA-256 hashes (raw tokens never in DB)
- [x] Session tokens: 25 bytes entropy → 40-char Base32 (~200 bits entropy)
- [x] Session auto-refresh at halfway point (15d into 30d lifetime)
- [x] Server-side session state (no client-side token storage)
- [x] Request body size limit (1mb)
- [x] No stack traces leaked in production error responses
- [x] `arctic` available for future OAuth (Google/GitHub login)
- [x] Permission middleware (`authorize()`) for route-level authorization
- [ ] Rate limiting (when moving to production)
- [ ] CSRF tokens for state-changing requests (SameSite=Lax covers most cases; add explicit tokens for critical ops later)

---

## 15. Testing Strategy

### Framework

**Bun's built-in test runner** (`bun test`).

- No need for Jest, Vitest, or Mocha.
- Bun's runner supports `describe`, `it`, `expect`, mocking, snapshots, and coverage natively.
- Zero configuration — works out of the box with TypeScript.

### Test Organization

```
src/
├── modules/
│   └── auth/
│       ├── auth.controller.ts
│       ├── auth.validation.ts
│       ├── auth.permissions.ts
│       ├── auth.routes.ts
│       └── __tests__/
│           ├── auth.controller.test.ts
│           └── auth.routes.test.ts
└── shared/
    ├── permissions/
    │   └── __tests__/
    │       └── authorize.test.ts         # middleware factory + composers
    └── utils/
        └── __tests__/
            └── pagination.test.ts
```

### Test Types

| Type | What | Tool |
|------|------|------|
| **Unit** | Permission functions, utilities, error classes | `bun test` with mocked db |
| **Integration** | Routes -> Controller -> DB (mocked or test DB) | `bun test` + Bun fetch |
| **E2E** | Full stack against real test database | Future: run against a temporary SQLite file |

### Example Unit Test

```typescript
import { describe, it, expect } from 'bun:test';
import { hashPassword, verifyPassword, generateSessionToken, hashToken } from '../../auth/crypto';

describe('crypto', () => {
  it('generates unique session tokens', () => {
    const a = generateSessionToken();
    const b = generateSessionToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(30);
  });

  it('hashes tokens deterministically', () => {
    const token = generateSessionToken();
    expect(hashToken(token)).toBe(hashToken(token));
  });

  it('verifies argon2id password hash', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
  });
});
```

### Example Integration Test

```typescript
import { describe, it, expect } from 'bun:test';
import { createApp } from '../../../app';

describe('POST /api/v1/auth/login', () => {
  const app = createApp();

  it('returns 401 for invalid credentials', async () => {
    const res = await fetch('http://localhost:3000/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bad@test.com', password: 'wrong' }),
    });
    expect(res.status).toBe(401);
  });
});
```

### Example Permission Test

Permissions are pure functions — trivial to unit test without any HTTP context:

```typescript
import { describe, it, expect } from 'bun:test';
import { canEditPost } from './posts.permissions';
import { ROLES } from '@/shared/permissions';

const admin    = { id: 1, email: 'a@b.com', displayName: 'A', role: ROLES.ADMIN };
const mod      = { id: 2, email: 'm@b.com', displayName: 'M', role: ROLES.MODERATOR };
const user     = { id: 5, email: 'u@b.com', displayName: 'U', role: ROLES.USER };

describe('canEditPost', () => {
  it('admin skips ownership check', async () => {
    expect(await canEditPost(admin, 999)).toBe(true);
  });

  it('mod skips ownership check', async () => {
    expect(await canEditPost(mod, 999)).toBe(true);
  });

  it('owner can edit', async () => {
    expect(await canEditPost(user, 42)).toBe(true);
  });

  it('non-owner blocked', async () => {
    expect(await canEditPost(user, 999)).toBe(false);
  });
});
```

### Test Database

- Use a separate database file: `./data/test.db`.
- In test setup: run migrations against the test DB, seed if needed, truncate between tests.
- Set `NODE_ENV=test` and `DATABASE_PATH=./data/test.db`.

### Coverage Goal

- **Permissions**: 100% (pure functions, critical security logic)
- **Services**: 90%+ (core business logic)
- **Utils**: 100% (pure functions)
- **Routes**: 70%+ (integration tests cover these)
- **Controllers**: 50%+ (thin, mostly tested via integration)

---

## 16. Future-Proofing

### Adding a SPA Frontend (Phase 2)

```
lanNexus2/
├── apps/
│   ├── api/          # current src/ moves here
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── web/          # new — Vite + React/Svelte/whatever
│       ├── src/
│       ├── package.json
│       └── vite.config.ts
├── package.json      # root-level workspace config (if needed later)
└── tsconfig.base.json
```

**Migration steps when adding frontend**:
1. Move current `src/` -> `apps/api/src/`
2. Update `tsconfig.json` paths in API
3. Update `drizzle.config.ts` path
4. Create `apps/web/` with its own tooling
5. CORS origin updated to include dev server URL (e.g., `http://localhost:5173`)

**Why this is easy now**: All code lives in `src/modules/` with no framework-specific coupling to Express routing. The service layer is transport-agnostic — it can be called from REST, WebSocket, or GraphQL without changes. Permission functions (`(user, ...context) => boolean`) are equally transport-agnostic — they take a user and context, not HTTP types, so they work across any transport.

### Adding WebSocket (Phase 3)

**Approach: Hybrid Express + WebSocket**.

```typescript
import { createServer } from 'node:http';
import { createApp } from './app';
import { WebSocketServer } from './ws/server';

const app = createApp();
const httpServer = createServer(app);
const wsServer = new WebSocketServer(httpServer);

httpServer.listen(env.PORT);
```

**What needs to be designed now**:
- **Service layer is already transport-agnostic** — WebSocket handlers will call the same services as HTTP controllers.
- **Auth middleware pattern** — WebSocket handshake auth can verify the session cookie from the upgrade headers, same as HTTP. Session ID can also be passed as a query param for clients that can't set cookies (mobile/desktop).
- **Module structure** — add `src/modules/` entries for real-time features without touching HTTP modules.
- **Permission functions are transport-agnostic** — they take `(user, ...context)`, not `req`/`res`. WebSocket handlers reuse the same permission functions without modification.

### Adding a Desktop App (Phase 4)

- Use Tauri or Electron wrapping the web app.
- Desktop app consumes the same REST API as the SPA.
- No backend changes needed — just ensure CORS allows the desktop origin or the desktop uses a direct connection (bypass CORS in Tauri).

### Schema Evolution

- Drizzle's migration-first approach means schema changes are always additive and reviewable.
- New modules add new tables; existing tables get new columns via migration.
- The barrel export pattern in `src/db/schema/index.ts` makes it easy to add new schemas.

### API Versioning

- Routes are prefixed with `/api/v1` via `env.API_PREFIX`.
- When breaking changes are needed: add `/api/v2` routes alongside v1, deprecate v1 with headers.
- The modular route structure makes versioning straightforward — new version = new route file.

---

## Appendix A: Script Reference

| Command | Purpose |
|---------|---------|
| `bun --hot run src/server.ts` | Start dev server with hot reload |
| `bun run src/server.ts` | Start server (production mode) |
| `bun test` | Run all tests |
| `bun test --watch` | Run tests in watch mode |
| `bun run typecheck` | TypeScript type checking without emit |
| `drizzle-kit generate` | Generate migration from schema |
| `drizzle-kit migrate` | Apply migrations to database |
| `drizzle-kit studio` | Open database GUI |
| `drizzle-kit push` | Push schema directly (dev only) |

## Appendix B: Git Ignore

```
node_modules/
dist/
.env
.env.local
*.log
coverage/
drizzle/meta/_journal.json
```

## Appendix C: Implementation Order

1. Initialize project: `bun init`, install deps, set up `tsconfig.json`
2. Environment config: `.env.example`, `src/config/env.ts`
3. Database: connection, user schema, first migration
4. Express app skeleton: `app.ts`, `server.ts`, health check
5. Error classes + global error handler
6. Auth module: crypto, sessions, cookie, controller, routes, validation
7. Permission system: `authorize()` middleware + `anyOf`/`allOf`/`not` composers
8. Request validation middleware
9. Response envelope helpers
10. Logging
11. Tests for auth module
12. Add new modules as needed (each with `permissions.ts`)
13. Rate limiting (before production)
14. Monitoring / health endpoints expansion

---

## Summary of Key Architectural Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| HTTP framework | Express | Middleware ecosystem, WebSocket-ready |
| ORM | Drizzle | Lightweight, type-safe, SQL-first |
| Validation | Zod | Type inference, single source of truth |
| Auth | Self-rolled sessions + Oslo crypto + Bun Argon2id | Lucia v3 deprecated March 2025; official recommendation is to implement yourself |
| Authorization | Laravel Gates pattern — `(user, ...context) => boolean` functions + `authorize()` middleware | Simple, composable, transport-agnostic, no heavy RBAC framework |
| Config | Zod-validated env | Fail fast, type-safe |
| Module structure | Route -> Controller + Permissions | Separation of concerns, transport-agnostic |
| Response format | `{success, data/error}` envelope | Consistent client contract |
| Error handling | Custom error hierarchy | Operational vs programming errors |
| Testing | Bun's built-in runner | Zero config, native TS support |
| Logging | Thin JSON wrapper now, Pino later | Simple, upgrade path |
| Monorepo | Deferred directory restructure | Services are transport-agnostic |
