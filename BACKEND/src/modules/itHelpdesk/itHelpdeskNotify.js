'use strict';

/**
 * IT Helpdesk notifications and timers (MAIN only, one worker at a time).
 *
 * Every minute (and a few seconds after any change made on this server):
 *  * each new it_ticket_events row, wherever it was written (MAIN, or a factory LOCAL whose
 *    rows just synced up), is told to the people it concerns: a JMS Chat message from
 *    "IT Helpdesk" in a direct chat (rings like any message, push included) and a JMS bell
 *    notification (type 'IT', link to the ticket). it_notify_done remembers what was sent.
 *  * an open ticket past its due time is told once (per due time) to the IT person who has
 *    it and to the IT Head(s) (it_overdue_done).
 *  * a ticket fixed 3 days ago and not confirmed is closed automatically.
 * it_notify_done / it_overdue_done are MAIN-only (not synced): factory LOCALs never notify.
 */

const core = require('./itHelpdeskCore');

const SENDER = 'IT Helpdesk';
const LOCK = 'jms_it_helpdesk_worker';
const EVERY_MS = 60 * 1000;

let poolRef = null;
let timer = null;
let kickTimer = null;
let running = false;
let firstRun = true;

const dmKey = (u) => `it-helpdesk|${String(u).toLowerCase()}`;
const P = (p) => core.PRIORITY_LABEL[p] || p;

function fmt(d) {
  if (!d) return '-';
  const x = new Date(new Date(d).getTime() + 330 * 60000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()];
  let h = x.getUTCHours();
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${x.getUTCDate()} ${mon}, ${h}:${String(x.getUTCMinutes()).padStart(2, '0')} ${ap}`;
}

async function ensureNotifySchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS it_notify_done (
      event_sync_id UUID PRIMARY KEY,
      done_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS it_overdue_done (
      ticket_sync_id UUID NOT NULL,
      due_at TIMESTAMPTZ NOT NULL,
      done_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (ticket_sync_id, due_at)
    );
  `);
}

// ---------------- delivery ----------------
let chatOk = null;
async function hasChat(db) {
  if (chatOk === null) {
    const { rows: [r] } = await db.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
    chatOk = !!(r && r.ok);
  }
  return chatOk;
}

async function chatDm(db, username, text, ticketNo) {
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
  for (const [u, role] of [[username, 'member'], [SENDER, 'member']]) {
    await db.query(
      `INSERT INTO chat_members (sync_id, conversation_sync_id, username, role)
       VALUES (${MEMBER_ID}, $1, $2, $3)
       ON CONFLICT (conversation_sync_id, (LOWER(username)))
       DO UPDATE SET left_at = NULL, updated_at = NOW() WHERE chat_members.left_at IS NOT NULL`,
      [c.sync_id, u, role]
    );
  }
  const { rows: [m] } = await db.query(
    `INSERT INTO chat_messages (conversation_sync_id, sender, body, kind, meta)
     VALUES ($1, $2, $3, 'text', $4) RETURNING server_ts`,
    [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, it_ticket: ticketNo })]
  );
  await db.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
}

async function bell(db, username, text, ticketNo) {
  await db.query(
    `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
     VALUES ($1, 'IT', $2, $3, $4, FALSE, $5)`,
    [username, `IT Helpdesk · ${ticketNo}`, text.slice(0, 500), `/it_helpdesk.html?t=${encodeURIComponent(ticketNo)}`, SENDER]
  );
}

async function send(db, recipients, text, ticket, internal = false) {
  const ticketNo = ticket.ticket_no;
  const seen = new Set();
  for (const u of recipients) {
    const k = core.lower(u);
    if (!k || k === 'system' || seen.has(k)) continue;
    seen.add(k);
    const actor = await core.loadActor(db, u);
    if (!core.mayRead(actor, ticket, internal)) continue;
    await bell(db, u, text, ticketNo).catch((err) => console.warn('[it-helpdesk] bell:', err.message));
    await chatDm(db, u, `${text}\n\n— IT Helpdesk · ${ticketNo}`, ticketNo).catch((err) => console.warn('[it-helpdesk] chat:', err.message));
  }
}

