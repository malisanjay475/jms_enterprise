'use strict';

/**
 * Job Active Request - the "Request Active" button on the Moulding Supervisor
 * app queue (supervisor.html, also inside the mobile app).
 *
 * A supervisor sees several jobs waiting on a machine and asks for one of them
 * to be made the active (running) job. The request records who asked, for which
 * job, why, when, and what was running on that machine at that moment.
 * Superadmin, admin and JMS Supervisor see every request on the DPR > Job Active
 * Request page and mark it Approved or Rejected with a note.
 *
 * Approving STARTS the job, like Planning Board "Start": whatever else runs on
 * that machine (same factory) is set Stopped, the requested plan is set Running,
 * and both are written to plan_audit_logs. Rejecting changes nothing on the board.
 *
 * Table (syncs MAIN <-> every LOCAL by sync_id, carries factory_id):
 *   job_active_requests  one row per request. Never deleted; status moves
 *                        PENDING -> APPROVED / REJECTED / CANCELLED.
 */

const { getFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');

/* Role codes / labels with everything but letters and digits removed, so
   'jms_supervisor' and 'JMS Supervisor' both match. */
const REVIEW_ROLES = new Set(['superadmin', 'admin', 'jmssupervisor']);
const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];

function canReviewRequests(u) {
  if (!u) return false;
  return REVIEW_ROLES.has(norm(u.role_code)) || REVIEW_ROLES.has(norm(u.role_label));
}
function cleanText(v, max = 500) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

