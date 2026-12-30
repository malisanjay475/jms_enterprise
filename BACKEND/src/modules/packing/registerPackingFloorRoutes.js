'use strict';

/**
 * Packing floor - the planning board (assembly.html) and the station scanning
 * screen (scan_station.html).
 *
 *  - GET  /api/packing/board?date=YYYY-MM-DD&days=N   stations as rows, the plans of N days
 *                                               (1 = the day, up to 7 = the week view) with
 *                                               packed qty, live rate, standard rate and boxes;
 *                                               totals; job cards waiting to pack (only those
 *                                               moulding has started on: DPR good qty > 0).
 *  - GET  /api/packing/station-screen?station=&table=  everything a station's screen shows, for one of its
 *                                               tables (several tables of a station run at the same time).
 *  - GET  /api/packing/live                    the live packing screen: station tiles, totals,
 *                                               store and dispatch figures, alerts (packingLive.js).
 *  - POST /api/packing/plans/:id/start          run this job; only the job on the same table stops (runningPlan.js).
 *  - POST /api/packing/plans/:id/finish         mark the job Done with the finished qty the user typed
 *                                               ({ finish_qty }); { finish_qty, edit: true } corrects the
 *                                               qty of a Done job. Scans (scanned_qty) are never changed.
 *  - POST /api/packing/unlock                   supervisor PIN clears a wrong-barcode lock.
 *  - GET/POST/DELETE /api/packing/pins          supervisor PINs (MAIN only, per factory).
 *
 * Every list here is the selected factory's own; All Factories lists them all, each with its factory.
 * Plans and scans stay in assembly_plans / assembly_scans. The scanner bridge
 * (CLIENT_BRIDGE) still reads /api/assembly/lines and /api/assembly/active and posts
 * to /api/assembly/scan, so a station's IP scanner lives in assembly_lines under the
 * station name (saving a station mirrors it there).
 *
 * Wrong-barcode lock: when a factory has at least one supervisor PIN, a wrong scan
 * opens a row in packing_lock_events and every scan on that station is refused until
 * a supervisor unlocks it with a PIN. With no PIN set nothing locks on the server
 * (the old pages keep their own Resume button).
 */

