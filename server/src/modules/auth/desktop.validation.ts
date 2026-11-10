import { z } from 'zod';

export const reconnectTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const desktopProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  avatarOptions: z.record(z.unknown()).optional(),
});

export const basicLoginSchema = desktopProfileSchema.extend({
  reconnectToken: reconnectTokenSchema,
});
export type BasicLoginInput = z.infer<typeof basicLoginSchema>;

export const desktopStartSchema = desktopProfileSchema.extend({
  reconnectToken: reconnectTokenSchema.optional(),
});
export type DesktopStartInput = z.infer<typeof desktopStartSchema>;

export const desktopPollSchema = z.object({
  requestId: z.string().uuid(),
  pollSecret: z.string().min(32).max(128),
});
export type DesktopPollInput = z.infer<typeof desktopPollSchema>;

export const desktopApprovalSchema = z.object({
  requestId: z.string().uuid(),
  csrf: z.string().min(32).max(128),
});

export const desktopForgetSchema = z.object({
  reconnectToken: reconnectTokenSchema.optional(),
});
