import { z } from 'zod';
import { ValidationError } from '@/shared/errors';

/**
 * The manifest is the game record produced by lanNexus2's export endpoint.
 * Only the fields needed for identity and filtering are strictly validated;
 * everything else is preserved verbatim so future export columns survive.
 */
export const manifestSchema = z
  .object({
    id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    name: z.string().min(1).max(255),
    type: z.string().min(1).max(50),
    platform: z.enum(['steam', 'archive']).default('archive'),
    status: z.string().max(50).optional(),
    description: z.string().nullable().optional(),
    needsKey: z.boolean().optional(),
    icon: z.string().nullable().optional(),
    logo: z.string().nullable().optional(),
    headerImage: z.string().nullable().optional(),
    imageCard: z.string().nullable().optional(),
    heroImage: z.string().nullable().optional(),
    executable: z.string().nullable().optional(),
    executables: z.array(z.string()).nullable().optional(),
    steamAppId: z.string().nullable().optional(),
    rawgId: z.string().nullable().optional(),
    steamGridDbId: z.string().nullable().optional(),
    archive: z.string().nullable().optional(),
    createdAt: z.string().nullable().optional(),
    updatedAt: z.string().nullable().optional(),
  })
  .passthrough();

export type Manifest = z.infer<typeof manifestSchema>;

export function parseManifest(raw: string | Buffer): Manifest {
  let data: unknown;
  try {
    data = JSON.parse(raw.toString());
  } catch {
    throw new ValidationError('manifest.json is not valid JSON');
  }

  const parsed = manifestSchema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid manifest.json', parsed.error.flatten());
  }
  return parsed.data;
}
