'use strict';

// JMS Chat: block and report (Google Play's user-generated-content rules).
//
// Block (one-to-one chats and calls):
//   GET    /api/chat/blocks              people I blocked
//   POST   /api/chat/blocks {username}   block someone
//   DELETE /api/chat/blocks/:username    unblock
//   While either side has blocked the other, neither can send messages, files, forwards,
//   shares or calls in their one-to-one chat (blockError() is checked by those routes).
//   Groups are work groups run by their admins, so a block does not silence anyone there;
//   report the message instead.
//
// Report (any chat):
//   POST /api/chat/report {username?, message_sync_id?, reason, details?, block?}
//   Stored in chat_reports with a copy of the reported message's text, and every admin /
//   superadmin gets a notice. block: true also blocks the reported person.
//   GET  /api/chat/admin/reports?status=open|closed   admins: the reports
//   POST /api/chat/admin/reports/:id/close {note?}    admins: mark one handled
//
// Blocks and reports live on the server the user talks to (the JMS Chat app always uses
// MAIN); they are not synced to the factory LOCAL servers.

const { isAdminLike } = require('../../app/auth');

const REASONS = ['spam', 'abuse', 'inappropriate', 'other'];
const REASON_LABEL = { spam: 'Spam', abuse: 'Abuse or harassment', inappropriate: 'Inappropriate content', other: 'Other' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let schemaReady = null;
function ensureSafetySchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS chat_blocks (
        id BIGSERIAL PRIMARY KEY,
        blocker TEXT NOT NULL,
        blocked TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_blocks_pair ON chat_blocks (LOWER(blocker), LOWER(blocked));
      CREATE INDEX IF NOT EXISTS idx_chat_blocks_blocked ON chat_blocks (LOWER(blocked));
      CREATE TABLE IF NOT EXISTS chat_reports (
        id BIGSERIAL PRIMARY KEY,
        reporter TEXT NOT NULL,
        reported_user TEXT,
        message_sync_id UUID,
        conversation_sync_id UUID,
        reason TEXT NOT NULL,
        details TEXT,
        message_text TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        closed_by TEXT,
        closed_at TIMESTAMPTZ,
        close_note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_chat_reports_status ON chat_reports (status, created_at DESC);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** { byMe, byThem } between two usernames (case-insensitive). */
async function blockState(pool, me, other) {
  await ensureSafetySchema(pool);
  const { rows } = await pool.query(
    `SELECT LOWER(blocker) AS blocker FROM chat_blocks
      WHERE (LOWER(blocker) = LOWER($1) AND LOWER(blocked) = LOWER($2))
         OR (LOWER(blocker) = LOWER($2) AND LOWER(blocked) = LOWER($1))`,
    [me, other]
  );
  const mine = String(me).toLowerCase();
  return { byMe: rows.some((r) => r.blocker === mine), byThem: rows.some((r) => r.blocker !== mine) };
}

/** The other person of a one-to-one chat, or null for groups / unknown chats. */
async function directPeer(pool, convId, me) {
  const { rows: [c] } = await pool.query('SELECT type FROM chat_conversations WHERE sync_id = $1', [convId]);
  if (!c || c.type !== 'direct') return null;
  const { rows } = await pool.query(
    'SELECT username FROM chat_members WHERE conversation_sync_id = $1 AND LOWER(username) <> LOWER($2) LIMIT 1',
    [convId, me]
  );
  return rows[0] ? rows[0].username : null;
}

function blockMessage(state, other) {
  if (state.byMe) return `You blocked ${other}. Unblock them to send messages or call.`;
  if (state.byThem) return 'You cannot message or call this person.';
  return null;
}

/** Error text when `me` may not post into this chat because of a block, else null. */
async function blockError(pool, convId, me) {
  const other = await directPeer(pool, convId, me);
  if (!other) return null;
  return blockMessage(await blockState(pool, me, other), other);
}

/** Error text when `me` may not call or message `other` directly, else null. */
async function blockErrorFor(pool, me, other) {
  return blockMessage(await blockState(pool, me, other), other);
}

async function adminUsernames(pool) {
  const { rows } = await pool.query(
    `SELECT username FROM users WHERE COALESCE(is_active, TRUE) = TRUE AND LOWER(role_code) IN ('admin', 'superadmin')`
  );
  return rows.map((r) => r.username);
}

function registerSafetyRoutes(app, pool, { ready, fail, notice = async () => {}, activeUser, membership }) {
  app.get('/api/chat/blocks', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureSafetySchema(pool);
      const { rows } = await pool.query(
        'SELECT blocked, created_at FROM chat_blocks WHERE LOWER(blocker) = LOWER($1) ORDER BY created_at DESC',
        [req.auth.username]
      );
      res.json({ ok: true, blocked: rows.map((r) => ({ username: r.blocked, since: r.created_at })) });
    } catch (err) { fail(res, err, 'blocks'); }
  });

  app.post('/api/chat/blocks', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureSafetySchema(pool);
      const me = req.auth.username;
      const other = await activeUser(pool, String((req.body && req.body.username) || '').trim());
      if (!other) return res.status(400).json({ ok: false, error: 'That user was not found.' });
      if (other.toLowerCase() === me.toLowerCase()) return res.status(400).json({ ok: false, error: 'You cannot block yourself.' });
      await pool.query(
        `INSERT INTO chat_blocks (blocker, blocked) VALUES ($1, $2)
         ON CONFLICT (LOWER(blocker), LOWER(blocked)) DO NOTHING`, [me, other]
      );
      res.json({ ok: true, blocked: other });
    } catch (err) { fail(res, err, 'block'); }
  });

  app.delete('/api/chat/blocks/:username', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureSafetySchema(pool);
      await pool.query(
        'DELETE FROM chat_blocks WHERE LOWER(blocker) = LOWER($1) AND LOWER(blocked) = LOWER($2)',
        [req.auth.username, String(req.params.username || '')]
      );
      res.json({ ok: true });
    } catch (err) { fail(res, err, 'unblock'); }
  });

  app.post('/api/chat/report', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureSafetySchema(pool);
      const me = req.auth.username;
      const b = req.body || {};
      const reason = String(b.reason || '').toLowerCase();
      if (!REASONS.includes(reason)) return res.status(400).json({ ok: false, error: 'Pick a reason.' });
      const details = String(b.details || '').replace(/\r\n/g, '\n').trim().slice(0, 1000);

      let msg = null;
      const msgId = String(b.message_sync_id || '');
      if (msgId) {
        if (!UUID_RE.test(msgId)) return res.status(400).json({ ok: false, error: 'Bad message id.' });
        ({ rows: [msg] } = await pool.query(
          'SELECT sync_id, conversation_sync_id, sender, body FROM chat_messages WHERE sync_id = $1', [msgId]
        ));
        // Only a message from a chat you are in can be reported (no fishing for others' messages).
        if (!msg || !(await membership(pool, msg.conversation_sync_id, me))) {
          return res.status(404).json({ ok: false, error: 'That message was not found.' });
        }
      }
      let reported = msg ? msg.sender : null;
      if (!reported && b.username) reported = await activeUser(pool, String(b.username).trim());
      if (!reported) return res.status(400).json({ ok: false, error: 'Say who or which message you are reporting.' });
      if (reported.toLowerCase() === me.toLowerCase()) return res.status(400).json({ ok: false, error: 'You cannot report yourself.' });

      const { rows: [r] } = await pool.query(
        `INSERT INTO chat_reports (reporter, reported_user, message_sync_id, conversation_sync_id, reason, details, message_text)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [me, reported, msg ? msg.sync_id : null, msg ? msg.conversation_sync_id : null, reason, details || null,
          msg ? String(msg.body || '').slice(0, 2000) : null]
      );
      if (b.block) {
        await pool.query(
          `INSERT INTO chat_blocks (blocker, blocked) VALUES ($1, $2)
           ON CONFLICT (LOWER(blocker), LOWER(blocked)) DO NOTHING`, [me, reported]
        );
      }
      const admins = (await adminUsernames(pool)).filter((n) => ![me.toLowerCase(), reported.toLowerCase()].includes(n.toLowerCase()));
      await notice(admins, {
        kind: 'chat_report',
        title: 'Chat report',
        body: `${me} reported ${reported}${msg ? ' for a message' : ''}: ${REASON_LABEL[reason]}.`
      }).catch(() => {});
      console.log(`[chat] report #${r.id}: ${me} -> ${reported} (${reason})`);
      res.json({ ok: true, id: Number(r.id), blocked: Boolean(b.block), message: 'Thanks. The JMS admins will review it.' });
    } catch (err) { fail(res, err, 'report'); }
  });

  async function admin(req, res) {
    if (!(await ready(req, res))) return false;
    if (!isAdminLike(req.auth)) {
      res.status(403).json({ ok: false, error: 'Only an admin can see chat reports.' });
      return false;
    }
    await ensureSafetySchema(pool);
    return true;
  }

  app.get('/api/chat/admin/reports', async (req, res) => {
    try {
      if (!(await admin(req, res))) return;
      const status = req.query.status === 'closed' ? 'closed' : 'open';
      const { rows } = await pool.query(
        'SELECT * FROM chat_reports WHERE status = $1 ORDER BY created_at DESC LIMIT 200', [status]
      );
      res.json({ ok: true, reports: rows.map((r) => ({ ...r, id: Number(r.id), reason_label: REASON_LABEL[r.reason] || r.reason })) });
    } catch (err) { fail(res, err, 'reports'); }
  });

  app.post('/api/chat/admin/reports/:id/close', async (req, res) => {
    try {
      if (!(await admin(req, res))) return;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'Bad report id.' });
      const note = String((req.body && req.body.note) || '').trim().slice(0, 500);
      const { rowCount } = await pool.query(
        `UPDATE chat_reports SET status = 'closed', closed_by = $2, closed_at = NOW(), close_note = $3
          WHERE id = $1 AND status = 'open'`, [id, req.auth.username, note || null]
      );
      if (!rowCount) return res.status(404).json({ ok: false, error: 'That report is not open.' });
      res.json({ ok: true });
    } catch (err) { fail(res, err, 'close report'); }
  });
}

module.exports = {
  registerSafetyRoutes, ensureSafetySchema, blockState, blockError, blockErrorFor, directPeer, REASONS
};
