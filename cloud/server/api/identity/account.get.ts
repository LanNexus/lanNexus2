import { defineEventHandler, setHeader } from 'h3';
import { identityDb } from '../../utils/identity';
import { cloudSession, publicCloudAccount } from '../../utils/identity-session';

export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  if (!useRuntimeConfig(event).identityPath) return { enabled: false, user: null };
  const db = identityDb(event);
  const account = cloudSession(event, db);
  return { enabled: true, user: account ? publicCloudAccount(db, account) : null };
});
