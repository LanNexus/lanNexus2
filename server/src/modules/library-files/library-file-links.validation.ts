import { z } from 'zod';

const positiveIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const gameLibraryFilesParamsSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid game id'),
});

export const gameLibraryFileLinkParamsSchema = gameLibraryFilesParamsSchema.extend({
  fileId: positiveIdSchema,
});

export const serverLibraryFilesParamsSchema = z.object({ id: positiveIdSchema });

export const serverLibraryFileLinkParamsSchema = serverLibraryFilesParamsSchema.extend({
  fileId: positiveIdSchema,
});

export type GameLibraryFilesParams = z.infer<typeof gameLibraryFilesParamsSchema>;
export type GameLibraryFileLinkParams = z.infer<typeof gameLibraryFileLinkParamsSchema>;
export type ServerLibraryFilesParams = z.infer<typeof serverLibraryFilesParamsSchema>;
export type ServerLibraryFileLinkParams = z.infer<typeof serverLibraryFileLinkParamsSchema>;
