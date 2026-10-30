import { z } from 'zod';

const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;

export const createGameSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(5000).optional(),
  icon: z.string().url().optional(),
  logo: z.string().url().optional(),
  headerImage: z.string().url().optional(),
  imageCard: z.string().url().optional(),
  heroImage: z.string().url().optional(),
  type: z.string().min(1).max(50),
  status: z.string().min(1).max(50).optional(),
  needsKey: z.boolean().optional(),
  executable: z.string().min(1).max(255).optional(),
  executables: z.array(z.string().min(1).max(255)).optional(),
});

export const updateGameSchema = createGameSchema.partial();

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
