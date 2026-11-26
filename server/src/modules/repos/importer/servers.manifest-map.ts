import { z } from 'zod';
import { libraryFilesBundleSchema } from '@/modules/library-files/library-files.bundle';

/**
 * The remote server manifest fetched from a repo before downloading the export
 * zip. Only identity fields are validated here; the full manifest is re-parsed
 * from the zip by importServerFromPath. The repo normalizes the exported
 * integer id to a string, but older repos may still serve the raw integer.
 */
export const remoteServerManifestSchema = z
  .object({
    id: z.union([z.string(), z.number()]),
    libraryFiles: libraryFilesBundleSchema.optional(),
    name: z.string().min(1).max(255),
  })
  .passthrough();

export type RemoteServerManifest = z.infer<typeof remoteServerManifestSchema>;

/** The repo's string id for a remote server, derived from the manifest id. */
export function remoteServerId(manifest: RemoteServerManifest): string {
  return String(manifest.id);
}
