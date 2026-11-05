# lanNexus2 — Claude Code Instructions

> This file supplements AGENTS.md with Claude-specific reminders.
> The full project reference is in AGENTS.md — read it first.

## Runtime

- **Always use Bun**, not Node.js: `bun run dev`, `bun test`, `bun run build`
- Bun auto-loads `.env` — never add `import 'dotenv/config'` (the config layer does it once at startup)
- This project uses **Express 4**, not `Bun.serve()` — the generic Bun convention doesn't apply here

## Key Conventions

- `createAsyncRouter()` is required for all route files — never use plain `express.Router()`
- Handlers `return` data (auto-serialized to JSON) — never call `res.json()` manually
- **Throw** domain errors — don't catch them in controllers; the global error handler does that
- Use `@/` path aliases for all `server/src/` imports (see AGENTS.md for the full list)
- Zod schemas define both validation and types via `z.infer<>` — never duplicate types

## Adding Features

Follow the module pattern in AGENTS.md. Every new feature gets a folder under `server/src/modules/<name>/` with routes, controller, validation, and resource files.
