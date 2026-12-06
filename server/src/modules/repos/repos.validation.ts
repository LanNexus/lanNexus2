import { z } from 'zod';
import { publicationTargetSchema } from './publication';
import { repoRevisionSelectionSchema } from './importer/revision-selection';

/**
 * Repo base URL: http(s) only, no credentials, no query/hash. Trailing slashes
 * are stripped so endpoint paths can be appended safely.
 */
const baseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'URL must use http or https')
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return !url.username && !url.password;
      } catch {
        return false;
      }
    },
    'Credentials are not allowed in the URL',
  )
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.search === '' && url.hash === '';
      } catch {
        return false;
      }
    },
    'Query and hash are not allowed in the URL',
  )
  .transform((value) => value.replace(/\/+$/, ''));

/**
 * Repo auth token. An empty string clears the stored token (mapped to null);
 * omitting the field leaves it unchanged on update. Tokens are write-only
 * through the API: they are never returned by any endpoint.
 */
const authTokenSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  },
  z.string().min(1).max(512).nullable().optional(),
);

export const createRepoSchema = z.object({
  name: z.string().trim().min(1).max(255),
  baseUrl: baseUrlSchema,
  authToken: authTokenSchema,
});

export const updateRepoSchema = createRepoSchema.partial();

/** Body for uploading a local game to a registered repository. */
export const uploadRepoGameSchema = z.object({
  gameId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid game id'),
  target: publicationTargetSchema.optional(),
});

export const startRepoImportSchema = z.object({
  listedBytes: z.number().int().positive().safe().optional(),
  selectedRevision: repoRevisionSelectionSchema.optional(),
}).default({});

export const listReposSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
});

export const repoIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const repoGameParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  gameId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid game id'),
});

export const repoImageParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  gameId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid game id'),
  file: z
    .string()
    .regex(/^[A-Za-z0-9._-]+$/, 'Invalid image file')
    .refine((value) => value !== '.' && value !== '..', 'Invalid image file'),
});

export const listRemoteGamesSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  type: z.string().max(50).optional(),
  status: z.string().max(50).optional(),
});

/** The aggregated endpoint accepts the same filters as the per-repo listing. */
export const listAllRemoteGamesSchema = listRemoteGamesSchema;

export type CreateRepoInput = z.infer<typeof createRepoSchema>;
export type UpdateRepoInput = z.infer<typeof updateRepoSchema>;
export type UploadRepoGameInput = z.infer<typeof uploadRepoGameSchema>;
export type StartRepoImportInput = z.infer<typeof startRepoImportSchema>;
export type ListReposQuery = z.infer<typeof listReposSchema>;
export type RepoIdParams = z.infer<typeof repoIdParamsSchema>;
export type RepoGameParams = z.infer<typeof repoGameParamsSchema>;
export type RepoImageParams = z.infer<typeof repoImageParamsSchema>;
export type ListRemoteGamesQuery = z.infer<typeof listRemoteGamesSchema>;
export type ListAllRemoteGamesQuery = z.infer<typeof listAllRemoteGamesSchema>;
