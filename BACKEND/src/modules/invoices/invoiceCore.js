'use strict';

/**
 * Invoice Monitoring: tables and rules (no HTTP here, so the tests can use it directly).
 *
 * Every inward vendor invoice has ONE record (INW-<factory>-00001) with one status and one
 * holder, from the gate until H.O. accepts it:
 *
 *   new > at_dock > unloaded > store > purchase > commercial > ho > completed   (or cancelled)
 *
 * `received` tells whether the department of the status has the paper in hand. Until it taps
 * Received, the paper still counts against the department that sent it (`holder`).
 *
 * MAIN only: H.O. and every factory need the same live record, so nothing here is synced.
 */

const DEPTS = {
  gate: { label: 'Security', right: 'invoice.gate' },
  dock: { label: 'Dock', right: 'invoice.dock' },
  store: { label: 'Store', right: 'invoice.store' },
  purchase: { label: 'Purchase', right: 'invoice.purchase' },
  commercial: { label: 'Commercial', right: 'invoice.commercial' },
  ho: { label: 'H.O.', right: 'invoice.ho' }
};
const DEPT_KEYS = Object.keys(DEPTS);

// dept = who must act in this status. limit: minutes, clock (all hours) or work (working hours).
const STATUSES = {
  new: { label: 'New', dept: 'gate', limit: { n: 15, unit: 'min' } },
  at_dock: { label: 'At dock', dept: 'dock', limit: { n: 120, unit: 'min' } },
  unloaded: { label: 'Unloaded', dept: 'gate', limit: { n: 30, unit: 'min' } },
  store: { label: 'With Store', dept: 'store', limit: { n: 4, unit: 'whour' } },
  purchase: { label: 'With Purchase', dept: 'purchase', limit: { n: 1, unit: 'wday' } },
  commercial: { label: 'With Commercial', dept: 'commercial', limit: { n: 1, unit: 'wday' } },
  ho: { label: 'Sent to H.O.', dept: 'ho', limit: { n: 2, unit: 'wday' } },
  completed: { label: 'Completed', dept: null, limit: null },
  cancelled: { label: 'Cancelled', dept: null, limit: null }
};
const OPEN = ['new', 'at_dock', 'unloaded', 'store', 'purchase', 'commercial', 'ho'];
const UNITS = ['min', 'whour', 'wday'];
const RETURN_TO = { purchase: 'store', commercial: 'purchase', ho: 'commercial' };
const COUNT_RESULTS = { ok: 'Count is correct', short: 'Short', excess: 'Excess', damaged: 'Damaged' };
const FILE_KINDS = { invoice: 'Invoice', signed: 'Signed invoice', damage: 'Shortage / damage', grn: 'GRN copy', other: 'Other' };

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const clean = (v, max = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const alnum = (v) => String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '');

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (m, extra) => new HttpError(400, m, extra);
const forbidden = (m) => new HttpError(403, m);

