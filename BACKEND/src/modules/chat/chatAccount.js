'use strict';

// JMS Chat: delete my account (Google Play requires it for apps with in-app sign-up).
//
// POST /api/chat/account/delete { password } — chat session, MAIN only, the password is
// asked again so a phone left unlocked cannot do it.
//
//  * Chat-only account (role chat_user, made through the in-app sign-up): deleted now.
//    The user is switched off and loses the password, every phone and browser is signed
//    out (and its push token dropped), the chat profile and photo, the sign-up request's
//    personal details and the push tokens are erased, and the messages they sent are
//    emptied exactly like the retention purge (body/meta cleared, purged_at set, so the
//    change syncs to every LOCAL; the retention job then removes the files). The user
//    row itself stays, switched off, so old messages keep a sender and the username is
//    never handed to someone else.
//  * Any other account is a JMS work login: the chat app does not delete it. A deletion
//    request is recorded and admins / superadmins get a notice; they close the account
//    from Users in JMS.
// Every request is written to chat_account_deletions.

const bcrypt = require('bcryptjs');
const lockout = require('../../app/loginLockout');
const chatSync = require('./chatSync');
const chatSecure = require('./chatSecure');
const chatProfiles = require('./chatProfiles');
const chatSignup = require('./chatSignup');

let schemaReady = null;
function ensureAccountSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS chat_account_deletions (
        id BIGSERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        role_code TEXT,
        mode TEXT NOT NULL,
        messages_purged INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_chat_account_deletions_user ON chat_account_deletions (LOWER(username));
      ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ;
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

async function adminUsernames(pool) {
  const { rows } = await pool.query(
    `SELECT username FROM users WHERE COALESCE(is_active, TRUE) = TRUE AND LOWER(role_code) IN ('admin', 'superadmin')`
  );
  return rows.map((r) => r.username);
}

/** Erase a chat-only account. Returns how many of its messages were emptied. */
async function deleteChatOnlyAccount(pool, user, { uploadRoot }) {
  const client = await pool.connect();
  let purged = 0;
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users SET is_active = FALSE, password = NULL, updated_at = NOW() WHERE id = $1`, [user.id]
    );
    const msgs = await client.query(
      `UPDATE chat_messages SET body = '', meta = NULL, purged_at = NOW(), updated_at = NOW()
        WHERE LOWER(sender) = LOWER($1) AND purged_at IS NULL`, [user.username]
    );
    purged = msgs.rowCount;
    await client.query('SAVEPOINT signup');
    try {
      await chatSignup.ensureSignupSchema(pool);
      await client.query(
        `UPDATE chat_signups SET name = '(deleted)', mobile = '', designation = '', department = '', hod_name = '',
                status = 'deleted', ip = NULL
          WHERE LOWER(username) = LOWER($1)`, [user.username]
      );
    } catch (_e) { await client.query('ROLLBACK TO SAVEPOINT signup'); }
    await client.query(
      `INSERT INTO chat_account_deletions (username, role_code, mode, messages_purged) VALUES ($1, $2, 'deleted', $3)`,
      [user.username, user.role_code || '', purged]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // After the commit: none of these can bring the account back if they fail.
  const ops = chatProfiles.createProfileOps(pool, { uploadRoot });
  await ops.removePhoto({ username: user.username }).catch(() => {});
  await pool.query(
    `UPDATE chat_profiles SET about = NULL, display_name = NULL, pending_name = NULL, pending_at = NULL, name_note = NULL,
            designation = NULL, department = NULL, verified = FALSE, verified_by = NULL, verified_at = NULL, updated_at = NOW()
      WHERE username_lower = LOWER($1)`, [user.username]
  ).catch(() => {});
  await chatSecure.signOutAll(pool, user.username).catch(() => {});
  await pool.query('DELETE FROM chat_fcm_devices WHERE LOWER(username) = LOWER($1)', [user.username]).catch(() => {});
  return purged;
}

function registerAccountRoutes(app, pool, { ready, fail, notice = async () => {}, uploadRoot }) {
  app.post('/api/chat/account/delete', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      if (chatSync.isLocal()) {
        return res.status(400).json({ ok: false, error: 'Delete your account from the JMS Chat app (main server).' });
      }
      await ensureAccountSchema(pool);
      const me = req.auth.username;
      const password = String((req.body && req.body.password) || '');
      if (!password) return res.status(400).json({ ok: false, error: 'Enter your password to confirm.' });

      const lockMsg = lockout.checkBruteForce(me, req.ip);
      if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });
      const { rows: [u] } = await pool.query(
        `SELECT id, username, password, role_code FROM users
          WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE) = TRUE
          ORDER BY (username = $1) DESC LIMIT 1`, [me]
      );
      const valid = !!u && String(u.password || '').startsWith('$2') && await bcrypt.compare(password, u.password);
      if (!valid) {
        lockout.recordLoginFailure(me, req.ip);
        return res.status(401).json({ ok: false, error: 'Wrong password.' });
      }
      lockout.clearLoginFailures(me, req.ip);

      const role = String(u.role_code || '').toLowerCase();
      if (role === chatSignup.ROLE) {
        const purged = await deleteChatOnlyAccount(pool, u, { uploadRoot });
        console.log(`[chat] account deleted by its owner: ${u.username} (${purged} message(s) emptied)`);
        return res.json({ ok: true, deleted: true, message: 'Your JMS Chat account has been deleted.' });
      }

      // A JMS work login: ask the admins.
      await pool.query(
        `INSERT INTO chat_account_deletions (username, role_code, mode) VALUES ($1, $2, 'requested')`, [u.username, u.role_code || '']
      );
      const admins = (await adminUsernames(pool)).filter((n) => n.toLowerCase() !== u.username.toLowerCase());
      await notice(admins, {
        kind: 'account_delete',
        title: 'Account deletion request',
        body: `${u.username} asked to delete their account from the JMS Chat app. Close it from Users in JMS.`
      }).catch(() => {});
      return res.json({
        ok: true, requested: true,
        message: 'Your account is also your JMS work login, so it is closed by the JMS admin. Your request has been sent to them.'
      });
    } catch (err) { fail(res, err, 'account delete'); }
  });
}

module.exports = { registerAccountRoutes, ensureAccountSchema, deleteChatOnlyAccount };
