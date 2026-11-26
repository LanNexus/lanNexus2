import path from 'node:path';
import { z } from 'zod';

// Optional env vars may be set to an empty string in .env. Treat those as
// absent so derived defaults can take over.
const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .url()
    .refine((value) => value.startsWith('http://') || value.startsWith('https://'), {
      message: 'Must be an http(s) URL',
    })
    .optional(),
);

const optionalNonEmpty = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

// Secrets are treated as absent when blank so a stray whitespace value in .env
// cannot enable (or break) authentication.
const optionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).max(512).optional(),
);

const positiveInt = (defaultValue: number, max = Number.MAX_SAFE_INTEGER) => z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.coerce.number().int().positive().max(max).default(defaultValue),
);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  REPO_DB_PATH: z.string().min(1).default('./data/repo.db'),
  REPO_ZIPS_DIR: z.string().min(1).default('./zips'),
  REPO_IMAGES_DIR: z.string().min(1).default('./images'),
  REPO_SERVER_ZIPS_DIR: z.string().min(1).default('./server-zips'),
  REPO_TMP_DIR: z.string().min(1).default('./tmp'),

  // When set, JSON write endpoints (/games and /servers) require
  // `Authorization: Bearer <token>` and the HTML admin surface uses HTTP
  // Basic against the same token. Reads stay public.
  REPO_AUTH_TOKEN: optionalSecret,

  // Hard limits for uploads and zip extraction. The extraction limits defend
  // against zip bombs (highly compressed entries that expand without bound).
  // Leave room for the HTTP listener's 1 MiB multipart envelope allowance.
  REPO_MAX_UPLOAD_BYTES: positiveInt(68719476736, Number.MAX_SAFE_INTEGER - 1048576),
  // Selected-byte limits cover metadata, images, and opaque library ZIP entries.
  // Unrelated nested game/server archives stay uninflated in the outer ZIP.
  REPO_ZIP_MAX_ENTRY_BYTES: positiveInt(536870912),
  REPO_ZIP_MAX_TOTAL_BYTES: positiveInt(2147483648),
  REPO_ZIP_MAX_ENTRIES: positiveInt(1000),
  // Total upload/ingestion deadline; response streaming uses the idle timeout.
  REPO_TRANSFER_TIMEOUT_MS: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(1000).max(2147483647).default(21600000),
  ),

  // Canonical public URL. REPO_PUBLIC_URL is derived from it (port 4000) when
  // it is not set explicitly.
  APP_URL: optionalUrl,
  REPO_PUBLIC_URL: optionalUrl,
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
    REPO_SERVER_ZIPS_DIR: resolvePath(data.REPO_SERVER_ZIPS_DIR),
    REPO_TMP_DIR: resolvePath(data.REPO_TMP_DIR),
    REPO_PUBLIC_URL: repoPublicUrl.replace(/\/+$/, ''),
  });
}
