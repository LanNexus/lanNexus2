import { z } from 'zod';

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

export const createRepoSchema = z.object({
  name: z.string().trim().min(1).max(255),
  baseUrl: baseUrlSchema,
});

export const updateRepoSchema = createRepoSchema.partial();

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

export type CreateRepoInput = z.infer<typeof createRepoSchema>;
export type UpdateRepoInput = z.infer<typeof updateRepoSchema>;
export type ListReposQuery = z.infer<typeof listReposSchema>;
export type RepoIdParams = z.infer<typeof repoIdParamsSchema>;
export type RepoGameParams = z.infer<typeof repoGameParamsSchema>;
export type RepoImageParams = z.infer<typeof repoImageParamsSchema>;
export type ListRemoteGamesQuery = z.infer<typeof listRemoteGamesSchema>;
