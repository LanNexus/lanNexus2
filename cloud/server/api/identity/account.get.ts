import { defineEventHandler, setHeader } from 'h3';
import { identityDb } from '../../utils/identity';
import { cloudSession, publicCloudAccount } from '../../utils/identity-session';
import { cloudDiscord } from '../../utils/discord';

export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  if (!useRuntimeConfig(event).identityPath) return { enabled: false, discordEnabled: false, user: null };
  const db = identityDb(event);
  const account = cloudSession(event, db);
  return { enabled: true, discordEnabled: Boolean(cloudDiscord(db)), user: account ? publicCloudAccount(db, account) : null };
});