// ---------------- who hears what ----------------
/** Active team members who work on that desk (heads work on both). */
async function teamUsernames(db, desk = 'it') {
  const { rows } = await db.query('SELECT username, role, desk FROM it_team WHERE active');
  return rows.filter((r) => core.worksOn(r, desk)).map((r) => r.username);
}

async function messagesFor(db, e, t) {
  const by = e.by_user;
  const not = (list) => list.filter((u) => u && core.lower(u) !== core.lower(by));
  const raiser = t.raised_by;
  const assignee = t.assigned_to;
  const no = t.ticket_no;
  const head = `${no} · ${t.title}`;
  const out = [];
  const add = (to, text) => out.push({ to, text });
  const track = '\nTrack it in JMS Chat (☰ → 🛠 IT Help) or JMS → IT Helpdesk.';
  const desk = core.deskOf(t.desk);
  const sw = desk === 'software';
  const what = sw ? 'software query' : 'IT ticket';
  const P = (p) => core.priorityLabel(desk, p);

  switch (e.kind) {
    case 'created':
      if (t.kind !== 'ticket') break;
      add([raiser], `🎫 Your ${what} ${no} is received.\n${t.title}\nPriority: ${P(t.priority)} · ${t.category}\nTarget fix by: ${fmt(t.due_at)}${track}`);
      add(not(await teamUsernames(db, desk)), `🆕 New ${what} ${no} · ${P(t.priority)}\n${t.title}\nFrom: ${raiser}${t.location ? ` · ${t.location}` : ''}${t.contact ? ` · 📞 ${t.contact}` : ''}\n${sw ? `About: ${t.category}${t.module ? ` · ${t.module}` : ''}` : `Category: ${t.category}`}\nFix by: ${fmt(t.due_at)}`);
      break;
    case 'assigned':
      if (t.kind === 'task') {
        add(not([e.to_value]), `📋 New task ${no} from ${by}\n${t.title}${t.description ? `\n${t.description.slice(0, 400)}` : ''}\nPriority: ${P(t.priority)} · Due: ${fmt(t.due_at)}`);
      } else {
        add(not([e.to_value]), `📌 ${head}\nAssigned to you by ${by}.\nPriority: ${P(t.priority)} · Fix by: ${fmt(t.due_at)}\nFrom: ${raiser}${t.location ? ` · ${t.location}` : ''}`);
        if (core.lower(raiser) !== core.lower(e.to_value)) add(not([raiser]), `👤 ${no} is now with ${e.to_value} from the IT team.`);
      }
      break;
    case 'status':
      if (e.to_value === 'in_progress' && e.note !== 'User replied' && t.kind === 'ticket') add(not([raiser]), `🛠 Work started on ${head} by ${by}.`);
      else if (e.to_value === 'waiting_user') add(not([raiser]), `⏳ ${head}\nIT needs your reply:\n${e.note || ''}\nReply in IT Help (JMS Chat ☰ → 🛠 IT Help).`);
      else if (e.to_value === 'resolved') add(not([raiser]), `✅ ${head} is fixed.\n${e.note || ''}\n\nPlease check, then confirm and rate it in IT Help, or reopen it if the problem is still there. It closes by itself in ${core.AUTO_CLOSE_DAYS} days.`);
      else if (e.to_value === 'closed') {
        if (t.kind === 'task') add(not([t.assigned_by, ...(await core.headUsernames(db))]), `✅ Task ${head} done by ${by}.${t.resolution ? `\n${t.resolution}` : ''}`);
        else if (by === 'system') add([raiser], `🔒 ${head} was closed automatically ${core.AUTO_CLOSE_DAYS} days after it was fixed.`);
        else add(not([assignee]), `🔒 ${head} was closed by ${by}.`);
      } else if (e.to_value === 'cancelled') add(not([assignee, raiser]), `🚫 ${head} was cancelled by ${by}.${e.note ? `\n${e.note}` : ''}`);
      break;
    case 'reopened':
      add(not([assignee, raiser, ...(await core.headUsernames(db))]), `🔁 ${head} was reopened by ${by}.\n${e.note || ''}`);
      break;
    case 'comment':
    case 'photo': {
      const msg = e.kind === 'photo' && !e.note ? '📷 added a photo' : (e.note || '').slice(0, 800);
      if (e.internal) { add(not([assignee]), `🔒 Internal note on ${head} by ${by}:\n${msg}`); break; }
      if (core.lower(by) === core.lower(raiser)) {
        add(not(assignee ? [assignee] : await teamUsernames(db, desk)), `💬 ${raiser} on ${head}:\n${msg}`);
      } else {
        add(not([raiser]), `💬 ${by} (IT) on ${head}:\n${msg}\nReply in IT Help.`);
        if (assignee && core.lower(assignee) !== core.lower(by)) add(not([assignee]), `💬 ${by} on ${head}:\n${msg}`);
      }
      break;
    }
    case 'priority':
      add(not([raiser, assignee]), `⚡ ${head}: priority changed ${P(e.from_value)} → ${P(e.to_value)} by ${by}. Fix by: ${fmt(t.due_at)}`);
      break;
    case 'due':
      add(not([assignee]), `📅 ${head}: due time changed to ${fmt(e.to_value)} by ${by}.`);
      break;
    case 'forward': {
      const toDesk = core.deskOf(e.to_value);
      add(not([raiser]), `↪️ ${head} was moved to the ${core.DESK_LABEL[toDesk]} by ${by}.\n${e.note || ''}\nNew target fix by: ${fmt(t.due_at)}`);
      add(not(await teamUsernames(db, toDesk)), `↪️ ${head} came to the ${core.DESK_LABEL[toDesk]} from ${by}.\n${e.note || ''}\nPriority: ${P(t.priority)} · Fix by: ${fmt(t.due_at)}`);
      break;
    }
    case 'rating':
      add(not([t.resolved_by || assignee]), `⭐ ${raiser} rated ${head}: ${'★'.repeat(Number(e.to_value) || 0)}${'☆'.repeat(5 - (Number(e.to_value) || 0))}${e.note ? `\n“${e.note}”` : ''}`);
      break;
    default:
      break;
  }
  return out;
}

