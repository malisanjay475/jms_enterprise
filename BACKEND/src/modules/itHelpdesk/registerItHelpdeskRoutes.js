'use strict';

/**
 * IT Helpdesk (PUBLIC/it_helpdesk.html and the JMS Chat app "IT Help" screen).
 *
 *  * Anyone signed in raises a ticket (category, priority they pick, problem, photo) and
 *    follows it: status, who has it, the full history, comments. They confirm the fix,
 *    reopen it, cancel it or rate it.
 *  * IT people (it_team) see every ticket: take, assign, start, ask the user, resolve,
 *    change priority / category, comment (also internal notes the user does not see).
 *  * The IT Head (it_team role 'head', and every superadmin) also gives tasks to IT
 *    people, manages the team and sees the dashboard: per person open / overdue / done,
 *    day by day and month by month, SLA kept, fix time, rating.
 *
 * The same handlers answer two paths:
 *    /api/it/...       the website (JMS session, MAIN or a factory LOCAL)
 *    /api/chat/it/...  the JMS Chat app (chat session; always MAIN)
 * Notifications (JMS Chat message + push, and the JMS bell) go from MAIN only, by the
 * worker in itHelpdeskNotify.js, so tickets raised on a LOCAL notify once they sync up.
 */

const { getFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');
const core = require('./itHelpdeskCore');
const notify = require('./itHelpdeskNotify');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const { clean, cleanText, lower } = core;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

function istToday() { return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); }
function monthStart() { return `${istToday().slice(0, 7)}-01`; }

function cleanPhoto(v) {
  if (!v) return null;
  const s = String(v);
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw bad('Photo must be a JPEG, PNG or WebP image');
  if (s.length > core.MAX_PHOTO_CHARS) throw bad('Photo is too large (keep it under 250 KB)');
  return s;
}

