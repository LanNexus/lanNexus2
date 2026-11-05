import { z } from 'zod';
import { ROLES } from '../../shared/permissions/roles';

export const listUsersSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
});

export const createUserSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(100).nullable().optional(),
  role: z.enum([ROLES.USER, ROLES.MODERATOR, ROLES.ADMIN]).default(ROLES.USER),
  avatarOptions: z.record(z.unknown()).nullable().optional(),
});

export const updateUserSchema = z
  .object({
    email: z.string().email().max(255).optional(),
    displayName: z.string().min(1).max(100).nullable().optional(),
    role: z.enum([ROLES.USER, ROLES.MODERATOR, ROLES.ADMIN]).optional(),
    avatarOptions: z.record(z.unknown()).nullable().optional(),
  })
  .refine(
    (data) =>
      data.email !== undefined || data.displayName !== undefined || data.role !== undefined || data.avatarOptions !== undefined,
    {
      message: 'At least one field must be provided',
    },
  );

export type ListUsersInput = z.infer<typeof listUsersSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