const crypto = require('crypto');
const { getFactoryId, getRequestUsername, normalizeFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');
const { itemKey, canEditMasters, pcsPerHour, ensurePackingSchema } = require('./registerPackingMasterRoutes');
const packingBoxes = require('./registerPackingBoxRoutes');
const live = require('./packingLive');
const { mouldedCte } = require('./mouldedSql');
const { parseCodes, tableLineId } = require('./registerPackingTableRoutes');
const { OTHER_FACTORY_MESSAGE, codesSql, isOtherFactory, startPlan } = require('./runningPlan');

const isLocalServer = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
/* The factory this server stands in: a LOCAL box's own factory, null on MAIN. */
const serverFactoryId = () => (isLocalServer() ? normalizeFactoryId(process.env.LOCAL_FACTORY_ID) : null);

const RATE_WINDOW_MIN = 15;
const OPEN_PLAN_DAYS = 7;
const WAITING_MAX = 300; // job cards sent to the board's waiting list; waiting_total is the full count
const NO_TABLE = '-'; // station screen: the plans with no table set
const PIN_RE = /^\d{4,6}$/;

function clean(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const KEY_SQL = (col) => `UPPER(REGEXP_REPLACE(TRIM(COALESCE(${col}, '')), '^0+(?=.)', ''))`;

/* The finished qty a user typed: a whole number from 0, or null when it is not one
   (8 digits and more is a barcode scanned into the box, not a qty). */
function readFinishQty(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{1,7}$/.test(s)) return null;
  return Number(s);
}

async function ensurePackingFloorSchema(pool) {
  await ensurePackingSchema(pool);
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('packing_floor_schema'));
    CREATE TABLE IF NOT EXISTS packing_supervisor_pins (
      id SERIAL PRIMARY KEY,
      factory_id INTEGER,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      pin_salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sync_id UUID DEFAULT gen_random_uuid()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_packing_pins_user ON packing_supervisor_pins (COALESCE(factory_id, 0), LOWER(username));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_packing_supervisor_pins ON packing_supervisor_pins (sync_id);
    CREATE INDEX IF NOT EXISTS ix_packing_pins_updated ON packing_supervisor_pins (updated_at);
    CREATE TABLE IF NOT EXISTS packing_lock_events (
      id SERIAL PRIMARY KEY,
      factory_id INTEGER,
      table_id TEXT NOT NULL,
      plan_id INTEGER,
      plan_sync_id UUID,
      scanned_ean TEXT NOT NULL DEFAULT '',
      expected_ean TEXT NOT NULL DEFAULT '',
      locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      unlocked_at TIMESTAMPTZ,
      unlocked_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sync_id UUID NOT NULL DEFAULT gen_random_uuid()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_packing_lock_events ON packing_lock_events (sync_id);
    CREATE INDEX IF NOT EXISTS ix_packing_lock_open ON packing_lock_events (table_id) WHERE unlocked_at IS NULL;
    CREATE INDEX IF NOT EXISTS ix_packing_lock_updated ON packing_lock_events (updated_at);
    DO $$
    BEGIN
      IF to_regclass('public.assembly_plans') IS NOT NULL THEN
        ALTER TABLE assembly_plans ADD COLUMN IF NOT EXISTS finished_at TIMESTAMP;
        ALTER TABLE assembly_plans ADD COLUMN IF NOT EXISTS finished_by TEXT;
        ALTER TABLE assembly_plans ADD COLUMN IF NOT EXISTS tables TEXT;
        ALTER TABLE assembly_plans ADD COLUMN IF NOT EXISTS persons INTEGER;
        ALTER TABLE assembly_plans ADD COLUMN IF NOT EXISTS finish_qty INTEGER;
      END IF;
      IF to_regclass('public.assembly_scans') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS ix_assembly_scans_plan_ts ON assembly_scans (plan_id, "timestamp");
        CREATE INDEX IF NOT EXISTS ix_assembly_scans_ts ON assembly_scans ("timestamp");
      END IF;
    END $$;
  `);
}

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

function pinMatches(pin, row) {
  const a = Buffer.from(hashPin(pin, row.pin_salt), 'hex');
  const b = Buffer.from(String(row.pin_hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- used by the legacy /api/assembly/scan handler ---------- */

async function pinsEnabled(pool, fid = serverFactoryId()) {
  if (!fid) return false;
  try {
    const r = await pool.query(
      'SELECT 1 FROM packing_supervisor_pins WHERE is_active AND factory_id = $1 LIMIT 1', [fid]);
    return r.rows.length > 0;
  } catch (_) { return false; }
}

async function openLockFor(pool, tableId, fid = serverFactoryId()) {
  try {
    const r = await pool.query(
      `SELECT * FROM packing_lock_events
        WHERE table_id = $1 AND unlocked_at IS NULL AND factory_id IS NOT DISTINCT FROM $2
        ORDER BY locked_at DESC LIMIT 1`, [tableId, fid]);
    return r.rows[0] || null;
  } catch (_) { return null; }
}

/* A wrong scan locks the station - only when this factory has a supervisor PIN to unlock it. */
async function lockStationForWrongScan(pool, plan, scannedEan, expectedEan) {
  const fid = serverFactoryId();
  if (!await pinsEnabled(pool, fid)) return null;
  if (await openLockFor(pool, plan.table_id, fid)) return null;
  const r = await pool.query(
    `INSERT INTO packing_lock_events (factory_id, table_id, plan_id, plan_sync_id, scanned_ean, expected_ean)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [fid, plan.table_id, plan.id, plan.sync_id || null, clean(scannedEan, 80), clean(expectedEan, 80)]);
  return r.rows[0];
}

/* ---------- routes ---------- */

function registerPackingFloorRoutes(app, pool) {
  let ready = null;
  function ensureTables() {
    if (!ready) ready = ensurePackingFloorSchema(pool).catch(err => { ready = null; throw err; });
    return ready;
  }
  ensureTables().catch(err => console.warn('[Packing floor] schema ensure failed:', err.message));

  const readFactory = (req) => normalizeFactoryId(getFactoryId(req));
  const userOf = (req) => (req.auth && req.auth.username) || getRequestUsername(req) || '';

  function requireUser(req, res) {
    if (req.auth || getRequestUsername(req)) return true;
    res.status(401).json({ ok: false, error: 'Please log in again.' });
    return false;
  }

  async function tableExists(name) {
    const r = await pool.query('SELECT to_regclass($1) AS t', [`public.${name}`]);
    return Boolean(r.rows[0] && r.rows[0].t);
  }

  /* Plans with packed qty, live rate, standard rate and box size. */
  async function planDetails(whereSql, params) {
    const hasJr = await tableExists('or_jr_report');
    const jrJoin = hasJr ? `
      LEFT JOIN LATERAL (
        SELECT item_code FROM or_jr_report j
         WHERE NULLIF(TRIM(COALESCE(p.job_card_no, '')), '') IS NOT NULL
           AND (UPPER(TRIM(j.job_card_no)) = UPPER(TRIM(p.job_card_no)) OR UPPER(TRIM(j.or_jr_no)) = UPPER(TRIM(p.job_card_no)))
           AND COALESCE(j.is_deleted, FALSE) = FALSE
         LIMIT 1
      ) jr ON TRUE` : 'LEFT JOIN LATERAL (SELECT NULL::text AS item_code) jr ON TRUE';
    const r = await pool.query(`
      SELECT p.id, p.factory_id, p.table_id, p.item_name, p.client_name, p.job_card_no, p.ean_number, p.plan_qty,
             COALESCE(p.scanned_qty, 0)::int AS scanned_qty,
             UPPER(COALESCE(NULLIF(TRIM(p.status), ''), 'PLANNED')) AS status,
             p.duration_min, p.delay_min, p.finished_at, p.finish_qty, p.finished_by, p.machine, p.tables, p.persons,
             to_char(p.start_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS start_local,
             to_char(p.end_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS end_local,
             to_char(p.finished_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS finished_local,
             (SELECT COUNT(*)::int FROM assembly_scans s
               WHERE s.plan_id = p.id AND s.is_match AND s."timestamp" > NOW() - INTERVAL '${RATE_WINDOW_MIN} minutes') AS recent_scans,
             (SELECT to_char(MAX(s."timestamp") AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM assembly_scans s WHERE s.plan_id = p.id) AS last_scan_at,
             st.cycle_time_sec, st.persons AS std_persons, bx.pcs_per_box, bx.boxes_per_carton,
             jr.item_code
        FROM assembly_plans p
        ${jrJoin}
        LEFT JOIN LATERAL (
          SELECT s.cycle_time_sec, s.persons FROM packing_item_standards s
           WHERE s.is_active AND jr.item_code IS NOT NULL AND s.item_key = ${KEY_SQL('jr.item_code')}
             AND LOWER(s.station_name) = LOWER(p.table_id) AND s.cycle_time_sec > 0
           ORDER BY (LOWER(s.party_group) = LOWER(COALESCE(p.client_name, ''))) DESC
           LIMIT 1
        ) st ON TRUE
        LEFT JOIN LATERAL (
          SELECT s.pcs_per_box, s.boxes_per_carton FROM packing_item_standards s
           WHERE s.is_active AND jr.item_code IS NOT NULL AND s.item_key = ${KEY_SQL('jr.item_code')} AND s.pcs_per_box > 0
           ORDER BY (LOWER(s.party_group) = LOWER(COALESCE(p.client_name, ''))) DESC, (LOWER(s.station_name) = LOWER(p.table_id)) DESC
           LIMIT 1
        ) bx ON TRUE
       ${whereSql}
       ORDER BY p.table_id, p.start_time`, params);
    return r.rows.map(p => ({
      ...p,
      rate_now: Math.round(p.recent_scans * (60 / RATE_WINDOW_MIN)),
      std_pcs_hr: pcsPerHour(p.cycle_time_sec)
    }));
  }

  async function stationRows(fid) {
    const r = await pool.query(
      `SELECT st.id, st.factory_id, st.name, st.code, st.persons, st.sort_order, st.scanner_config, st.auto_print_labels,
              COALESCE(NULLIF(al.scanner_config, ''), NULLIF(st.scanner_config, ''), '') AS scanner
         FROM packing_stations st
         LEFT JOIN assembly_lines al ON al.line_id = st.name
        WHERE st.is_active AND ($1::int IS NULL OR st.factory_id = $1)
        ORDER BY st.factory_id, st.sort_order, st.name`, [fid]);
    return r.rows;
  }

  /* ---------------- Planning board ---------------- */

  app.get('/api/packing/board', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const fid = readFactory(req);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : null;
      const day = date || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const days = Math.min(7, Math.max(1, parseInt(req.query.days, 10) || 1));
      const stations = await stationRows(fid);
      /* plans touching the days; a running job from an earlier day stays on the board */
      const plans = await planDetails(`
        WHERE UPPER(COALESCE(p.status, '')) NOT IN ('ARCHIVED', 'CANCELLED')
          AND ((p.start_time < ($1::date + $2::int) AND COALESCE(p.end_time, p.start_time) >= $1::date)
               OR (UPPER(COALESCE(p.status, '')) = 'RUNNING' AND p.start_time >= $1::date - ${OPEN_PLAN_DAYS} AND p.start_time < ($1::date + $2::int)))
          AND ($3::int IS NULL OR p.factory_id = $3)`, [day, days, fid]);

      /* one row per station of each factory: the same station name in two factories is two rows */
      const rowKey = (factoryId, name) => `${factoryId || 0}|${String(name).toLowerCase()}`;
      const known = new Set(stations.map(s => rowKey(s.factory_id, s.name)));
      const old = new Map();
      for (const p of plans) {
        const k = rowKey(p.factory_id, p.table_id);
        if (p.table_id && !known.has(k) && !old.has(k)) old.set(k, { name: p.table_id, factory_id: p.factory_id });
      }
      const oldTables = [...old.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const lines = await pool.query('SELECT line_id, scanner_config FROM assembly_lines WHERE line_id = ANY($1::text[])', [oldTables.map(t => t.name)]);
      const lineScanner = Object.fromEntries(lines.rows.map(l => [l.line_id, l.scanner_config || '']));
      const rows = [
        ...stations.map(s => ({ name: s.name, factory_id: s.factory_id, persons: s.persons, scanner: s.scanner, is_station: true })),
        ...oldTables.map(t => ({ name: t.name, factory_id: t.factory_id, persons: null, scanner: lineScanner[t.name] || '', is_station: false }))
      ];
      const names = new Map((await pool.query('SELECT id, name FROM factories')).rows.map(x => [Number(x.id), x.name]));
      const factories = [...new Set(rows.map(r => r.factory_id).filter(Boolean))].sort((a, b) => a - b)
        .map(id => ({ id, name: names.get(id) || `Factory ${id}` }));

      /* Job cards that still have something to plan: new ones and part-planned ones that
         moulding has started on (a DPR entry with good qty for the job card), with the moulded
         qty, the stations that pack the item (this party's standard first) and the ERP pack date. */
      let waiting = [], waitingTotal = 0;
      if (await tableExists('or_jr_report') && await tableExists('dpr_hourly')) {
        const w = await pool.query(`
          WITH ready AS (
            SELECT DISTINCT item_key FROM packing_item_standards
             WHERE is_active AND station_name <> '' AND ($1::int IS NULL OR factory_id = $1)
          ), jc AS (
            SELECT DISTINCT ON (UPPER(TRIM(j.job_card_no))) j.job_card_no, j.or_jr_no, j.item_code, j.product_name, j.client_name,
                   j.jr_qty, j.or_jr_date, ${KEY_SQL('j.item_code')} AS item_key,
                   COALESCE(NULLIF(to_jsonb(j)->>'rev_pak_end_date', ''), NULLIF(to_jsonb(j)->>'pack_end_date', '')) AS due_date
              FROM or_jr_report j
             WHERE COALESCE(j.is_deleted, FALSE) = FALSE
               AND NULLIF(TRIM(COALESCE(j.job_card_no, '')), '') IS NOT NULL
               AND j.or_jr_date >= CURRENT_DATE - 45
               AND ($1::int IS NULL OR j.factory_id = $1)
             ORDER BY UPPER(TRIM(j.job_card_no)), j.or_jr_date DESC NULLS LAST
          ), moulded AS (${mouldedCte('jc')}
          ), planned AS (
            SELECT UPPER(TRIM(job_card_no)) AS jc, SUM(plan_qty)::int AS qty FROM assembly_plans
             WHERE NULLIF(TRIM(COALESCE(job_card_no, '')), '') IS NOT NULL
               AND UPPER(COALESCE(status, '')) NOT IN ('ARCHIVED', 'CANCELLED')
             GROUP BY 1
          ), open_jc AS (
            SELECT jc.*, COALESCE(pl.qty, 0)::int AS planned_qty, md.qty AS moulded_qty, COUNT(*) OVER ()::int AS total
              FROM jc
              JOIN ready ON ready.item_key = jc.item_key
              JOIN moulded md ON md.jc = UPPER(TRIM(jc.job_card_no))
              LEFT JOIN planned pl ON pl.jc = UPPER(TRIM(jc.job_card_no))
             WHERE COALESCE(jc.jr_qty, 0) > COALESCE(pl.qty, 0)
             ORDER BY jc.or_jr_date DESC NULLS LAST, jc.job_card_no
             LIMIT ${WAITING_MAX}
          )
          SELECT o.job_card_no, o.or_jr_no, o.item_code, o.product_name AS item_name, o.client_name,
                 COALESCE(o.jr_qty, 0)::int AS jr_qty, o.planned_qty,
                 (COALESCE(o.jr_qty, 0) - o.planned_qty)::int AS balance_qty, o.moulded_qty,
                 to_char(o.or_jr_date, 'YYYY-MM-DD') AS jr_date, LEFT(o.due_date, 10) AS due_date,
                 COALESCE(st.stations, '[]'::jsonb) AS stations, o.total
            FROM open_jc o
            LEFT JOIN LATERAL (
              SELECT jsonb_agg(jsonb_build_object('station', x.station_name, 'cycle', x.cycle_time_sec, 'persons', x.persons, 'own', x.own)
                               ORDER BY x.own DESC, x.cycle_time_sec NULLS LAST, x.station_name) AS stations
                FROM (
                  SELECT DISTINCT ON (LOWER(s.station_name)) s.station_name, s.cycle_time_sec, s.persons,
                         (LOWER(TRIM(s.party_group)) = LOWER(TRIM(COALESCE(o.client_name, '')))) AS own
                    FROM packing_item_standards s
                   WHERE s.is_active AND s.station_name <> '' AND s.item_key = o.item_key
                     AND ($1::int IS NULL OR s.factory_id = $1)
                   ORDER BY LOWER(s.station_name), own DESC, s.cycle_time_sec NULLS LAST
                ) x
            ) st ON TRUE
           ORDER BY o.or_jr_date DESC NULLS LAST, o.job_card_no`, [fid]);
        waitingTotal = w.rows.length ? w.rows[0].total : 0;
        waiting = w.rows.map(({ total, ...j }) => j);
      }

      const totals = plans.reduce((t, p) => {
        t.planned += Number(p.plan_qty) || 0;
        t.packed += Math.min(Number(p.scanned_qty) || 0, Number(p.plan_qty) || 0);
        t.running += p.status === 'RUNNING' ? 1 : 0;
        return t;
      }, { planned: 0, packed: 0, running: 0, plans: plans.length });

      res.json({ ok: true, data: { date: day, days, factory_id: fid, factories, rows, plans, totals, waiting, waiting_total: waitingTotal } });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Live screen (packing_live.html) ---------------- */

  app.get('/api/packing/live', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const now = Date.now();
      const { day, startMs } = live.istDay(now);
      const fid = readFactory(req);
      const boxFid = serverFactoryId() || fid;
      const stations = await stationRows(fid);
      const plans = await planDetails(`
        WHERE UPPER(COALESCE(p.status, '')) NOT IN ('ARCHIVED', 'CANCELLED')
          AND ((p.start_time < ($1::date + 1) AND COALESCE(p.end_time, p.start_time) >= $1::date)
               OR (UPPER(COALESCE(p.status, '')) = 'RUNNING' AND p.start_time >= $1::date - ${OPEN_PLAN_DAYS} AND p.start_time < ($1::date + 1)))
          AND ($2::int IS NULL OR p.factory_id = $2)`, [day, fid]);
      const scans = await live.scanFigures(pool, startMs, fid);
      const crewNow = await require('./registerPackingCrewRoutes').crewNow(pool, serverFactoryId() || fid, now);
      const crewInUse = crewNow.size > 0;

      const known = new Set(stations.map(s => s.name.toLowerCase()));
      const oldTables = [...new Set(plans.map(p => p.table_id).filter(t => t && !known.has(String(t).toLowerCase())))].sort();
      const rows = [
        ...stations.map(s => ({ name: s.name, persons: s.persons, is_station: true })),
        ...oldTables.map(t => ({ name: t, persons: null, is_station: false }))
      ];
      const tiles = [];
      for (const row of rows) {
        const key = row.name.toLowerCase();
        const own = plans.filter(p => String(p.table_id || '').toLowerCase() === key);
        const lock = await openLockFor(pool, row.name);
        tiles.push(live.stationTile(row, own, scans.get(key), lock, now, crewInUse ? (crewNow.get(key) || { n: 0, names: [] }) : null));
      }

      let store = null;
      try {
        await packingBoxes.ensurePackingBoxSchema(pool);
        const { alertDays } = require('./registerPackingDispatchRoutes');
        store = await live.storeFigures(pool, boxFid, startMs, await alertDays(pool, boxFid));
        for (const t of tiles) t.waiting_store = store.waiting_by_station[t.name.toLowerCase()] || 0;
        delete store.waiting_by_station;
      } catch (e) { console.warn('[Packing live] store figures failed:', e.message); }

      const alerts = live.alertsOf(tiles, store || { waiting_old: 0, old_stock_units: 0 });
      /* step 11: an earlier day a station worked on and nobody closed */
      try {
        const dayClose = require('./registerPackingDayCloseRoutes');
        await dayClose.ensureDayCloseSchema(pool);
        const open = await dayClose.unclosedDays(pool, serverFactoryId() || fid, stations.map(s => s.name), now);
        for (const o of open.slice(0, 12)) {
          alerts.push({ level: 'warning', kind: 'day_not_closed', station: o.station, day: o.day, text: `${o.station}: ${o.day} not closed. Close it on the Packing Plan board.` });
        }
      } catch (e) { console.warn('[Packing live] day close check failed:', e.message); }

      res.json({
        ok: true,
        data: {
          date: day,
          now: new Date(now).toISOString(),
          in_shift: live.inShift(now),
          minutes_left: Math.round(live.minutesLeftToday(now)),
          idle_min: live.IDLE_MIN,
          stations: tiles,
          totals: live.totalsOf(tiles),
          store,
          alerts
        }
      });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Scan figures (scanning pages and scanning dashboard) ---------------- */

  /* Per open plan: wall-clock times (the raw TIMESTAMPs shift with the server's time zone),
     good scans today and in the last hour, wrong scans in the last hour, seconds since the
     last good scan today, and good scans per minute over the last 15 minutes (0 = now). */
  app.get('/api/packing/scan-stats', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const fid = readFactory(req);
      const { startMs } = live.istDay(Date.now());
      const dayStart = new Date(startMs).toISOString();
      const plans = (await pool.query(`
        SELECT id, to_char(start_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS start_local,
               to_char(end_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS end_local
          FROM assembly_plans
         WHERE (UPPER(status) IN ('PLANNED', 'RUNNING') OR start_time::date >= CURRENT_DATE)
           AND UPPER(COALESCE(status, '')) NOT IN ('DONE', 'ARCHIVED', 'CANCELLED')
           AND start_time >= CURRENT_DATE - INTERVAL '14 days'
           AND ($1::int IS NULL OR factory_id = $1)`, [fid])).rows;
      const ids = plans.map(p => p.id);
      const out = {};
      for (const p of plans) out[p.id] = { start_local: p.start_local, end_local: p.end_local, today: 0, hour: 0, wrong_hour: 0, last_sec: null, per_min: {} };
      const counts = await pool.query(`
        SELECT plan_id,
               COUNT(*) FILTER (WHERE is_match AND "timestamp" >= $2::timestamptz)::int AS today,
               COUNT(*) FILTER (WHERE is_match AND "timestamp" > NOW() - INTERVAL '1 hour')::int AS hour,
               COUNT(*) FILTER (WHERE NOT is_match AND "timestamp" > NOW() - INTERVAL '1 hour')::int AS wrong_hour,
               EXTRACT(EPOCH FROM NOW() - MAX("timestamp") FILTER (WHERE is_match AND "timestamp" >= $2::timestamptz))::int AS last_sec
          FROM assembly_scans
         WHERE plan_id = ANY($1::int[]) AND "timestamp" >= LEAST($2::timestamptz, NOW() - INTERVAL '1 hour')
         GROUP BY plan_id`, [ids, dayStart]);
      for (const c of counts.rows) Object.assign(out[c.plan_id], { today: c.today, hour: c.hour, wrong_hour: c.wrong_hour, last_sec: c.last_sec === null ? null : Math.max(0, c.last_sec) });
      const mins = await pool.query(`
        SELECT plan_id, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM NOW() - "timestamp") / 60))::int AS m, COUNT(*)::int AS n
          FROM assembly_scans
         WHERE plan_id = ANY($1::int[]) AND is_match AND "timestamp" > NOW() - INTERVAL '15 minutes'
         GROUP BY 1, 2`, [ids]);
      for (const r of mins.rows) out[r.plan_id].per_min[r.m] = r.n;
      /* the day's total counts finished jobs too */
      const all = (await pool.query(`
        SELECT COUNT(*) FILTER (WHERE is_match)::int AS today,
               COUNT(*) FILTER (WHERE is_match AND "timestamp" > NOW() - INTERVAL '1 hour')::int AS hour,
               COUNT(*) FILTER (WHERE NOT is_match AND "timestamp" > NOW() - INTERVAL '1 hour')::int AS wrong_hour
          FROM assembly_scans WHERE "timestamp" >= $1::timestamptz
           AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM assembly_plans p WHERE p.id = assembly_scans.plan_id AND p.factory_id = $2))`, [dayStart, fid])).rows[0];
      res.json({ ok: true, data: { plans: out, totals: all } });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Station screen ---------------- */

  app.get('/api/packing/station-screen', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const fid = readFactory(req);
      const stations = await stationRows(fid);
      const name = clean(req.query.station, 80);
      if (!name) return res.json({ ok: true, data: { stations, station: null } });

      const station = stations.find(s => s.name.toLowerCase() === name.toLowerCase()) || null;
      const plans = await planDetails(`
        WHERE LOWER(p.table_id) = LOWER($1)
          AND UPPER(COALESCE(p.status, '')) NOT IN ('ARCHIVED', 'CANCELLED', 'DONE')
          AND p.start_time >= CURRENT_DATE - ${OPEN_PLAN_DAYS}
          AND ($2::int IS NULL OR p.factory_id = $2)`, [name, fid]);

      /* The screen shows one table at a time: the one asked for, else the one of the job running now.
         NO_TABLE stands for the station's plans with no table set. */
      const tableStatus = new Map();
      for (const p of plans) {
        const codes = parseCodes(p.tables);
        for (const c of codes.length ? codes : [NO_TABLE]) {
          if (p.status === 'RUNNING' || !tableStatus.has(c)) tableStatus.set(c, p.status === 'RUNNING' ? 'RUNNING' : 'PLANNED');
        }
      }
      const hasTables = [...tableStatus.keys()].some(c => c !== NO_TABLE);
      const asked = clean(req.query.table, 20).toUpperCase();
      const lead = plans.filter(p => p.status === 'RUNNING').pop() || plans[0] || null;
      const table = asked || (hasTables && lead ? parseCodes(lead.tables)[0] || NO_TABLE : '');
      const onTable = (p) => { const codes = parseCodes(p.tables); return !table || (table === NO_TABLE ? !codes.length : codes.includes(table)); };
      if (table && !tableStatus.has(table)) tableStatus.set(table, 'FREE');
      const tables = hasTables || table
        ? [...tableStatus].map(([code, status]) => ({ code, status })).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })) : [];
      const lineIds = table && table !== NO_TABLE ? [tableLineId(name, table), name] : [name];
      const line = await pool.query(
        `SELECT scanner_config FROM assembly_lines WHERE LOWER(line_id) = ANY($1::text[]) AND COALESCE(scanner_config, '') <> ''
          ORDER BY array_position($1::text[], LOWER(line_id)) LIMIT 1`, [lineIds.map(x => x.toLowerCase())]);

      const mine = plans.filter(onTable);
      const running = mine.filter(p => p.status === 'RUNNING');
      const current = running[running.length - 1] || mine[0] || null;
      const queue = mine.filter(p => !current || p.id !== current.id).slice(0, 6);

      let scans = [];
      if (current) {
        const s = await pool.query(
          `SELECT scanned_ean, is_match, to_char("timestamp" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
             FROM assembly_scans WHERE plan_id = $1 ORDER BY "timestamp" DESC LIMIT 12`, [current.id]);
        scans = s.rows;
      }
      const today = await pool.query(
        `SELECT COUNT(*)::int AS n FROM assembly_scans s JOIN assembly_plans p ON p.id = s.plan_id
          WHERE LOWER(p.table_id) = LOWER($1) AND s.is_match AND s."timestamp" >= date_trunc('day', NOW())
            AND ($2::int IS NULL OR p.factory_id = $2)`, [name, fid]);
      const finished = await pool.query(
        `SELECT p.id, p.item_name, p.plan_qty, COALESCE(p.scanned_qty, 0)::int AS scanned_qty, p.finish_qty,
                to_char(p.finished_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS finished_local
           FROM assembly_plans p
          WHERE LOWER(p.table_id) = LOWER($1) AND UPPER(COALESCE(p.status, '')) = 'DONE'
            AND p.finished_at >= CURRENT_DATE
            AND ($2::int IS NULL OR p.factory_id = $2)
            AND ($3::text IS NULL OR $3 = ANY(${codesSql('p.tables')}))
          ORDER BY p.finished_at DESC LIMIT 5`, [name, fid, table ? (table === NO_TABLE ? '' : table) : null]);
      const lock = await openLockFor(pool, name);
      const crewMap = await require('./registerPackingCrewRoutes').crewNow(pool, serverFactoryId() || fid);
      const crew = crewMap.get(name.toLowerCase()) || { n: 0, names: [] };
      let box = null, labels = [], pendingLabels = 0, waitingStore = 0;
      try {
        await packingBoxes.ensurePackingBoxSchema(pool);
        if (current) box = await packingBoxes.boxState(pool, current);
        labels = await packingBoxes.recentLabels(pool, name);
        pendingLabels = await packingBoxes.pendingCount(pool, name);
        waitingStore = await require('./registerPackingHandoverRoutes').waitingCount(pool, name);
      } catch (e) { console.warn('[Packing] box state failed:', e.message); }

      res.json({
        ok: true,
        data: {
          stations,
          station: station || { name, persons: null, scanner: '', is_old_table: true },
          scanner: (line.rows[0] && line.rows[0].scanner_config) || (station && station.scanner) || '',
          table,
          tables,
          current,
          queue,
          scans,
          finished_today: finished.rows,
          packed_today: today.rows[0].n,
          lock,
          pins_enabled: await pinsEnabled(pool),
          box,
          labels,
          pending_labels: pendingLabels,
          waiting_store: waitingStore,
          auto_print: station ? station.auto_print_labels !== false : true,
          crew,
          crew_in_use: crewMap.size > 0
        }
      });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Start / finish a job ---------------- */

  async function loadPlan(id) {
    const r = await pool.query('SELECT * FROM assembly_plans WHERE id = $1', [id]);
    return r.rows[0] || null;
  }

  /* The plan of the request, or null after answering 404 / 409 (a plan of another factory). */
  async function planForChange(req, res) {
    const plan = await loadPlan(parseInt(req.params.id, 10));
    if (!plan) { res.status(404).json({ ok: false, error: 'Plan not found.' }); return null; }
    if (isOtherFactory(plan, readFactory(req))) { res.status(409).json({ ok: false, error: OTHER_FACTORY_MESSAGE }); return null; }
    return plan;
  }

  app.post('/api/packing/plans/:id/start', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const plan = await planForChange(req, res);
      if (!plan) return;
      /* the job on the same table stops: Done when its qty is packed, else back to Planned; other tables keep running */
      const stopped = await startPlan(pool, plan, { finishPacked: true, user: userOf(req) });
      res.json({ ok: true, stopped: stopped.length });
    } catch (err) { sendServerError(res, err); }
  });

  app.post('/api/packing/plans/:id/finish', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const plan = await planForChange(req, res);
      if (!plan) return;
      const qty = readFinishQty(req.body && req.body.finish_qty);
      if (qty === null) return res.status(400).json({ ok: false, error: 'Enter the finished qty (a whole number, 0 or more). If you see no box for it, refresh the page.' });
      if (req.body.edit) {
        /* correct the qty of a Done job; the finish time stays */
        const r = await pool.query(
          `UPDATE assembly_plans SET finish_qty = $2, finished_by = $3, updated_at = NOW()
            WHERE id = $1 AND UPPER(COALESCE(TRIM(status), '')) = 'DONE' RETURNING id`, [plan.id, qty, userOf(req)]);
        if (!r.rows.length) return res.status(409).json({ ok: false, error: 'This job is not finished. Finish it first.' });
        return res.json({ ok: true, finish_qty: qty });
      }
      /* one finish wins: a second screen finishing the same job must not overwrite the first qty */
      const fin = await pool.query(
        `UPDATE assembly_plans SET status = 'DONE', finished_at = LOCALTIMESTAMP, finished_by = $2, finish_qty = $3, updated_at = NOW()
          WHERE id = $1 AND UPPER(COALESCE(TRIM(status), '')) <> 'DONE' RETURNING id`,
        [plan.id, userOf(req), qty]);
      if (!fin.rows.length) return res.status(409).json({ ok: false, error: 'This job is already finished. Open it on the Packing Plan to change its finished qty.' });
      /* the last part box and part carton are closed with the job */
      let made = [];
      try { made = await packingBoxes.closeOpenBoxes(pool, plan, userOf(req)); } catch (e) { console.warn('[Packing] close boxes failed:', e.message); }
      res.json({ ok: true, boxes_made: made.length, finish_qty: qty });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Wrong-barcode unlock ---------------- */

  const attempts = new Map(); // station -> [timestamps of failed tries]
  app.post('/api/packing/unlock', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const station = clean(req.body && req.body.station, 80);
      const pin = String((req.body && req.body.pin) || '').trim();
      if (!station) return res.status(400).json({ ok: false, error: 'Station missing.' });
      const now = Date.now();
      const tries = (attempts.get(station) || []).filter(t => now - t < 60e3);
      if (tries.length >= 5) return res.status(429).json({ ok: false, error: 'Too many wrong PINs. Wait one minute.' });
      const fid = serverFactoryId() || readFactory(req);
      const lock = await openLockFor(pool, station, serverFactoryId());
      if (!lock) return res.json({ ok: true, already: true });
      const pins = await pool.query(
        'SELECT * FROM packing_supervisor_pins WHERE is_active AND factory_id IS NOT DISTINCT FROM $1', [fid]);
      const who = PIN_RE.test(pin) ? pins.rows.find(p => pinMatches(pin, p)) : null;
      if (!who) {
        tries.push(now); attempts.set(station, tries);
        return res.status(403).json({ ok: false, error: 'Wrong PIN.' });
      }
      attempts.delete(station);
      const by = who.display_name ? `${who.display_name} (${who.username})` : who.username;
      await pool.query(
        `UPDATE packing_lock_events SET unlocked_at = NOW(), unlocked_by = $3, updated_at = NOW()
          WHERE table_id = $1 AND unlocked_at IS NULL AND factory_id IS NOT DISTINCT FROM $2`,
        [station, serverFactoryId(), by]);
      res.json({ ok: true, unlocked_by: by });
    } catch (err) { sendServerError(res, err); }
  });

  /* ---------------- Supervisor PINs (MAIN only) ---------------- */

  function requirePinWriter(req, res) {
    if (isLocalServer()) {
      res.status(403).json({ ok: false, error: 'Supervisor PINs are set on the MAIN server. This factory server receives them via sync.' });
      return null;
    }
    if (!req.auth) { res.status(401).json({ ok: false, error: 'Please log in again.' }); return null; }
    if (!canEditMasters(req.auth)) { res.status(403).json({ ok: false, error: 'Masters edit permission required.' }); return null; }
    const factoryId = readFactory(req);
    if (!factoryId) { res.status(400).json({ ok: false, error: 'Select one factory first. PINs are kept per factory.' }); return null; }
    return { user: userOf(req) || 'system', factoryId };
  }

  app.get('/api/packing/pins', async (req, res) => {
    try {
      if (!requireUser(req, res)) return;
      await ensureTables();
      const fid = readFactory(req);
      const r = await pool.query(
        `SELECT id, factory_id, username, display_name, is_active, updated_by,
                to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'DD-Mon-YYYY HH24:MI') AS updated
           FROM packing_supervisor_pins
          WHERE is_active AND ($1::int IS NULL OR factory_id = $1)
          ORDER BY LOWER(username)`, [fid]);
      res.json({ ok: true, data: r.rows, can_edit: !isLocalServer() && canEditMasters(req.auth) });
    } catch (err) { sendServerError(res, err); }
  });

  app.post('/api/packing/pins', async (req, res) => {
    try {
      const w = requirePinWriter(req, res); if (!w) return;
      await ensureTables();
      const username = clean(req.body && req.body.username, 60);
      const displayName = clean(req.body && req.body.display_name, 80);
      const pin = String((req.body && req.body.pin) || '').trim();
      if (!username) return res.status(400).json({ ok: false, error: 'Enter the supervisor\'s user name.' });
      if (!PIN_RE.test(pin)) return res.status(400).json({ ok: false, error: 'PIN must be 4 to 6 digits.' });
      const others = await pool.query(
        'SELECT * FROM packing_supervisor_pins WHERE is_active AND factory_id = $1 AND LOWER(username) <> LOWER($2)', [w.factoryId, username]);
      if (others.rows.some(p => pinMatches(pin, p))) {
        return res.status(409).json({ ok: false, error: 'Another supervisor already uses this PIN. Choose a different one.' });
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const r = await pool.query(
        `INSERT INTO packing_supervisor_pins (factory_id, username, display_name, pin_salt, pin_hash, is_active, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, $6)
         ON CONFLICT (COALESCE(factory_id, 0), LOWER(username))
         DO UPDATE SET display_name = EXCLUDED.display_name, pin_salt = EXCLUDED.pin_salt, pin_hash = EXCLUDED.pin_hash,
                       is_active = TRUE, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         RETURNING id, username, display_name`,
        [w.factoryId, username, displayName, salt, hashPin(pin, salt), w.user]);
      res.json({ ok: true, data: r.rows[0] });
    } catch (err) { sendServerError(res, err); }
  });

  app.delete('/api/packing/pins/:id', async (req, res) => {
    try {
      const w = requirePinWriter(req, res); if (!w) return;
      await ensureTables();
      const r = await pool.query(
        `UPDATE packing_supervisor_pins SET is_active = FALSE, updated_by = $3, updated_at = NOW()
          WHERE id = $1 AND factory_id = $2 RETURNING id`, [parseInt(req.params.id, 10), w.factoryId, w.user]);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'PIN not found in this factory.' });
      res.json({ ok: true });
    } catch (err) { sendServerError(res, err); }
  });
}

module.exports = {
  registerPackingFloorRoutes,
  ensurePackingFloorSchema,
  lockStationForWrongScan,
  openLockFor,
  pinsEnabled,
  readFinishQty,
  hashPin,
  pinMatches,
  serverFactoryId
};
