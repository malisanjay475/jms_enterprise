'use strict';

/**
 * Store Stock: tables and rules shared by the API, the Excel import and the sync.
 *
 * Tables (sync MAIN <-> every LOCAL, see services/sync.service.js):
 *   store_items   item master (corrugated boxes, liners ...). Changed on MAIN only, so MAIN mints
 *                 every id and the id means the same item on every server. Never deleted
 *                 (active = FALSE). When an item code changes, the old one stays in alt_codes,
 *                 so a label printed earlier still scans.
 *   store_places  usual location and minimum stock of an item in one factory. Written on any server.
 *   store_locations  racks and other places of a factory, see storeLocations.js. Written on any
 *                 server, key sync_id. Never deleted (active = FALSE).
 *   store_moves   the ledger: one row per inward, outward or count. Written on any server,
 *                 key sync_id (made by the page, so a double tap saves once). qty is signed;
 *                 a count stores the difference. Rows are never deleted, only cancelled
 *                 (voided_at); the OR number of a row can be added or corrected later.
 *                 The OR, job card and product are copied from or_jr_report when saved.
 *   store_labels  one row per printed label: its number is never used twice. The QR code
 *                 holds "<item code> <label number>".
 *
 * Stock is never stored: it is the sum of the entries that are not cancelled, so two servers
 * that were offline add up correctly once they sync.
 */

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m || 'You do not have the right for this.');

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const localFactoryId = () => {
  const n = parseInt(process.env.LOCAL_FACTORY_ID, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const clean = (v, max = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const codeOf = (v) => clean(v, 60).toUpperCase();
const nameKey = (v) => clean(v, 400).toLowerCase().replace(/[^a-z0-9]+/g, '');
const istToday = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const MAX_QTY = 9999999;
const BACK_DAYS = 31;
const TYPES = {
  IN: { label: 'Inward', right: 'inward', prefix: 'SI' },
  OUT: { label: 'Outward', right: 'outward', prefix: 'SO' },
  COUNT: { label: 'Stock count', right: 'adjust', prefix: 'SC' }
};
const RIGHTS = { view: 'store.view', inward: 'store.inward', outward: 'store.outward', adjust: 'store.adjust', master: 'store.master', location: 'store.location' };
/** Stock moved from one location to another: two count rows with one SM slip. */
const isTransfer = (m) => /^SM-/.test(m.slip_no || '');
const mayOpen = (a) => Object.values(a.rights).some(Boolean);

/** A quantity typed by a person: plain number, at most 3 decimals. */
function readQty(v, { zero = false, label = 'Quantity' } = {}) {
  const s = String(v == null ? '' : v).replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,3})?$/.test(s)) throw bad(`${label}: enter a number.`);
  const n = Number(s);
  if (n === 0 && !zero) throw bad(`${label} must be more than 0.`);
  if (n > MAX_QTY) throw bad(`${label} is too large.`);
  return n;
}
function readDay(v, today = istToday()) {
  const d = v ? String(v) : today;
  if (!isDay(d)) throw bad('The date is not correct.');
  if (d > today) throw bad('The date is in the future.');
  if (d < addDays(today, -BACK_DAYS)) throw bad(`The date is more than ${BACK_DAYS} days old.`);
  return d;
}
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

/** The person who made an entry may cancel it the same day; "Count and correct" cancels any. */
function mayVoid(a, m, today = istToday()) {
  if (m.voided_at || !a.factory_ids.includes(Number(m.factory_id))) return false;
  if (a.rights.adjust) return true;
  return String(m.created_by).toLowerCase() === String(a.username).toLowerCase()
    && istToday(new Date(m.created_at)) === today && (isTransfer(m) ? !!(a.rights.inward || a.rights.outward) : !!a.rights[(TYPES[m.move_type] || {}).right]);
}

