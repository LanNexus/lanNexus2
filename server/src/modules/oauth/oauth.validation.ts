import { z } from 'zod';

export const discordCallbackSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});

export type DiscordCallbackQuery = z.infer<typeof discordCallbackSchema>;
