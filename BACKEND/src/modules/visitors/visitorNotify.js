'use strict';

/**
 * Visitor notifications and timers (MAIN only, one worker at a time).
 *
 * Every minute, and a few seconds after any change:
 *  * each new vm_visit_events row is told to the people it concerns: a JMS Chat message
 *    from "Visitor Desk" (push included) and a JMS bell notification. vm_notify_done
 *    remembers what was sent.
 *  * a walk-in still waiting for the person they came to meet after the factory's
 *    escalate_min minutes goes to the department approvers as well (once).
 *  * after the day: waiting visits become Expired, approved ones nobody checked in
 *    become Did not come.
 *
 * Events made on a factory LOCAL (internet outage) arrive here by sync, sometimes much
 * later: they are told then, but "please approve" messages are skipped once the visit is
 * no longer waiting.
 */

const core = require('./visitorCore');

const SENDER = 'Visitor Desk';
const LOCK = 'jms_visitor_worker';
const EVERY_MS = 60 * 1000;

let poolRef = null;
let timer = null;
let kickTimer = null;
let running = false;
let firstRun = true;

const dmKey = (u) => `visitor-desk|${String(u).toLowerCase()}`;

function fmtTime(d) {
  if (!d) return '';
  return new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
}
function fmtDay(d) {
  const s = core.dayStr(d);
  if (s === core.istToday()) return 'today';
  const x = new Date(`${s}T00:00:00Z`);
  return `${x.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()]}`;
}

// ---------------- delivery (same as IT Helpdesk) ----------------
let chatOk = null;
async function hasChat(db) {
  if (chatOk === null) {
    const { rows: [r] } = await db.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
    chatOk = !!(r && r.ok);
  }
  return chatOk;
}

async function chatDm(db, username, text, visitNo) {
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
    [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, visit: visitNo })]
  );
  await db.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
}

async function bell(db, username, text, visitNo) {
  await db.query(
    `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
     VALUES ($1, 'VISITOR', $2, $3, $4, FALSE, $5)`,
    [username, `Visitor · ${visitNo}`, text.slice(0, 500), `/visitors.html?v=${encodeURIComponent(visitNo)}`, SENDER]
  );
}

async function send(db, recipients, text, visitNo) {
  const seen = new Set();
  for (const u of recipients) {
    const k = core.lower(u);
    if (!k || k === 'system' || k === 'visitor' || seen.has(k)) continue;
    seen.add(k);
    await bell(db, u, text, visitNo).catch((err) => console.warn('[visitors] bell:', err.message));
    await chatDm(db, u, `${text}\n\n— Visitor Desk · ${visitNo}`, visitNo).catch((err) => console.warn('[visitors] chat:', err.message));
  }
}

