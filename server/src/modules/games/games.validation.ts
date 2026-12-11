import { z } from 'zod';
import { validateWorkspaceOperation } from '@/modules/mcp/blockly-compiler';

export const prePlayWorkspaceSchema = z.record(z.unknown()).superRefine((workspace, context) => {
  try {
    validateWorkspaceOperation(workspace, 'prePlay');
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : 'Invalid Before Launch workspace',
    });
  }
});

const joinWorkspaceSchema = z.record(z.unknown()).superRefine((workspace, context) => {
  try {
    validateWorkspaceOperation(workspace, 'join');
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : 'Invalid Join Server workspace',
    });
  }
});

const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;

// Accepts absolute URLs or relative paths (e.g. /uploads/games/abc.jpg)
const imageUrlSchema = z.union([
  z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Artwork URL must use HTTP(S) without credentials'),
  z.string().regex(/^\/uploads\/games\/[a-zA-Z0-9._-]+$/),
]);

// Accepts only local archive paths (e.g. /uploads/games/archives/abc.zip)
const archiveUrlSchema = z.string().regex(/^\/uploads\/games\/archives\/[a-zA-Z0-9_-]+\.zip$/);

export const createGameSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(5000).optional(),
  icon: imageUrlSchema.nullable().optional(),
  logo: imageUrlSchema.nullable().optional(),
  headerImage: imageUrlSchema.nullable().optional(),
  imageCard: imageUrlSchema.nullable().optional(),
  heroImage: imageUrlSchema.nullable().optional(),
  type: z.string().min(1).max(50),
  platform: z.enum(['steam', 'archive']).optional(),
  status: z.string().min(1).max(50).optional(),
  needsKey: z.boolean().optional(),
  executable: z.string().min(1).max(255).optional(),
  executables: z.array(z.string().min(1).max(255)).optional(),
  steamGridDbId: z.string().max(50).optional(),
  steamAppId: z.string().max(50).optional(),
  rawgId: z.string().max(50).optional(),
  igdbId: z.string().max(50).optional(),
  // GameDig protocol type for server status queries
  gamedigType: z.string().min(1).max(64).optional(),
  queryPort: z.coerce.number().int().min(1).max(65535).optional(),
  // Game scripts are executed by the player client, not the host agent.
  // Nullable so a cleared script is persisted as NULL (undefined would mean
  // "leave unchanged" on update, making it impossible to clear a script).
  install: z.string().max(100_000).nullable().optional(),
  uninstall: z.string().max(100_000).nullable().optional(),
  prePlay: z.string().max(100_000).nullable().optional(),
  play: z.string().max(100_000).nullable().optional(),
  join: z.string().max(100_000).nullable().optional(),
  stop: z.string().max(100_000).nullable().optional(),
  query: z.string().max(100_000).nullable().optional(),
  // Blockly workspace JSON for visual editing
  installBlockly: z.record(z.unknown()).optional(),
  uninstallBlockly: z.record(z.unknown()).optional(),
  prePlayBlockly: prePlayWorkspaceSchema.nullable().optional(),
  playBlockly: z.record(z.unknown()).optional(),
  joinBlockly: joinWorkspaceSchema.nullable().optional(),
  stopBlockly: z.record(z.unknown()).optional(),
  queryBlockly: z.record(z.unknown()).optional(),
  // Archive (zip file path, e.g. /uploads/games/archives/abc.zip)
  archive: archiveUrlSchema.nullable().optional(),
});

export const updateGameSchema = createGameSchema.partial().extend({
  gamedigType: createGameSchema.shape.gamedigType.nullable(),
});

export const listGamesSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  type: z.string().max(50).optional(),
  status: z.string().max(50).optional(),
});

export type CreateGameInput = z.infer<typeof createGameSchema>;
export type UpdateGameInput = z.infer<typeof updateGameSchema>;
export type ListGamesQuery = z.infer<typeof listGamesSchema>;

// Game finder (multi-provider import)
export const searchImportSchema = z.object({
  search: z.string().min(1).max(255),
});
export type SearchImportQuery = z.infer<typeof searchImportSchema>;

export const getAssetsSchema = z.object({
  gameId: z.string().regex(/^\d+$/, 'Game ID must be numeric'),
});
export type GetAssetsQuery = z.infer<typeof getAssetsSchema>;

export const downloadArtworkSchema = z.object({
  sgdbId: z.string().regex(/^[1-9]\d*$/).max(50),
  assets: z.object({
    grid: z.number().int().positive().optional(),
    hero: z.number().int().positive().optional(),
    logo: z.number().int().positive().optional(),
    icon: z.number().int().positive().optional(),
  }).strict().refine((assets) => Object.values(assets).some((id) => id !== undefined), {
    message: 'Select at least one artwork image',
  }),
});
export type DownloadArtworkInput = z.infer<typeof downloadArtworkSchema>;

export const importGameSchema = z
  .object({
    rawgId: z.string().max(50).optional(),
    igdbId: z.string().max(50).optional(),
    sgdbId: z.string().max(50).optional(),
    steamAppId: z.string().min(1).max(50).optional(),
    assets: z.object({
      grid: z.number().int().positive().optional(),
      hero: z.number().int().positive().optional(),
      logo: z.number().int().positive().optional(),
      icon: z.number().int().positive().optional(),
    }).optional(),
    // The confirm form can override any game field. Provider IDs are handled
    // separately, so they are omitted here.
    overrides: createGameSchema
      .partial()
      .omit({ rawgId: true, igdbId: true, steamGridDbId: true, steamAppId: true })
      .extend({ description: z.string().max(5000).nullable().optional() })
      .optional(),
  })
  .refine((input) => Boolean(input.rawgId || input.igdbId), {
    message: 'Either rawgId or igdbId is required',
    path: ['rawgId'],
  });
export type ImportGameInput = z.infer<typeof importGameSchema>;

export const finderDetailsSchema = z.object({
  provider: z.enum(['rawg', 'igdb']),
  externalId: z.string().min(1).max(50),
});
export type FinderDetailsParams = z.infer<typeof finderDetailsSchema>;

/** Backward-compatible RAWG-only details route. */
export const rawgDetailsSchema = z.object({
  externalId: z.string().regex(/^\d+$/, 'RAWG ID must be numeric'),
});
export type RawgDetailsParams = z.infer<typeof rawgDetailsSchema>;
