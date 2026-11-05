import path from 'node:path';
import { z } from 'zod';

// Optional env vars may be set to an empty string in .env. Treat those as
// absent so derived defaults can take over.
const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);

const optionalNonEmpty = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  REPO_DB_PATH: z.string().min(1).default('./data/repo.db'),
  REPO_ZIPS_DIR: z.string().min(1).default('./zips'),
  REPO_IMAGES_DIR: z.string().min(1).default('./images'),
  REPO_TMP_DIR: z.string().min(1).default('./tmp'),

  // Canonical public URL. REPO_PUBLIC_URL is derived from it (port 4000) when
  // it is not set explicitly.
  APP_URL: optionalUrl,
  REPO_PUBLIC_URL: optionalNonEmpty,
  REPO_CORS_ORIGIN: z.string().optional(),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

type ParsedEnv = z.infer<typeof envSchema>;

export type AppConfig = Omit<ParsedEnv, 'REPO_PUBLIC_URL'> & {
  REPO_PUBLIC_URL: string;
};

/**
 * The repo app root (the directory containing package.json), used to resolve
 * relative storage paths so the app behaves the same regardless of cwd.
 */
const APP_ROOT = path.resolve(import.meta.dir, '..', '..');

function resolvePath(value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(APP_ROOT, value);
}

/** Return `base` with its port replaced. */
function withPort(base: string, port: number): string {
  const url = new URL(base);
  url.port = String(port);
  return url.toString();
}

export function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid environment configuration:');
    console.error(JSON.stringify(parsed.error.flatten(), null, 2));
    process.exit(1);
  }

  const data = parsed.data;

  const appUrl = data.APP_URL ?? 'http://localhost:5173';
  const repoPublicUrl = data.REPO_PUBLIC_URL ?? withPort(appUrl, 4000);

  return Object.freeze({
    ...data,
    REPO_DB_PATH: resolvePath(data.REPO_DB_PATH),
    REPO_ZIPS_DIR: resolvePath(data.REPO_ZIPS_DIR),
    REPO_IMAGES_DIR: resolvePath(data.REPO_IMAGES_DIR),
    REPO_TMP_DIR: resolvePath(data.REPO_TMP_DIR),
    REPO_PUBLIC_URL: repoPublicUrl.replace(/\/+$/, ''),
  });
}