// ---------------- the run ----------------
async function autoClose(db) {
  const { rows } = await db.query(
    `UPDATE it_tickets SET status = 'closed', closed_at = NOW(), updated_at = NOW()
      WHERE status = 'resolved' AND kind = 'ticket' AND resolved_at < NOW() - make_interval(days => $1)
      RETURNING sync_id, factory_id`, [core.AUTO_CLOSE_DAYS]
  );
  for (const t of rows) {
    await db.query(
      `INSERT INTO it_ticket_events (ticket_sync_id, factory_id, kind, from_value, to_value, note, by_user)
       VALUES ($1, $2, 'status', 'resolved', 'closed', $3, 'system')`,
      [t.sync_id, t.factory_id, `Closed automatically ${core.AUTO_CLOSE_DAYS} days after it was fixed`]
    );
  }
}

async function notifyEvents(db) {
  if (firstRun) {
    firstRun = false;
    // never flood: when nothing was ever sent here, older history counts as told
    const { rows: [n] } = await db.query('SELECT COUNT(*)::int AS n FROM it_notify_done');
    if (!n.n) {
      await db.query(`INSERT INTO it_notify_done (event_sync_id)
                      SELECT sync_id FROM it_ticket_events WHERE created_at < NOW() - INTERVAL '30 minutes' ON CONFLICT DO NOTHING`);
    }
  }
  const { rows } = await db.query(
    `SELECT e.sync_id AS e_sync_id, e.kind AS e_kind, e.from_value, e.to_value, e.note, e.internal, e.by_user, t.*
       FROM it_ticket_events e JOIN it_tickets t ON t.sync_id = e.ticket_sync_id
      WHERE e.created_at > NOW() - INTERVAL '3 days'
        AND NOT EXISTS (SELECT 1 FROM it_notify_done d WHERE d.event_sync_id = e.sync_id)
      ORDER BY e.created_at, e.id LIMIT 200`
  );
  for (const r of rows) {
    // mark first: a failing recipient must never make the same message go out again and again
    await db.query('INSERT INTO it_notify_done (event_sync_id) VALUES ($1) ON CONFLICT DO NOTHING', [r.e_sync_id]);
    const e = { kind: r.e_kind, from_value: r.from_value, to_value: r.to_value, note: r.note, internal: r.internal, by_user: r.by_user };
    try {
      for (const m of await messagesFor(db, e, r)) await send(db, m.to, m.text, r, e.internal);
    } catch (err) { console.warn('[it-helpdesk] notify:', err.message); }
  }
}

