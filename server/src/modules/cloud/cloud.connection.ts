import { eq } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '@/db/client';
import { cloudSettings } from '@/db/schema';

export const CLOUD_SETTINGS_ID = 1;
export type CloudSettings = Pick<typeof cloudSettings.$inferSelect, 'url' | 'token'>;

export function readCloudSettings(connection: Pick<typeof db, 'select'> = db): CloudSettings {
  return connection.select({ url: cloudSettings.url, token: cloudSettings.token })
    .from(cloudSettings).where(eq(cloudSettings.id, CLOUD_SETTINGS_ID)).get() ?? {
    url: env.CLOUD_URL ?? null,
    token: env.CLOUD_URL ? env.CLOUD_PUSH_TOKEN ?? null : null,
  };
}
