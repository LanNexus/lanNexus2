import { z } from 'zod';

export const addMemberSchema = z.object({
  userId: z.number().int().positive(),
});
export type AddMemberInput = z.infer<typeof addMemberSchema>;
