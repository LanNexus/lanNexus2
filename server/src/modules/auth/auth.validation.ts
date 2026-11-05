import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(100).optional(),
  avatarOptions: z.record(z.unknown()).optional(),
});

export const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

export const updateProfileSchema = z
  .object({
    email: z.string().email().max(255).optional(),
    displayName: z.string().min(1).max(100).nullable().optional(),
    avatarOptions: z.record(z.unknown()).nullable().optional(),
    themeMode: z.enum(['light', 'dark', 'system']).optional(),
  })
  .refine(
    (data) =>
      data.email !== undefined ||
      data.displayName !== undefined ||
      data.avatarOptions !== undefined ||
      data.themeMode !== undefined,
    {
      message: 'At least one field (email, displayName, avatarOptions, or themeMode) must be provided',
    },
  );

export const updatePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type UpdatePasswordInput = z.infer<typeof updatePasswordSchema>;
