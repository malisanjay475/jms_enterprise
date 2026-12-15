'use strict';

/**
 * Visitor management: shared rules (schema, roles, statuses, codes).
 *
 * Visitors fill the form on their own phones over the internet (MAIN only), and the gate
 * screen, the Visitors page and the JMS Chat app normally talk to MAIN. Each factory LOCAL
 * keeps a copy by sync (services/sync.service.js), so the gate keeps working when the
 * internet is down: the guard opens the gate screen on the factory server, checks visitors
 * in and out and registers walk-ins there; staff on the factory network approve there.
 *   MAIN -> LOCAL only   vm_settings, vm_gates, vm_people, vm_approvers, vm_blocklist
 *                        (changed on MAIN only; a LOCAL refuses those writes)
 *   both ways            vm_visits (sync_id), vm_visit_events (sync_id, linked to the visit
 *                        by visit_sync_id), vm_visit_photos (visit_sync_id)
 *   not synced           vm_secret, vm_notify_done (notifications and timers run on MAIN)
 * A visit made on a LOCAL is numbered VIS-F<factory>-0001, on MAIN VIS-00001.
 *
 * Tables
 *   vm_settings      one row per factory: photo / ID required, may security approve,
 *                    minutes before a walk-in goes to the department approvers, gate rules.
 *   vm_gates         gates per factory; `code` is in the QR poster link (/visit.html?g=CODE).
 *   vm_people        bookers, security guards and visitor admins. factory_id NULL = every factory.
 *   vm_approvers     who approves visits for a department of a factory (main or backup).
 *   vm_visits        one row per visit, booked by staff or sent by a walk-in visitor.
 *   vm_visit_events  history of each visit (and what the notifier tells people about).
 *   vm_visit_photos  the visitor's photo, one row per visit (kept apart so status changes
 *                    do not send the photo again on every sync).
 *   vm_blocklist     mobile numbers the guard must be warned about.
 *   Physical passes  each factory has `pass_count` numbered visitor cards (default 20, 0 = off).
 *                    At check-in the guard gives one card per person; `vm_visits.pass_nos`
 *                    keeps the numbers ("3,7"). A card is in use while its visit is inside.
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
/** The factory this LOCAL server belongs to (null on MAIN or when not set). */
function localFactoryId() {
  const n = parseInt(process.env.LOCAL_FACTORY_ID, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}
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
      ALTER TABLE vm_settings ADD COLUMN IF NOT EXISTS print_badge BOOLEAN NOT NULL DEFAULT FALSE;
      -- numbered physical visitor passes handed out at check-in
      ALTER TABLE vm_settings ADD COLUMN IF NOT EXISTS pass_count INTEGER NOT NULL DEFAULT 20;
      ALTER TABLE vm_visits ADD COLUMN IF NOT EXISTS pass_nos TEXT NOT NULL DEFAULT '';
      -- factory LOCAL copy (sync)
      ALTER TABLE vm_settings ADD COLUMN IF NOT EXISTS local_url TEXT NOT NULL DEFAULT '';
      ALTER TABLE vm_blocklist ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
      ALTER TABLE vm_visits ADD COLUMN IF NOT EXISTS sync_id UUID DEFAULT gen_random_uuid();
      UPDATE vm_visits SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_vm_visits ON vm_visits (sync_id);
      ALTER TABLE vm_visit_events ADD COLUMN IF NOT EXISTS sync_id UUID DEFAULT gen_random_uuid();
      ALTER TABLE vm_visit_events ADD COLUMN IF NOT EXISTS visit_sync_id UUID;
      ALTER TABLE vm_visit_events ADD COLUMN IF NOT EXISTS factory_id INTEGER;
      ALTER TABLE vm_visit_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
      ALTER TABLE vm_visit_events ALTER COLUMN visit_id DROP NOT NULL;
      UPDATE vm_visit_events SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
      UPDATE vm_visit_events e SET visit_sync_id = v.sync_id, factory_id = v.factory_id
        FROM vm_visits v WHERE v.id = e.visit_id AND (e.visit_sync_id IS NULL OR e.factory_id IS NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_vm_visit_events ON vm_visit_events (sync_id);
      CREATE INDEX IF NOT EXISTS idx_vm_events_visit_sync ON vm_visit_events (visit_sync_id);
      -- an event points at its visit by visit_sync_id (the same on every server); visit_id is
      -- this server's own serial id, worked out here whenever a row is written
      CREATE OR REPLACE FUNCTION vm_event_link() RETURNS trigger AS $vm$
      BEGIN
        IF NEW.visit_sync_id IS NOT NULL THEN
          NEW.visit_id := (SELECT id FROM vm_visits WHERE sync_id = NEW.visit_sync_id);
        ELSIF NEW.visit_id IS NOT NULL THEN
          SELECT sync_id, factory_id INTO NEW.visit_sync_id, NEW.factory_id FROM vm_visits WHERE id = NEW.visit_id;
        END IF;
        IF NEW.factory_id IS NULL AND NEW.visit_id IS NOT NULL THEN
          NEW.factory_id := (SELECT factory_id FROM vm_visits WHERE id = NEW.visit_id);
        END IF;
        RETURN NEW;
      END $vm$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS trg_vm_event_link ON vm_visit_events;
      CREATE TRIGGER trg_vm_event_link BEFORE INSERT OR UPDATE OF visit_id, visit_sync_id ON vm_visit_events
        FOR EACH ROW EXECUTE FUNCTION vm_event_link();
      -- events that arrived by sync before their visit get linked when the visit arrives
      CREATE OR REPLACE FUNCTION vm_visit_relink_events() RETURNS trigger AS $vm$
      BEGIN
        UPDATE vm_visit_events SET visit_id = NEW.id
         WHERE visit_sync_id = NEW.sync_id AND visit_id IS DISTINCT FROM NEW.id;
        RETURN NULL;
      END $vm$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS trg_vm_visit_relink ON vm_visits;
      CREATE TRIGGER trg_vm_visit_relink AFTER INSERT ON vm_visits FOR EACH ROW EXECUTE FUNCTION vm_visit_relink_events();
      CREATE TABLE IF NOT EXISTS vm_visit_photos (
        id SERIAL PRIMARY KEY,
        visit_sync_id UUID NOT NULL,
        factory_id INTEGER,
        photo TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_visit_photos ON vm_visit_photos (visit_sync_id);
      -- photos used to live on the visit row: move them once
      INSERT INTO vm_visit_photos (visit_sync_id, factory_id, photo, updated_at)
        SELECT sync_id, factory_id, photo, updated_at FROM vm_visits WHERE photo IS NOT NULL
        ON CONFLICT (visit_sync_id) DO NOTHING;
      UPDATE vm_visits SET photo = NULL WHERE photo IS NOT NULL;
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
    print_badge: s ? !!s.print_badge : false,
    pass_count: s && s.pass_count != null ? Number(s.pass_count) : 20,
    local_url: s && s.local_url ? s.local_url : '',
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
  // All visitors + dashboard: JMS Super Admin / Admin, a CFO role, visitor admins, or the "All visitors (view only)" list
  const cfo = /(^|[^a-z])cfo([^a-z]|$)/.test(role);
  a.seesAll = (f) => jmsAdmin || cfo || has('admin', f) || has('viewer', f);
  a.anySeesAll = jmsAdmin || cfo || people.some((p) => p.kind === 'admin' || p.kind === 'viewer');
  a.allFactoriesView = jmsAdmin || cfo || people.some((p) => (p.kind === 'admin' || p.kind === 'viewer') && p.factory_id == null);
  a.isBooker = a.anyAdmin || a.isApprover || people.some((p) => p.kind === 'booker');
  a.canBookFor = (f) => a.isAdmin(f) || approverOf.some((r) => Number(r.factory_id) === Number(f)) || has('booker', f);
  return a;
}

const mine = (a, v) => lower(v.host_username) === lower(a.username) || lower(v.created_by) === lower(a.username);

function canSee(a, v) {
  return mine(a, v) || a.isSecurity(v.factory_id) || a.approves(v.factory_id, v.department) || (!!a.seesAll && a.seesAll(v.factory_id));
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
    // a note is needed when security approves for the host, and always for a mobile on the blocklist
    note_required: decide && (!!v.blocked || (!a.isAdmin(v.factory_id) && !a.approves(v.factory_id, v.department)
      && !(v.kind === 'walkin' && lower(v.host_username) === lower(a.username)))),
    cancel: ['booked', 'pending', 'approved'].includes(v.status) && (mine(a, v) || a.isAdmin(v.factory_id)),
    checkin: guard && v.status === 'approved' && day === today,
    checkout: guard && v.status === 'inside',
    share: v.kind === 'booked' && ['booked', 'approved'].includes(v.status) && day >= today && (mine(a, v) || a.isAdmin(v.factory_id) || guard)
  };
}

/** Pass numbers from "3, 7" / [3, 7] / "3 7": sorted, no repeats. Bad input gives null. */
function parsePasses(input) {
  const list = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[\s,;]+/);
  const out = [];
  for (const x of list) {
    if (x === '' || x == null) continue;
    const n = Number(x);
    if (!Number.isInteger(n) || n < 1 || n > 999) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out.sort((p, q) => p - q);
}

/**
 * Check the passes the guard gives at check-in. `inUse` = numbers held by visitors inside.
 * Returns an error text, or null when fine.
 */
function passProblem(passes, headcount, total, inUse = []) {
  if (!total) return null;
  if (!passes) return 'Pass numbers must be whole numbers';
  if (passes.length !== headcount) {
    return headcount === 1 ? 'Give 1 visitor pass' : `Give ${headcount} visitor passes, one for each person (${passes.length} picked)`;
  }
  const wrong = passes.filter((n) => n > total);
  if (wrong.length) return `This gate has passes 1 to ${total} only (not ${wrong.join(', ')})`;
  const busy = passes.filter((n) => inUse.includes(n));
  if (busy.length) return `Pass ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} with a visitor still inside`;
  return null;
}

/**
 * Next visit number. MAIN: VIS-00001. A factory LOCAL: VIS-F1-0001, so numbers made on
 * MAIN and on a factory server during an internet outage never clash after sync.
 */
async function nextVisitNo(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('vm_visit_no'))");
  const prefix = isLocal() ? `VIS-F${localFactoryId() || 0}-` : 'VIS-';
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(MAX(substr(visit_no, $2)::int), 0) AS n FROM vm_visits
      WHERE visit_no LIKE $1 AND substr(visit_no, $2) ~ '^[0-9]{1,9}$'`, [`${prefix}%`, prefix.length + 1]
  );
  return `${prefix}${String((r.n || 0) + 1).padStart(isLocal() ? 4 : 5, '0')}`;
}

/** "VIS-12", "vis 00012", "VIS-F2-0003" -> the stored visit number form, or ''. */
function visitNoFrom(text) {
  const m = String(text || '').trim().match(/^vis[-\s]?(?:f(\d+)[-\s]?)?(\d{1,9})$/i);
  if (!m) return '';
  return m[1] ? `VIS-F${Number(m[1])}-${m[2].padStart(4, '0')}` : `VIS-${m[2].padStart(5, '0')}`;
}

/** Save (or replace) the photo of a visit. */
async function savePhoto(db, visit, photo) {
  if (!photo) return;
  await db.query(
    `INSERT INTO vm_visit_photos (visit_sync_id, factory_id, photo) VALUES ($1, $2, $3)
     ON CONFLICT (visit_sync_id) DO UPDATE SET photo = EXCLUDED.photo, factory_id = EXCLUDED.factory_id, updated_at = NOW()`,
    [visit.sync_id, visit.factory_id, photo]
  );
}

/** The photo of a visit as a data URL, or null. */
async function photoOf(db, visit) {
  if (!visit || !visit.sync_id) return null;
  const { rows: [p] } = await db.query('SELECT photo FROM vm_visit_photos WHERE visit_sync_id = $1', [visit.sync_id]);
  return p ? p.photo : null;
}

/** Where a LOCAL syncs to (its MAIN server), from the sync settings; '' on MAIN. */
async function mainUrl(db) {
  if (!isLocal()) return '';
  let url = '';
  try {
    const { rows: [r] } = await db.query("SELECT value FROM server_config WHERE key = 'MAIN_SERVER_URL'");
    url = r && r.value ? String(r.value) : '';
  } catch (_) { /* no server_config */ }
  url = url || process.env.MAIN_SERVER_URL || '';
  return /^https?:\/\//i.test(url) ? url.replace(/\/+$/, '') : '';
}

/** Last successful sync times on a LOCAL (for the gate screen's banner). */
async function syncState(db) {
  if (!isLocal()) return null;
  try {
    const { rows } = await db.query("SELECT key, value FROM server_config WHERE key IN ('LAST_PUSH', 'LAST_PULL')");
    const m = {};
    rows.forEach((r) => { m[r.key] = r.value; });
    return { last_push: m.LAST_PUSH || null, last_pull: m.LAST_PULL || null };
  } catch (_) { return { last_push: null, last_pull: null }; }
}

/** The factory server address an admin typed: http(s)://host[:port], nothing else. */
function cleanLocalUrl(v) {
  let s = String(v || '').trim().slice(0, 200);
  while (s.endsWith('/')) s = s.slice(0, -1);
  if (!s) return '';
  if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(s)) return null;
  return s;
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

// ---------------- reports ----------------
const minutesBetween = (a, b) => (a && b ? (new Date(b).getTime() - new Date(a).getTime()) / 60000 : null);
const avg = (xs) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};
const istHHMM = (d) => new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(11, 16);
const istDay = (d) => new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 10);

/** Minutes a visitor stayed past their time (or past the day); null when not an overstay. */
function overstayMinutes(v, now = Date.now()) {
  if (!v.checkin_at) return null;
  const day = dayStr(v.visit_date);
  const out = v.checkout_at ? new Date(v.checkout_at).getTime() : now;
  const endText = TIME_RE.test(v.time_to || '') ? v.time_to : '23:59';
  const end = new Date(`${day}T${endText}:00+05:30`).getTime();
  const over = Math.round((out - end) / 60000);
  if (!TIME_RE.test(v.time_to || '') && v.checkout_at && istDay(v.checkout_at) === day) return null;
  return over > 0 ? over : null;
}

/**
 * Visitor report from vm_visits rows of one factory and period:
 * totals, per day, per department, per host, arrivals per hour, overstays, frequent companies.
 * "Wait" = minutes from a walk-in's form to the decision (booked visits are decided before the day).
 */
/**
 * Dashboard numbers (pure). rows: visits of the last ~13 months with visit_date, status,
 * kind, people_count, checkin_at, checkout_at. Visitors who came are counted by the day
 * they checked in (IST); visits by the day they were for.
 */
function buildStats(rows, today) {
  const t = String(today);
  const came = (v) => !!v.checkin_at;
  const inDay = (v) => (v.checkin_at ? istDay(v.checkin_at) : null);
  const people = (list) => list.reduce((s, v) => s + (Number(v.people_count) || 1), 0);
  const todays = rows.filter((v) => dayStr(v.visit_date) === t);
  const cameToday = rows.filter((v) => inDay(v) === t);
  const day = (d) => {
    const list = rows.filter((v) => dayStr(v.visit_date) === d);
    const c = rows.filter((v) => inDay(v) === d);
    return { day: d, visits: list.length, came: c.length, people: people(c) };
  };
  const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const days = [];
  for (let i = 29; i >= 0; i--) days.push(day(addDays(t, -i)));
  const months = [];
  const [y, m] = t.split('-').map(Number);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const key = d.toISOString().slice(0, 7);
    const list = rows.filter((v) => dayStr(v.visit_date).slice(0, 7) === key);
    const c = rows.filter((v) => came(v) && inDay(v).slice(0, 7) === key);
    months.push({ month: key, visits: list.length, came: c.length, people: people(c) });
  }
  const monthKey = t.slice(0, 7);
  const thisMonth = months[months.length - 1];
  return {
    today: {
      day: t,
      visits: todays.length,
      came: cameToday.length,
      people: people(cameToday),
      inside: rows.filter((v) => v.status === 'inside').length,
      waiting: rows.filter((v) => WAITING.includes(v.status) && dayStr(v.visit_date) >= t).length,
      expected: todays.filter((v) => v.status === 'approved' && !v.checkin_at).length,
      // everyone who went out today, also those who came in on an earlier day
      left: rows.filter((v) => v.checkout_at && istDay(v.checkout_at) === t).length,
      rejected: todays.filter((v) => v.status === 'rejected').length
    },
    month: { month: monthKey, visits: thisMonth.visits, came: thisMonth.came, people: thisMonth.people },
    days,
    months
  };
}

function buildReport(rows, now = Date.now()) {
  const came = (v) => !!v.checkin_at;
  const wait = (v) => (v.kind === 'walkin' && v.decided_at ? minutesBetween(v.created_at, v.decided_at) : null);
  const inside = (v) => (v.checkin_at && v.checkout_at ? minutesBetween(v.checkin_at, v.checkout_at) : null);
  const nums = (xs) => xs.filter((x) => x != null && x >= 0);
  const group = (keyOf) => {
    const m = new Map();
    rows.forEach((v) => { const k = keyOf(v); if (!m.has(k)) m.set(k, []); m.get(k).push(v); });
    return m;
  };
  const sum = (list) => ({
    visits: list.length,
    walkins: list.filter((v) => v.kind === 'walkin').length,
    booked: list.filter((v) => v.kind === 'booked').length,
    came: list.filter(came).length,
    people: list.filter(came).reduce((s, v) => s + (Number(v.people_count) || 1), 0),
    rejected: list.filter((v) => v.status === 'rejected').length,
    no_show: list.filter((v) => ['no_show', 'expired'].includes(v.status)).length,
    cancelled: list.filter((v) => v.status === 'cancelled').length,
    escalated: list.filter((v) => v.escalated_at).length,
    avg_wait_min: avg(nums(list.map(wait))),
    avg_inside_min: avg(nums(list.map(inside)))
  });
  const waits = nums(rows.map(wait));
  const overstays = rows
    .map((v) => ({ v, over: overstayMinutes(v, now) }))
    .filter((x) => x.over != null)
    .sort((a, b) => b.over - a.over)
    .map(({ v, over }) => ({
      visit_no: v.visit_no, visitor_name: v.visitor_name, company: v.company || '', department: v.department || '',
      host: v.host_name || v.host_username || '', visit_date: dayStr(v.visit_date), time_to: v.time_to || '',
      checkin_at: v.checkin_at, checkout_at: v.checkout_at, still_inside: !v.checkout_at, over_min: over
    }));
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, arrivals: 0 }));
  rows.filter(came).forEach((v) => { hours[Number(istHHMM(v.checkin_at).slice(0, 2))].arrivals++; });
  const companies = [...group((v) => (v.company || '').trim().toLowerCase()).entries()]
    .filter(([k]) => k)
    .map(([, list]) => ({ company: list[0].company.trim(), visits: list.length, came: list.filter(came).length }))
    .sort((a, b) => b.visits - a.visits).slice(0, 15);
  return {
    totals: { ...sum(rows), median_wait_min: median(waits), overstays: overstays.length,
      waited_over_15: waits.filter((w) => w > 15).length },
    by_day: [...group((v) => dayStr(v.visit_date)).entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, list]) => ({ day, ...sum(list) })),
    by_department: [...group((v) => v.department || '-').entries()]
      .map(([department, list]) => ({ department, ...sum(list) })).sort((a, b) => b.visits - a.visits),
    by_host: [...group((v) => lower(v.host_username || v.host_name || '-')).entries()]
      .map(([, list]) => ({ host: list[0].host_name || list[0].host_username || '-', username: list[0].host_username || '', ...sum(list) }))
      .sort((a, b) => b.visits - a.visits).slice(0, 25),
    by_hour: hours.filter((h) => h.arrivals),
    overstays,
    companies
  };
}

module.exports = {
  buildReport, buildStats, overstayMinutes, parsePasses, passProblem,
  STATUSES, STATUS_LABEL, WAITING, PURPOSES, ID_TYPES, MAX_PHOTO_CHARS, DEFAULT_RULES, DAY_RE, TIME_RE, TOKEN_RE,
  isLocal, localFactoryId, visitNoFrom, savePhoto, photoOf, mainUrl, syncState, cleanLocalUrl, clean, cleanText, lower, normalizeMobile, istToday, istNow, dayStr, overstay,
  newPassToken, tokenFromScan, getSecret, dailyCode, dailyCodeOk, hostKey, hostFromKey,
  ensureSchema, settingsOf, loadActor, makeActor, mine, canSee, canDecide, allowed,
  nextVisitNo, approversFor, adminsFor, departmentsOf, cleanPhoto
};