/** '1,23,456.50' -> 123456.5 ; blank -> null ; anything else -> error */
function num(v, label = 'Number') {
  if (v == null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[,\s₹]/g, ''));
  if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw bad(`${label} is not a valid number.`);
  return n;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDay(v) {
  if (!DAY_RE.test(String(v || ''))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
const istToday = (now = Date.now()) => new Date(now + 330 * 60000).toISOString().slice(0, 10);

/** Days and column width of a dashboard chart, and the same number of days just before, to compare with. */
function chartPeriod(from, to, today = istToday()) {
  const at = (d) => Date.parse(`${d}T00:00:00Z`);
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  from = String(from || ''); to = String(to || ''); // a repeated ?from= arrives as an array
  if (!isDay(to)) to = today;
  if (!isDay(from) || from > to) from = `${to.slice(0, 7)}-01`;
  const oldest = iso(at(to) - 1095 * 86400000);
  if (from < oldest) from = oldest;
  const days = Math.round((at(to) - at(from)) / 86400000) + 1;
  return { from, to, days, step: days <= 31 ? 'day' : days <= 184 ? 'week' : 'month', prev_from: iso(at(from) - days * 86400000), prev_to: iso(at(from) - 86400000) };
}

/** Indian financial year of a day: 2026-12-23 -> '2026-27' */
function finYear(day) {
  const y = Number(day.slice(0, 4));
  const start = Number(day.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** GSTIN with a correct check digit. */
function gstinOk(v) {
  const s = alnum(v);
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(s)) return false;
  const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = C.indexOf(s[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return C[(36 - (sum % 36)) % 36] === s[14];
}

/** 'M/s. ABC Polymers Pvt. Ltd.' and 'ABC POLYMERS PRIVATE LIMITED' are the same vendor. */
const nameKey = (v) => alnum(String(v || '').toUpperCase()
  .replace(/^\s*M\/S\.?\s*/, '').replace(/\bPRIVATE\b/g, 'PVT').replace(/\bLIMITED\b/g, 'LTD'));
/** 'INV/2026-27/0012' typed with other separators is still the same number. */
const invoiceKey = (v) => alnum(v);

// ---------------- time limits ----------------
const IST = 330 * 60000;
const DAY_MS = 86400000;
const hm = (v, d) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : d;
};
/** Add working minutes. cal = { work_start, work_end, weekly_off (0 = Sunday, -1 none) } */
function addWorking(from, minutes, cal) {
  const start = hm(cal.work_start, 540);
  let end = hm(cal.work_end, 1080);
  if (end <= start) end = start + 540;
  const off = Number(cal.weekly_off);
  let t = from.getTime() + IST; // IST wall clock, read with UTC maths
  let left = minutes * 60000;
  for (let guard = 0; guard < 400; guard++) {
    const day = Math.floor(t / DAY_MS) * DAY_MS;
    const open = day + start * 60000;
    const close = day + end * 60000;
    if (new Date(day).getUTCDay() === off || t >= close) { t = day + DAY_MS; continue; }
    if (t < open) t = open;
    if (t + left <= close) return new Date(t + left - IST);
    left -= close - t;
    t = day + DAY_MS;
  }
  return new Date(t - IST);
}
/** When the limit of `status`, started at `from`, runs out. times = 2 gives twice the limit. */
function dueAt(status, from, settings, times = 1) {
  const lim = limitOf(status, settings);
  if (!lim || !lim.n) return null;
  const n = lim.n * times;
  if (lim.unit === 'min') return new Date(from.getTime() + n * 60000);
  const perDay = Math.max(60, hm(settings.work_end, 1080) - hm(settings.work_start, 540));
  return addWorking(from, lim.unit === 'whour' ? n * 60 : n * perDay, settings);
}
function limitOf(status, settings) {
  const own = settings && settings.limits && settings.limits[status];
  if (own && UNITS.includes(own.unit) && Number(own.n) >= 0) return { n: Number(own.n), unit: own.unit };
  return STATUSES[status] ? STATUSES[status].limit : null;
}

const DEFAULT_SETTINGS = { limits: {}, work_start: '09:00', work_end: '18:00', weekly_off: 0, own_gstins: [] };

// ---------------- who may do what ----------------
/** actor = { username, factory_ids: [], rights: { gate, dock, store, purchase, commercial, ho, view_all, admin } } */
function mayOpen(a) { return !!a && Object.values(a.rights).some(Boolean); }
function maySee(a, inv) {
  if (!a || !a.factory_ids.includes(Number(inv.factory_id))) return false;
  const r = a.rights;
  if (r.admin || r.view_all || r.gate || r.dock || r.store || r.purchase || r.commercial) return true;
  return !!r.ho && ['ho', 'completed'].includes(inv.status); // H.O. alone: only what was sent to it
}
/** May this person act for the department that the invoice is waiting for? */
function actsFor(a, inv) {
  const st = STATUSES[inv.status];
  if (!st || !st.dept || !maySee(a, inv)) return false;
  if (a.rights[st.dept] || a.rights.admin) return true;
  return inv.status === 'at_dock' && !!a.rights.gate; // a dock without a phone user: Security does it
}

/** Departments whose work is in this person's queue. Security also covers a dock without a phone user, as in actsFor. */
function queueDepts(a) {
  return DEPT_KEYS.filter((d) => a.rights[d] || a.rights.admin || (d === 'dock' && a.rights.gate));
}

/** Every button the person has on this invoice now. */
function allowed(a, inv) {
  const act = actsFor(a, inv);
  const s = inv.status;
  const got = !!inv.received;
  const open = OPEN.includes(s);
  return {
    send_dock: act && s === 'new',
    receive: act && !got && open && s !== 'new',
    unload: act && got && s === 'at_dock',
    pass_store: act && s === 'unloaded',
    pass_purchase: act && got && s === 'store',
    pass_commercial: act && got && s === 'purchase',
    authorise: act && got && s === 'commercial' && !inv.authorised_at,
    send_ho: act && got && s === 'commercial' && !!inv.authorised_at,
    accept: act && s === 'ho',
    return: act && ((got && ['purchase', 'commercial'].includes(s)) || s === 'ho'),
    cancel: open && maySee(a, inv) && (a.rights.admin || (s === 'new' && !!a.rights.gate)),
    // header values: Security until Store has it, then Store and Purchase while they hold the paper
    edit: act && (['new', 'unloaded'].includes(s) || (got && ['store', 'purchase'].includes(s)) || (open && a.rights.admin)),
    edit_gate: act && ['new', 'at_dock', 'unloaded'].includes(s),
    edit_received: act && got && (s === 'store' || (open && a.rights.admin && s !== 'new' && s !== 'at_dock')),
    remark: open && maySee(a, inv) && !onlyViews(a),
    add_file: act
  };
}
const onlyViews = (a) => !DEPT_KEYS.some((d) => a.rights[d]) && !a.rights.admin;

/** The department the paper counts against now. */
const holderOf = (inv) => (inv.received ? (STATUSES[inv.status] || {}).dept : inv.holder);

/** Item amounts + tax must match the grand total (within 1 rupee, or 0.1%). null = cannot tell. */
function totalsCheck(inv, items) {
  const n = (v) => Number(v) || 0;
  const total = n(inv.total);
  if (!total) return null;
  const tax = n(inv.cgst) + n(inv.sgst) + n(inv.igst);
  const extra = n(inv.freight) + n(inv.round_off);
  const amounts = (items || []).filter((i) => i.amount != null);
  let base = null;
  if (amounts.length && amounts.length === items.length) base = amounts.reduce((s, i) => s + n(i.amount), 0);
  else if (inv.taxable != null) base = n(inv.taxable);
  if (base == null) return null;
  const sum = base + tax + extra;
  const diff = Math.round((sum - total) * 100) / 100;
  return { ok: Math.abs(diff) <= Math.max(1, total * 0.001), sum: Math.round(sum * 100) / 100, diff };
}

/** What is still missing before Store may pass the invoice on. */
function storeProblems(items) {
  if (!items.length) return 'Add the items first, with the received quantity of each one.';
  const miss = items.filter((i) => i.received_qty == null);
  if (miss.length) return `Enter the received quantity for item ${miss.map((i) => i.line_no).join(', ')}.`;
  const noWhy = items.filter((i) => i.qty != null && Number(i.qty) !== Number(i.received_qty) && !clean(i.remark));
  if (noWhy.length) return `Write a remark for the quantity difference on item ${noWhy.map((i) => i.line_no).join(', ')}.`;
  return null;
}

/** Real file type from its first bytes; the name and the browser's type are not trusted. */
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: '.png', mime: 'image/png' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return { ext: '.pdf', mime: 'application/pdf' };
  return null;
}

// ---------------- tables ----------------
let schemaReady = null;
function ensureSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      SELECT pg_advisory_xact_lock(hashtext('invoice_monitoring_schema'));
      CREATE TABLE IF NOT EXISTS im_docks (
        id SERIAL PRIMARY KEY,
        factory_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_im_docks_name ON im_docks (factory_id, LOWER(name));
      CREATE TABLE IF NOT EXISTS im_settings (
        factory_id INTEGER PRIMARY KEY,
        limits JSONB NOT NULL DEFAULT '{}'::jsonb,
        work_start TEXT NOT NULL DEFAULT '09:00',
        work_end TEXT NOT NULL DEFAULT '18:00',
        weekly_off INTEGER NOT NULL DEFAULT 0,
        own_gstins TEXT[] NOT NULL DEFAULT '{}',
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS im_invoices (
        id SERIAL PRIMARY KEY,
        inv_no TEXT NOT NULL UNIQUE,
        factory_id INTEGER NOT NULL,
        doc_type TEXT NOT NULL DEFAULT 'invoice',
        status TEXT NOT NULL DEFAULT 'new',
        holder TEXT NOT NULL DEFAULT 'gate',
        received BOOLEAN NOT NULL DEFAULT TRUE,
        status_since TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        due_at TIMESTAMPTZ,
        due2_at TIMESTAMPTZ,
        late_level SMALLINT NOT NULL DEFAULT 0,
        returned BOOLEAN NOT NULL DEFAULT FALSE,
        return_reason TEXT,
        returned_by TEXT,
        vendor_id INTEGER,
        vendor_name TEXT NOT NULL,
        vendor_key TEXT NOT NULL,
        vendor_gstin TEXT NOT NULL DEFAULT '',
        vendor_address TEXT NOT NULL DEFAULT '',
        vendor_state TEXT NOT NULL DEFAULT '',
        vendor_phone TEXT NOT NULL DEFAULT '',
        invoice_no TEXT NOT NULL,
        invoice_key TEXT NOT NULL,
        invoice_date DATE NOT NULL,
        fin_year TEXT NOT NULL,
        challan_no TEXT NOT NULL DEFAULT '',
        po_no TEXT NOT NULL DEFAULT '',
        po_reason TEXT NOT NULL DEFAULT '',
        eway_no TEXT NOT NULL DEFAULT '',
        irn TEXT NOT NULL DEFAULT '',
        buyer_name TEXT NOT NULL DEFAULT '',
        buyer_gstin TEXT NOT NULL DEFAULT '',
        delivery_address TEXT NOT NULL DEFAULT '',
        taxable NUMERIC(14,2), cgst NUMERIC(14,2), sgst NUMERIC(14,2), igst NUMERIC(14,2),
        freight NUMERIC(14,2), round_off NUMERIC(14,2), total NUMERIC(14,2),
        gate TEXT NOT NULL DEFAULT '',
        vehicle_no TEXT NOT NULL DEFAULT '',
        driver_name TEXT NOT NULL DEFAULT '',
        driver_mobile TEXT NOT NULL DEFAULT '',
        time_in TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        time_out TIMESTAMPTZ,
        dock_id INTEGER REFERENCES im_docks(id),
        count_result TEXT,
        count_note TEXT NOT NULL DEFAULT '',
        shortage BOOLEAN NOT NULL DEFAULT FALSE,
        grn_nos TEXT NOT NULL DEFAULT '',
        authorised_by TEXT,
        authorised_at TIMESTAMPTZ,
        sent_with TEXT NOT NULL DEFAULT '',
        read_by TEXT NOT NULL DEFAULT 'typed',
        read_text TEXT NOT NULL DEFAULT '',
        completed_at TIMESTAMPTZ,
        cancel_reason TEXT,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_im_invoices_vendor_invoice
        ON im_invoices (vendor_key, invoice_key, fin_year, doc_type) WHERE status <> 'cancelled';
      CREATE INDEX IF NOT EXISTS idx_im_invoices_open ON im_invoices (factory_id, status);
      CREATE INDEX IF NOT EXISTS idx_im_invoices_created ON im_invoices (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_im_invoices_key ON im_invoices (invoice_key, fin_year);
      CREATE TABLE IF NOT EXISTS im_items (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES im_invoices(id) ON DELETE CASCADE,
        line_no INTEGER NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        item_code TEXT NOT NULL DEFAULT '',
        hsn TEXT NOT NULL DEFAULT '',
        qty NUMERIC(14,3), unit TEXT NOT NULL DEFAULT '', rate NUMERIC(14,4),
        discount NUMERIC(14,2), tax_pct NUMERIC(6,2), amount NUMERIC(14,2),
        received_qty NUMERIC(14,3),
        remark TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_im_items_invoice ON im_items (invoice_id, line_no);
      CREATE TABLE IF NOT EXISTS im_files (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id INTEGER NOT NULL REFERENCES im_invoices(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        storage_name TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        added_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_im_files_invoice ON im_files (invoice_id, created_at);
      CREATE TABLE IF NOT EXISTS im_events (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES im_invoices(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        note TEXT,
        by_user TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_im_events_invoice ON im_events (invoice_id, id);
      CREATE INDEX IF NOT EXISTS idx_im_events_kind ON im_events (kind, created_at);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

async function settingsOf(db, factoryId) {
  const { rows: [s] } = await db.query('SELECT * FROM im_settings WHERE factory_id = $1', [factoryId]);
  return s ? { ...DEFAULT_SETTINGS, ...s } : { ...DEFAULT_SETTINGS };
}

module.exports = {
  DEPTS, DEPT_KEYS, STATUSES, OPEN, UNITS, RETURN_TO, COUNT_RESULTS, FILE_KINDS, DEFAULT_SETTINGS,
  HttpError, bad, forbidden, isLocal, clean, lower, alnum, num, isDay, istToday, finYear, gstinOk, nameKey, invoiceKey,
  chartPeriod, hm, addWorking, dueAt, limitOf, mayOpen, maySee, actsFor, queueDepts, allowed, holderOf, totalsCheck, storeProblems, sniff,
  ensureSchema, settingsOf
};
