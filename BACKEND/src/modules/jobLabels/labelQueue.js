'use strict';

/**
 * QC label print queue (DPR > Print STD Label).
 *
 * A QC check puts its labels in the queue as QUEUED; nothing prints. The JMS Supervisor
 * opens std_label_print.html, picks the lines and presses Print: the jobs become PENDING
 * in line > machine > hour order (batch_no, print_seq), and the label PC
 * (qc_label_station.html) prints the PENDING ones in that order - or the factory server
 * itself does, when an Admin set its network or USB printer (directPrinter.js).
 *
 *   QUEUED -> PENDING -> PRINTING -> PRINTED | FAILED        QUEUED -> CANCELLED
 *
 * PENDING keeps its old meaning ("the label PC may print it"), so a label PC that still
 * has the old page open can never print a label the supervisor did not release.
 *
 * Tables here are local to the server the QC phones and the label PC use; they do not
 * sync. The labels themselves are in job_card_label_print_log, which does.
 */

const crypto = require('crypto');
const { getRequestUsername, getFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');
const accessEngine = require('../access/accessEngine');
const direct = require('./directPrinter');
const usb = require('./usbPrinter');
const { stampJobs } = require('./labelStamp');
const missed = require('./missedLabels');
const { ensurePrintHistory, withHistory, printedToday, dailyReport } = require('./printHistory');

const RIGHT = 'dpr.std_label_print';
const STALE_SQL = `(j.status = 'PRINTING' AND j.claimed_at < NOW() - INTERVAL '3 minutes' - COALESCE(j.label_count, 0) * INTERVAL '1 second')`;

const fid = (req) => { const f = Number(getFactoryId(req)); return Number.isInteger(f) && f > 0 ? f : null; };
const isAdmin = (auth) => !!auth && ['admin', 'superadmin'].includes(String(auth.role || '').toLowerCase());
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** Whole ids only, no repeats. */
function idList(v, max = 1000) {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, max);
}

// ---- schema ----
const SCHEMA_SQL = `
  SELECT pg_advisory_xact_lock(hashtext('label_queue_schema'));
  CREATE TABLE IF NOT EXISTS label_print_jobs (
    id SERIAL PRIMARY KEY, factory_id INTEGER, line TEXT, machine TEXT, qc_status TEXT,
    label_count INTEGER, labels JSONB, source TEXT, requested_by TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING', printed_by TEXT, claimed_at TIMESTAMPTZ,
    printed_at TIMESTAMPTZ, error TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
  ALTER TABLE label_print_jobs
    ADD COLUMN IF NOT EXISTS dpr_entry_id INTEGER,
    ADD COLUMN IF NOT EXISTS dpr_date DATE,
    ADD COLUMN IF NOT EXISTS shift TEXT,
    ADD COLUMN IF NOT EXISTS hour_slot TEXT,
    ADD COLUMN IF NOT EXISTS carry_log_id INTEGER,
    ADD COLUMN IF NOT EXISTS batch_no BIGINT,
    ADD COLUMN IF NOT EXISTS print_seq INTEGER,
    ADD COLUMN IF NOT EXISTS separator JSONB,
    ADD COLUMN IF NOT EXISTS released_by TEXT,
    ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;
  CREATE INDEX IF NOT EXISTS idx_label_print_jobs_pending ON label_print_jobs (factory_id, status, id);
  CREATE INDEX IF NOT EXISTS idx_label_print_jobs_entry ON label_print_jobs (dpr_entry_id);
  CREATE TABLE IF NOT EXISTS qc_label_carry (
    carry_key TEXT PRIMARY KEY, factory_id INTEGER, order_no TEXT, jc_no TEXT, plan_id TEXT,
    colour TEXT, qc_status TEXT, qty INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW());
  CREATE TABLE IF NOT EXISTS qc_label_carry_log (
    id SERIAL PRIMARY KEY, carry_key TEXT, dpr_entry_id INTEGER, qc_status TEXT, qty INTEGER,
    carry_in INTEGER, labels INTEGER, carry_left INTEGER, created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
  CREATE INDEX IF NOT EXISTS idx_qc_label_carry_log_entry ON qc_label_carry_log (dpr_entry_id, qc_status);
  CREATE TABLE IF NOT EXISTS label_print_devices (
    id SERIAL PRIMARY KEY, factory_id INTEGER, name TEXT, key_hash TEXT UNIQUE NOT NULL,
    created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), last_seen_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ);
  CREATE TABLE IF NOT EXISTS label_queue_settings (
    factory_id INTEGER PRIMARY KEY, auto_queue BOOLEAN, station_seen_at TIMESTAMPTZ, station_name TEXT,
    updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW());
`;
// Changes whenever SCHEMA_SQL does, so a new column still reaches every server once.
const SCHEMA_MARK = `label-queue-schema:${hashKey(SCHEMA_SQL)}`;

