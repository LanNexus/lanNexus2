import { z } from 'zod';

export const addKeySchema = z.object({
  key: z.string().min(1).max(255),
});
export type AddKeyInput = z.infer<typeof addKeySchema>;

export const assignKeySchema = z.object({
  userId: z.number().int().positive(),
});
export type AssignKeyInput = z.infer<typeof assignKeySchema>;