function registerItHelpdeskRoutes(app, pool) {
  const ready = () => core.ensureSchema(pool);
  // Make the tables at start-up, so the sync never meets a missing table.
  ready().catch((err) => console.warn('[it-helpdesk] schema:', err.message));
  notify.start(pool);

  const pushNow = () => {
    if (!core.isLocal()) return;
    try { require('../../../services/sync.service').triggerSync(); } catch (_) { /* sync not loaded */ }
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const a = await core.loadActor(pool, username);
    if (!a) throw new HttpError(401, 'Please sign in again');
    return a;
  }

  async function names(usernames) {
    const list = [...new Set(usernames.filter(Boolean).map(String))];
    const out = {};
    if (!list.length) return out;
    try {
      const m = await require('../chat/chatProfiles').lookup(pool, list);
      list.forEach((u) => { const p = m.get(u.toLowerCase()); if (p && p.display_name) out[u] = p.display_name; });
    } catch (_) { /* chat profiles not present */ }
    return out;
  }

  async function factoryNames() {
    const { rows } = await pool.query('SELECT id, name FROM factories ORDER BY id').catch(() => ({ rows: [] }));
    const m = {};
    rows.forEach((r) => { m[r.id] = r.name; });
    return m;
  }

  async function findTicket(db, ref) {
    const r = String(ref || '').trim();
    const sql = UUID_RE.test(r)
      ? 'SELECT * FROM it_tickets WHERE sync_id = $1'
      : 'SELECT * FROM it_tickets WHERE UPPER(ticket_no) = UPPER($1) ORDER BY id LIMIT 1';
    const { rows: [t] } = await db.query(sql, [r]);
    if (!t) throw new HttpError(404, 'Ticket not found');
    return t;
  }

  const canSee = core.mayRead;

  function permitted(a, requested) {
    if (requested == null || requested === '') return a.factory_ids;
    const id = Number(requested);
    if (!a.factory_ids.includes(id)) throw forbidden('Factory not available for your account');
    return [id];
  }

  // Only integer IDs from the server-side actor are used in reporting SQL.
  function factorySql(a, requested, alias = 't') {
    const ids = permitted(a, requested);
    if (!ids.length || !ids.every(Number.isSafeInteger)) return 'AND FALSE';
    const legacy = a.superadmin && !core.isLocal() && !requested ? ` OR ${alias}.factory_id IS NULL` : '';
    return `AND (${alias}.factory_id IN (${ids.join(',')})${legacy})`;
  }

  async function scopedTeam(a) {
    const members = await core.teamList(pool);
    return members.map(m => ({
      ...m, factory_ids: m.factory_ids.filter(id => a.factory_ids.includes(id)),
      manageable: m.factory_ids.every(id => a.factory_ids.includes(id))
    })).filter(m => m.factory_ids.length);
  }

  async function checkTarget(db, username, id, requireIT = false) {
    const target = await core.loadActor(db, username);
    if (!target || !target.factory_ids.includes(id) || (requireIT && !target.is_it))
      throw forbidden('Choose a user with access to this factory');
  }

  async function checkTeamChange(a, username) {
    const target = await core.loadActor(pool, username);
    if (!target || !target.factory_ids.length || !target.factory_ids.every(id => a.factory_ids.includes(id)))
      throw forbidden('Team changes require access to all factories assigned to this user');
  }

  function decorate(t, fac) {
    const open = core.OPEN_STATUSES.includes(t.status);
    return {
      ...t,
      status_label: core.STATUS_LABEL[t.status] || t.status,
      priority_label: core.PRIORITY_LABEL[t.priority] || t.priority,
      factory_name: t.factory_id ? (fac[t.factory_id] || `Factory ${t.factory_id}`) : 'Unassigned factory',
      overdue: open && t.due_at && new Date(t.due_at) < new Date(),
      sla_met: t.resolved_at && t.due_at ? new Date(t.resolved_at) <= new Date(t.due_at) : null
    };
  }

  async function addEvent(db, t, ev) {
    await db.query(
      `INSERT INTO it_ticket_events (ticket_sync_id, factory_id, kind, from_value, to_value, note, attachment, internal, by_user)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [t.sync_id, t.factory_id, ev.kind, ev.from == null ? null : String(ev.from), ev.to == null ? null : String(ev.to),
        ev.note || null, ev.attachment || null, !!ev.internal, ev.by]
    );
  }

  async function inTx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function isTeamMember(db, username) {
    const { rows: [r] } = await db.query('SELECT username FROM it_team WHERE LOWER(username) = LOWER($1) AND active', [username]);
    return r ? r.username : null;
  }

  // ---------------- handlers ----------------
  const H = {};

  H.me = async (a) => ({
    ok: true,
    me: { username: a.username, is_it: a.is_it, is_head: a.is_head, superadmin: a.superadmin },
    team: a.is_it ? await scopedTeam(a) : [],
    factories: (await pool.query('SELECT id, name FROM factories WHERE id = ANY($1::int[]) ORDER BY name', [a.factory_ids])).rows,
    default_factory: a.factory_ids.includes(a.factory_id) ? a.factory_id : a.factory_ids[0],
    categories: core.CATEGORIES,
    priorities: core.PRIORITIES.map((p) => ({ code: p, label: core.PRIORITY_LABEL[p], sla_hours: core.SLA_HOURS[p] })),
    statuses: core.STATUSES.map((s) => ({ code: s, label: core.STATUS_LABEL[s] })),
    server: core.isLocal() ? 'LOCAL' : 'MAIN',
    team_editable: !core.isLocal()
  });

  H.list = async (a, q) => {
    const view = ['mine', 'queue', 'tasks', 'assigned', 'all'].includes(q.view) ? q.view : (a.is_it ? 'queue' : 'mine');
    const legacy = a.superadmin && !core.isLocal() && !q.factory;
    const where = [legacy ? '(t.factory_id = ANY($1::int[]) OR t.factory_id IS NULL)' : 't.factory_id = ANY($1::int[])'];
    if (!a.is_head) where.push("(t.kind <> 'task' OR LOWER(t.assigned_to) = LOWER($2))");
    const args = [permitted(a, q.factory)];
    if (!a.is_head) args.push(a.username);
    const arg = (v) => { args.push(v); return `$${args.length}`; };
    if (view === 'mine') where.push(`LOWER(t.raised_by) = LOWER(${arg(a.username)})`, "t.kind = 'ticket'");
    else {
      if (!a.is_it) throw forbidden('Only the IT team can see this list');
      if (view === 'queue') where.push("t.kind = 'ticket'");
      if (view === 'tasks') {
        where.push("t.kind = 'task'");
        if (!a.is_head) where.push(`LOWER(t.assigned_to) = LOWER(${arg(a.username)})`);
      }
      if (view === 'assigned') where.push(`LOWER(t.assigned_to) = LOWER(${arg(a.username)})`);
    }
    const st = String(q.status || '');
    if (st === 'active') where.push(`t.status = ANY(${arg(core.OPEN_STATUSES)})`);
    else if (st === 'done') where.push(`t.status = ANY(${arg(core.FINAL_STATUSES)})`);
    else if (st === 'overdue') where.push(`t.status = ANY(${arg(core.OPEN_STATUSES)})`, 't.due_at < NOW()');
    else if (st === 'unassigned') where.push(`t.status = ANY(${arg(core.OPEN_STATUSES)})`, 't.assigned_to IS NULL');
    else if (core.STATUSES.includes(st)) where.push(`t.status = ${arg(st)}`);
    if (core.PRIORITIES.includes(q.priority)) where.push(`t.priority = ${arg(q.priority)}`);
    if (q.category && core.CATEGORIES.includes(q.category)) where.push(`t.category = ${arg(q.category)}`);
    if (q.assignee && a.is_it) {
      if (q.assignee === '-') where.push('t.assigned_to IS NULL');
      else where.push(`LOWER(t.assigned_to) = LOWER(${arg(String(q.assignee))})`);
    }

    if (DAY_RE.test(q.from || '')) where.push(`(t.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${arg(q.from)}::date`);
    if (DAY_RE.test(q.to || '')) where.push(`(t.created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${arg(q.to)}::date`);
    const s = clean(q.q, 100);
    if (s) {
      const p = arg(`%${s}%`);
      where.push(`(t.ticket_no ILIKE ${p} OR t.title ILIKE ${p} OR t.description ILIKE ${p} OR t.raised_by ILIKE ${p} OR COALESCE(t.assigned_to, '') ILIKE ${p} OR t.location ILIKE ${p})`);
    }
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 300, 1), 1000);
    const { rows } = await pool.query(
      `SELECT t.id, t.sync_id, t.ticket_no, t.kind, t.factory_id, t.title, t.description, t.category, t.priority, t.status,
              t.raised_by, t.location, t.contact, t.source, t.assigned_to, t.assigned_by, t.assigned_at, t.due_at,
              t.first_response_at, t.started_at, t.resolved_at, t.resolved_by, t.resolution, t.closed_at, t.reopen_count,
              t.rating, t.has_photo, t.created_at, t.updated_at,
              (SELECT COUNT(*)::int FROM it_ticket_events e WHERE e.ticket_sync_id = t.sync_id AND e.kind = 'comment'
                 ${a.is_it ? '' : 'AND NOT e.internal'}) AS comments
         FROM it_tickets t
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY CASE WHEN t.status = ANY('{open,assigned,in_progress,waiting_user}') THEN 0 ELSE 1 END,
                 CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                 t.created_at DESC
        LIMIT ${limit}`, args
    );
    const fac = await factoryNames();
    const nm = await names(rows.flatMap((r) => [r.raised_by, r.assigned_to]));
    return { ok: true, view, rows: rows.map((r) => decorate(r, fac)), names: nm };
  };

  H.detail = async (a, ref) => {
    const t = await findTicket(pool, ref);
    if (!canSee(a, t)) throw forbidden('This ticket is not yours');
    const { rows: ev } = await pool.query(
      `SELECT sync_id, kind, from_value, to_value, note, attachment, internal, by_user, created_at
         FROM it_ticket_events WHERE ticket_sync_id = $1 ${a.is_it ? '' : 'AND NOT internal'} ORDER BY created_at, id`, [t.sync_id]
    );
    const fac = await factoryNames();
    const nm = await names([t.raised_by, t.assigned_to, ...ev.map((e) => e.by_user)]);
    const can = { ...(await H.detailFor(a, t)).can, comment: t.status !== 'cancelled', internal: a.is_it };
    return { ok: true, ticket: decorate(t, fac), events: ev, names: nm, can };
  };

  H.create = async (a, b, req, source) => {
    const kind = b.kind === 'task' ? 'task' : 'ticket';
    if (kind === 'task' && !a.is_head) throw forbidden('Only the IT Head can give tasks');
    const title = clean(b.title, 160);
    if (title.length < 3) throw bad('Write a short title for the problem');
    const description = cleanText(b.description, 4000);
    const category = core.CATEGORIES.includes(b.category) ? b.category : 'Other';
    const priority = core.PRIORITIES.includes(b.priority) ? b.priority : 'medium';
    const photo = cleanPhoto(b.photo);
    let raisedBy = a.username;
    if (kind === 'ticket' && b.on_behalf_of && a.is_it) {
      const { rows: [u] } = await pool.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1)', [String(b.on_behalf_of)]);
      if (!u) throw bad('That user was not found');
      raisedBy = u.username;
    }
    let assignee = null;
    let due = core.slaDue(priority);
    if (kind === 'task') {
      assignee = await isTeamMember(pool, b.assigned_to);
      if (!assignee) throw bad('Pick an IT person for the task');
      if (b.due_at) {
        const d = new Date(b.due_at);
        if (Number.isNaN(d.getTime())) throw bad('Due date is not valid');
        due = d;
      } else due = new Date(Date.now() + 24 * 3600 * 1000);
    }
    const requested = b.factory_id ?? (source === 'app' ? null : getFactoryId(req));
    const factoryId = requested == null ? (a.factory_ids.includes(a.factory_id) ? a.factory_id : a.factory_ids[0]) : Number(requested);
    if (!a.factory_ids.includes(factoryId)) throw forbidden('Choose an authorised factory');
    if (raisedBy !== a.username) await checkTarget(pool, raisedBy, factoryId);
    if (assignee) await checkTarget(pool, assignee, factoryId, true);
    const t = await inTx(async (db) => {
      const no = await core.nextTicketNo(db);
      const { rows: [row] } = await db.query(
        `INSERT INTO it_tickets (ticket_no, kind, factory_id, title, description, category, priority, status, raised_by,
                                 location, contact, source, assigned_to, assigned_by, assigned_at, due_at, has_photo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
        [no, kind, factoryId, title, description, category, priority, assignee ? 'assigned' : 'open', raisedBy,
          clean(b.location, 120), clean(b.contact, 60), source, assignee, assignee ? a.username : null, assignee ? new Date() : null,
          due, !!photo]
      );
      await addEvent(db, row, {
        kind: 'created', to: kind, by: a.username,
        note: raisedBy !== a.username ? `Raised by ${a.username} for ${raisedBy}` : null
      });
      if (assignee) await addEvent(db, row, { kind: 'assigned', to: assignee, by: a.username });
      if (photo) await addEvent(db, row, { kind: 'photo', attachment: photo, by: a.username });
      return row;
    });
    pushNow();
    notify.kick();
    return { ok: true, ticket: { sync_id: t.sync_id, ticket_no: t.ticket_no } };
  };

  H.action = async (a, ref, b) => {
    const action = String(b.action || '');
    const note = cleanText(b.note, 2000);
    const out = await inTx(async (db) => {
      const t = await findTicket(db, ref);
      await db.query('SELECT 1 FROM it_tickets WHERE sync_id = $1 FOR UPDATE', [t.sync_id]);
      const d = (await H.detailFor(a, t)).can;
      const set = {};
      const events = [];
      const by = a.username;
      const firstResponse = () => { if (!t.first_response_at && lower(t.raised_by) !== lower(by)) set.first_response_at = new Date(); };
      const status = (to) => { if (to !== t.status) { set.status = to; events.push({ kind: 'status', from: t.status, to, note, by }); } };
      switch (action) {
        case 'take':
          if (!d.take) throw forbidden('You cannot take this ticket now');
          set.assigned_to = by; set.assigned_by = by; set.assigned_at = new Date();
          events.push({ kind: 'assigned', from: t.assigned_to, to: by, by });
          if (t.status === 'open') status('assigned');
          firstResponse();
          break;
        case 'assign': {
          if (!d.assign) throw forbidden('You cannot assign this ticket now');
          const to = await isTeamMember(db, b.to);
          if (!to) throw bad('Pick a person from the IT team');
          await checkTarget(db, to, t.factory_id, true);
          if (lower(to) === lower(t.assigned_to)) throw bad(`Already with ${to}`);
          set.assigned_to = to; set.assigned_by = by; set.assigned_at = new Date();
          events.push({ kind: 'assigned', from: t.assigned_to, to, note, by });
          if (t.status === 'open') status('assigned');
          firstResponse();
          break;
        }
        case 'start':
          if (!d.start) throw forbidden('Work cannot start on this ticket now');
          if (!t.assigned_to) {
            set.assigned_to = by; set.assigned_by = by; set.assigned_at = new Date();
            events.push({ kind: 'assigned', from: null, to: by, by });
          }
          if (!t.started_at) set.started_at = new Date();
          status('in_progress');
          firstResponse();
          break;
        case 'wait':
          if (!d.wait) throw forbidden('Not possible now');
          if (!note) throw bad('Write what you need from the user');
          status('waiting_user');
          firstResponse();
          break;
        case 'resolve':
          if (!d.resolve) throw forbidden('You cannot resolve this now');
          if (!note) throw bad('Write what was done to fix it');
          if (!t.assigned_to) { set.assigned_to = by; set.assigned_by = by; set.assigned_at = new Date(); }
          set.resolved_at = new Date(); set.resolved_by = by; set.resolution = note;
          if (!t.started_at) set.started_at = new Date();
          firstResponse();
          // a task is done when the IT person says so; a ticket waits for the user (or auto-close)
          if (t.kind === 'task') { status('closed'); set.closed_at = new Date(); } else status('resolved');
          break;
        case 'close': {
          if (!d.close) throw forbidden('You cannot close this ticket');
          status('closed');
          set.closed_at = new Date();
          if (!t.resolved_at) { set.resolved_at = new Date(); set.resolved_by = t.assigned_to || by; }
          const r = parseInt(b.rating, 10);
          if (r >= 1 && r <= 5 && lower(t.raised_by) === lower(by) && t.rating == null) {
            set.rating = r; set.feedback = clean(b.feedback, 500) || null;
            events.push({ kind: 'rating', to: r, note: set.feedback, by });
          }
          break;
        }
        case 'reopen':
          if (!d.reopen) throw forbidden('This ticket cannot be reopened');
          if (!note) throw bad('Write why it is reopened');
          status(t.assigned_to ? 'assigned' : 'open');
          events[events.length - 1].kind = 'reopened';
          set.reopen_count = (t.reopen_count || 0) + 1;
          set.resolved_at = null; set.resolved_by = null; set.closed_at = null; set.rating = null; set.feedback = null;
          set.due_at = core.slaDue(t.priority);
          break;
        case 'cancel':
          if (!d.cancel) throw forbidden('You cannot cancel this ticket');
          status('cancelled');
          set.closed_at = new Date();
          break;
        case 'priority': {
          if (!d.priority) throw forbidden('You cannot change the priority');
          if (!core.PRIORITIES.includes(b.priority) || b.priority === t.priority) throw bad('Pick a different priority');
          set.priority = b.priority;
          if (t.kind === 'ticket') set.due_at = core.slaDue(b.priority, new Date(t.created_at));
          events.push({ kind: 'priority', from: t.priority, to: b.priority, note, by });
          break;
        }
        case 'category':
          if (!d.category) throw forbidden('You cannot change the category');
          if (!core.CATEGORIES.includes(b.category) || b.category === t.category) throw bad('Pick a different category');
          set.category = b.category;
          events.push({ kind: 'category', from: t.category, to: b.category, by });
          break;
        case 'due': {
          if (!d.due) throw forbidden('Only the IT Head can change the due time');
          const dt = new Date(b.due_at);
          if (Number.isNaN(dt.getTime())) throw bad('Due time is not valid');
          set.due_at = dt;
          events.push({ kind: 'due', from: t.due_at ? new Date(t.due_at).toISOString() : null, to: dt.toISOString(), note, by });
          break;
        }
        case 'rate': {
          if (!d.rate) throw forbidden('You cannot rate this ticket');
          const r = parseInt(b.rating, 10);
          if (!(r >= 1 && r <= 5)) throw bad('Rating is 1 to 5 stars');
          set.rating = r; set.feedback = clean(b.feedback, 500) || null;
          events.push({ kind: 'rating', to: r, note: set.feedback, by });
          if (t.status === 'resolved') { status('closed'); set.closed_at = new Date(); }
          break;
        }
        default:
          throw bad('Unknown action');
      }
      const keys = Object.keys(set);
      if (!keys.length && !events.length) return t;
      const cols = keys.map((k, i) => `${k} = $${i + 2}`);
      const { rows: [nt] } = await db.query(
        `UPDATE it_tickets SET ${[...cols, 'updated_at = NOW()'].join(', ')} WHERE sync_id = $1 RETURNING *`,
        [t.sync_id, ...keys.map((k) => set[k])]
      );
      for (const ev of events) await addEvent(db, nt, ev);
      return nt;
    });
    pushNow();
    notify.kick();
    return { ok: true, ticket: { sync_id: out.sync_id, ticket_no: out.ticket_no, status: out.status } };
  };

  /* permissions for a ticket row already loaded (used inside the action transaction) */
  H.detailFor = async (a, t) => {
    const mine = lower(t.raised_by) === lower(a.username);
    const open = core.OPEN_STATUSES.includes(t.status);
    const closedRecently = t.status === 'closed' && t.closed_at && (Date.now() - new Date(t.closed_at).getTime()) < core.REOPEN_DAYS * 86400000;
    if (!canSee(a, t)) throw forbidden('This ticket is not yours');
    return {
      can: {
        take: a.is_it && open && lower(t.assigned_to) !== lower(a.username),
        assign: a.is_it && open,
        start: a.is_it && ['open', 'assigned', 'waiting_user'].includes(t.status),
        wait: a.is_it && t.kind === 'ticket' && ['assigned', 'in_progress'].includes(t.status),
        resolve: a.is_it && open,
        close: (mine && t.status === 'resolved') || (a.is_head && t.status !== 'closed' && t.status !== 'cancelled'),
        reopen: (mine || a.is_it) && (t.status === 'resolved' || closedRecently),
        cancel: (mine && ['open', 'assigned', 'waiting_user'].includes(t.status)) || (a.is_head && open),
        priority: (a.is_it && open) || (mine && t.status === 'open'),
        category: a.is_it && open,
        due: a.is_head && open,
        rate: mine && t.kind === 'ticket' && ['resolved', 'closed'].includes(t.status) && t.rating == null
      }
    };
  };

  H.comment = async (a, ref, b) => {
    const text = cleanText(b.text, 3000);
    const photo = cleanPhoto(b.photo);
    if (!text && !photo) throw bad('Write a comment or add a photo');
    const out = await inTx(async (db) => {
      const t = await findTicket(db, ref);
      if (!canSee(a, t)) throw forbidden('This ticket is not yours');
      if (t.status === 'cancelled') throw bad('This ticket was cancelled');
      const internal = !!b.internal && a.is_it;
      const mine = lower(t.raised_by) === lower(a.username);
      await addEvent(db, t, { kind: photo && !text ? 'photo' : 'comment', note: text || null, attachment: photo, internal, by: a.username });
      const set = ['updated_at = NOW()'];
      if (photo) set.push('has_photo = TRUE');
      if (!internal && !mine && a.is_it && !t.first_response_at) set.push('first_response_at = NOW()');
      // the user answered the question: back to the IT person
      if (mine && t.status === 'waiting_user') {
        set.push(`status = '${t.assigned_to ? 'in_progress' : 'open'}'`);
        await addEvent(db, t, { kind: 'status', from: 'waiting_user', to: t.assigned_to ? 'in_progress' : 'open', note: 'User replied', by: a.username });
      }
      await db.query(`UPDATE it_tickets SET ${set.join(', ')} WHERE sync_id = $1`, [t.sync_id]);
      return t;
    });
    pushNow();
    notify.kick();
    return { ok: true, ticket: { sync_id: out.sync_id, ticket_no: out.ticket_no } };
  };

  // ---------------- team ----------------
  H.team = async (a, q) => {
    if (!a.is_it) throw forbidden('Only the IT team can see this');
    const ids = permitted(a, q.factory);
    const rows = (await scopedTeam(a)).filter(m => m.factory_ids.some(id => ids.includes(id)));
    const { rows: load } = await pool.query(
      `SELECT LOWER(assigned_to) AS u, COUNT(*)::int AS open,
              COUNT(*) FILTER (WHERE due_at < NOW())::int AS overdue
         FROM it_tickets WHERE status = ANY($1) AND assigned_to IS NOT NULL AND factory_id = ANY($2::int[])
           AND (kind <> 'task' OR $3 OR LOWER(assigned_to) = LOWER($4)) GROUP BY 1`, [core.OPEN_STATUSES, ids, a.is_head, a.username]
    );
    const lm = new Map(load.map((r) => [r.u, r]));
    return {
      ok: true,
      team: rows.map((r) => ({ ...r, open: (lm.get(lower(r.username)) || {}).open || 0, overdue: (lm.get(lower(r.username)) || {}).overdue || 0 })),
      names: await names(rows.map((r) => r.username)),
      editable: a.is_head && !core.isLocal()
    };
  };

  H.teamSave = async (a, b) => {
    if (!a.is_head) throw forbidden('Only the IT Head can change the team');
    if (core.isLocal()) throw bad('Change the IT team on the main server (MAIN); it reaches the factories by sync');
    const { rows: [u] } = await pool.query(
      'SELECT username FROM users WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE)', [String(b.username || '')]
    );
    if (!u) throw bad('User not found');
    // Evaluate access as IT staff before granting the role. A chat-only
    // employee's home factory is not an IT support assignment.
    const { rows: [scope] } = await pool.query(
      `SELECT ${core.factoryScopeSql({ joiningIT: true })} AS ids FROM users u
        WHERE u.username = $1 AND COALESCE(u.is_active, TRUE)`, [u.username]
    );
    if (!scope?.ids.length) throw bad('Assign factory access in JMS before adding this user to IT');
    if (!scope.ids.every(id => a.factory_ids.includes(id)))
      throw forbidden('Team changes require access to all factories assigned to this user');
    const role = b.role === 'head' ? 'head' : 'member';
    await pool.query(
      `INSERT INTO it_team (username, role, skills, active, added_by) VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT ((LOWER(username))) DO UPDATE SET role = EXCLUDED.role, skills = EXCLUDED.skills, active = TRUE,
         added_by = EXCLUDED.added_by, updated_at = NOW()`,
      [u.username, role, clean(b.skills, 200), a.username]
    );
    return { ok: true };
  };

  H.teamRemove = async (a, username) => {
    if (!a.is_head) throw forbidden('Only the IT Head can change the team');
    if (core.isLocal()) throw bad('Change the IT team on the main server (MAIN)');
    if (lower(username) === lower(a.username) && !a.superadmin) throw bad('You cannot remove yourself');
    await checkTeamChange(a, username);
    await pool.query('UPDATE it_team SET active = FALSE, updated_at = NOW() WHERE LOWER(username) = LOWER($1)', [username]);
    return { ok: true };
  };

  // Read-only directory. Never return the user's assignments outside the viewer's scope.
  H.access = async (a, q) => {
    if (!a.is_head) throw forbidden('Only IT Heads can review user access');
    const ids = permitted(a, q.factory);
    const offset = Math.max(0, Math.min(1000000, parseInt(q.offset, 10) || 0));
    const { rows } = await pool.query(
      `SELECT u.username, CASE WHEN LOWER(u.role_code) = 'superadmin' THEN 'superadmin'
               WHEN it.role = 'head' THEN 'head' WHEN it.username IS NOT NULL THEN 'member'
               ELSE 'employee' END AS access_role,
              ARRAY(SELECT f.name FROM factories f WHERE f.id = ANY($1::int[])
                    AND f.id = ANY(${core.factoryScopeSql()}::int[]) ORDER BY f.name) AS sites
         FROM users u LEFT JOIN it_team it ON LOWER(it.username) = LOWER(u.username) AND it.active
        WHERE COALESCE(u.is_active, TRUE) AND ${core.factoryScopeSql()} && $1::int[]
          AND u.username ILIKE $2
        ORDER BY LOWER(u.username), u.id LIMIT 26 OFFSET $3`,
      [ids, `%${clean(q.q, 60)}%`, offset]
    );
    return { ok: true, rows: rows.slice(0, 25), more: rows.length > 25 };
  };

  H.users = async (a, q) => {
    if (!a.is_it) throw forbidden('Only the IT team can search users');
    const s = clean(q.q, 60);
    const { rows } = await pool.query(
      `SELECT username, role_code FROM users u
        WHERE ${core.factoryScopeSql()} && $3::int[] AND COALESCE(is_active, TRUE) AND ($1 = '' OR username ILIKE $2)
        ORDER BY LOWER(username) LIMIT 30`, [s, `%${s}%`, permitted(a, q.factory)]
    );
    return { ok: true, users: rows, names: await names(rows.map((r) => r.username)) };
  };

  // ---------------- dashboard (IT Head) ----------------
  H.dashboard = async (a, q) => {
    if (!a.is_head) throw forbidden('Only the IT Head can see the dashboard');
    const from = DAY_RE.test(q.from || '') ? q.from : monthStart();
    const to = DAY_RE.test(q.to || '') ? q.to : istToday();
    const facSql = factorySql(a, q.factory);
    const D = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
    const inRange = (col) => `${D(col)} BETWEEN $1::date AND $2::date`;
    const args = [from, to];

    const [tot, people, daily, perDay, monthly, cats, pris, facs] = await Promise.all([
      pool.query(`
        SELECT COUNT(*) FILTER (WHERE ${inRange('t.created_at')} AND t.kind = 'ticket')::int AS created,
               COUNT(*) FILTER (WHERE ${inRange('t.created_at')} AND t.kind = 'task')::int AS tasks_given,
               COUNT(*) FILTER (WHERE ${inRange('t.resolved_at')})::int AS resolved,
               COUNT(*) FILTER (WHERE t.status = ANY('{open,assigned,in_progress,waiting_user}'))::int AS open_now,
               COUNT(*) FILTER (WHERE t.status = ANY('{open,assigned,in_progress,waiting_user}') AND t.assigned_to IS NULL)::int AS unassigned_now,
               COUNT(*) FILTER (WHERE t.status = ANY('{open,assigned,in_progress,waiting_user}') AND t.due_at < NOW())::int AS overdue_now,
               COUNT(*) FILTER (WHERE t.status = 'waiting_user')::int AS waiting_now,
               ROUND(AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600) FILTER (WHERE ${inRange('t.resolved_at')})::numeric, 1) AS avg_fix_h,
               ROUND(100.0 * COUNT(*) FILTER (WHERE ${inRange('t.resolved_at')} AND t.resolved_at <= t.due_at)
                     / NULLIF(COUNT(*) FILTER (WHERE ${inRange('t.resolved_at')}), 0), 0) AS sla_pct,
               ROUND(AVG(t.rating) FILTER (WHERE ${inRange('t.closed_at')})::numeric, 1) AS avg_rating,
               ROUND(AVG(EXTRACT(EPOCH FROM (t.first_response_at - t.created_at)) / 60)
                     FILTER (WHERE ${inRange('t.created_at')} AND t.kind = 'ticket')::numeric, 0) AS avg_response_min
          FROM it_tickets t WHERE TRUE ${facSql}`, args),
      pool.query(`
        WITH people AS (
          SELECT it.username FROM it_team it JOIN users u ON LOWER(it.username) = LOWER(u.username) WHERE it.active AND ${core.factoryScopeSql()} && ARRAY[${permitted(a,q.factory).map(Number).join(",")}]::int[]
          UNION SELECT assigned_to FROM it_tickets t WHERE assigned_to IS NOT NULL ${facSql}
                  AND (status = ANY('{open,assigned,in_progress,waiting_user}') OR ${inRange('resolved_at')})
          UNION SELECT resolved_by FROM it_tickets t WHERE resolved_by IS NOT NULL ${facSql} AND ${inRange('resolved_at')}
        ), p AS (SELECT DISTINCT ON (LOWER(username)) username FROM people WHERE username IS NOT NULL)
        SELECT p.username,
               (SELECT role FROM it_team x WHERE LOWER(x.username) = LOWER(p.username) AND x.active) AS role,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND t.status = ANY('{open,assigned,in_progress,waiting_user}'))::int AS open_now,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND t.status = 'in_progress')::int AS in_progress_now,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND t.status = 'waiting_user')::int AS waiting_now,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND t.status = ANY('{open,assigned,in_progress,waiting_user}') AND t.due_at < NOW())::int AS overdue_now,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND t.kind = 'task' AND t.status = ANY('{open,assigned,in_progress,waiting_user}'))::int AS tasks_open,
               COUNT(t.*) FILTER (WHERE LOWER(t.assigned_to) = LOWER(p.username) AND ${inRange('t.assigned_at')})::int AS assigned_in_range,
               COUNT(t.*) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND t.kind = 'ticket' AND ${inRange('t.resolved_at')})::int AS resolved,
               COUNT(t.*) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND t.kind = 'task' AND ${inRange('t.resolved_at')})::int AS tasks_done,
               COUNT(t.*) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.resolved_at')} AND t.resolved_at <= t.due_at)::int AS sla_met,
               COUNT(t.*) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.resolved_at')})::int AS done_all,
               ROUND(AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600)
                     FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.resolved_at')})::numeric, 1) AS avg_fix_h,
               ROUND(AVG(t.rating) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.closed_at')})::numeric, 1) AS avg_rating,
               COUNT(t.rating) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.closed_at')})::int AS ratings,
               SUM(t.reopen_count) FILTER (WHERE LOWER(COALESCE(t.resolved_by, t.assigned_to)) = LOWER(p.username) AND ${inRange('t.created_at')})::int AS reopened,
               (SELECT COUNT(*)::int FROM it_ticket_events e WHERE LOWER(e.by_user) = LOWER(p.username) AND ${inRange('e.created_at')} ${factorySql(a,q.factory,'e')}) AS actions
          FROM p LEFT JOIN it_tickets t ON TRUE ${facSql}
         GROUP BY p.username
         ORDER BY open_now DESC, resolved DESC, LOWER(p.username)`, args),
      pool.query(`
        SELECT d::date AS day,
               (SELECT COUNT(*)::int FROM it_tickets t WHERE t.kind = 'ticket' AND ${D('t.created_at')} = d::date ${facSql}) AS created,
               (SELECT COUNT(*)::int FROM it_tickets t WHERE ${D('t.resolved_at')} = d::date ${facSql}) AS resolved,
               (SELECT COUNT(*)::int FROM it_tickets t WHERE ${D('t.resolved_at')} = d::date AND t.resolved_at > t.due_at ${facSql}) AS late
          FROM generate_series($1::date, $2::date, INTERVAL '1 day') d ORDER BY d`, args),
      pool.query(`
        SELECT COALESCE(t.resolved_by, t.assigned_to) AS username, ${D('t.resolved_at')} AS day, COUNT(*)::int AS n
          FROM it_tickets t WHERE ${inRange('t.resolved_at')} ${facSql}
         GROUP BY 1, 2`, args),
      pool.query(`
        SELECT to_char(m, 'YYYY-MM') AS month,
               COALESCE(t.resolved_by, t.assigned_to) AS username, COUNT(t.id)::int AS n,
               COUNT(t.id) FILTER (WHERE t.resolved_at <= t.due_at)::int AS sla_met
          FROM generate_series(date_trunc('month', $1::date) - INTERVAL '11 months', date_trunc('month', $1::date), INTERVAL '1 month') m
          LEFT JOIN it_tickets t ON date_trunc('month', t.resolved_at AT TIME ZONE 'Asia/Kolkata') = m ${facSql}
         GROUP BY 1, 2 ORDER BY 1`, [to]),
      pool.query(`SELECT t.category AS k, COUNT(*)::int AS n FROM it_tickets t WHERE t.kind = 'ticket' AND ${inRange('t.created_at')} ${facSql} GROUP BY 1 ORDER BY 2 DESC`, args),
      pool.query(`SELECT t.priority AS k, COUNT(*)::int AS n,
                         COUNT(*) FILTER (WHERE t.resolved_at IS NOT NULL AND t.resolved_at <= t.due_at)::int AS sla_met,
                         COUNT(*) FILTER (WHERE t.resolved_at IS NOT NULL)::int AS resolved
                    FROM it_tickets t WHERE t.kind = 'ticket' AND ${inRange('t.created_at')} ${facSql} GROUP BY 1`, args),
      pool.query(`SELECT t.factory_id AS k, COUNT(*)::int AS n FROM it_tickets t WHERE t.kind = 'ticket' AND ${inRange('t.created_at')} ${facSql} GROUP BY 1 ORDER BY 2 DESC`, args)
    ]);
    const fac = await factoryNames();
    const nm = await names(people.rows.map((r) => r.username));
    return {
      ok: true, from, to,
      totals: tot.rows[0],
      people: people.rows,
      daily: daily.rows.map((r) => ({ ...r, day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10) })),
      per_day: perDay.rows.filter((r) => r.username).map((r) => ({ ...r, day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10) })),
      monthly: monthly.rows,
      categories: cats.rows,
      priorities: pris.rows,
      factories: facs.rows.map((r) => ({ ...r, name: r.k ? (fac[r.k] || `Factory ${r.k}`) : 'No factory' })),
      factory_list: Object.entries(fac).filter(([id]) => a.factory_ids.includes(Number(id))).map(([id, name]) => ({ id: Number(id), name })),
      names: nm
    };
  };

  /* What an IT person did (every history line they wrote), for the dashboard drill-down. */
  H.activity = async (a, q) => {
    if (!a.is_head && !(a.is_it && lower(q.user) === lower(a.username))) throw forbidden('Only the IT Head can see this');
    const from = DAY_RE.test(q.from || '') ? q.from : istToday();
    const to = DAY_RE.test(q.to || '') ? q.to : from;
    const user = clean(q.user, 100);
    const { rows } = await pool.query(
      `SELECT e.kind, e.from_value, e.to_value, e.note, e.internal, e.by_user, e.created_at,
              t.ticket_no, t.title, t.kind AS ticket_kind, t.priority, t.status
         FROM it_ticket_events e JOIN it_tickets t ON t.sync_id = e.ticket_sync_id
        WHERE (e.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
          ${factorySql(a, q.factory)}
          ${a.is_head ? '' : "AND (t.kind <> 'task' OR LOWER(t.assigned_to) = LOWER($3))"}
          AND ($3 = '' OR LOWER(e.by_user) = LOWER($3))
        ORDER BY e.created_at DESC LIMIT 1000`, [from, to, user]
    );
    return { ok: true, rows, names: await names(rows.map((r) => r.by_user)) };
  };

  // ---------------- routes (two prefixes) ----------------
  const wrap = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      res.json(await fn(a, req));
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  };
  for (const base of ['/api/it', '/api/chat/it']) {
    const source = base === '/api/it' ? 'web' : 'app';
    app.get(`${base}/me`, wrap((a) => H.me(a)));
    app.get(`${base}/tickets`, wrap((a, req) => H.list(a, req.query || {})));
    app.get(`${base}/tickets/:ref`, wrap((a, req) => H.detail(a, req.params.ref)));
    app.post(`${base}/tickets`, wrap((a, req) => H.create(a, req.body || {}, req, source)));
    app.post(`${base}/tickets/:ref/action`, wrap((a, req) => H.action(a, req.params.ref, req.body || {})));
    app.post(`${base}/tickets/:ref/comment`, wrap((a, req) => H.comment(a, req.params.ref, req.body || {})));
    app.get(`${base}/team`, wrap((a, req) => H.team(a, req.query || {})));
    app.get(`${base}/users`, wrap((a, req) => H.users(a, req.query || {})));
    app.get(`${base}/dashboard`, wrap((a, req) => H.dashboard(a, req.query || {})));
    app.get(`${base}/activity`, wrap((a, req) => H.activity(a, req.query || {})));
  }
  app.get('/api/it/access', wrap((a, req) => H.access(a, req.query || {})));
  app.post('/api/it/team', wrap((a, req) => H.teamSave(a, req.body || {})));
  app.post('/api/it/team/:username/remove', wrap((a, req) => H.teamRemove(a, req.params.username)));
}

module.exports = { registerItHelpdeskRoutes };
