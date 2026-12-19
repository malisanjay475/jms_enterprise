'use strict';

/**
 * IT Helpdesk: shared rules (schema, who may do what, statuses, SLA, numbering).
 *
 * Tables (sync MAIN <-> every LOCAL, see services/sync.service.js):
 *   it_team           IT people. Edited on MAIN only (LOCAL never pushes it), no factory_id,
 *                     so every server has the full list. role 'head' or 'member'. Removing
 *                     someone sets active = FALSE (rows are never deleted).
 *   it_tickets        tickets raised by users and tasks given by the IT Head (kind).
 *                     Raised on MAIN or on a factory LOCAL, key sync_id, carries factory_id.
 *                     Changes travel both ways by updated_at (newest wins).
 *   it_ticket_events  append-only history: created, assigned, status changes, comments,
 *                     photos, priority changes, ratings. Key sync_id, linked by ticket_sync_id.
 *                     A photo is a small JPEG data URL in `attachment`, so it travels with
 *                     the row (files on disk would stay on the server they were saved on).
 *
 * Superadmins always count as IT Head. While no head is listed, superadmins run the team.
 *
 * Desks (18-Dec-2026): every ticket belongs to a desk.
 *   it        IT-#### hardware, network, printers ... (the original helpdesk)
 *   software  SQ-#### Software Queries: JMS, ERP, reports ... with its own SLA (P1 4h, P2 24h, P3 72h);
 *             'waiting on user' stops its clock (due_at moves on by the paused time).
 * An it_team member works on desk 'it', 'software' or 'both'; heads see both desks.
 */