async function notifyOverdue(db) {
  const { rows } = await db.query(
    `SELECT t.* FROM it_tickets t
      WHERE t.status = ANY($1) AND t.due_at < NOW() AND t.due_at > NOW() - INTERVAL '2 days'
        AND NOT EXISTS (SELECT 1 FROM it_overdue_done d WHERE d.ticket_sync_id = t.sync_id AND d.due_at = t.due_at)
      LIMIT 100`, [core.OPEN_STATUSES]
  );
  if (!rows.length) return;
  const heads = await core.headUsernames(db);
  for (const t of rows) {
    await db.query('INSERT INTO it_overdue_done (ticket_sync_id, due_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.sync_id, t.due_at]);
    const what = t.kind === 'task' ? 'Task' : core.deskOf(t.desk) === 'software' ? 'Software query' : 'Ticket';
    await send(db, [t.assigned_to, ...heads],
      `⏰ OVERDUE · ${what} ${t.ticket_no} (${core.priorityLabel(t.desk, t.priority)})\n${t.title}\nWas due ${fmt(t.due_at)} · ${t.assigned_to ? `with ${t.assigned_to}` : 'not assigned yet'}`,
      t).catch((err) => console.warn('[it-helpdesk] overdue:', err.message));
  }
  await escalateSoftware(db, heads);
}

/*
 * Software desk: a second alert to the head(s) at 150% of the SLA time. The key in
 * it_overdue_done is the 150% moment, so it differs from the due_at key of the first alert.
 */
async function escalateSoftware(db, heads) {
  const { rows } = await db.query(
    `SELECT t.*, t.due_at + (t.due_at - t.created_at - make_interval(mins => COALESCE(t.sla_paused_minutes, 0))) / 2 AS late_at
       FROM it_tickets t
      WHERE t.kind = 'ticket' AND COALESCE(t.desk, 'it') = 'software' AND t.status = ANY($1)
        AND t.due_at + (t.due_at - t.created_at - make_interval(mins => COALESCE(t.sla_paused_minutes, 0))) / 2 < NOW()
        AND t.due_at > NOW() - INTERVAL '4 days'
        AND NOT EXISTS (SELECT 1 FROM it_overdue_done d WHERE d.ticket_sync_id = t.sync_id
                         AND d.due_at = t.due_at + (t.due_at - t.created_at - make_interval(mins => COALESCE(t.sla_paused_minutes, 0))) / 2)
      LIMIT 100`, [core.OPEN_STATUSES]
  );
  for (const t of rows) {
    await db.query('INSERT INTO it_overdue_done (ticket_sync_id, due_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.sync_id, t.late_at]);
    await send(db, [...heads, t.assigned_to],
      `🚨 ESCALATED · Software query ${t.ticket_no} (${core.priorityLabel(t.desk, t.priority)})\n${t.title}\nWell past its target (${fmt(t.due_at)}) · ${t.assigned_to ? `with ${t.assigned_to}` : 'not assigned yet'}`,
      t).catch((err) => console.warn('[it-helpdesk] escalate:', err.message));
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
      await ensureNotifySchema(client);
      await autoClose(client);
      await notifyEvents(client);
      await notifyOverdue(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK]).catch(() => {});
    }
  } catch (err) {
    console.warn('[it-helpdesk] worker:', err.message);
  } finally {
    if (client) client.release();
    running = false;
  }
}

function start(pool) {
  poolRef = pool;
  if (core.isLocal() || timer || process.env.IT_HELPDESK_WORKER === '0') return;
  timer = setInterval(runOnce, EVERY_MS);
  if (timer.unref) timer.unref();
  const first = setTimeout(runOnce, 20000);
  if (first.unref) first.unref();
}

/** Soon after a change on this server (MAIN), instead of waiting for the minute. */
function kick() {
  if (core.isLocal() || !poolRef || kickTimer) return;
  kickTimer = setTimeout(() => { kickTimer = null; runOnce(); }, 3000);
  if (kickTimer.unref) kickTimer.unref();
}

module.exports = { start, kick, runOnce, messagesFor, fmt };
