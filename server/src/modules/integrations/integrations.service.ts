import { and, eq, isNotNull } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '@/db/client';
import { integrationSettings, users } from '@/db/schema';
import { BadRequestError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';
import { discordRedirectUriSchema, type UpdateIntegrationsInput } from '@/modules/integrations/integrations.validation';

type Settings = typeof integrationSettings.$inferSelect;
const SETTINGS_ID = 1;
const settingsRow = eq(integrationSettings.id, SETTINGS_ID);

function callbackUrl(legacy = false) {
  const url = new URL(env.APP_URL);
  // The Vite dev site normally uses a separate API port. A packaged or
  // reverse-proxied app uses the public origin configured by the operator.
  if (legacy) url.port = '3000';
  else if (url.port === '5173') url.port = String(env.PORT);
  url.pathname = `${env.API_PREFIX.replace(/\/+$/, '')}/auth/discord/callback`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function getIntegrationSettings(): Settings {
  const saved = db.select().from(integrationSettings).where(settingsRow).get();
  if (saved) return saved;

  // Existing installs can migrate their legacy environment values once. A
  // persisted null remains null, even if the old environment is still set.
  const legacy = (key: string) => process.env[key]?.trim() || null;
  const discordClientId = legacy('DISCORD_CLIENT_ID');
  const discordClientSecret = legacy('DISCORD_CLIENT_SECRET');
  const redirect = discordRedirectUriSchema.safeParse(legacy('DISCORD_REDIRECT_URI'));
  db.insert(integrationSettings).values({
    id: SETTINGS_ID,
    discordClientId,
    discordClientSecret,
    discordRedirectUri: redirect.success ? redirect.data : discordClientId && discordClientSecret ? callbackUrl(true) : null,
    steamGridDbApiKey: legacy('STEAMGRIDDB_API_KEY'),
    rawgApiKey: legacy('RAWG_API_KEY'),
    igdbClientId: legacy('IGDB_CLIENT_ID'),
    igdbClientSecret: legacy('IGDB_CLIENT_SECRET'),
  }).onConflictDoNothing().run();
  return db.select().from(integrationSettings).where(settingsRow).get()!;
}

function discordConfigured(settings: Settings): boolean {
  return Boolean(settings.discordClientId && settings.discordClientSecret);
}

export function isDiscordConfigured(): boolean {
  return discordConfigured(getIntegrationSettings());
}

export function getDiscordCredentials() {
  const { discordClientId, discordClientSecret, discordRedirectUri } = getIntegrationSettings();
  return discordClientId && discordClientSecret ? {
    clientId: discordClientId, clientSecret: discordClientSecret, redirectUri: discordRedirectUri ?? callbackUrl(),
  } : null;
}

function serialize(settings: Settings) {
  return {
    setupCompleted: settings.setupCompleted,
    discordClientId: settings.discordClientId,
    discordRedirectUri: settings.discordRedirectUri,
    defaultDiscordRedirectUri: callbackUrl(),
    discordConfigured: discordConfigured(settings),
    hasDiscordClientSecret: Boolean(settings.discordClientSecret),
    cloudDiscordClientId: settings.cloudDiscordClientId,
    hasCloudDiscordClientSecret: Boolean(settings.cloudDiscordClientSecret),
    cloudDiscordConfigured: Boolean(settings.cloudDiscordClientId && settings.cloudDiscordClientSecret),
    hasSteamGridDbApiKey: Boolean(settings.steamGridDbApiKey),
    hasRawgApiKey: Boolean(settings.rawgApiKey),
    igdbClientId: settings.igdbClientId,
    hasIgdbClientSecret: Boolean(settings.igdbClientSecret),
  };
}

export function readIntegrations() {
  return serialize(getIntegrationSettings());
}

export function updateIntegrations(input: UpdateIntegrationsInput) {
  getIntegrationSettings();
  return db.transaction((tx) => {
    const previous = tx.select().from(integrationSettings).where(settingsRow).get()!;
    const changesDiscord = (['discordClientId', 'discordClientSecret', 'discordRedirectUri'] as const)
      .some(field => input[field] !== undefined && input[field] !== previous[field]);
    if (changesDiscord && discordConfigured(previous)) {
      const passwordAdmin = tx.select({ id: users.id }).from(users)
        .where(and(eq(users.role, ROLES.ADMIN), isNotNull(users.email), isNotNull(users.passwordHash))).get();
      if (!passwordAdmin) throw new BadRequestError('Set an administrator password under Account before changing Discord settings.');
    }
    const cloudDiscordManaged = previous.cloudDiscordManaged || input.cloudDiscordClientId !== undefined ||
      input.cloudDiscordClientSecret !== undefined;
    const saved = tx.update(integrationSettings).set({ ...input, setupCompleted: true, cloudDiscordManaged })
      .where(settingsRow).returning().get()!;
    return serialize(saved);
  });
}
