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

const EDIT_ROLES = new Set(['superadmin', 'admin', 'planner']);
const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const canEdit = u => !!u && (EDIT_ROLES.has(norm(u.role_code)) || EDIT_ROLES.has(norm(u.role_label)));
const fid = req => { const f = getFactoryId(req); return Number.isInteger(f) && f > 0 ? f : null; };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      const [u, man, plans] = await Promise.all([
        loadUser((req.auth && req.auth.username) || getRequestUsername(req)),
        pool.query(`SELECT data, updated_by, updated_at FROM one_page_report_manual
                     WHERE factory_id = $1 AND report_date = $2`, [factoryId || 0, date]),
        // Plans standing on a machine now (Running), so the page can tell "No plan" from
        // "Planned but not started" and name the mould.
        pool.query(`SELECT pb.machine, pb.plan_id, pb.mould_name, pb.item_name, pb.order_no, pb.status
                      FROM plan_board pb
                     WHERE UPPER(COALESCE(pb.status, '')) = 'RUNNING'
                       AND ($1::int IS NULL OR pb.factory_id = $1)
                     ORDER BY pb.machine`, [factoryId]).catch(() => ({ rows: [] }))
      ]);
      const m = man.rows[0];
      res.json({ ok: true, can_edit: canEdit(u), data: m ? m.data : {}, updated_by: m ? m.updated_by : null,
        updated_at: m ? m.updated_at : null, plans: plans.rows });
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

module.exports = { registerOnePageReportRoutes };
