'use strict';

/**
 * Visitor management: shared rules (schema, roles, statuses, codes).
 *
 * MAIN only. Visitors fill the form on their own phones over the internet, and the
 * gate screen, the Visitors page and the JMS Chat app all talk to MAIN. Nothing here
 * syncs to the factory LOCAL servers (a LOCAL copy for internet outages is phase 3).
 *
 * Tables
 *   vm_settings      one row per factory: photo / ID required, may security approve,
 *                    minutes before a walk-in goes to the department approvers, gate rules.
 *   vm_gates         gates per factory; `code` is in the QR poster link (/visit.html?g=CODE).
 *   vm_people        bookers, security guards and visitor admins. factory_id NULL = every factory.
 *   vm_approvers     who approves visits for a department of a factory (main or backup).
 *   vm_visits        one row per visit, booked by staff or sent by a walk-in visitor.
 *   vm_visit_events  history of each visit (and what the notifier tells people about).
 *   vm_blocklist     mobile numbers the guard must be warned about.
 *   vm_secret        one random secret: daily gate codes and the host codes in the public form.
 */

const crypto = require('crypto');

const STATUSES = ['booked', 'pending', 'approved', 'inside', 'left', 'rejected', 'cancelled', 'expired', 'no_show'];
const STATUS_LABEL = {
  booked: 'Booked - waiting approval', pending: 'Waiting approval', approved: 'Approved', inside: 'Inside',
  left: 'Left', rejected: 'Rejected', cancelled: 'Cancelled', expired: 'Expired', no_show: 'Did not come'
};
const WAITING = ['booked', 'pending'];
const PURPOSES = ['Meeting', 'Interview', 'Vendor / Supplier', 'Delivery / Pickup', 'Contractor / Maintenance', 'Audit / Inspection', 'Customer visit', 'Personal', 'Other'];
const ID_TYPES = ['Aadhaar', 'Driving Licence', 'PAN', 'Voter ID', 'Passport', 'Company ID', 'Other'];
const MAX_PHOTO_CHARS = 350000; // ~250 KB JPEG as a data URL; the pages shrink photos first
const DEFAULT_RULES = 'Wear the visitor pass at all times.\nSafety shoes / PPE where asked.\nNo photos or videos inside the plant.\nStay with your host.';

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const clean = (v, max = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (v, max = 2000) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const lower = (v) => String(v || '').trim().toLowerCase();

/** 10-digit Indian mobile number, or '' when it is not one. */
function normalizeMobile(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}

/** Today's date in India, 'YYYY-MM-DD'. */
function istToday(now = Date.now()) { return new Date(now + 330 * 60000).toISOString().slice(0, 10); }
/** Time now in India, 'HH:MM'. */
function istNow(now = Date.now()) { return new Date(now + 330 * 60000).toISOString().slice(11, 16); }
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const dayStr = (d) => (d instanceof Date ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : String(d || '').slice(0, 10));

/** A visitor still inside after the end of their time window. */
function overstay(v, now = Date.now()) {
  if (v.status !== 'inside') return false;
  const day = dayStr(v.visit_date);
  const today = istToday(now);
  if (day < today) return true;
  return day === today && TIME_RE.test(v.time_to || '') && istNow(now) > v.time_to;
}

const newPassToken = () => crypto.randomBytes(16).toString('hex');
const TOKEN_RE = /^[a-f0-9]{32}$/;

/** The pass token from whatever the guard scanned or typed (a pass link or the bare token). */
function tokenFromScan(text) {
  const s = String(text || '').trim();
  const m = s.match(/[?&]p=([a-f0-9]{32})\b/i);
  if (m) return m[1].toLowerCase();
  return TOKEN_RE.test(s.toLowerCase()) ? s.toLowerCase() : '';
}

// ---------------- secret-based codes ----------------
let secretCache = null;
async function getSecret(pool) {
  if (secretCache) return secretCache;
  await pool.query('INSERT INTO vm_secret (id, secret) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [crypto.randomBytes(32).toString('hex')]);
  const { rows: [r] } = await pool.query('SELECT secret FROM vm_secret WHERE id = 1');
  secretCache = r.secret;
  return secretCache;
}

/** Code shown in the gate screen's QR, changes every day: proves the visitor stood at the gate. */
function dailyCode(secret, gateCode, day = istToday()) {
  return crypto.createHmac('sha256', secret).update(`gate|${lower(gateCode)}|${day}`).digest('hex').slice(0, 10);
}
function dailyCodeOk(secret, gateCode, code, now = Date.now()) {
  const c = String(code || '').toLowerCase();
  if (!/^[a-f0-9]{10}$/.test(c)) return false;
  // yesterday's code still counts for the first minutes after midnight
  return c === dailyCode(secret, gateCode, istToday(now)) || c === dailyCode(secret, gateCode, istToday(now - 15 * 60000));
}

/** The person-to-meet choice in the public form: the username, encrypted (never shown to the visitor). */
function hostKey(secret, username) {
  const key = crypto.createHash('sha256').update(`host|${secret}`).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(username), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
function hostFromKey(secret, k) {
  try {
    const buf = Buffer.from(String(k || ''), 'base64url');
    if (buf.length < 29 || buf.length > 200) return null;
    const key = crypto.createHash('sha256').update(`host|${secret}`).digest();
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch (_) { return null; }
}

// ---------------- schema ----------------
let schemaReady = null;
function ensureSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      SELECT pg_advisory_xact_lock(hashtext('visitor_mgmt_schema'));
      CREATE TABLE IF NOT EXISTS vm_secret (id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vm_settings (
        factory_id INTEGER PRIMARY KEY,
        photo_required BOOLEAN NOT NULL DEFAULT TRUE,
        id_required BOOLEAN NOT NULL DEFAULT FALSE,
        security_can_approve BOOLEAN NOT NULL DEFAULT FALSE,
        escalate_min INTEGER NOT NULL DEFAULT 10,
        rules TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS vm_gates (
        id SERIAL PRIMARY KEY,
        factory_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        code TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_gates_code ON vm_gates (LOWER(code));
      CREATE TABLE IF NOT EXISTS vm_people (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        kind TEXT NOT NULL,
        factory_id INTEGER,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        added_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_people ON vm_people (LOWER(username), kind, COALESCE(factory_id, 0));
      CREATE TABLE IF NOT EXISTS vm_approvers (
        id SERIAL PRIMARY KEY,
        factory_id INTEGER NOT NULL,
        department TEXT NOT NULL,
        username TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'main',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        added_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_approvers ON vm_approvers (factory_id, LOWER(department), LOWER(username));
      CREATE TABLE IF NOT EXISTS vm_visits (
        id SERIAL PRIMARY KEY,
        visit_no TEXT NOT NULL,
        factory_id INTEGER NOT NULL,
        gate_id INTEGER,
        kind TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'web',
        status TEXT NOT NULL,
        visitor_name TEXT NOT NULL,
        mobile TEXT NOT NULL,
        company TEXT NOT NULL DEFAULT '',
        coming_from TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'Meeting',
        host_username TEXT,
        host_name TEXT NOT NULL DEFAULT '',
        department TEXT NOT NULL DEFAULT '',
        people_count INTEGER NOT NULL DEFAULT 1,
        vehicle_no TEXT NOT NULL DEFAULT '',
        items TEXT NOT NULL DEFAULT '',
        id_type TEXT NOT NULL DEFAULT '',
        id_last4 TEXT NOT NULL DEFAULT '',
        photo TEXT,
        has_photo BOOLEAN NOT NULL DEFAULT FALSE,
        details_done BOOLEAN NOT NULL DEFAULT FALSE,
        at_gate BOOLEAN NOT NULL DEFAULT FALSE,
        visit_date DATE NOT NULL,
        time_from TEXT NOT NULL DEFAULT '',
        time_to TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        pass_token TEXT NOT NULL,
        created_by TEXT NOT NULL,
        decided_by TEXT,
        decided_at TIMESTAMPTZ,
        decided_note TEXT,
        checkin_at TIMESTAMPTZ,
        checkin_by TEXT,
        checkout_at TIMESTAMPTZ,
        checkout_by TEXT,
        escalated_at TIMESTAMPTZ,
        blocked BOOLEAN NOT NULL DEFAULT FALSE,
        ip TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_visits_no ON vm_visits (visit_no);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_visits_token ON vm_visits (pass_token);
      CREATE INDEX IF NOT EXISTS idx_vm_visits_day ON vm_visits (factory_id, visit_date, status);
      CREATE INDEX IF NOT EXISTS idx_vm_visits_mobile ON vm_visits (mobile, visit_date);
      CREATE INDEX IF NOT EXISTS idx_vm_visits_host ON vm_visits (LOWER(host_username), visit_date DESC);
      CREATE INDEX IF NOT EXISTS idx_vm_visits_by ON vm_visits (LOWER(created_by), visit_date DESC);
      CREATE INDEX IF NOT EXISTS idx_vm_visits_status ON vm_visits (status) WHERE status IN ('booked', 'pending', 'approved', 'inside');
      CREATE TABLE IF NOT EXISTS vm_visit_events (
        id SERIAL PRIMARY KEY,
        visit_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        note TEXT,
        by_user TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_vm_events_visit ON vm_visit_events (visit_id, created_at);
      CREATE TABLE IF NOT EXISTS vm_notify_done (event_id INTEGER PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      CREATE TABLE IF NOT EXISTS vm_blocklist (
        id SERIAL PRIMARY KEY,
        mobile TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        added_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_blocklist ON vm_blocklist (mobile);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** Settings of a factory (defaults when none were saved). */
async function settingsOf(db, factoryId) {
  const { rows: [s] } = await db.query('SELECT * FROM vm_settings WHERE factory_id = $1', [factoryId]);
  return {
    factory_id: factoryId,
    photo_required: s ? s.photo_required : true,
    id_required: s ? s.id_required : false,
    security_can_approve: s ? s.security_can_approve : false,
    escalate_min: s ? s.escalate_min : 10,
    rules: s && s.rules ? s.rules : DEFAULT_RULES
  };
}

// ---------------- who may do what ----------------
/** The signed-in user with every visitor role they hold. */
async function loadActor(pool, username) {
  if (!username) return null;
  const { rows: [u] } = await pool.query(
    `SELECT username, role_code, factory_id, COALESCE(is_active, TRUE) AS active FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`,
    [username]
  ).catch(() => ({ rows: [] }));
  if (!u || !u.active) return null;
  const [{ rows: people }, { rows: approverOf }] = await Promise.all([
    pool.query('SELECT kind, factory_id FROM vm_people WHERE LOWER(username) = LOWER($1) AND active', [u.username]),
    pool.query('SELECT factory_id, department, level FROM vm_approvers WHERE LOWER(username) = LOWER($1) AND active', [u.username])
  ]);
  const role = lower(u.role_code);
  return makeActor({ username: u.username, role, factory_id: u.factory_id || null, people, approverOf });
}

/** Pure: role checks from the rows loadActor read (also used by the tests). */
function makeActor({ username, role, factory_id = null, people = [], approverOf = [] }) {
  const superadmin = role === 'superadmin';
  const jmsAdmin = superadmin || role === 'admin';
  const has = (kind, f) => people.some((p) => p.kind === kind && (p.factory_id == null || f == null || Number(p.factory_id) === Number(f)));
  const a = {
    username, role, factory_id, superadmin, people, approverOf,
    isAdmin: (f) => jmsAdmin || has('admin', f),
    isSecurity: (f) => jmsAdmin || has('admin', f) || has('security', f),
    approves: (f, dept) => approverOf.some((r) => Number(r.factory_id) === Number(f) && lower(r.department) === lower(dept))
  };
  a.anyAdmin = jmsAdmin || people.some((p) => p.kind === 'admin');
  a.anySecurity = a.anyAdmin || people.some((p) => p.kind === 'security');
  a.isApprover = approverOf.length > 0;
  a.isBooker = a.anyAdmin || a.isApprover || people.some((p) => p.kind === 'booker');
  a.canBookFor = (f) => a.isAdmin(f) || approverOf.some((r) => Number(r.factory_id) === Number(f)) || has('booker', f);
  return a;
}

const mine = (a, v) => lower(v.host_username) === lower(a.username) || lower(v.created_by) === lower(a.username);

function canSee(a, v) {
  return mine(a, v) || a.isSecurity(v.factory_id) || a.approves(v.factory_id, v.department);
}

/**
 * Who may approve or reject a waiting visit:
 *  * a walk-in: the person they came to meet, the department's approvers, visitor admins;
 *  * a booking: the department's approvers and visitor admins (the booker cannot approve
 *    their own booking unless they are one of those);
 *  * security too, when the factory's setting allows it (a note is then required).
 */
function canDecide(a, v, settings = {}) {
  if (!WAITING.includes(v.status)) return false;
  if (a.isAdmin(v.factory_id) || a.approves(v.factory_id, v.department)) return true;
  if (v.kind === 'walkin' && lower(v.host_username) === lower(a.username)) return true;
  return !!settings.security_can_approve && a.isSecurity(v.factory_id);
}

/** Everything the signed-in user may do with this visit now. */
function allowed(a, v, settings = {}, now = Date.now()) {
  const today = istToday(now);
  const day = dayStr(v.visit_date);
  const decide = canDecide(a, v, settings);
  const guard = a.isSecurity(v.factory_id);
  return {
    approve: decide,
    reject: decide,
    note_required: decide && !a.isAdmin(v.factory_id) && !a.approves(v.factory_id, v.department)
      && !(v.kind === 'walkin' && lower(v.host_username) === lower(a.username)),
    cancel: ['booked', 'pending', 'approved'].includes(v.status) && (mine(a, v) || a.isAdmin(v.factory_id)),
    checkin: guard && v.status === 'approved' && day === today,
    checkout: guard && v.status === 'inside',
    share: v.kind === 'booked' && ['booked', 'approved'].includes(v.status) && day >= today && (mine(a, v) || a.isAdmin(v.factory_id) || guard)
  };
}

/** Next visit number: VIS-00001. */
async function nextVisitNo(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('vm_visit_no'))");
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(MAX(NULLIF(regexp_replace(visit_no, '[^0-9]', '', 'g'), '')::int), 0) AS n FROM vm_visits`
  );
  return `VIS-${String((r.n || 0) + 1).padStart(5, '0')}`;
}

/** Approvers of a department, main ones first; visitor admins of the factory, then superadmins when none. */
async function approversFor(db, factoryId, department, { mainOnly = false } = {}) {
  const { rows } = await db.query(
    `SELECT username FROM vm_approvers WHERE factory_id = $1 AND LOWER(department) = LOWER($2) AND active
        ${mainOnly ? "AND level = 'main'" : ''} ORDER BY (level = 'main') DESC, LOWER(username)`, [factoryId, department || '']
  );
  if (rows.length) return rows.map((r) => r.username);
  if (mainOnly) return approversFor(db, factoryId, department);
  return adminsFor(db, factoryId);
}

async function adminsFor(db, factoryId) {
  const { rows } = await db.query(
    `SELECT username FROM vm_people WHERE kind = 'admin' AND active AND (factory_id IS NULL OR factory_id = $1)`, [factoryId]
  );
  if (rows.length) return rows.map((r) => r.username);
  const { rows: s } = await db.query(
    `SELECT username FROM users WHERE LOWER(COALESCE(role_code, '')) = 'superadmin' AND COALESCE(is_active, TRUE)`
  ).catch(() => ({ rows: [] }));
  return s.map((r) => r.username);
}

async function departmentsOf(db, factoryId) {
  const { rows } = await db.query(
    `SELECT MIN(department) AS department FROM vm_approvers WHERE factory_id = $1 AND active GROUP BY LOWER(department) ORDER BY 1`, [factoryId]
  );
  return rows.map((r) => r.department);
}

function cleanPhoto(v) {
  if (!v) return null;
  const s = String(v);
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) return { error: 'Photo must be a JPEG, PNG or WebP image' };
  if (s.length > MAX_PHOTO_CHARS) return { error: 'Photo is too large (keep it under 250 KB)' };
  return s;
}

module.exports = {
  STATUSES, STATUS_LABEL, WAITING, PURPOSES, ID_TYPES, MAX_PHOTO_CHARS, DEFAULT_RULES, DAY_RE, TIME_RE, TOKEN_RE,
  isLocal, clean, cleanText, lower, normalizeMobile, istToday, istNow, dayStr, overstay,
  newPassToken, tokenFromScan, getSecret, dailyCode, dailyCodeOk, hostKey, hostFromKey,
  ensureSchema, settingsOf, loadActor, makeActor, mine, canSee, canDecide, allowed,
  nextVisitNo, approversFor, adminsFor, departmentsOf, cleanPhoto
};
