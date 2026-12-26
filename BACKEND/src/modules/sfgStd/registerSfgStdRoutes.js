'use strict';

/**
 * Routes of the STD SFG Qty check (rules: sfgStd.js).
 *   POST /api/std-actual/sfg-std   the supervisor's answer for a setup that is already saved
 *   GET  /api/sfg-std              DPR > Print STD Label > SFG STD
 *   POST /api/sfg-std/confirm      { items: [{ id, qty, entered }] }
 *   POST /api/sfg-std/reject       { id, entered, reason }
 */

const { getFactoryId } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');
const accessEngine = require('../access/accessEngine');
const core = require('./sfgStd');
const waits = require('./labelWaits');

const RIGHT = 'dpr.sfg_std_confirm';

/** deps: labelQueue, play (queueQcLabels), resolveFactory({factoryId, planId, orderNo, machine}), onMouldChanged(), triggerSync() */
function registerSfgStdRoutes(app, pool, deps) {
  const fid = (req) => { const f = Number(getFactoryId(req)); return Number.isInteger(f) && f > 0 ? f : null; };
  const pushNow = () => { try { deps.triggerSync(); } catch (_) { /* sync not running */ } };
  const release = () => waits.releaseWaits(pool, deps.play).catch((e) => console.error('[sfg-std] release', e));
  const recheck = () => waits.recheckQueued(pool, deps.labelQueue);
  const wrap = (where, fn) => async (req, res) => {
    try { await core.ensureSfgStdSchema(pool); await fn(req, res); } catch (e) {
      if (e && e.sfgStd) return res.status(e.httpStatus).json({ ok: false, error: e.message, code: e.code });
      console.error(where, e);
      sendServerError(res, e);
    }
  };
  async function canConfirm(req) {
    if (!req.auth || !req.auth.username) return false;
    const { rows } = await pool.query(
      `SELECT u.username, u.role_code, r.label AS role_label FROM users u LEFT JOIN roles r ON r.code = u.role_code
        WHERE u.username = $1 LIMIT 1`, [req.auth.username]);
    return !!rows[0] && accessEngine.hasRight(rows[0], RIGHT);
  }
  const need = async (req, res) => {
    if (await canConfirm(req)) return true;
    res.status(403).json({ ok: false, error: 'You do not have the right to confirm SFG STD changes. Ask Admin to tick "Confirm SFG STD changes" in User Management.' });
    return false;
  };

  /** Save the answer, then what follows from it. */
  async function answer(key, a, info) {
    const r = await core.saveAnswer(pool, key, a, info);
    if (r) {
      // Labels already queued carry the old qty. The answer is saved either way.
      if (r.change) {
        await waits.pullBackQueued(pool, deps.labelQueue, { mouldNumber: r.mould.mould_number, factoryId: key.factoryId, by: info.by })
          .catch((e) => console.error('[sfg-std] queued labels not taken back', e));
      }
      release();
      pushNow();
    }
    return r;
  }

  app.post('/api/std-actual/sfg-std', wrap('/api/std-actual/sfg-std', async (req, res) => {
    const p = (req.body && req.body.payload) || {};
    const session = (req.body && req.body.session) || {};
    if (!p.PlanID || !p.Shift || !p.DprDate || !p.Machine) return res.status(400).json({ ok: false, error: 'Job, shift, date and machine are required.' });
    const factoryId = await deps.resolveFactory({ factoryId: getFactoryId(req), planId: p.PlanID, orderNo: p.OrderNo, machine: p.Machine });
    if (!factoryId) return res.status(400).json({ ok: false, error: deps.noFactoryMessage });
    const a = core.readAnswer(p);
    if (!a) throw core.userError('Press "Yes, right" or "Wrong".', 'SFG_STD_CONFIRM');
    const key = { planId: String(p.PlanID), shift: p.Shift, date: p.DprDate, machine: p.Machine, factoryId };
    await answer(key, a, { by: whoEntered(p, session, req), line: session.line, orderNo: p.OrderNo });
    res.json({ ok: true, data: core.publicState(await core.setupState(pool, key)) });
  }));

  app.get('/api/sfg-std', wrap('/api/sfg-std', async (req, res) => {
    const f = fid(req);
    const cols = `c.sync_id AS id, c.mould_number, c.mould_name, c.old_std, c.entered_qty, c.final_qty, c.status, c.machine, c.line,
                  c.order_no, c.entered_by, c.entered_at, c.decided_by, c.decided_at, c.reason, c.apply_note`;
    const [open, done, may] = await Promise.all([
      pool.query(
        `SELECT ${cols}, m.sfg_std_packing AS std_now, w.n AS checks
           FROM sfg_std_changes c
           LEFT JOIN LATERAL (SELECT sfg_std_packing FROM moulds m0 WHERE UPPER(TRIM(m0.mould_number)) = UPPER(TRIM(c.mould_number))
                                 AND m0.factory_id IS NOT DISTINCT FROM c.mould_factory_id ORDER BY m0.id LIMIT 1) m ON true
           LEFT JOIN LATERAL (SELECT COUNT(DISTINCT dpr_entry_id)::int AS n FROM label_std_waits w0
                               WHERE w0.status = 'WAITING' AND w0.mould_number = c.mould_number) w ON true
          WHERE c.status = 'PENDING' AND ($1::int IS NULL OR c.factory_id = $1 OR c.factory_id IS NULL)
          ORDER BY c.entered_at, c.id LIMIT 500`, [f]),
      pool.query(
        `SELECT ${cols} FROM sfg_std_changes c
          WHERE c.status IN ('CONFIRMED', 'REJECTED') AND ($1::int IS NULL OR c.factory_id = $1 OR c.factory_id IS NULL)
            AND c.decided_at > NOW() - INTERVAL '30 days'
          ORDER BY c.decided_at DESC, c.id DESC LIMIT 200`, [f]),
      canConfirm(req)
    ]);
    res.json({ ok: true, data: { waiting: open.rows, done: done.rows, can_confirm: may, local: core.isLocal() } });
  }));

  app.post('/api/sfg-std/confirm', wrap('/api/sfg-std/confirm', async (req, res) => {
    if (!(await need(req, res))) return;
    const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, 200) : [];
    if (!items.length) return res.status(400).json({ ok: false, error: 'Choose the entries to confirm.' });
    const errors = [];
    let confirmed = 0;
    for (const it of items) {
      try {
        await core.decide(pool, { id: it.id, action: 'CONFIRM', qty: it.qty, entered: it.entered, by: req.auth.username, factoryId: fid(req) });
        confirmed += 1;
      } catch (e) {
        if (!e.sfgStd) throw e;
        errors.push(e.message);
      }
    }
    if (confirmed) { deps.onMouldChanged(); await release(); pushNow(); }
    if (!confirmed) return res.status(409).json({ ok: false, error: errors[0] });
    res.json({ ok: true, data: { confirmed, errors } });
  }));

  app.post('/api/sfg-std/reject', wrap('/api/sfg-std/reject', async (req, res) => {
    if (!(await need(req, res))) return;
    const b = req.body || {};
    await core.decide(pool, { id: b.id, action: 'REJECT', entered: b.entered, reason: b.reason, by: req.auth.username, factoryId: fid(req) });
    await release();
    pushNow();
    res.json({ ok: true, data: { rejected: 1 } });
  }));

  // Decisions made on the other server arrive by sync: MAIN writes them into Mould Master,
  // and the server QC uses takes back queued labels with the old qty and makes the ones that waited.
  if (process.env.NODE_ENV !== 'test') {
    setInterval(async () => {
      try { if (await core.applyConfirmed(pool)) deps.onMouldChanged(); } catch (e) { console.error('[sfg-std] apply', e.message); }
      await recheck().catch((e) => console.error('[sfg-std] queued labels not checked', e));
      await release();
    }, 60000).unref();
  }

  return { answer, release, recheck };
}

/** "Ravi (BL1 & CL1)": the person of the shift team, and the login used. */
function whoEntered(p, session, req) {
  const login = core.clean((req.auth && req.auth.username) || (session && session.username), 100);
  const person = core.clean(p && p.EnteredBy, 100);
  if (person && login && person.toLowerCase() !== login.toLowerCase()) return `${person} (${login})`;
  return person || login || 'Supervisor';
}

module.exports = { registerSfgStdRoutes, whoEntered, RIGHT };