/**
 * ALTER TABLE needs an exclusive lock even when every column already exists. During the
 * 30-minute backup (pg_dump) it waits for the whole dump, and every label query then
 * queues behind it. So the DDL runs once per schema version, remembered as the table's
 * comment; every later boot only reads that comment.
 */
async function applySchema(pool) {
  const { rows } = await pool.query(`SELECT obj_description(to_regclass('label_print_jobs'), 'pg_class') AS mark`);
  if (rows[0] && rows[0].mark === SCHEMA_MARK) return;
  await pool.query(`${SCHEMA_SQL}
    COMMENT ON TABLE label_print_jobs IS '${SCHEMA_MARK}';`);
}

const readyByPool = new WeakMap();
function ensureLabelQueueSchema(pool) {
  let p = readyByPool.get(pool);
  if (!p) {
    p = applySchema(pool).then(() => ensurePrintHistory(pool)).catch((e) => { readyByPool.delete(pool); throw e; });
    readyByPool.set(pool, p);
  }
  return p;
}

// ---- order ----
/** Hour of the production day: 07 is first, 06 (next morning) last. */
function hourRank(slot) {
  const h = parseInt(String(slot || ''), 10);
  return Number.isInteger(h) ? (h + 24 - 7) % 24 : 99;
}
/** Line > machine number > production day and hour > the order QC checked them. */
function sortJobs(jobs, machineOrder) {
  return [...jobs].sort((a, b) => machineOrder(a.machine, b.machine)
    || String(a.dpr_date || '').localeCompare(String(b.dpr_date || ''))
    || hourRank(a.hour_slot) - hourRank(b.hour_slot)
    || a.id - b.id);
}

/** Put a separator label in front of each machine's first job. */
function withSeparators(jobs) {
  const totals = new Map();
  jobs.forEach((j) => totals.set(j.machine, (totals.get(j.machine) || 0) + (Number(j.label_count) || 0)));
  let last;
  return jobs.map((j) => {
    const first = j.machine !== last;
    last = j.machine;
    return { ...j, separator: first ? { separator: true, line: j.line || '', machine_name: j.machine || '', labels: totals.get(j.machine) } : null };
  });
}

// ---- taking labels back ----
/**
 * Undo label issues that never reached paper: their rows in the label log stop counting
 * against the plan qty (source = NULL; the row stays and syncs as cancelled) and the
 * pieces carried between boxes go back to what they were before the check.
 */
/** Returns the pieces that could not be given back: they are on a later label that stays. */
async function undoIssue(client, { labels, carryLogId, reason }) {
  const list = Array.isArray(labels) ? labels : [];
  const uids = list.map((l) => l && l.label_uid).filter(Boolean);
  if (uids.length) {
    await client.query(
      `UPDATE job_card_label_print_log SET source = NULL, print_reason = $2, printed_at = NOW() WHERE label_uid = ANY($1::text[])`,
      [uids, `Cancelled: ${clean(reason, 200)}`]);
  }
  if (!carryLogId) return 0;
  const log = (await client.query('DELETE FROM qc_label_carry_log WHERE id = $1 RETURNING carry_key, qty', [carryLogId])).rows[0];
  if (!log) return 0;
  const onLabels = list.reduce((s, l) => s + (Number(l && l.label_qty) || 0), 0);
  const had = Number((await client.query('SELECT qty FROM qc_label_carry WHERE carry_key = $1 FOR UPDATE', [log.carry_key])).rows[0]?.qty) || 0;
  const left = had + Math.round(onLabels - (Number(log.qty) || 0));
  await client.query('UPDATE qc_label_carry SET qty = $2, updated_at = NOW() WHERE carry_key = $1', [log.carry_key, Math.max(0, left)]);
  return Math.max(0, -left);
}

/**
 * Cancel QUEUED jobs (never released ones). where/params pick them; j = the job row.
 * Newest first: a check's left-over pieces go into the next label, so going back in any
 * other order would count pieces twice. then(client, rows) runs in the same transaction.
 */
