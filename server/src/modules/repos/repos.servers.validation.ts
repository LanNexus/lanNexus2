import { z } from 'zod';
import { publicationTargetSchema } from './publication';

/**
 * Body for uploading a local server to a registered repository. Local server
 * ids are auto-increment integers, so this is stricter than the remote-id
 * schema used for the proxy routes.
 */
export const uploadRepoServerSchema = z.object({
  serverId: z
    .string()
    .regex(/^\d+$/, 'Invalid server id')
    .refine((value) => Number.parseInt(value, 10) > 0, 'Invalid server id'),
  target: publicationTargetSchema.optional(),
});

export const repoServerParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  serverId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid server id'),
});

export const listRemoteServersSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  gameId: z.string().max(64).optional(),
});

export type UploadRepoServerInput = z.infer<typeof uploadRepoServerSchema>;
export type RepoServerParams = z.infer<typeof repoServerParamsSchema>;
export type ListRemoteServersQuery = z.infer<typeof listRemoteServersSchema>;