// ---------------- who hears what ----------------
/** Pure apart from the approver lookup; returns [{ to: [usernames], text }]. */
async function messagesFor(db, e, v) {
  const by = e.by_user;
  const not = (list) => list.filter((u) => u && core.lower(u) !== core.lower(by));
  const who = `${v.visitor_name}${v.company ? ` (${v.company})` : ''}`;
  const when = `${fmtDay(v.visit_date)}${v.time_from ? ` ${v.time_from}${v.time_to ? `-${v.time_to}` : ''}` : ''}`;
  const extra = `${v.people_count > 1 ? `\nPeople: ${v.people_count}` : ''}${v.blocked ? '\n⚠️ This mobile number is on the visitor blocklist.' : ''}`;
  const act = '\nApprove or reject in JMS → Visitors → Approvals (or the JMS Chat app).';
  const out = [];
  const add = (to, text) => out.push({ to, text });
  const approvers = () => core.approversFor(db, v.factory_id, v.department);
  const mainApprovers = () => core.approversFor(db, v.factory_id, v.department, { mainOnly: true });
  // asks for a decision: pointless once somebody decided (e.g. on the factory server, synced later)
  if (['booked', 'submitted', 'escalated'].includes(e.kind) && !core.WAITING.includes(v.status)) return out;

  switch (e.kind) {
    case 'booked':
      add(not(await mainApprovers()), `📅 Visit booking ${v.visit_no} needs your approval\n${who}\nPurpose: ${v.purpose} · ${v.department}\nWhen: ${when}\nHost: ${v.host_name || v.host_username || '-'} · booked by ${v.created_by}${extra}${act}`);
      break;
    case 'auto_approved':
      if (v.host_username && core.lower(v.host_username) !== core.lower(v.created_by)) {
        add([v.host_username], `📅 ${v.created_by} booked a visitor for you: ${who}\nWhen: ${when} · ${v.purpose}`);
      }
      break;
    case 'submitted':
      if (by !== 'visitor' && v.host_username && core.lower(v.host_username) === core.lower(by)) break;
      if (v.host_username) {
        add([v.host_username], `🚪 Visitor at the gate for you: ${who}\nPurpose: ${v.purpose}\nMobile: ${v.mobile}${v.coming_from ? ` · from ${v.coming_from}` : ''}${extra}${act}`);
      } else {
        add(await mainApprovers(), `🚪 Visitor at the gate for ${v.department}: ${who}\nPurpose: ${v.purpose}\nMobile: ${v.mobile}${extra}${act}`);
      }
      break;
    case 'escalated':
      add((await approvers()).filter((u) => core.lower(u) !== core.lower(v.host_username)),
        `⏰ ${who} is waiting at the gate for ${v.host_name || v.host_username} (${v.department}) with no answer for ${e.note || 'a while'}.\nPurpose: ${v.purpose}${extra}${act}`);
      break;
    case 'approved': {
      const note = e.note ? `\nNote: ${e.note}` : '';
      if (v.kind === 'booked') add(not([v.created_by, v.host_username]), `✅ Visit ${v.visit_no} approved by ${by}: ${who}, ${when}.${note}\nShare the pass link with the visitor from JMS → Visitors → My visitors.`);
      else add(not([v.host_username]), `✅ ${by} approved your visitor ${who}. Security will let them in.${note}`);
      break;
    }
    case 'rejected':
      add(not([v.created_by === 'visitor' ? null : v.created_by, v.host_username]), `🚫 Visit ${v.visit_no} (${who}) was rejected by ${by}.${e.note ? `\nReason: ${e.note}` : ''}`);
      break;
    case 'cancelled':
      add(not([v.host_username, v.created_by === 'visitor' ? null : v.created_by]), `🗑 Visit ${v.visit_no} (${who}, ${when}) was cancelled by ${by}.${e.note ? `\n${e.note}` : ''}`);
      break;
    case 'details':
      add([v.host_username, v.created_by], `👋 Your visitor ${who} has filled the form at the gate${v.status === 'approved' ? ' and has the pass' : ''}.`);
      break;
    case 'checked_in':
      add(not([v.host_username, v.created_by === 'visitor' ? null : v.created_by]), `🟢 ${who} is inside (checked in at ${fmtTime(e.created_at)} by ${by}).${v.people_count > 1 ? ` ${v.people_count} people.` : ''}`);
      break;
    case 'checked_out':
      add([v.host_username], `👋 ${who} left at ${fmtTime(e.created_at)}.`);
      break;
    default:
      break;
  }
  return out;
}

// ---------------- the run ----------------
async function closeOldDays(db) {
  const today = core.istToday();
  const { rows } = await db.query(
    `UPDATE vm_visits SET status = CASE WHEN status = 'approved' THEN 'no_show' ELSE 'expired' END, updated_at = NOW()
      WHERE status IN ('booked', 'pending', 'approved') AND visit_date < $1::date
      RETURNING id, status`, [today]
  );
  for (const r of rows) {
    await db.query(
      `INSERT INTO vm_visit_events (visit_id, kind, to_value, note, by_user) VALUES ($1, 'status', $2, $3, 'system')`,
      [r.id, r.status, r.status === 'no_show' ? 'Approved but never checked in' : 'Nobody decided before the day ended']
    );
  }
}

