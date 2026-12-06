import { z } from 'zod';

export const publicationTargetSchema = z.object({
  itemId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  generation: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  expectedLatestRevision: z.number().int().positive().safe(),
}).strict();

export type PublicationTarget = z.infer<typeof publicationTargetSchema>;

export function publicationRequest(baseUrl: string, kind: 'games' | 'servers', token: string, target?: PublicationTarget) {
  return {
    url: target ? `${baseUrl}/${kind}/${target.itemId}/versions` : `${baseUrl}/${kind}`,
    headers: {
      authorization: `Bearer ${token}`,
      ...(target ? {
        'X-Repo-Generation': target.generation,
        'X-Repo-Expected-Revision': String(target.expectedLatestRevision),
      } : {}),
    },
  };
}