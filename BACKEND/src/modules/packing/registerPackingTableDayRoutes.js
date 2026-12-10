'use strict';

/**
 * Packing table day status (owner, 9-Dec-2026): what a table does on a day when it has no
 * job card plan.
 *
 *  - NO_PLAN  the table has no plan that day; the planner gives the reason (table close,
 *             no manpower, ...). Shown on the board and in the Table plan report.
 *  - WIP      the table packs WIP stock that day (no job card): manpower, optional item, note.
 *
 *  - GET    /api/packing/table-days?date=YYYY-MM-DD&days=1..7   entries of those days
 *  - POST   /api/packing/table-days   { day, station, table, kind, reason, persons, item_name, note }
 *                                     one entry per table and day: saving again replaces it
 *  - DELETE /api/packing/table-days/:syncId                      remove the entry
 *
 * packing_table_days is written where the planner works and replicates by sync_id. A
 * removed entry is kept with is_deleted = TRUE so the removal syncs too.
 */

const { getFactoryId, getRequestUsername, normalizeFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');

const isLocalServer = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const serverFactoryId = () => (isLocalServer() ? normalizeFactoryId(process.env.LOCAL_FACTORY_ID) : null);
const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KINDS = ['NO_PLAN', 'WIP'];
/* Reasons offered for a table with no plan; "Other" needs a note. */
const NO_PLAN_REASONS = ['Table close', 'No manpower', 'No moulded stock', 'No packing material', 'Manpower shifted', 'Other'];

async function ensureTableDaySchema(pool) {
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('packing_table_days_schema'));
    CREATE TABLE IF NOT EXISTS packing_table_days (
      id SERIAL PRIMARY KEY,
      sync_id UUID NOT NULL DEFAULT gen_random_uuid(),
      factory_id INTEGER,
      day DATE NOT NULL,
      station_name TEXT NOT NULL,
      table_code TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'NO_PLAN',
      reason TEXT NOT NULL DEFAULT '',
      persons INTEGER,
      item_name TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_packing_table_days ON packing_table_days (sync_id);
    CREATE INDEX IF NOT EXISTS ix_packing_table_days_day ON packing_table_days (factory_id, day, LOWER(station_name));
    CREATE INDEX IF NOT EXISTS ix_packing_table_days_updated ON packing_table_days (updated_at);
  `);
}

/* Validate a POST body. Returns { entry } or { error }. */
function readEntry(b) {
  const day = String(b.day || '').trim();
  if (!DAY_RE.test(day) || Number.isNaN(Date.parse(day))) return { error: 'The day must be YYYY-MM-DD.' };
  const station = clean(b.station, 80);
  const table = clean(b.table, 20).toUpperCase();
  if (!station || !table) return { error: 'Choose the station and table.' };
  const kind = String(b.kind || '').trim().toUpperCase();
  if (!KINDS.includes(kind)) return { error: 'Choose No plan or WIP stock packing.' };
  const note = clean(b.note, 200);
  const pn = parseInt(b.persons, 10);
  const persons = Number.isInteger(pn) && pn >= 1 && pn <= 99 ? pn : null;
  if (kind === 'NO_PLAN') {
    const reason = NO_PLAN_REASONS.find(r => r.toLowerCase() === clean(b.reason, 60).toLowerCase());
    if (!reason) return { error: 'Choose why the table has no plan.' };
    if (reason === 'Other' && note.length < 3) return { error: 'Write the reason in the note.' };
    return { entry: { day, station, table, kind, reason, persons: null, item_name: '', note } };
  }
  if (!persons) return { error: 'Enter the manpower on WIP stock packing.' };
  return { entry: { day, station, table, kind, reason: 'WIP stock packing', persons, item_name: clean(b.item_name, 160), note } };
}

/* Entries (not removed) of [from, from + days) for a factory, oldest day first. */
async function tableDays(db, fid, from, days = 1, station = null) {
  const r = await db.query(`
    SELECT sync_id, to_char(day, 'YYYY-MM-DD') AS day, station_name, table_code, kind, reason, persons, item_name, note,
           COALESCE(updated_by, created_by) AS by,
           to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'DD-Mon HH24:MI') AS updated
      FROM packing_table_days
     WHERE NOT is_deleted AND day >= $1::date AND day < $1::date + $2::int
       AND ($3::int IS NULL OR factory_id = $3)
       AND ($4::text IS NULL OR LOWER(station_name) = LOWER($4))
     ORDER BY day, LOWER(station_name), table_code, updated_at DESC`, [from, days, fid, station]);
  /* one entry per table and day: the newest wins (two servers may have saved one each) */
  const seen = new Set();
  return r.rows.filter(x => {
    const k = `${x.day}|${x.station_name.toLowerCase()}|${x.table_code.toUpperCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function registerPackingTableDayRoutes(app, pool) {
  let ready = null;
  function ensureTables() {
    if (!ready) ready = ensureTableDaySchema(pool).catch(err => { ready = null; throw err; });
    return ready;
  }
  ensureTables().catch(err => console.warn('[Packing table days] schema ensure failed:', err.message));

  const readFactory = (req) => serverFactoryId() || normalizeFactoryId(getFactoryId(req));
  const userOf = (req) => (req.auth && req.auth.username) || getRequestUsername(req) || 'system';
  const bad = (res, msg, code = 400) => res.status(code).json({ ok: false, error: msg });
  function requireUser(req, res) {
    if (req.auth || getRequestUsername(req)) return true;
    bad(res, 'Please log in again.', 401);
    return false;
  }

  app.get('/api/packing/table-days', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const date = String(req.query.date || '').trim();
      if (!DAY_RE.test(date)) return bad(res, 'The day must be YYYY-MM-DD.');
      const days = Math.min(7, Math.max(1, parseInt(req.query.days, 10) || 1));
      res.json({ ok: true, data: await tableDays(pool, readFactory(req), date, days), reasons: NO_PLAN_REASONS });
    } catch (err) { sendServerError(res, err); }
  });

  app.post('/api/packing/table-days', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const fid = readFactory(req);
      if (!fid) return bad(res, 'Select one factory first.');
      const r = readEntry(req.body || {});
      if (r.error) return bad(res, r.error);
      const e = r.entry;
      const user = userOf(req);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`packing_table_day:${fid}:${e.station.toLowerCase()}:${e.table}:${e.day}`]);
        const old = await client.query(`
          SELECT id FROM packing_table_days
           WHERE NOT is_deleted AND factory_id = $1 AND day = $2::date AND LOWER(station_name) = LOWER($3) AND UPPER(table_code) = $4
           ORDER BY updated_at DESC`, [fid, e.day, e.station, e.table]);
        let row;
        if (old.rows.length) {
          const u = await client.query(`
            UPDATE packing_table_days SET kind = $2, reason = $3, persons = $4, item_name = $5, note = $6, updated_by = $7, updated_at = NOW()
             WHERE id = $1 RETURNING sync_id`, [old.rows[0].id, e.kind, e.reason, e.persons, e.item_name, e.note, user]);
          row = u.rows[0];
          /* a second row from another server: remove it so only one stays */
          const extra = old.rows.slice(1).map(x => x.id);
          if (extra.length) await client.query('UPDATE packing_table_days SET is_deleted = TRUE, updated_by = $2, updated_at = NOW() WHERE id = ANY($1::int[])', [extra, user]);
        } else {
          const i = await client.query(`
            INSERT INTO packing_table_days (factory_id, day, station_name, table_code, kind, reason, persons, item_name, note, created_by, updated_by)
            VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING sync_id`,
          [fid, e.day, e.station, e.table, e.kind, e.reason, e.persons, e.item_name, e.note, user]);
          row = i.rows[0];
        }
        await client.query('COMMIT');
        res.json({ ok: true, data: { sync_id: row.sync_id, ...e } });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }
    } catch (err) { sendServerError(res, err); }
  });

  app.delete('/api/packing/table-days/:syncId', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const id = String(req.params.syncId || '');
      if (!UUID_RE.test(id)) return bad(res, 'Unknown entry.', 404);
      const fid = readFactory(req);
      const r = await pool.query(`
        UPDATE packing_table_days SET is_deleted = TRUE, updated_by = $2, updated_at = NOW()
         WHERE sync_id = $1::uuid AND NOT is_deleted AND ($3::int IS NULL OR factory_id = $3) RETURNING sync_id`, [id, userOf(req), fid]);
      if (!r.rows.length) return bad(res, 'Entry not found. Refresh the board.', 404);
      res.json({ ok: true });
    } catch (err) { sendServerError(res, err); }
  });
}

module.exports = { registerPackingTableDayRoutes, ensureTableDaySchema, readEntry, tableDays, NO_PLAN_REASONS, KINDS };