async function escalate(db) {
  const { rows: plain } = await db.query(
    `UPDATE vm_visits v SET escalated_at = NOW()
      WHERE v.status = 'pending' AND v.kind = 'walkin' AND v.host_username IS NOT NULL AND v.escalated_at IS NULL
        AND v.created_at < NOW() - make_interval(mins => COALESCE(
              (SELECT escalate_min FROM vm_settings x WHERE x.factory_id = v.factory_id), 10))
      RETURNING v.id, v.created_at`
  );
  for (const r of plain) {
    const mins = Math.max(1, Math.round((Date.now() - new Date(r.created_at).getTime()) / 60000));
    await db.query(
      `INSERT INTO vm_visit_events (visit_id, kind, note, by_user) VALUES ($1, 'escalated', $2, 'system')`, [r.id, `${mins} min`]
    );
  }
}

async function notifyEvents(db) {
  if (firstRun) {
    firstRun = false;
    const { rows: [n] } = await db.query('SELECT COUNT(*)::int AS n FROM vm_notify_done');
    if (!n.n) {
      await db.query(`INSERT INTO vm_notify_done (event_id)
                      SELECT id FROM vm_visit_events WHERE created_at < NOW() - INTERVAL '30 minutes' ON CONFLICT DO NOTHING`);
    }
  }
  const { rows } = await db.query(
    `SELECT e.id AS e_id, e.kind AS e_kind, e.from_value, e.to_value, e.note AS e_note, e.by_user, e.created_at AS e_at,
            v.id, v.visit_no, v.factory_id, v.kind, v.status, v.visitor_name, v.mobile, v.company, v.coming_from, v.purpose,
            v.host_username, v.host_name, v.department, v.people_count, v.visit_date, v.time_from, v.time_to,
            v.created_by, v.blocked
       FROM vm_visit_events e JOIN vm_visits v ON v.id = e.visit_id
      WHERE e.created_at > NOW() - INTERVAL '2 days'
        AND NOT EXISTS (SELECT 1 FROM vm_notify_done d WHERE d.event_id = e.id)
      ORDER BY e.created_at, e.id LIMIT 200`
  );
  for (const r of rows) {
    await db.query('INSERT INTO vm_notify_done (event_id) VALUES ($1) ON CONFLICT DO NOTHING', [r.e_id]);
    const e = { kind: r.e_kind, from_value: r.from_value, to_value: r.to_value, note: r.e_note, by_user: r.by_user, created_at: r.e_at };
    try {
      for (const m of await messagesFor(db, e, r)) await send(db, m.to, m.text, r.visit_no);
    } catch (err) { console.warn('[visitors] notify:', err.message); }
  }
}

async function runOnce() {
  if (running || !poolRef || core.isLocal()) return;
  running = true;
  let client;
  try {
    client = await poolRef.connect();
    const { rows: [l] } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK]);
    if (!l.ok) return;
    try {
      await core.ensureSchema(poolRef);
      await closeOldDays(client);
      await escalate(client);
      await notifyEvents(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK]).catch(() => {});
    }
  } catch (err) {
    console.warn('[visitors] worker:', err.message);
  } finally {
    if (client) client.release();
    running = false;
  }
}

function start(pool) {
  poolRef = pool;
  if (core.isLocal() || timer || process.env.VISITOR_WORKER === '0') return;
  timer = setInterval(runOnce, EVERY_MS);
  if (timer.unref) timer.unref();
  const first = setTimeout(runOnce, 25000);
  if (first.unref) first.unref();
}

function kick() {
  if (core.isLocal() || !poolRef || kickTimer) return;
  kickTimer = setTimeout(() => { kickTimer = null; runOnce(); }, 2000);
  if (kickTimer.unref) kickTimer.unref();
}

module.exports = { start, kick, runOnce, messagesFor };
