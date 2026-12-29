'use strict';

/**
 * Invoice Monitoring messages: a JMS Chat direct message from "Invoice Desk" (push included)
 * and a JMS bell notification. Same delivery as KRA and the IT Helpdesk. MAIN only.
 *
 * Who hears it: people who were GIVEN the department's right (own tick or role template) and
 * have the factory. Admins hold every right by default, so they are not messaged for each one.
 */

const core = require('./invoiceCore');
const access = require('../access/accessEngine');

const SENDER = 'Invoice Desk';
const LOCK = 'jms_invoice_worker';
const EVERY_MS = 5 * 60 * 1000;
const dmKey = (u) => `invoice-desk|${String(u).toLowerCase()}`;

const FACTORY_IDS_SQL = `ARRAY(SELECT f.id::int FROM factories f WHERE COALESCE(f.is_active, TRUE)
    AND (LOWER(COALESCE(u.role_code, '')) = 'superadmin' OR LOWER(u.username) = 'superadmin'
      OR EXISTS (SELECT 1 FROM user_factories uf WHERE uf.user_id = u.id AND uf.factory_id = f.id)
      OR (u.global_access IS TRUE AND NOT EXISTS (SELECT 1 FROM user_factories uf WHERE uf.user_id = u.id)))
    ORDER BY f.id)`;

async function peopleFor(db, rightKey, factoryId) {
  const { rows } = await db.query(
    `SELECT u.username, u.role_code, u.permissions, ${FACTORY_IDS_SQL} AS factory_ids
       FROM users u WHERE COALESCE(u.is_active, TRUE)`
  );
  return rows.filter((u) => {
    if (!u.factory_ids.includes(Number(factoryId))) return false;
    const x = access.explainRight(u, rightKey);
    return x.allowed && ['user', 'role', 'default'].includes(x.source);
  }).map((u) => u.username);
}

let chatOk = null;
async function hasChat(db) {
  if (chatOk === null) {
    const { rows: [r] } = await db.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
    chatOk = !!(r && r.ok);
  }
  return chatOk;
}

async function chatDm(db, username, text, invNo) {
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
    [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, invoice: invNo })]
  );
  await db.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
}

/** Tell each person once. Errors are logged, never thrown: a message must not stop an invoice. */
async function send(db, usernames, title, text, invNo) {
  if (core.isLocal() || process.env.INVOICE_NOTIFY === '0') return;
  const seen = new Set();
  const link = `/invoice_monitoring.html?i=${encodeURIComponent(invNo)}`;
  for (const u of usernames) {
    const k = core.lower(u);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    await db.query(
      `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
       VALUES ($1, 'INVOICE', $2, $3, $4, FALSE, $5)`, [u, title, text.slice(0, 500), link, SENDER]
    ).catch((err) => console.warn('[invoices] bell:', err.message));
    await chatDm(db, u, `${text}\n\nOpen: JMS → Invoice Monitoring · ${invNo}`, invNo)
      .catch((err) => console.warn('[invoices] chat:', err.message));
  }
}

const money = (v) => (v == null ? '-' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const what = (inv) => `${inv.vendor_name} · ${inv.doc_type === 'challan' ? 'Challan' : 'Invoice'} ${inv.invoice_no} · ${money(inv.total)}`;

/** After a department passes, returns or records a shortage (called once the change is saved). */
async function onMove(pool, inv, { by, returned = false, reason = '', shortage = false } = {}) {
  try {
    const st = core.STATUSES[inv.status];
    const not = (list) => list.filter((u) => core.lower(u) !== core.lower(by));
    if (st && st.dept) {
      const to = not(await peopleFor(pool, core.DEPTS[st.dept].right, inv.factory_id));
      const text = returned
        ? `↩️ ${inv.inv_no} was returned to ${core.DEPTS[st.dept].label} by ${by}\n${what(inv)}\nReason: ${reason}`
        : `📄 ${inv.inv_no} is coming to ${core.DEPTS[st.dept].label}\n${what(inv)}\nTap Received when the paper reaches you.`;
      await send(pool, to, returned ? 'Invoice returned' : 'New invoice for you', text, inv.inv_no);
    }
    if (shortage) {
      const to = not(await peopleFor(pool, core.DEPTS.purchase.right, inv.factory_id));
      await send(pool, to, 'Shortage / damage', `⚠️ ${inv.inv_no}: ${core.COUNT_RESULTS[inv.count_result] || 'quantity difference'}\n${what(inv)}\n${inv.count_note || 'See the item remarks.'}`, inv.inv_no);
    }
  } catch (err) { console.warn('[invoices] notify:', err.message); }
}

// ---------------- late invoices ----------------
let poolRef = null;
let timer = null;
let running = false;

async function runOnce(pool = poolRef) {
  if (running || !pool || core.isLocal()) return;
  running = true;
  let client;
  try {
    await core.ensureSchema(pool);
    client = await pool.connect();
    const { rows: [l] } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK]);
    if (!l.ok) return;
    try {
      // level 1 = limit crossed (tell the holder), level 2 = twice the limit (tell Invoice admins too)
      const { rows } = await client.query(
        `UPDATE im_invoices SET late_level = CASE WHEN due2_at < NOW() THEN 2 ELSE 1 END
          WHERE status = ANY($1) AND due_at < NOW()
            AND late_level < CASE WHEN due2_at < NOW() THEN 2 ELSE 1 END
          RETURNING *`, [core.OPEN]
      );
      for (const inv of rows) {
        const dept = core.holderOf(inv);
        if (!dept) continue;
        const text = `⏰ ${inv.inv_no} is late with ${core.DEPTS[dept].label} (${core.STATUSES[inv.status].label})\n${what(inv)}`;
        const to = await peopleFor(client, core.DEPTS[dept].right, inv.factory_id);
        if (inv.late_level === 2) to.push(...await peopleFor(client, 'invoice.admin', inv.factory_id));
        await send(client, to, 'Invoice late', text, inv.inv_no);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK]).catch(() => {});
    }
  } catch (err) {
    console.warn('[invoices] worker:', err.message);
  } finally {
    if (client) client.release();
    running = false;
  }
}

function start(pool) {
  poolRef = pool;
  if (core.isLocal() || timer || process.env.INVOICE_WORKER === '0') return;
  timer = setInterval(() => runOnce(), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { start, runOnce, onMove, peopleFor, FACTORY_IDS_SQL };