async function ensureJobActiveRequestSchema(pool) {
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('job_active_request_schema'));
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE IF NOT EXISTS job_active_requests (
      id SERIAL PRIMARY KEY,
      sync_id UUID DEFAULT gen_random_uuid(),
      factory_id INTEGER,
      machine TEXT NOT NULL,
      line TEXT NOT NULL DEFAULT '',
      plan_id TEXT NOT NULL,
      order_no TEXT NOT NULL DEFAULT '',
      job_card_no TEXT NOT NULL DEFAULT '',
      mould_no TEXT NOT NULL DEFAULT '',
      mould_name TEXT NOT NULL DEFAULT '',
      item_name TEXT NOT NULL DEFAULT '',
      client_name TEXT NOT NULL DEFAULT '',
      plan_qty NUMERIC,
      plan_status TEXT NOT NULL DEFAULT '',
      running_plan_id TEXT,
      running_order_no TEXT,
      running_job_card_no TEXT,
      running_mould_name TEXT,
      running_item_name TEXT,
      running_plan_qty NUMERIC,
      running_since TIMESTAMPTZ,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING',
      requested_by TEXT,
      requested_role TEXT,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decided_by TEXT,
      decided_role TEXT,
      decided_at TIMESTAMPTZ,
      decision_note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    UPDATE job_active_requests SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_job_active_requests ON job_active_requests(sync_id);
    CREATE INDEX IF NOT EXISTS idx_job_active_requests_status ON job_active_requests(status, requested_at DESC);
    CREATE INDEX IF NOT EXISTS idx_job_active_requests_machine ON job_active_requests(machine, status);
  `);
}

function registerJobActiveRequestRoutes(app, pool) {
  let ready = null;
  function ensureTables() {
    if (!ready) ready = ensureJobActiveRequestSchema(pool).catch(err => { ready = null; throw err; });
    return ready;
  }
  /* LOCAL: send the change to MAIN now instead of waiting for the next cycle */
  const pushNow = () => {
    if (String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL') return;
    try { require('../../../services/sync.service').triggerSync(); } catch (_) { /* sync not loaded */ }
  };

  async function loadUser(username) {
    if (!username) return null;
    const r = await pool.query(
      `SELECT u.id, u.username, u.role_code, r.label AS role_label
         FROM users u LEFT JOIN roles r ON r.code = u.role_code
        WHERE u.username = $1 LIMIT 1`, [username]);
    return r.rows[0] || null;
  }
  /* Every call needs a verified session, so a request cannot be made in someone else's name. */
  async function requireUser(req, res) {
    const u = req.auth && req.auth.username ? await loadUser(req.auth.username) : null;
    if (!u) { res.status(401).json({ ok: false, error: 'Please sign in again' }); return null; }
    return u;
  }
  const roleOf = u => u.role_label || u.role_code || '';

  /* What is running on a machine right now (plan board), for the request snapshot. */
  async function runningOn(client, machine, factoryId, exceptPlanId) {
    const r = await client.query(
      `SELECT pb.plan_id, pb.order_no, pb.mould_name, pb.item_name, pb.plan_qty, pb.start_date,
              (SELECT jr.job_card_no FROM or_jr_report jr WHERE jr.or_jr_no = pb.order_no
                ORDER BY jr.job_card_no DESC NULLS LAST LIMIT 1) AS job_card_no
         FROM plan_board pb
        WHERE pb.machine = $1 AND UPPER(pb.status) = 'RUNNING'
          AND ($2::int IS NULL OR pb.factory_id = $2)
          AND pb.plan_id::text <> $3
        ORDER BY pb.updated_at DESC NULLS LAST LIMIT 1`,
      [machine, factoryId, String(exceptPlanId)]);
    return r.rows[0] || null;
  }

  /* Approve = start the job, the same way Planning Board "Start" does
     (/api/planning/start): stop whatever else runs on that machine in the same
     factory, mark the requested plan Running, write plan_audit_logs.
     The P1-P4 priority-order gate is not applied: the approver decided. */
  async function startRequestedPlan(client, reqRow, u) {
    const plan = (await client.query(
      `SELECT id, plan_id, machine, order_no, status, factory_id FROM plan_board
        WHERE plan_id::text = $1 AND machine = $2
          AND ($3::int IS NULL OR factory_id = $3)
        ORDER BY id LIMIT 1 FOR UPDATE`, [reqRow.plan_id, reqRow.machine, reqRow.factory_id])).rows[0];
    if (!plan) return { error: 'This job is no longer on the plan board for this machine, so it cannot be started. Reject the request instead.' };
    const st = String(plan.status || '').toUpperCase();
    if (['COMPLETED', 'DONE', 'CLOSED', 'CANCELLED'].includes(st)) {
      return { error: `This job is already ${plan.status}, so it cannot be started. Reject the request instead.` };
    }
    const by = u.username + ' (Job Active Request)';
    const stopped = (await client.query(
      `UPDATE plan_board SET status = 'Stopped', updated_at = NOW()
        WHERE TRIM(UPPER(machine)) = TRIM(UPPER($1)) AND UPPER(status) = 'RUNNING' AND id <> $2
          AND (factory_id IS NOT DISTINCT FROM $3)
        RETURNING id, plan_id, order_no`, [plan.machine, plan.id, plan.factory_id])).rows;
    for (const x of stopped) {
      await client.query(
        `INSERT INTO plan_audit_logs (factory_id, plan_id, action, details, user_name) VALUES ($1, $2, 'SWAP_STOP', $3, $4)`,
        [plan.factory_id, x.id, JSON.stringify({ reason: `Auto-stopped: Job Active Request approved for plan ${plan.plan_id}`, by_plan_id: plan.id }), by]);
    }
    if (st !== 'RUNNING') {
      await client.query(
        `UPDATE plan_board SET status = 'Running', start_date = COALESCE(start_date, NOW()), updated_at = NOW() WHERE id = $1`, [plan.id]);
      await client.query(
        `INSERT INTO plan_audit_logs (factory_id, plan_id, action, details, user_name) VALUES ($1, $2, 'START', $3, $4)`,
        [plan.factory_id, plan.id, JSON.stringify({ machine: plan.machine, order: plan.order_no, job_active_request: reqRow.sync_id, requested_by: reqRow.requested_by }), by]);
    }
    return { stopped: stopped.map(x => ({ plan_id: x.plan_id, order_no: x.order_no })) };
  }

  /* Ask for a queued job to be made active. Body: plan_id, machine, reason. */
  app.post('/api/job-active-requests', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireUser(req, res);
      if (!u) return;
      const body = req.body || {};
      const planId = cleanText(body.plan_id, 100);
      const machine = cleanText(body.machine, 100);
      const reason = cleanText(body.reason);
      const factoryId = getFactoryId(req);
      if (!planId || !machine) return res.status(400).json({ ok: false, error: 'Job and machine are required' });
      if (!reason) return res.status(400).json({ ok: false, error: 'Please write why this job should be made active' });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['jar:' + machine + ':' + planId]);
        const plan = (await client.query(
          `SELECT pb.plan_id, pb.order_no, pb.machine, pb.line, pb.mould_name, pb.mould_code, pb.item_name,
                  pb.plan_qty, pb.status, pb.factory_id, o.client_name,
                  (SELECT jr.job_card_no FROM or_jr_report jr WHERE jr.or_jr_no = pb.order_no
                    ORDER BY jr.job_card_no DESC NULLS LAST LIMIT 1) AS job_card_no
             FROM plan_board pb LEFT JOIN orders o ON o.order_no = pb.order_no
            WHERE pb.plan_id::text = $1 AND pb.machine = $2
              AND ($3::int IS NULL OR pb.factory_id = $3)
            LIMIT 1`, [planId, machine, factoryId])).rows[0];
        if (!plan) {
          await client.query('ROLLBACK');
          return res.status(404).json({ ok: false, error: 'This job is no longer on this machine. Reload the queue.' });
        }
        if (String(plan.status || '').toUpperCase() === 'RUNNING') {
          await client.query('ROLLBACK');
          return res.status(400).json({ ok: false, error: 'This job is already running' });
        }
        const dup = (await client.query(
          `SELECT requested_by, requested_at FROM job_active_requests
            WHERE plan_id = $1 AND machine = $2 AND status = 'PENDING' LIMIT 1`, [planId, machine])).rows[0];
        if (dup) {
          await client.query('ROLLBACK');
          return res.status(409).json({ ok: false, error: `Already requested by ${dup.requested_by || 'someone'} - waiting for approval` });
        }
        const run = await runningOn(client, machine, plan.factory_id || factoryId, planId);
        const row = (await client.query(
          `INSERT INTO job_active_requests
             (factory_id, machine, line, plan_id, order_no, job_card_no, mould_no, mould_name, item_name, client_name,
              plan_qty, plan_status, running_plan_id, running_order_no, running_job_card_no, running_mould_name,
              running_item_name, running_plan_qty, running_since, reason, status, requested_by, requested_role)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'PENDING',$21,$22)
           RETURNING *`,
          [plan.factory_id || factoryId, machine, plan.line || '', planId, plan.order_no || '', plan.job_card_no || '',
            plan.mould_code || '', plan.mould_name || '', plan.item_name || '', plan.client_name || '',
            plan.plan_qty, plan.status || '',
            run ? String(run.plan_id) : null, run ? run.order_no : null, run ? run.job_card_no : null,
            run ? run.mould_name : null, run ? run.item_name : null, run ? run.plan_qty : null, run ? run.start_date : null,
            reason, u.username, roleOf(u)])).rows[0];
        await client.query('COMMIT');
        pushNow();
        res.json({ ok: true, data: row });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } catch (err) { sendServerError(res, err); }
  });

  /* List. Reviewers: every request (filters status, from, to, machine). Anyone else:
     the requests of one machine only (?machine= required), for the app queue badges.
     Each row also carries what is running on the machine NOW (live_*). */
  app.get('/api/job-active-requests', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireUser(req, res);
      if (!u) return;
      const reviewer = canReviewRequests(u);
      const machine = cleanText(req.query.machine, 100);
      if (!reviewer && !machine) return res.status(403).json({ ok: false, error: 'Only superadmin, admin and JMS Supervisor can see all requests' });
      const status = String(req.query.status || '').toUpperCase();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? req.query.from : null;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? req.query.to : null;
      const factoryId = getFactoryId(req);
      const r = await pool.query(
        `SELECT j.*, f.name AS factory_name,
                lr.plan_id AS live_plan_id, lr.order_no AS live_order_no, lr.mould_name AS live_mould_name,
                lr.item_name AS live_item_name, lr.start_date AS live_since,
                cur.status AS current_plan_status
           FROM job_active_requests j
           LEFT JOIN factories f ON f.id = j.factory_id
           LEFT JOIN LATERAL (
             SELECT pb.plan_id, pb.order_no, pb.mould_name, pb.item_name, pb.start_date
               FROM plan_board pb
              WHERE pb.machine = j.machine AND UPPER(pb.status) = 'RUNNING'
                AND (j.factory_id IS NULL OR pb.factory_id = j.factory_id)
              ORDER BY pb.updated_at DESC NULLS LAST LIMIT 1) lr ON TRUE
           LEFT JOIN LATERAL (
             SELECT pb.status FROM plan_board pb
              WHERE pb.plan_id::text = j.plan_id AND pb.machine = j.machine
                AND (j.factory_id IS NULL OR pb.factory_id = j.factory_id)
              LIMIT 1) cur ON TRUE
          WHERE ($1::int IS NULL OR j.factory_id = $1)
            AND ($2 = '' OR j.machine = $2)
            AND ($3 = '' OR j.status = $3)
            AND ($4::date IS NULL OR j.requested_at >= $4::date)
            AND ($5::date IS NULL OR j.requested_at < $5::date + 1)
          ORDER BY (j.status = 'PENDING') DESC, j.requested_at DESC
          LIMIT 1000`,
        [factoryId, machine, STATUSES.includes(status) ? status : '', from, to]);
      res.json({ ok: true, can_review: reviewer, me: u.username, data: r.rows });
    } catch (err) { sendServerError(res, err); }
  });

  /* Reviewer: approve (= start the job) or reject a pending request. Body: action APPROVE|REJECT, note. */
  app.post('/api/job-active-requests/:syncId/decide', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireUser(req, res);
      if (!u) return;
      if (!canReviewRequests(u)) return res.status(403).json({ ok: false, error: 'Only superadmin, admin and JMS Supervisor can approve requests' });
      const action = String((req.body || {}).action || '').toUpperCase();
      const note = cleanText((req.body || {}).note);
      if (!['APPROVE', 'REJECT'].includes(action)) return res.status(400).json({ ok: false, error: 'Choose Approve or Reject' });
      if (action === 'REJECT' && !note) return res.status(400).json({ ok: false, error: 'Please write why it is rejected' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const reqRow = (await client.query(
          `SELECT * FROM job_active_requests WHERE sync_id::text = $1 AND status = 'PENDING' FOR UPDATE`,
          [String(req.params.syncId)])).rows[0];
        if (!reqRow) {
          await client.query('ROLLBACK');
          return res.status(404).json({ ok: false, error: 'This request is no longer pending' });
        }
        let started = null;
        if (action === 'APPROVE') {
          started = await startRequestedPlan(client, reqRow, u);
          if (started.error) {
            await client.query('ROLLBACK');
            return res.status(409).json({ ok: false, error: started.error });
          }
        }
        const row = (await client.query(
          `UPDATE job_active_requests
              SET status = $2, decided_by = $3, decided_role = $4, decided_at = NOW(), decision_note = $5, updated_at = NOW()
            WHERE id = $1 RETURNING *`,
          [reqRow.id, action === 'APPROVE' ? 'APPROVED' : 'REJECTED', u.username, roleOf(u), note])).rows[0];
        await client.query('COMMIT');
        pushNow();
        res.json({ ok: true, data: row, started: started ? { plan_id: reqRow.plan_id, stopped: started.stopped } : null });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } catch (err) { sendServerError(res, err); }
  });

  /* The person who asked (or a reviewer) withdraws a pending request. */
  app.post('/api/job-active-requests/:syncId/cancel', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireUser(req, res);
      if (!u) return;
      const r = await pool.query(
        `UPDATE job_active_requests
            SET status = 'CANCELLED', decided_by = $2, decided_role = $3, decided_at = NOW(), updated_at = NOW()
          WHERE sync_id::text = $1 AND status = 'PENDING' AND (requested_by = $2 OR $4)
          RETURNING *`,
        [String(req.params.syncId), u.username, roleOf(u), canReviewRequests(u)]);
      if (!r.rows[0]) return res.status(404).json({ ok: false, error: 'You cannot cancel this request' });
      pushNow();
      res.json({ ok: true, data: r.rows[0] });
    } catch (err) { sendServerError(res, err); }
  });
}

module.exports = {
  registerJobActiveRequestRoutes,
  ensureJobActiveRequestSchema,
  canReviewRequests
};
