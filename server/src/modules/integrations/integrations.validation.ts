import { z } from 'zod';

const credential = z.string().trim().min(1).max(512).nullable().optional();
export const discordRedirectUriSchema = z.string().trim().url().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}, 'Use an HTTP(S) callback URL without credentials, a query string, or a fragment');

export const updateIntegrationsSchema = z.object({
  discordClientId: credential,
  discordClientSecret: credential,
  discordRedirectUri: discordRedirectUriSchema.nullable().optional(),
  cloudDiscordClientId: z.string().trim().regex(/^\d{17,20}$/, 'Enter the Discord Application ID').nullable().optional(),
  cloudDiscordClientSecret: credential,
  steamGridDbApiKey: credential,
  rawgApiKey: credential,
  igdbClientId: credential,
  igdbClientSecret: credential,
}).strict();

export type UpdateIntegrationsInput = z.infer<typeof updateIntegrationsSchema>;
