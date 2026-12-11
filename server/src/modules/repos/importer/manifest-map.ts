import { z } from 'zod';
import type { NewGame } from '../../../db/schema';
import { libraryFilesBundleSchema } from '@/modules/library-files/library-files.bundle';
import { prePlayWorkspaceSchema } from '@/modules/games/games.validation';

const imageFieldSchema = z.string().max(2000).nullable().optional();
// Keep text fields well below SQLite's practical limits so a valid manifest
// never fails at insert time with "string or blob too big".
const textFieldSchema = z.string().max(16_000).nullable().optional();
const scriptFieldSchema = textFieldSchema;

/**
 * The manifest produced by lanNexus2's export endpoint. Mirrors the repo
 * service's validation but tightens lengths to fit the local games table.
 * `.passthrough()` keeps unknown future fields from breaking imports.
 */
export const repoManifestSchema = z
  .object({
    id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    libraryFiles: libraryFilesBundleSchema.optional(),
    name: z.string().min(1).max(255),
    type: z.string().min(1).max(50),
    platform: z.enum(['steam', 'archive']).optional(),
    status: z.string().max(50).optional(),
    description: textFieldSchema,
    needsKey: z.boolean().optional(),
    icon: imageFieldSchema,
    logo: imageFieldSchema,
    headerImage: imageFieldSchema,
    imageCard: imageFieldSchema,
    heroImage: imageFieldSchema,
    executable: z.string().max(255).nullable().optional(),
    executables: z.array(z.string().max(255)).nullable().optional(),
    steamAppId: z.string().max(50).nullable().optional(),
    rawgId: z.string().max(50).nullable().optional(),
    igdbId: z.string().max(50).nullable().optional(),
    steamGridDbId: z.string().max(50).nullable().optional(),
    archive: z.string().max(2000).nullable().optional(),
    gamedigType: z.string().max(64).nullable().optional(),
    queryPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
    install: scriptFieldSchema,
    uninstall: scriptFieldSchema,
    prePlay: z.string().max(100_000).nullable().optional(),
    play: scriptFieldSchema,
    join: scriptFieldSchema,
    stop: scriptFieldSchema,
    query: scriptFieldSchema,
    installBlockly: z.record(z.unknown()).nullable().optional(),
    uninstallBlockly: z.record(z.unknown()).nullable().optional(),
    prePlayBlockly: prePlayWorkspaceSchema.nullable().optional(),
    playBlockly: z.record(z.unknown()).nullable().optional(),
    joinBlockly: z.record(z.unknown()).nullable().optional(),
    stopBlockly: z.record(z.unknown()).nullable().optional(),
    queryBlockly: z.record(z.unknown()).nullable().optional(),
  })
  .passthrough();

export type RepoManifest = z.infer<typeof repoManifestSchema>;

export interface ExtractedMaps {
  images: Map<string, string>;
  archives: Map<string, string>;
}

/**
 * Map a validated remote manifest plus extracted files to a new local game row.
 * The remote id is deliberately dropped: every import is a fresh local copy.
 */
export function buildGameInsert(
  manifest: RepoManifest,
  extracted: ExtractedMaps,
  source: { repoId?: number; newId: string },
): NewGame {
  const resolveImage = (value: string | null | undefined): string | null => {
    if (!value) return null;
    return extracted.images.get(value) ?? null;
  };

  return {
    id: source.newId,
    sourceRepoId: source.repoId ?? null,
    sourceGameId: source.repoId === undefined ? null : manifest.id,
    name: manifest.name,
    description: manifest.description ?? null,
    type: manifest.type,
    platform: manifest.platform ?? 'archive',
    status: manifest.status || 'Draft',
    needsKey: manifest.needsKey ?? false,
    executable: manifest.executable ?? null,
    executables: manifest.executables ?? null,
    icon: resolveImage(manifest.icon),
    logo: resolveImage(manifest.logo),
    headerImage: resolveImage(manifest.headerImage),
    imageCard: resolveImage(manifest.imageCard),
    heroImage: resolveImage(manifest.heroImage),
    archive: manifest.archive ? (extracted.archives.get(manifest.archive) ?? null) : null,
    steamAppId: manifest.steamAppId ?? null,
    rawgId: manifest.rawgId ?? null,
    igdbId: manifest.igdbId ?? null,
    steamGridDbId: manifest.steamGridDbId ?? null,
    gamedigType: manifest.gamedigType ?? null,
    queryPort: manifest.queryPort ?? null,
    install: manifest.install ?? null,
    uninstall: manifest.uninstall ?? null,
    prePlay: manifest.prePlay ?? null,
    play: manifest.play ?? null,
    join: manifest.join ?? null,
    stop: manifest.stop ?? null,
    query: manifest.query ?? null,
    installBlockly: manifest.installBlockly ?? null,
    uninstallBlockly: manifest.uninstallBlockly ?? null,
    prePlayBlockly: manifest.prePlayBlockly ?? null,
    playBlockly: manifest.playBlockly ?? null,
    joinBlockly: manifest.joinBlockly ?? null,
    stopBlockly: manifest.stopBlockly ?? null,
    queryBlockly: manifest.queryBlockly ?? null,
  };
}
