import { z } from 'zod';

export const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(255, 'Name must be at most 255 characters');

export const updateGameSchema = z.object({
  name: nameSchema,
});

export type UpdateGameBody = z.infer<typeof updateGameSchema>;

export const listGamesSchema = z.object({
  search: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  perPage: z.coerce.number().int().min(1).max(100).optional(),
});
