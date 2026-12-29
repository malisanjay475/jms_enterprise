'use strict';

/**
 * One Page Report (one_page_report.html) - the factory's daily one-page summary.
 *
 * The page works out the production blocks itself from DPR hourly entries (same
 * maths as Daily Report (Detailed)). This module only serves:
 *   GET  /api/one-page-report?date=YYYY-MM-DD   manual fields + running plans + can_edit
 *   POST /api/one-page-report                   save the manual fields (planner / admin / superadmin)
 *
 * Table (syncs MAIN <-> every LOCAL, natural key factory_id + report_date):
 *   one_page_report_manual  one row per factory per day; data JSONB holds every typed field
 *                           and remark overrides of the automatic rows.
 */

const { getRequestUsername, getFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');

const accessEngine = require('../access/accessEngine');

// Special right "dpr.one_page_edit" in User Management (default: planner, admin).
const canEdit = u => !!u && accessEngine.hasRight(u, 'dpr.one_page_edit');
const fid = req => { const f = getFactoryId(req); return Number.isInteger(f) && f > 0 ? f : null; };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* Mould planned but not started, as it stood at the end of $1: the plan is on a machine
   (Running now when $1 is today, or it has a DPR entry on $1) and has not made a single
   piece up to that date. A mould that ran on an earlier day is a stoppage, not "not started".
   Machine: where the plan stands now for a Running plan today, otherwise the machine of that
   day's last DPR entry (moving a plan later must not rewrite an earlier report).
   Only active Moulding machines, the same list the rest of the report uses. */
const NOT_STARTED_SQL = `
  WITH day_plans AS MATERIALIZED (
    SELECT DISTINCT ON (plan_id, factory_id) plan_id, factory_id, machine FROM dpr_hourly
     WHERE dpr_date = $1::date AND is_deleted = false AND plan_id IS NOT NULL
       AND ($2::int IS NULL OR factory_id = $2)
     ORDER BY plan_id, factory_id, created_at DESC, id DESC
  ), cand AS MATERIALIZED (
    SELECT DISTINCT ON (x.id) x.id, x.machine FROM (
      SELECT pb.id, pb.machine, 0 AS pref FROM plan_board pb
       WHERE UPPER(COALESCE(pb.status, '')) = 'RUNNING'
         AND $1::date = (NOW() AT TIME ZONE 'Asia/Kolkata' - INTERVAL '7 hours')::date
         AND ($2::int IS NULL OR pb.factory_id = $2)
      UNION ALL
      SELECT pb.id, e.machine, 1 FROM day_plans e
        JOIN plan_board pb ON pb.plan_id = e.plan_id AND pb.factory_id = e.factory_id
    ) x ORDER BY x.id, x.pref
  )
  SELECT c.machine, pb.plan_id, pb.mould_name, pb.item_name, pb.order_no
    FROM cand c
    JOIN plan_board pb ON pb.id = c.id
    -- LATERAL + LIMIT 1 keeps this an index probe per plan (a NOT EXISTS became a full scan)
    LEFT JOIN LATERAL (
      SELECT 1 AS yes FROM dpr_hourly d
       WHERE d.plan_id = pb.plan_id AND d.factory_id = pb.factory_id AND d.is_deleted = false
         AND d.dpr_date <= $1::date
         AND COALESCE(d.good_qty, 0) + COALESCE(d.reject_qty, 0) > 0
       LIMIT 1) made ON true
   WHERE made.yes IS NULL AND pb.is_deleted IS NOT TRUE
     AND EXISTS (
       SELECT 1 FROM machines m
        WHERE m.machine = c.machine AND (m.factory_id = pb.factory_id OR m.factory_id IS NULL)
          AND m.is_active = true
          AND COALESCE(NULLIF(TRIM(m.machine_process), ''), 'Moulding') = 'Moulding')
   ORDER BY c.machine`;

async function ensureSchema(pool) {
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('one_page_report_schema'));
    CREATE TABLE IF NOT EXISTS one_page_report_manual (
      id SERIAL PRIMARY KEY,
      factory_id INTEGER NOT NULL DEFAULT 0,
      report_date DATE NOT NULL,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_one_page_report_manual ON one_page_report_manual(factory_id, report_date);
  `);
}

function registerOnePageReportRoutes(app, pool) {
  let ready = null;
  const ensure = () => {
    if (!ready) ready = ensureSchema(pool).catch(err => { ready = null; throw err; });
    return ready;
  };
  const pushNow = () => {
    if (String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL') return;
    try { require('../../../services/sync.service').triggerSync(); } catch (_) { /* sync not loaded */ }
  };
  async function loadUser(username) {
    if (!username) return null;
    const r = await pool.query(
      `SELECT u.username, u.role_code, r.label AS role_label
         FROM users u LEFT JOIN roles r ON r.code = u.role_code
        WHERE u.username = $1 LIMIT 1`, [username]);
    return r.rows[0] || null;
  }

  app.get('/api/one-page-report', async (req, res) => {
    try {
      await ensure();
      const date = String(req.query.date || '');
      if (!DATE_RE.test(date)) return res.status(400).json({ ok: false, error: 'date must be YYYY-MM-DD' });
      const factoryId = fid(req);
      const [u, man, plans, notStarted] = await Promise.all([
        loadUser((req.auth && req.auth.username) || getRequestUsername(req)),
        pool.query(`SELECT data, updated_by, updated_at FROM one_page_report_manual
                     WHERE factory_id = $1 AND report_date = $2`, [factoryId || 0, date]),
        // Plans standing on a machine NOW (Running). The page uses them only for today,
        // to tell "No plan" from "No DPR entry"; they say nothing about a past date.
        pool.query(`SELECT pb.machine, pb.plan_id, pb.mould_name, pb.item_name, pb.order_no, pb.status
                      FROM plan_board pb
                     WHERE UPPER(COALESCE(pb.status, '')) = 'RUNNING'
                       AND pb.is_deleted IS NOT TRUE
                       AND ($1::int IS NULL OR pb.factory_id = $1)
                     ORDER BY pb.machine`, [factoryId]),
        pool.query(NOT_STARTED_SQL, [date, factoryId])
      ]);
      const m = man.rows[0];
      res.json({ ok: true, can_edit: canEdit(u), data: m ? m.data : {}, updated_by: m ? m.updated_by : null,
        updated_at: m ? m.updated_at : null, plans: plans.rows, not_started: notStarted.rows });
    } catch (err) { sendServerError(res, err); }
  });

  app.post('/api/one-page-report', async (req, res) => {
    try {
      await ensure();
      const u = req.auth && req.auth.username ? await loadUser(req.auth.username) : null;
      if (!u) return res.status(401).json({ ok: false, error: 'Please sign in again' });
      if (!canEdit(u)) return res.status(403).json({ ok: false, error: 'Only Planner, Admin and Superadmin can edit this report' });
      const body = req.body || {};
      const date = String(body.date || '');
      if (!DATE_RE.test(date)) return res.status(400).json({ ok: false, error: 'date must be YYYY-MM-DD' });
      const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : null;
      if (!data) return res.status(400).json({ ok: false, error: 'data is required' });
      const json = JSON.stringify(data);
      if (json.length > 200000) return res.status(413).json({ ok: false, error: 'Report is too large' });
      const factoryId = fid(req);
      if (!factoryId) return res.status(400).json({ ok: false, error: 'Pick one factory before saving (not All Factories)' });
      const r = await pool.query(
        `INSERT INTO one_page_report_manual (factory_id, report_date, data, updated_by, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, NOW())
         ON CONFLICT (factory_id, report_date)
         DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         RETURNING updated_by, updated_at`, [factoryId, date, json, u.username]);
      pushNow();
      res.json({ ok: true, ...r.rows[0] });
    } catch (err) { sendServerError(res, err); }
  });
}

module.exports = { registerOnePageReportRoutes, NOT_STARTED_SQL };
