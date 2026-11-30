import { createError, defineEventHandler } from 'h3';
import { syncRequest, type ReplicaAccount } from '@lannexus/cloud-identity';
import { clearCloudSessions, type CloudAccount } from '../../../utils/identity-db';
import { identityBody, requireReplica } from '../../../utils/identity';

export default defineEventHandler(async (event) => {
  const { db, pair, tokenHash } = requireReplica(event);
  const input = await identityBody(event, syncRequest, 1024 * 1024);
  if (input.pair && input.pair !== pair) throw createError({ statusCode: 409, statusMessage: 'LAN pairing changed' });

  return db.transaction(() => {
    if (!db.query('SELECT 1 FROM replicas WHERE id = ? AND tokenHash = ?').get(pair, tokenHash)) {
      throw createError({ statusCode: 401, statusMessage: 'Invalid LAN credentials' });
    }
    for (const id of input.deletions ?? []) {
      // Only this pairing's enrolled accounts may be removed. Replays and unenrolled IDs have no effect.
      const removed = db.run('DELETE FROM enrollments WHERE replicaId = ? AND accountId = ?', [pair, id]);
      if (!removed.changes) continue;
      if (!db.query('SELECT 1 FROM enrollments WHERE accountId = ? LIMIT 1').get(id)) {
        db.run('DELETE FROM accounts WHERE id = ?', [id]);
      } else {
        db.run('DELETE FROM link_codes WHERE replicaId = ? AND accountId = ?', [pair, id]);
        db.run('DELETE FROM sign_in_requests WHERE replicaId = ? AND accountId = ?', [pair, id]);
        db.run('DELETE FROM lan_session_requests WHERE replicaId = ? AND accountId = ?', [pair, id]);
      }
    }
    const enrolled = db.query<CloudAccount, [string, string]>(`
      SELECT a.* FROM accounts a JOIN enrollments e ON a.id = e.accountId
      WHERE e.replicaId = ? AND a.id = ? AND a.disabled = 0
    `);
    const accepted = input.edits.map(({ id, field, value, version }) => {
      const account = enrolled.get(pair, id);
      if (!account) return false;
      // Retrying a committed edit after a lost response is harmless.
      if (account[field] === value) return true;
      if (account[`${field}Version`] !== version) return false;
      if (field === 'username' && db.query('SELECT 1 FROM accounts WHERE username = ?').get(value)) return false;
      db.run(`UPDATE accounts SET ${field} = ?, ${field}Version = ${field}Version + 1 WHERE id = ?`, [value, id]);
      if (field === 'verifier') {
        db.run('UPDATE accounts SET discordPasswordPending = 0 WHERE id = ?', [id]);
        clearCloudSessions(db, id);
      }
      return true;
    });
    const accounts = db.query<ReplicaAccount, [string]>(`
      SELECT a.id, a.username, a.displayName, a.verifier, a.usernameVersion, a.displayNameVersion, a.verifierVersion,
        a.email, a.emailVersion, a.avatar, a.avatarVersion, a.themeMode, a.themeModeVersion
      FROM accounts a JOIN enrollments e ON a.id = e.accountId WHERE e.replicaId = ? AND a.disabled = 0
    `).all(pair);
    return { pair, accounts, accepted };
  }).immediate();
});