async function cancelQueued(pool, where, params, { reason, by, then }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const n = params.length;
    const { rows } = await client.query(
      `UPDATE label_print_jobs j SET status = 'CANCELLED', error = $${n + 1}, printed_by = $${n + 2}
        WHERE j.status = 'QUEUED' AND (${where}) RETURNING j.id, j.labels, j.carry_log_id, j.dpr_entry_id, j.qc_status, j.requested_by, j.factory_id`,
      [...params, clean(reason, 300), clean(by, 100) || null]);
    rows.sort((a, b) => b.id - a.id);
    for (const j of rows) j.short = await undoIssue(client, { labels: j.labels, carryLogId: j.carry_log_id, reason });
    if (then && rows.length) await then(client, rows);
    await client.query('COMMIT');
    return rows.length;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * A check changed (verified again, held, rejected): take back what it queued with these
 * QC statuses. Labels already released or printed stay. A check that only carried pieces
 * (no label) is undone too, so its pieces are not counted twice.
 */
async function undoEntry(pool, entryId, qcStatuses, { reason, by }) {
  const n = await cancelQueued(pool, 'j.dpr_entry_id = $1 AND j.qc_status = ANY($2::text[])', [entryId, qcStatuses], { reason, by });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT id FROM qc_label_carry_log WHERE dpr_entry_id = $1 AND qc_status = ANY($2::text[]) AND COALESCE(labels, 0) = 0 FOR UPDATE',
      [entryId, qcStatuses]);
    for (const r of rows) await undoIssue(client, { labels: [], carryLogId: r.id, reason });
    await client.query('COMMIT');
    return n + rows.length;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Queued labels of DPR entries that were deleted since must not print. */
function sweepDeletedEntries(pool, factoryId) {
  return cancelQueued(pool,
    `j.dpr_entry_id IS NOT NULL AND ($1::int IS NULL OR j.factory_id = $1 OR j.factory_id IS NULL)
     AND NOT EXISTS (SELECT 1 FROM dpr_hourly d WHERE d.id = j.dpr_entry_id AND COALESCE(d.is_deleted, false) = false)`,
    [factoryId], { reason: 'DPR entry was deleted', by: 'System' });
}

/** Queued labels of moulds switched to "SFG Label Print = No" since must not print. */
function sweepNoLabelMoulds(pool, factoryId) {
  return cancelQueued(pool,
    `($1::int IS NULL OR j.factory_id = $1 OR j.factory_id IS NULL)
     AND EXISTS (SELECT 1 FROM moulds m
                  WHERE m.sfg_label_print = 'No' AND TRIM(m.mould_number) = TRIM(j.labels->0->>'mould_no')
                    AND (m.factory_id = j.factory_id OR m.factory_id IS NULL OR j.factory_id IS NULL))`,
    [factoryId], { reason: 'SFG label printing is set to No in Mould Master', by: 'System' });
}

// ---- settings ----
/**
 * Does Verify put labels in the queue by itself? The switch on the page decides; until
 * someone sets it, only factories that already print QC labels do (elsewhere the queued
 * labels would use up the plan qty with nobody printing them).
 */
async function autoQueueOn(pool, factoryId) {
  await ensureLabelQueueSchema(pool);
  const { rows } = await pool.query(
    `SELECT (SELECT auto_queue FROM label_queue_settings WHERE factory_id = $1) AS setting,
            EXISTS (SELECT 1 FROM label_print_jobs WHERE COALESCE(factory_id, 0) = $1)
              OR EXISTS (SELECT 1 FROM label_print_devices WHERE COALESCE(factory_id, 0) = $1 AND revoked_at IS NULL) AS used`,
    [factoryId || 0]);
  return rows[0].setting === null ? rows[0].used : rows[0].setting;
}

/** The machine's line from Machine Master (never the line the QC person logged in with). */
async function machineLine(pool, machine, factoryId) {
  const { rows } = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(line), ''), NULLIF(TRIM(building), '')) AS line FROM machines
      WHERE machine = $1 ORDER BY (factory_id = $2) DESC NULLS LAST, id LIMIT 1`, [machine, factoryId || null]);
  return rows[0]?.line || null;
}

/** Add one issue (issueJobLabels' result) to the queue. */
async function enqueue(pool, { labels, carryLogId, entry, qcStatus, by, factoryId }) {
  await ensureLabelQueueSchema(pool);
  const line = (await machineLine(pool, entry.machine, factoryId)) || clean(entry.line, 50) || null;
  const { rows } = await pool.query(
    `INSERT INTO label_print_jobs (factory_id, line, machine, qc_status, label_count, labels, source, requested_by, status,
                                   dpr_entry_id, dpr_date, shift, hour_slot, carry_log_id)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,'qc',$7,'QUEUED',$8,$9,$10,$11,$12) RETURNING id`,
    [factoryId || null, line, entry.machine, qcStatus, labels.length,
      JSON.stringify(labels.map(({ qr_payload, ...l }) => l)), by, entry.id || null, entry.dpr_date || null,
      entry.shift || null, entry.hour_slot || null, carryLogId || null]);
  return rows[0].id;
}

// ---- routes ----
/**
 * deps: recheckStd() takes back labels whose STD changed (src/modules/sfgStd),
 * makeMachineOrder(rows), printPartBox({ carryKey, by, factoryId }) from the label
 * routes (they own the plan-qty check). missed: what missedLabels.js needs.
 */
function registerLabelQueueRoutes(app, pool, deps) {
  const ensure = () => ensureLabelQueueSchema(pool);
  const printer = direct.startWorker(pool);
  const wrap = (where, fn) => async (req, res) => {
    try { await ensure(); await fn(req, res); } catch (e) {
      if (e && e.printStatus) return res.status(e.printStatus).json({ ok: false, error: e.message });
      console.error(where, e);
      sendServerError(res, e);
    }
  };

  async function canPrint(req) {
    if (!req.auth || !req.auth.username) return false;
    const { rows } = await pool.query(
      `SELECT u.username, u.role_code, r.label AS role_label FROM users u LEFT JOIN roles r ON r.code = u.role_code
        WHERE u.username = $1 LIMIT 1`, [req.auth.username]);
    return !!rows[0] && accessEngine.hasRight(rows[0], RIGHT);
  }
  const needPrint = async (req, res) => {
    if (await canPrint(req)) return true;
    res.status(403).json({ ok: false, error: 'You do not have the right to print STD labels. Ask Admin to tick "Print STD labels" in User Management.' });
    return false;
  };
  const needAdmin = (req, res) => {
    if (isAdmin(req.auth)) return true;
    res.status(403).json({ ok: false, error: 'Only an Admin can do this.' });
    return false;
  };
  async function machineOrderFor(factoryId) {
    const { rows } = await pool.query(
      `SELECT machine, line, building FROM machines WHERE ($1::int IS NULL OR factory_id = $1 OR factory_id IS NULL)`, [factoryId]);
    return deps.makeMachineOrder(rows);
  }

  const JOB_COLS = `j.id, j.line, j.machine, j.qc_status, j.label_count, j.status, j.error, j.requested_by, j.printed_by,
    j.created_at, j.released_by, j.released_at, j.printed_at, j.dpr_date::text AS dpr_date, j.shift, j.hour_slot,
    j.batch_no, j.print_seq, ${STALE_SQL} AS stale,
    j.labels->0->>'jc_no' AS jc_no, j.labels->0->>'item_name' AS item_name, j.labels->0->>'colour' AS colour,
    (SELECT COALESCE(SUM((l->>'label_qty')::numeric), 0) FROM jsonb_array_elements(j.labels) l) AS pcs`;

  // Everything the Print STD Label page shows.
  app.get('/api/label-queue', wrap('/api/label-queue', async (req, res) => {
    const f = fid(req);
    await sweepDeletedEntries(pool, f);
    await sweepNoLabelMoulds(pool, f);
    const inFactory = '($1::int IS NULL OR j.factory_id = $1 OR j.factory_id IS NULL)';
    const [queued, recent, parts, settings, devices, order, may, auto, today] = await Promise.all([
      pool.query(`SELECT ${JOB_COLS} FROM label_print_jobs j WHERE ${inFactory} AND j.status = 'QUEUED' ORDER BY j.id LIMIT 3000`, [f]),
      pool.query(`SELECT ${JOB_COLS} FROM label_print_jobs j
                   WHERE ${inFactory} AND j.status <> 'QUEUED'
                     AND (j.status IN ('PENDING', 'PRINTING') OR COALESCE(j.printed_at, j.released_at, j.created_at) > NOW() - INTERVAL '2 days')
                   ORDER BY (j.status IN ('PENDING', 'PRINTING', 'FAILED')) DESC, COALESCE(j.printed_at, j.released_at, j.created_at) DESC, j.id DESC LIMIT 400`, [f]),
      pool.query(`SELECT c.carry_key, c.jc_no, c.order_no, c.colour, c.qc_status, c.qty, c.updated_at, d.machine,
                         COALESCE(NULLIF(TRIM(m.line), ''), NULLIF(TRIM(m.building), ''), d.line) AS line
                    FROM qc_label_carry c
                    JOIN LATERAL (SELECT l.dpr_entry_id FROM qc_label_carry_log l
                                   WHERE l.carry_key = c.carry_key AND l.dpr_entry_id IS NOT NULL ORDER BY l.id DESC LIMIT 1) l ON true
                    JOIN dpr_hourly d ON d.id = l.dpr_entry_id
                    LEFT JOIN LATERAL (SELECT line, building FROM machines m0 WHERE m0.machine = d.machine
                                        ORDER BY (m0.factory_id = c.factory_id) DESC NULLS LAST LIMIT 1) m ON true
                   WHERE c.qty > 0 AND ($1::int IS NULL OR c.factory_id = $1 OR c.factory_id IS NULL)
                     AND c.updated_at > NOW() - INTERVAL '7 days'
                   ORDER BY c.updated_at DESC LIMIT 300`, [f]),
      pool.query(`SELECT station_name, station_seen_at, station_seen_at > NOW() - INTERVAL '45 seconds' AS online
                    FROM label_queue_settings WHERE $1::int IS NULL OR factory_id = $1 ORDER BY station_seen_at DESC NULLS LAST LIMIT 1`, [f]),
      isAdmin(req.auth)
        ? pool.query(`SELECT id, name, created_by, created_at, last_seen_at FROM label_print_devices
                       WHERE revoked_at IS NULL AND ($1::int IS NULL OR factory_id = $1 OR factory_id IS NULL) ORDER BY id`, [f])
        : { rows: [] },
      machineOrderFor(f),
      canPrint(req),
      autoQueueOn(pool, f),
      printedToday(pool, f)
    ]);
    const st = settings.rows[0] || {};
    const here = direct.isFactoryServer();
    const p = here ? await direct.getPrinter(pool, f) : null;
    const state = p && p.enabled ? await direct.stateFor(p) : null;
    res.json({
      ok: true,
      data: {
        queued: sortJobs(queued.rows, order),
        // still printing: in print order on top; the rest newest first
        recent: [
          ...recent.rows.filter((j) => ['PENDING', 'PRINTING'].includes(j.status))
            .sort((x, y) => (Number(x.batch_no) || 0) - (Number(y.batch_no) || 0) || (x.print_seq || x.id) - (y.print_seq || y.id)),
          ...recent.rows.filter((j) => !['PENDING', 'PRINTING'].includes(j.status))
        ],
        parts: parts.rows.sort((a, b) => order(a.machine, b.machine)),
        station: { online: st.online === true, name: st.station_name || null, seen_at: st.station_seen_at || null },
        factory_server: here,
        // the server prints by itself: no label PC needed
        printer: p ? { enabled: p.enabled, host: p.host, port: p.port, settings: p.settings, ok: !!(state && state.ok), text: state ? state.text : '' } : null,
        devices: devices.rows,
        auto_queue: auto,
        today,
        can_print: may,
        is_admin: isAdmin(req.auth)
      }
    });
  }));

  // Labels printed per day. ?from=YYYY-MM-DD&to=YYYY-MM-DD, at most 31 days.
  app.get('/api/label-queue/report', wrap('/api/label-queue/report', async (req, res) => {
    const f = fid(req);
    const dates = [req.query.from, req.query.to].map((v) => {
      const t = /^\d{4}-\d\d-\d\d$/.test(String(v)) ? Date.parse(`${v}T00:00:00Z`) : NaN;
      return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v ? t : NaN;
    });
    const days = (dates[1] - dates[0]) / 86400000 + 1;
    if (!(days >= 1)) return res.status(400).json({ ok: false, error: 'Choose a From date and a To date after it.' });
    if (days > 31) return res.status(400).json({ ok: false, error: 'Choose at most 31 days.' });
    const [rows, order] = await Promise.all([dailyReport(pool, f, req.query.from, req.query.to), machineOrderFor(f)]);
    rows.sort((a, b) => a.day.localeCompare(b.day) || order(a.machine, b.machine));
    res.json({ ok: true, data: { from: req.query.from, to: req.query.to, rows } });
  }));

  // Release the picked jobs to the label PC in line > machine > hour order.
  // Body: { ids: [..], separators: true, reprint: false }
  app.post('/api/label-queue/print', wrap('/api/label-queue/print', async (req, res) => {
    if (!(await needPrint(req, res))) return;
    const f = fid(req);
    const ids = idList(req.body?.ids, 3000);
    if (!ids.length) return res.status(400).json({ ok: false, error: 'Choose the labels to print.' });
    const reprint = req.body.reprint === true;
    await sweepDeletedEntries(pool, f);
    await sweepNoLabelMoulds(pool, f);
    if (deps.recheckStd) await deps.recheckStd();
    const order = await machineOrderFor(f);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // One release at a time: each gets its own batch number (two batches never mix), and
      // a second person pressing Print for the same labels finds nothing QUEUED.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('label_queue_print'))`);
      const { rows } = await client.query(
        `SELECT j.id, j.line, j.machine, j.label_count, j.dpr_date::text AS dpr_date, j.hour_slot FROM label_print_jobs j
          WHERE j.id = ANY($1::int[]) AND ($2::int IS NULL OR j.factory_id = $2 OR j.factory_id IS NULL)
            AND (($3::boolean AND (j.status IN ('PRINTED', 'FAILED') OR ${STALE_SQL})) OR (NOT $3::boolean AND j.status = 'QUEUED'))
          ORDER BY j.id FOR UPDATE`, [ids, f, reprint]);
      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ ok: false, error: 'These labels were already sent to the printer or cancelled. The list is refreshed.' });
      }
      let jobs = sortJobs(rows, order);
      if (req.body.separators !== false) jobs = withSeparators(jobs);
      const batch = Number((await client.query(`SELECT COALESCE(MAX(batch_no), 0) + 1 AS n FROM label_print_jobs`)).rows[0].n);
      await client.query(
        `UPDATE label_print_jobs j
            SET status = 'PENDING', batch_no = $1, print_seq = x.seq, separator = x.sep, released_by = $2, released_at = NOW(),
                claimed_at = NULL, error = NULL
           FROM jsonb_to_recordset($3::jsonb) AS x(id int, seq int, sep jsonb)
          WHERE j.id = x.id`,
        [batch, req.auth.username, JSON.stringify(jobs.map((j, i) => ({ id: j.id, seq: i + 1, sep: j.separator || null })))]);
      await client.query('COMMIT');
      printer.wake();
      res.json({
        ok: true,
        data: { batch_no: batch, jobs: jobs.length, labels: jobs.reduce((s, j) => s + (Number(j.label_count) || 0), 0), skipped: ids.length - jobs.length }
      });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }));

  // Take labels out of the queue; the plan qty gets them back.
  app.post('/api/label-queue/cancel', wrap('/api/label-queue/cancel', async (req, res) => {
    if (!(await needPrint(req, res))) return;
    const ids = idList(req.body?.ids, 3000);
    const reason = clean(req.body?.reason, 200);
    if (!ids.length) return res.status(400).json({ ok: false, error: 'Choose the labels to remove.' });
    if (!reason) return res.status(400).json({ ok: false, error: 'Type the reason.' });
    const n = await cancelQueued(pool, 'j.id = ANY($1::int[]) AND ($2::int IS NULL OR j.factory_id = $2 OR j.factory_id IS NULL)',
      [ids, fid(req)], { reason, by: req.auth.username });
    if (!n) return res.status(409).json({ ok: false, error: 'These labels are not waiting any more.' });
    res.json({ ok: true, data: { cancelled: n } });
  }));

  // Put a part-box label (pieces short of a full box) in the queue. Body: { carry_key }
  app.post('/api/label-queue/part-box', wrap('/api/label-queue/part-box', async (req, res) => {
    if (!(await needPrint(req, res))) return;
    const out = await deps.printPartBox({ carryKey: String(req.body?.carry_key || ''), by: req.auth.username, factoryId: fid(req) });
    res.json({ ok: true, data: out });
  }));

  // Hours whose labels were never made, and printed ones to print again.
  // ?from=YYYY-MM-DD&shift=Day|Night&to=YYYY-MM-DD&view=missed|printed
  const NOT_HERE = 'QC labels are made on your factory\'s own server. Open JMS there, then DPR > Print STD Label.';
  app.get('/api/label-queue/missed', wrap('/api/label-queue/missed', async (req, res) => {
    // Label jobs do not sync: on the main server every printed hour would look missed.
    if (!direct.isFactoryServer()) return res.status(400).json({ ok: false, error: NOT_HERE });
    const p = missed.period(req.query);
    if (p.error) return res.status(400).json({ ok: false, error: p.error });
    const f = fid(req);
    if (!f) return res.status(400).json({ ok: false, error: 'Choose one factory first (not All Factories).' });
    const order = await machineOrderFor(f);
    const sort = (rows) => sortJobs(rows, order);
    const data = req.query.view === 'printed'
      ? { rows: await missed.listPrinted(pool, JOB_COLS, sort, { factoryId: f, ...p }) }
      : await missed.listMissed(pool, { ...deps.missed, sort }, { factoryId: f, ...p });
    res.json({ ok: true, data: { ...p, ...data } });
  }));

  // Body: { units: [{ id: dpr entry, status: OK|HOLD|REWORK|REJECT }] }
  app.post('/api/label-queue/missed', wrap('/api/label-queue/missed', async (req, res) => {
    if (!(await needPrint(req, res))) return;
    if (!direct.isFactoryServer()) return res.status(400).json({ ok: false, error: NOT_HERE });
    const f = fid(req);
    if (!f) return res.status(400).json({ ok: false, error: 'Choose one factory first (not All Factories).' });
    const units = missed.unitList(req.body?.units);
    if (!units.length) return res.status(400).json({ ok: false, error: 'Choose the hours to add.' });
    if (units.length > missed.MAX_UNITS) return res.status(400).json({ ok: false, error: `At most ${missed.MAX_UNITS} hours at a time.` });
    const order = await machineOrderFor(f);
    res.json({ ok: true, data: await missed.addMissed(pool, { ...deps.missed, sort: (rows) => sortJobs(rows, order) }, { units, by: req.auth.username, factoryId: f }) });
  }));

  app.post('/api/label-queue/settings', wrap('/api/label-queue/settings', async (req, res) => {
    if (!needAdmin(req, res)) return;
    if (typeof req.body?.auto_queue !== 'boolean') return res.status(400).json({ ok: false, error: 'auto_queue must be true or false' });
    await pool.query(
      `INSERT INTO label_queue_settings (factory_id, auto_queue, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
       ON CONFLICT (factory_id) DO UPDATE SET auto_queue = EXCLUDED.auto_queue, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [fid(req) || 0, req.body.auto_queue, req.auth.username]);
    res.json({ ok: true });
  }));

  // The network or USB printer this factory server prints on by itself.
  // Body: { enabled, host, port, settings }
  const needFactoryServer = (req, res) => {
    if (!direct.isFactoryServer()) {
      res.status(400).json({ ok: false, error: 'The main server cannot reach a printer in the factory. Set this on the factory\'s own server.' });
      return null;
    }
    const f = fid(req);
    if (!f) res.status(400).json({ ok: false, error: 'Choose one factory first (not All Factories).' });
    return f;
  };
  app.post('/api/label-queue/printer', wrap('/api/label-queue/printer', async (req, res) => {
    if (!needAdmin(req, res)) return;
    const f = needFactoryServer(req, res);
    if (!f) return;
    const enabled = req.body?.enabled === true;
    const onUsb = usb.isUsb(req.body?.host);
    if (onUsb && !usb.idOf(req.body.host)) return res.status(400).json({ ok: false, error: 'Choose the USB printer from the list.' });
    const addr = onUsb ? { host: req.body.host, port: 9100 } : direct.cleanAddress(req.body?.host, req.body?.port);
    if (addr.error) return res.status(400).json({ ok: false, error: addr.error });
    // A receipt printer on USB would print our commands as text: take only one that answers like a label printer.
    if (onUsb && enabled) {
      const old = await direct.getPrinter(pool, f);
      if (!old || !old.enabled || old.host !== addr.host) {
        const st = await direct.readState(addr);
        if (st.off) return res.status(400).json({ ok: false, error: st.text });
      }
    }
    await direct.savePrinter(pool, f, { ...addr, enabled, settings: req.body.settings }, req.auth.username);
    printer.wake();
    res.json({ ok: true });
  }));

  // Printers on a USB cable of this server, for the Settings tab
  app.get('/api/label-queue/usb-printers', wrap('/api/label-queue/usb-printers', async (req, res) => {
    if (!needAdmin(req, res)) return;
    if (!needFactoryServer(req, res)) return;
    res.json({ ok: true, data: await usb.listPrinters() });
  }));

  // Body: { what: 'test' | 'calibrate' }, on the saved printer
  app.post('/api/label-queue/printer/test', wrap('/api/label-queue/printer/test', async (req, res) => {
    if (!needAdmin(req, res)) return;
    const f = needFactoryServer(req, res);
    if (!f) return;
    const p = await direct.getPrinter(pool, f);
    if (!p) return res.status(400).json({ ok: false, error: 'Save the printer first.' });
    try {
      await direct.sendTest(p, req.body?.what === 'calibrate' ? 'calibrate' : 'test');
      res.json({ ok: true });
    } catch (e) {
      res.status(502).json({ ok: false, error: e.message });
    }
  }));

  // Link a label PC: it gets a key that can only fetch and print released labels of this
  // factory, so nobody has to stay logged in on it. The key is shown once.
  app.post('/api/label-queue/devices', wrap('/api/label-queue/devices', async (req, res) => {
    if (!needAdmin(req, res)) return;
    const f = fid(req);
    if (!f) return res.status(400).json({ ok: false, error: 'Choose one factory first (not All Factories), then link this PC.' });
    const key = crypto.randomBytes(32).toString('hex');
    const name = clean(req.body?.name, 60) || 'Label PC';
    const { rows } = await pool.query(
      'INSERT INTO label_print_devices (factory_id, name, key_hash, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [f, name, hashKey(key), req.auth.username]);
    res.json({ ok: true, data: { id: rows[0].id, name, key } });
  }));

  app.post('/api/label-queue/devices/:id/remove', wrap('/api/label-queue/devices/remove', async (req, res) => {
    if (!needAdmin(req, res)) return;
    const [id] = idList([req.params.id]);
    if (!id) return res.status(400).json({ ok: false, error: 'Bad id' });
    const { rowCount } = await pool.query(
      `UPDATE label_print_devices SET revoked_at = NOW()
        WHERE id = $1 AND revoked_at IS NULL AND ($2::int IS NULL OR factory_id = $2)`, [id, fid(req)]);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'This label PC is not linked any more.' });
    res.json({ ok: true });
  }));

  // ---- label PC (qc_label_station.html): the PC's own key, or a logged-in user ----
  async function station(req, res) {
    const key = String(req.headers['x-label-key'] || '');
    if (key) {
      const { rows } = await pool.query(
        `SELECT id, name, factory_id FROM label_print_devices WHERE key_hash = $1 AND revoked_at IS NULL`, [hashKey(key)]);
      if (rows[0]) return { device: rows[0].id, name: rows[0].name, factoryId: rows[0].factory_id };
      res.status(401).json({ ok: false, code: 'LABEL_KEY', error: 'This PC is not linked any more. An Admin must link it again.' });
      return null;
    }
    if (req.auth && req.auth.username) return { device: null, name: getRequestUsername(req) || req.auth.username, factoryId: fid(req) };
    res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', error: 'Log in, or link this PC.' });
    return null;
  }

  const lastSeen = new Map();
  async function markSeen(s) {
    const k = `${s.factoryId || 0}|${s.device || ''}`;
    if (Date.now() - (lastSeen.get(k) || 0) < 10000) return;
    lastSeen.set(k, Date.now());
    if (s.device) await pool.query('UPDATE label_print_devices SET last_seen_at = NOW() WHERE id = $1', [s.device]);
    await pool.query(
      `INSERT INTO label_queue_settings (factory_id, station_seen_at, station_name) VALUES ($1, NOW(), $2)
       ON CONFLICT (factory_id) DO UPDATE SET station_seen_at = NOW(), station_name = EXCLUDED.station_name`, [s.factoryId || 0, s.name]);
  }

  // ?ready=1: this PC can print by itself right now (shown as "Label PC on" to the supervisor)
  app.get('/api/label-station/jobs', wrap('/api/label-station/jobs', async (req, res) => {
    const s = await station(req, res);
    if (!s) return;
    if (req.query.ready === '1') await markSeen(s);
    const [jobs, waiting] = await Promise.all([
      pool.query(
        `SELECT ${JOB_COLS} FROM label_print_jobs j
          WHERE ($1::int IS NULL OR j.factory_id = $1 OR j.factory_id IS NULL)
            AND (j.status IN ('PENDING', 'PRINTING') OR (j.status IN ('PRINTED', 'FAILED') AND COALESCE(j.released_at, j.created_at) > NOW() - INTERVAL '1 day'))
          ORDER BY (j.status IN ('PENDING', 'PRINTING')) DESC,
                   CASE WHEN j.status IN ('PENDING', 'PRINTING') THEN COALESCE(j.batch_no, 0) END,
                   CASE WHEN j.status IN ('PENDING', 'PRINTING') THEN COALESCE(j.print_seq, j.id) END,
                   COALESCE(j.printed_at, j.released_at, j.created_at) DESC, j.id DESC LIMIT 500`, [s.factoryId]),
      pool.query(`SELECT COALESCE(SUM(label_count), 0)::int AS n FROM label_print_jobs
                   WHERE status = 'QUEUED' AND ($1::int IS NULL OR factory_id = $1 OR factory_id IS NULL)`, [s.factoryId])
    ]);
    res.json({ ok: true, data: { jobs: jobs.rows, waiting: waiting.rows[0].n, linked: !!s.device, name: s.name, direct: await direct.isOn(pool, s.factoryId) } });
  }));

  // Take jobs to print, in print order. Only one label PC gets each; a job stuck in
  // PRINTING (PC closed mid-print) can be taken again.
  app.post('/api/label-station/claim', wrap('/api/label-station/claim', async (req, res) => {
    const s = await station(req, res);
    if (!s) return;
    // Two printers on one queue would mix the lines again.
    if (await direct.isOn(pool, s.factoryId)) return res.json({ ok: true, data: [] });
    const ids = idList(req.body?.ids, 200);
    const { rows } = await pool.query(
      `UPDATE label_print_jobs j SET status = 'PRINTING', printed_by = $2, claimed_at = NOW(), error = NULL
        WHERE j.id = ANY($1::int[]) AND ($3::int IS NULL OR j.factory_id = $3 OR j.factory_id IS NULL)
          AND (j.status = 'PENDING' OR ${STALE_SQL} OR ($4::boolean AND j.status = 'FAILED'))
        RETURNING j.id, j.batch_no, j.print_seq, j.labels, j.separator, j.dpr_date::text AS dpr_date`, [ids, s.name, s.factoryId, req.body?.retry === true]);
    rows.sort((a, b) => (Number(a.batch_no) || 0) - (Number(b.batch_no) || 0) || (a.print_seq || a.id) - (b.print_seq || b.id));
    res.json({ ok: true, data: await stampJobs(pool, rows) });
  }));

  app.post('/api/label-station/done', wrap('/api/label-station/done', async (req, res) => {
    const s = await station(req, res);
    if (!s) return;
    const ok = req.body?.ok === true;
    await pool.query(withHistory(
      `UPDATE label_print_jobs SET status = $2, printed_at = CASE WHEN $2 = 'PRINTED' THEN NOW() ELSE printed_at END, error = $3
        WHERE id = ANY($1::int[]) AND status = 'PRINTING' AND ($4::int IS NULL OR factory_id = $4 OR factory_id IS NULL)`),
      [idList(req.body?.ids, 200), ok ? 'PRINTED' : 'FAILED', ok ? null : clean(req.body?.error, 300) || 'Print failed', s.factoryId]);
    res.json({ ok: true });
  }));
}

module.exports = { registerLabelQueueRoutes, ensureLabelQueueSchema, enqueue, undoEntry, cancelQueued, autoQueueOn, sortJobs, withSeparators, hourRank };
