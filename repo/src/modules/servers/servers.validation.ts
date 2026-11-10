import { z } from 'zod';

export const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(255, 'Name must be at most 255 characters');

export const updateServerSchema = z.object({
  name: nameSchema,
});

export const listServersSchema = z.object({
  search: z.string().max(255).optional(),
  gameId: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  perPage: z.coerce.number().int().min(1).max(100).optional(),
});
