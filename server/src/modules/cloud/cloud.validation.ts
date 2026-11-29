import { z } from 'zod';

export const cloudUrlSchema = z.string().trim().max(2048).url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    && !url.username && !url.password && url.href === `${url.origin}/`;
}, 'Use an HTTPS origin without a path, credentials, query, or fragment. HTTP is allowed for loopback only.')
  .transform((value) => new URL(value).origin);

export const cloudTokenSchema = z.string().trim().regex(
  /^[A-Za-z0-9_-]{32,512}$/,
  'Enter a Cloud token of 32 to 512 letters, digits, hyphens, or underscores.',
);

export const saveCloudSettingsSchema = z.object({
  url: cloudUrlSchema.nullable(),
  token: cloudTokenSchema.nullable().optional(),
}).strict().refine(({ url, token }) => url !== null || !token, {
  path: ['url'],
  message: 'Enter a Cloud URL before saving a token.',
});

export type SaveCloudSettingsInput = z.infer<typeof saveCloudSettingsSchema>;
