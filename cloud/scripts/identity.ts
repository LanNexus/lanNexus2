import { MAX_ENROLLED, usernameSchema } from '@lannexus/cloud-identity';
import { clearCloudSessions, digest, openIdentityDb, secret } from '../server/utils/identity-db';

const [action, name, username] = Bun.argv.slice(2);
const path = Bun.env.NUXT_IDENTITY_PATH;
if (!path || !name || !['pair', 'rotate', 'enroll', 'unenroll', 'disable', 'enable'].includes(action ?? '')) {
  console.error('Set NUXT_IDENTITY_PATH and run: bun scripts/identity.ts pair|rotate <lan-name>, enroll|unenroll <lan-name> <username>, or disable|enable <username>');
  process.exit(1);
}

const db = openIdentityDb(path);
try {
  const token = db.transaction(() => {
    if (action === 'pair' || action === 'rotate') {
      if (name.trim() !== name || name.length > 100) throw new Error('LAN name must be 1 to 100 characters');
      const token = secret();
      if (action === 'pair') {
        if (db.query('SELECT 1 FROM replicas WHERE name = ?').get(name)) throw new Error('LAN name is already paired');
        db.run('INSERT INTO replicas VALUES (?, ?, ?)', [crypto.randomUUID(), name, digest(token)]);
      } else if (!db.run('UPDATE replicas SET tokenHash = ? WHERE name = ?', [digest(token), name]).changes) {
        throw new Error('LAN pairing not found');
      }
      return token;
    }
    const accountName = usernameSchema.safeParse(action === 'disable' || action === 'enable' ? name : username);
    if (!accountName.success) throw new Error('A valid Cloud username is required');
    const account = db.query<{ id: string }, [string]>('SELECT id FROM accounts WHERE username = ?').get(accountName.data);
    if (!account) throw new Error('Cloud account not found');
    if (action === 'disable' || action === 'enable') {
      db.run('UPDATE accounts SET disabled = ? WHERE id = ?', [Number(action === 'disable'), account.id]);
      if (action === 'disable') clearCloudSessions(db, account.id);
      return;
    }
    const replica = db.query<{ id: string }, [string]>('SELECT id FROM replicas WHERE name = ?').get(name);
    if (!replica) throw new Error('LAN pairing not found');
    if (action === 'enroll') {
      if (db.query('SELECT 1 FROM enrollments WHERE replicaId = ? AND accountId = ?').get(replica.id, account.id)) return;
      const count = db.query<{ total: number }, [string]>('SELECT count(*) AS total FROM enrollments WHERE replicaId = ?').get(replica.id)!.total;
      if (count >= MAX_ENROLLED) throw new Error('LAN enrollment limit reached');
      db.run('INSERT INTO enrollments VALUES (?, ?)', [replica.id, account.id]);
    } else {
      db.run('DELETE FROM enrollments WHERE replicaId = ? AND accountId = ?', [replica.id, account.id]);
      db.run('DELETE FROM link_codes WHERE replicaId = ? AND accountId = ?', [replica.id, account.id]);
    }
  }).immediate();
  if (token) console.log(token);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Cloud identity command failed');
  process.exitCode = 1;
} finally {
  db.close();
}