let ready = null;
function ensureSchema(pool) {
  if (!ready) {
    ready = pool.query(`
      SELECT pg_advisory_xact_lock(hashtext('store_stock_schema'));
      CREATE TABLE IF NOT EXISTS store_items (
        id SERIAL PRIMARY KEY,
        item_code TEXT NOT NULL,
        alt_codes TEXT[] NOT NULL DEFAULT '{}',
        temp_code BOOLEAN NOT NULL DEFAULT FALSE,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        box_type TEXT NOT NULL DEFAULT '',
        ply INTEGER,
        uom TEXT NOT NULL DEFAULT 'pcs',
        size_l NUMERIC, size_w NUMERIC, size_h NUMERIC,
        size_unit TEXT NOT NULL DEFAULT 'inch',
        weight_kg NUMERIC,
        bf TEXT NOT NULL DEFAULT '',
        bs TEXT NOT NULL DEFAULT '',
        spec TEXT NOT NULL DEFAULT '',
        vendor1 TEXT NOT NULL DEFAULT '',
        vendor2 TEXT NOT NULL DEFAULT '',
        deckle NUMERIC,
        machine_note TEXT NOT NULL DEFAULT '',
        monthly_qty NUMERIC NOT NULL DEFAULT 0,
        products JSONB NOT NULL DEFAULT '[]',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT, updated_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_store_items_code ON store_items (item_code);
      CREATE TABLE IF NOT EXISTS store_places (
        id SERIAL PRIMARY KEY,
        item_id INTEGER NOT NULL,
        factory_id INTEGER NOT NULL,
        bin TEXT NOT NULL DEFAULT '',
        min_qty NUMERIC,
        updated_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_store_places UNIQUE (item_id, factory_id)
      );
      ALTER TABLE store_places ADD COLUMN IF NOT EXISTS location_id UUID;
      CREATE TABLE IF NOT EXISTS store_locations (
        id SERIAL PRIMARY KEY,
        sync_id UUID NOT NULL DEFAULT gen_random_uuid(),
        factory_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT, updated_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_store_locations ON store_locations (sync_id);
      CREATE INDEX IF NOT EXISTS idx_store_locations_factory ON store_locations (factory_id);
      CREATE TABLE IF NOT EXISTS store_moves (
        id SERIAL PRIMARY KEY,
        sync_id UUID NOT NULL DEFAULT gen_random_uuid(),
        slip_no TEXT NOT NULL,
        factory_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        move_type TEXT NOT NULL CHECK (move_type IN ('IN', 'OUT', 'COUNT')),
        qty NUMERIC NOT NULL,
        counted_qty NUMERIC,
        move_date DATE NOT NULL,
        party TEXT NOT NULL DEFAULT '',
        ref_no TEXT NOT NULL DEFAULT '',
        order_no TEXT NOT NULL DEFAULT '',
        person TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        scanned BOOLEAN NOT NULL DEFAULT FALSE,
        voided_at TIMESTAMPTZ, voided_by TEXT, void_reason TEXT,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_store_moves ON store_moves (sync_id);
      CREATE INDEX IF NOT EXISTS idx_store_moves_item ON store_moves (factory_id, item_id);
      CREATE INDEX IF NOT EXISTS idx_store_moves_day ON store_moves (factory_id, move_date);
      CREATE INDEX IF NOT EXISTS idx_store_moves_slip ON store_moves (slip_no);
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS or_jr_no TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS job_card_no TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS product_code TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS product_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS label_no TEXT NOT NULL DEFAULT '';
      ALTER TABLE store_moves ADD COLUMN IF NOT EXISTS location_id UUID;
      CREATE INDEX IF NOT EXISTS idx_store_moves_or ON store_moves (or_jr_no) WHERE or_jr_no <> '';
      CREATE TABLE IF NOT EXISTS store_labels (
        id SERIAL PRIMARY KEY,
        sync_id UUID NOT NULL DEFAULT gen_random_uuid(),
        label_no TEXT NOT NULL,
        factory_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        move_sync_id UUID,
        printed_by TEXT NOT NULL,
        printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_store_labels ON store_labels (sync_id);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_store_labels_no ON store_labels (label_no);
      CREATE INDEX IF NOT EXISTS idx_store_labels_move ON store_labels (move_sync_id);
      ALTER TABLE store_labels ADD COLUMN IF NOT EXISTS vendor TEXT; -- chosen while printing; '' = left blank, NULL = the one of the entry or item
      -- a new database can lack this column of OR-JR Status; checked first so a live table is never locked
      DO $$ BEGIN
        IF to_regclass('or_jr_report') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('or_jr_report') AND attname = 'is_deleted' AND NOT attisdropped)
        THEN ALTER TABLE or_jr_report ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN DEFAULT FALSE; END IF;
      END $$;
    `).catch((err) => { ready = null; throw err; });
  }
  return ready;
}

/**
 * Next slip number (one per saved list). MAIN: SI-00001. A factory LOCAL: SI-F2-00001, so
 * numbers made while offline never clash. Call inside a transaction.
 */
async function nextSlip(db, type) {
  const prefix = `${type === 'MOVE' ? 'SM' : TYPES[type].prefix}-${isLocal() ? `F${localFactoryId() || 0}-` : ''}`;
  await db.query("SELECT pg_advisory_xact_lock(hashtext('store_slip_no'))");
  const { rows: [r] } = await db.query(
    'SELECT COALESCE(MAX(substr(slip_no, $2)::int), 0) AS n FROM store_moves WHERE slip_no ~ $1',
    [`^${prefix}[0-9]{1,9}$`, prefix.length + 1]
  );
  return prefix + String(r.n + 1).padStart(5, '0');
}
/** So many new label numbers in a row. MAIN: SL-000001. A factory LOCAL: SL-F2-000001. In a transaction. */
async function nextLabels(db, count) {
  const prefix = `SL-${isLocal() ? `F${localFactoryId() || 0}-` : ''}`;
  await db.query("SELECT pg_advisory_xact_lock(hashtext('store_label_no'))");
  const { rows: [r] } = await db.query(
    'SELECT COALESCE(MAX(substr(label_no, $2)::int), 0) AS n FROM store_labels WHERE label_no ~ $1', [`^${prefix}[0-9]{1,9}$`, prefix.length + 1]
  );
  return Array.from({ length: count }, (_, i) => prefix + String(r.n + 1 + i).padStart(6, '0'));
}

module.exports = {
  HttpError, bad, forbidden, isLocal, localFactoryId, clean, codeOf, nameKey, istToday, isDay, addDays, round3,
  TYPES, RIGHTS, BACK_DAYS, mayOpen, mayVoid, isTransfer, readQty, readDay, ensureSchema, nextSlip, nextLabels
};
