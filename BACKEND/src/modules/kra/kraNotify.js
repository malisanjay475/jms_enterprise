'use strict';

// KRA messages: a JMS Chat direct message from "JMS KRA" (rings like any message, push
// included) and a JMS bell notification. Same delivery as the IT Helpdesk. MAIN only.

const SENDER = 'JMS KRA';
const dmKey = (u) => `kra|${String(u).toLowerCase()}`;

let chatOk = null;
async function hasChat(db) {
  if (chatOk === null) {
    const { rows: [r] } = await db.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
    chatOk = !!(r && r.ok);
  }
  return chatOk;
}

async function chatDm(db, username, text) {
  if (!(await hasChat(db))) return;
  const chatSync = require('../chat/chatSync');
  const MEMBER_ID = chatSync.deterministicIdSql('chat-member', '$1::uuid', 'LOWER($2::text)');
  const key = dmKey(username);
  let { rows: [c] } = await db.query(
    `INSERT INTO chat_conversations (type, dm_key, title, created_by, last_message_at)
     VALUES ('direct', $1, $2, $2, NOW()) ON CONFLICT DO NOTHING RETURNING sync_id`, [key, SENDER]
  );
  if (!c) ({ rows: [c] } = await db.query('SELECT sync_id FROM chat_conversations WHERE dm_key = $1 LIMIT 1', [key]));
  if (!c) return;
  for (const u of [username, SENDER]) {
    await db.query(
      `INSERT INTO chat_members (sync_id, conversation_sync_id, username, role)
       VALUES (${MEMBER_ID}, $1, $2, 'member')
       ON CONFLICT (conversation_sync_id, (LOWER(username)))
       DO UPDATE SET left_at = NULL, updated_at = NOW() WHERE chat_members.left_at IS NOT NULL`,
      [c.sync_id, u]
    );
  }
  const { rows: [m] } = await db.query(
    `INSERT INTO chat_messages (conversation_sync_id, sender, body, kind, meta)
     VALUES ($1, $2, $3, 'text', $4) RETURNING server_ts`,
    [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, kra: true })]
  );
  await db.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
}

async function bell(db, username, title, text, link) {
  await db.query(
    `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
     VALUES ($1, 'KRA', $2, $3, $4, FALSE, $5)`,
    [username, title, String(text).slice(0, 500), link || '/kra.html', SENDER]
  );
}

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';

/** Tell each user once. Errors are logged, never thrown. */
async function send(db, usernames, title, text, link = '/kra.html') {
  if (isLocal() || process.env.KRA_NOTIFY === '0') return;
  const seen = new Set();
  for (const u of usernames) {
    const k = String(u || '').trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    await bell(db, u, title, text, link).catch((err) => console.warn('[kra] bell:', err.message));
    await chatDm(db, u, `${text}\n\nOpen: JMS → KRA (${link})`).catch((err) => console.warn('[kra] chat:', err.message));
  }
}

module.exports = { send, SENDER, isLocal };