const STATUSES = ['open', 'assigned', 'in_progress', 'waiting_user', 'resolved', 'closed', 'cancelled'];
const OPEN_STATUSES = ['open', 'assigned', 'in_progress', 'waiting_user'];
const FINAL_STATUSES = ['resolved', 'closed', 'cancelled'];
const STATUS_LABEL = {
  open: 'Open', assigned: 'Assigned', in_progress: 'In Progress', waiting_user: 'Waiting on User',
  resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled'
};
const PRIORITIES = ['critical', 'high', 'medium', 'low'];
const PRIORITY_LABEL = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
/* Hours to fix (resolution target) per priority. */
const SLA_HOURS = { critical: 2, high: 4, medium: 24, low: 72 };
const CATEGORIES = ['Hardware', 'Software', 'Network / Internet', 'Printer', 'Email', 'JMS / ERP Access', 'CCTV', 'Phone / Mobile', 'Other'];
const DESKS = ['it', 'software'];
const DESK_LABEL = { it: 'IT desk', software: 'Software desk' };
const TEAM_DESKS = ['it', 'software', 'both'];
/* Software desk: three levels. 'critical' is not used there (treated as P1). */
const SW_PRIORITIES = ['high', 'medium', 'low'];
const SW_PRIORITY_LABEL = { critical: 'P1 · Work stopped', high: 'P1 · Work stopped', medium: 'P2 · Blocked', low: 'P3 · How-to / change' };
const SW_SLA_HOURS = { critical: 4, high: 4, medium: 24, low: 72 };
/* What the software query is about (kept in `category` for software tickets). */
const SW_CATEGORIES = ['JMS', 'ERP', 'JMS Chat app', 'Reports / Excel', 'Tally', 'Email / Office', 'Other software'];
const QUERY_TYPES = ['error', 'how_to', 'access', 'change_request'];
const QUERY_TYPE_LABEL = { error: 'Error / not working', how_to: 'How to do', access: 'Access / rights', change_request: 'Change / new need' };
const ROOT_CAUSES = ['bug', 'training', 'wrong_data', 'access', 'change', 'hardware', 'other'];
const ROOT_CAUSE_LABEL = { bug: 'Bug in software', training: 'User did not know (training)', wrong_data: 'Wrong data entered', access: 'Access / rights', change: 'Change done', hardware: 'Hardware / network', other: 'Other' };
const AUTO_CLOSE_DAYS = 3;
const REOPEN_DAYS = 7;
const MAX_PHOTO_CHARS = 350000; // ~250 KB JPEG as a data URL (pages resize photos first); keeps sync batches small

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const localFactoryId = () => {
  const n = parseInt(process.env.LOCAL_FACTORY_ID, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const clean = (v, max = 500) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (v, max = 4000) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const lower = (v) => String(v || '').trim().toLowerCase();

let schemaReady = null;
function ensureSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      SELECT pg_advisory_xact_lock(hashtext('it_helpdesk_schema'));
      CREATE TABLE IF NOT EXISTS it_team (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        skills TEXT NOT NULL DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        added_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_it_team_username ON it_team (LOWER(username));
      CREATE TABLE IF NOT EXISTS it_tickets (
        id SERIAL PRIMARY KEY,
        sync_id UUID DEFAULT gen_random_uuid(),
        ticket_no TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'ticket',
        factory_id INTEGER,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Other',
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'open',
        raised_by TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        contact TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'web',
        assigned_to TEXT,
        assigned_by TEXT,
        assigned_at TIMESTAMPTZ,
        due_at TIMESTAMPTZ,
        first_response_at TIMESTAMPTZ,
        started_at TIMESTAMPTZ,
        resolved_at TIMESTAMPTZ,
        resolved_by TEXT,
        resolution TEXT,
        closed_at TIMESTAMPTZ,
        reopen_count INTEGER NOT NULL DEFAULT 0,
        rating SMALLINT,
        feedback TEXT,
        has_photo BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      UPDATE it_tickets SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_it_tickets ON it_tickets (sync_id);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_no ON it_tickets (ticket_no);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_raised ON it_tickets (LOWER(raised_by), created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_assignee ON it_tickets (LOWER(assigned_to), status);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_status ON it_tickets (status, created_at DESC);
      CREATE TABLE IF NOT EXISTS it_ticket_events (
        id SERIAL PRIMARY KEY,
        sync_id UUID DEFAULT gen_random_uuid(),
        ticket_sync_id UUID NOT NULL,
        factory_id INTEGER,
        kind TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        note TEXT,
        attachment TEXT,
        internal BOOLEAN NOT NULL DEFAULT FALSE,
        by_user TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      UPDATE it_ticket_events SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_it_ticket_events ON it_ticket_events (sync_id);
      CREATE INDEX IF NOT EXISTS idx_it_ticket_events_ticket ON it_ticket_events (ticket_sync_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_it_ticket_events_by ON it_ticket_events (LOWER(by_user), created_at DESC);
      ALTER TABLE it_team ADD COLUMN IF NOT EXISTS desk TEXT NOT NULL DEFAULT 'it';
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS desk TEXT NOT NULL DEFAULT 'it';
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS module TEXT;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS page_url TEXT;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS app_version TEXT;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS query_type TEXT;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS root_cause TEXT;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS waiting_since TIMESTAMPTZ;
      ALTER TABLE it_tickets ADD COLUMN IF NOT EXISTS sla_paused_minutes INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_it_tickets_desk ON it_tickets (desk, status, created_at DESC);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** The signed-in user (verified session only) with role and IT membership. */
// Match JMS factory access: explicit assignments limit remote-login accounts too.
// A LOCAL node can only serve its configured factory.
function factoryScopeSql({ joiningIT = false } = {}) {
  const local = Number(localFactoryId());
  const localClause = isLocal() ? (Number.isSafeInteger(local) && local > 0 ? `AND f.id = ${local}` : 'AND FALSE') : '';
  return `ARRAY(SELECT f.id::int FROM factories f WHERE f.is_active ${localClause}
    AND (LOWER(u.role_code) = 'superadmin' OR u.username = 'superadmin'
      OR EXISTS (SELECT 1 FROM user_factories uf WHERE uf.user_id = u.id AND uf.factory_id = f.id)
      OR (${joiningIT ? 'FALSE' : 'TRUE'} AND u.role_code = 'chat_user' AND u.factory_id = f.id AND NOT EXISTS (
        SELECT 1 FROM user_factories uf WHERE uf.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM it_team staff WHERE LOWER(staff.username) = LOWER(u.username) AND staff.active))
      OR (u.global_access IS TRUE AND NOT EXISTS (
        SELECT 1 FROM user_factories uf JOIN factories af ON af.id = uf.factory_id
        WHERE uf.user_id = u.id AND af.is_active)))
    ORDER BY f.id)`;
}

function mayRead(a, t, internal = false) {
  if (!a || (internal && !a.is_it)) return false;
  // Historical app tickets without a factory remain visible to MAIN superadmins only.
  if (t.factory_id == null) return !!a.superadmin && !isLocal();
  if (!a.factory_ids.includes(Number(t.factory_id))) return false;
  if (t.kind === 'task') return a.is_head || (a.is_it && lower(t.assigned_to) === lower(a.username));
  // Desk: IT people see their own desk (IT or Software); heads see both.
  const onDesk = a.is_it && (a.is_head || (a.desks || []).includes(deskOf(t.desk)));
  return onDesk || lower(t.raised_by) === lower(a.username);
}

async function loadActor(pool, username) {
  if (!username) return null;
  const { rows: [u] } = await pool.query(
    `SELECT u.username, u.role_code, u.factory_id, ${factoryScopeSql()} AS factory_ids, COALESCE(u.is_active, TRUE) AS active
       FROM users u WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]
  ).catch(() => ({ rows: [] }));
  if (!u || !u.active) return null;
  const { rows: [t] } = await pool.query(
    'SELECT role, desk FROM it_team WHERE LOWER(username) = LOWER($1) AND active', [u.username]
  );
  const superadmin = lower(u.role_code) === 'superadmin';
  const head = superadmin || (t && t.role === 'head');
  const desks = head ? [...DESKS] : !t ? [] : t.desk === 'both' ? [...DESKS] : [DESKS.includes(t.desk) ? t.desk : 'it'];
  return {
    username: u.username,
    role_code: u.role_code,
    factory_id: u.factory_id || null,
    factory_ids: u.factory_ids,
    superadmin,
    is_head: !!head,
    is_it: !!(head || t),
    desks
  };
}

/** Active IT people, heads first. */
async function teamList(pool) {
  const { rows } = await pool.query(
    `SELECT it.username, it.role, it.skills, it.desk, ${factoryScopeSql()} AS factory_ids FROM it_team it JOIN users u ON LOWER(u.username) = LOWER(it.username) WHERE it.active AND COALESCE(u.is_active, TRUE) ORDER BY (it.role = 'head') DESC, LOWER(it.username)`
  );
  return rows;
}

/** Heads to tell about overdue / reopened work: listed heads, else superadmins. */
async function headUsernames(pool) {
  const { rows } = await pool.query(`SELECT username FROM it_team WHERE active AND role = 'head'`);
  if (rows.length) return rows.map((r) => r.username);
  const { rows: s } = await pool.query(
    `SELECT username FROM users WHERE LOWER(COALESCE(role_code, '')) = 'superadmin' AND COALESCE(is_active, TRUE)`
  ).catch(() => ({ rows: [] }));
  return s.map((r) => r.username);
}

const deskOf = (v) => (DESKS.includes(v) ? v : 'it');
const slaHours = (desk) => (deskOf(desk) === 'software' ? SW_SLA_HOURS : SLA_HOURS);
const priorityLabel = (desk, p) => (deskOf(desk) === 'software' ? SW_PRIORITY_LABEL : PRIORITY_LABEL)[p] || p;
/* A priority that is valid on the desk ('critical' becomes P1 on the software desk). */
function priorityFor(desk, p) {
  if (deskOf(desk) === 'software') return p === 'critical' ? 'high' : (SW_PRIORITIES.includes(p) ? p : 'medium');
  return PRIORITIES.includes(p) ? p : 'medium';
}
/** Does this team member (it_team.desk) work on that desk? Heads work on both. */
const worksOn = (member, desk) => !!member && (member.role === 'head' || member.desk === 'both' || deskOf(member.desk) === deskOf(desk));

function slaDue(priority, from = new Date(), desk = 'it') {
  const hours = slaHours(desk);
  const h = hours[priority] || hours.medium;
  return new Date(from.getTime() + h * 3600 * 1000);
}

/**
 * Next ticket number. MAIN: IT-00001. A factory LOCAL: IT-F2-0001, so numbers made
 * while offline never clash with MAIN's or another factory's.
 */
async function nextTicketNo(client, desk = 'it') {
  const f = isLocal() ? (localFactoryId() || 0) : null;
  const base = deskOf(desk) === 'software' ? 'SQ' : 'IT';
  const prefix = f == null ? `${base}-` : `${base}-F${f}-`;
  const width = f == null ? 5 : 4;
  await client.query("SELECT pg_advisory_xact_lock(hashtext('it_ticket_no'))");
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(MAX(NULLIF(regexp_replace(substr(ticket_no, $2), '[^0-9]', '', 'g'), '')::int), 0) AS n
       FROM it_tickets WHERE ticket_no LIKE $1`, [`${prefix}%`, prefix.length + 1]
  );
  return prefix + String((r.n || 0) + 1).padStart(width, '0');
}

module.exports = {
  STATUSES, OPEN_STATUSES, FINAL_STATUSES, STATUS_LABEL, PRIORITIES, PRIORITY_LABEL, SLA_HOURS, CATEGORIES,
  AUTO_CLOSE_DAYS, REOPEN_DAYS, MAX_PHOTO_CHARS,
  DESKS, DESK_LABEL, TEAM_DESKS, SW_PRIORITIES, SW_PRIORITY_LABEL, SW_SLA_HOURS, SW_CATEGORIES,
  QUERY_TYPES, QUERY_TYPE_LABEL, ROOT_CAUSES, ROOT_CAUSE_LABEL,
  isLocal, localFactoryId, clean, cleanText, lower,
  deskOf, slaHours, priorityLabel, priorityFor, worksOn,
  factoryScopeSql, mayRead, ensureSchema, loadActor, teamList, headUsernames, slaDue, nextTicketNo
};
