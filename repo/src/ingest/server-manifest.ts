import { z } from 'zod';
import { ValidationError } from '@/shared/errors';
import { libraryFilesSchema } from './library-files';

/**
 * The manifest is the server record produced by lanNexus2's export endpoint
 * (`game-server.json`). Only the fields needed for identity and filtering are
 * strictly validated; everything else is preserved verbatim so future export
 * columns survive.
 *
 * The exported `id` is an auto-increment integer on the source host, so it is
 * normalized to a string to match the repo's text primary key.
 */
export const serverManifestSchema = z
  .object({
    id: z.preprocess(
      (value) => (typeof value === 'number' ? String(value) : value),
      z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    ),
    name: z.string().min(1).max(255),
    gameId: z.string().max(64).nullable().optional(),
    game_name: z.string().max(255).nullable().optional(),
    gamedigType: z.string().max(64).nullable().optional(),
    status: z.string().max(50).nullable().optional(),
    archive_filename: z.string().max(255).nullable().optional(),
    configs: z
      .array(
        z.object({
          name: z.string().max(255),
          description: z.string().max(2000).nullable().optional(),
          filename: z.string().max(255),
          size: z.number().int().nonnegative().nullable().optional(),
        }),
      )
      .optional(),
    createdAt: z.string().nullable().optional(),
    updatedAt: z.string().nullable().optional(),
    libraryFiles: libraryFilesSchema.optional(),
  })
  .passthrough();

export type ServerManifest = z.infer<typeof serverManifestSchema>;

export function parseServerManifest(raw: string | Buffer): ServerManifest {
  let data: unknown;
  try {
    data = JSON.parse(raw.toString());
  } catch {
    throw new ValidationError('game-server.json is not valid JSON');
  }

  const parsed = serverManifestSchema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid game-server.json', parsed.error.flatten());
  }
  return parsed.data;
}
