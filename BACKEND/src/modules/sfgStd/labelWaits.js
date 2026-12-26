'use strict';

/**
 * Labels that wait for the STD SFG Qty.
 *
 * QC may always Hold, Rework or Reject, and may Verify while a new qty waits for the JMS
 * Supervisor. The labels of such a check are not made yet: the check itself is kept in
 * label_std_waits and played again, in order, once the qty is decided - so the labels carry
 * the final qty. This table belongs to the server the QC app uses, like the print queue.
 */

const { ensureSfgStdSchema, entryState, queuedStdIsOld, jobHoldError } = require('./sfgStd');
const { normalizeSfgLabelPrint } = require('../jobLabels/sfgLabelFlag');

const MAX_TRIES = 5;
const BATCH = 500;

async function add(pool, { entryId, action, qty, by, factoryId, mouldNumber }) {
  await pool.query(
    `INSERT INTO label_std_waits (factory_id, dpr_entry_id, action, qty, requested_by, mould_number) VALUES ($1,$2,$3,$4,$5,$6)`,
    [factoryId || null, entryId, action, Number(qty) || 0, by || null, mouldNumber || null]);
}

const qcGood = async (pool, entryId) => Number((await pool.query(
  'SELECT qc_good_qty FROM qc_verifications WHERE dpr_entry_id = $1 LIMIT 1', [entryId])).rows[0]?.qc_good_qty) || 0;

/**
 * Called when QC checked an entry. Returns the reason text when its labels must wait (the
 * check is then kept), or null when they can be made now.
 */
async function holdCheck(pool, labelQueue, { entry, action, qty, by, factoryId }) {
  await ensureSfgStdSchema(pool);
  const newVerdict = action === 'OK' || action === 'REJECT';
  // Verified again: only the newest answer counts.
  if (newVerdict) {
    await pool.query(
      `UPDATE label_std_waits SET status = 'CANCELLED', note = 'QC checked this entry again', done_at = NOW()
        WHERE dpr_entry_id = $1 AND status = 'WAITING' AND action IN ('OK', 'REJECT')`, [entry.id]);
  }
  const st = await entryState(pool, entry.id);
  // A mould that prints no labels has nothing to wait for; the usual message follows.
  if (!st.wait || normalizeSfgLabelPrint(st.mould.sfg_label_print) !== 'Yes') return null;
  const w = { entryId: entry.id, by, factoryId, mouldNumber: st.mould.mould_number };
  if (newVerdict) {
    await labelQueue.undoEntry(pool, entry.id, ['QC OK', 'QC REJECT'], { reason: 'QC checked this entry again', by });
    await add(pool, { ...w, action, qty });
  } else {
    const hadOk = await labelQueue.undoEntry(pool, entry.id, ['QC OK'], { reason: `QC ${action}`, by });
    await add(pool, { ...w, action, qty });
    if (hadOk) await add(pool, { ...w, action: 'OK', qty: await qcGood(pool, entry.id) });
  }
  return st.message;
}

/**
 * Labels of this mould that are queued but not printed carry an old STD. Take them back and
 * let their checks wait, in one transaction. Only checks that have a queued label are
 * touched: the pieces of the others stay in the part box. planId: only that job.
 * Returns how many checks.
 */
async function pullBackQueued(pool, labelQueue, { mouldNumber, factoryId, planId, by }) {
  await labelQueue.ensureLabelQueueSchema(pool);
  let n = 0;
  await labelQueue.cancelQueued(pool,
    `UPPER(TRIM(j.labels->0->>'mould_no')) = UPPER(TRIM($1::text)) AND ($2::int IS NULL OR j.factory_id = $2 OR j.factory_id IS NULL)
     AND EXISTS (SELECT 1 FROM dpr_hourly d WHERE d.id = j.dpr_entry_id AND ($3::text IS NULL OR d.plan_id = $3)
                   AND ($2::int IS NULL OR d.factory_id = $2 OR d.factory_id IS NULL))`, [mouldNumber, factoryId || null, planId || null], {
      reason: 'New STD SFG Qty waits for the JMS Supervisor',
      by,
      then: async (client, jobs) => {
        const entries = new Map(); // oldest check first
        for (const j of [...jobs].sort((x, y) => x.id - y.id)) {
          const e = entries.get(j.dpr_entry_id) || { by: j.requested_by, factoryId: j.factory_id, short: {} };
          e.short[j.qc_status] = (e.short[j.qc_status] || 0) + j.short;
          entries.set(j.dpr_entry_id, e);
        }
        n = entries.size;
        for (const [entryId, e] of entries) {
          const good = Number((await client.query('SELECT good_qty FROM dpr_hourly WHERE id = $1', [entryId])).rows[0].good_qty) || 0;
          const wait = (action, qty) => add(client, {
            entryId, action, qty: Math.max(0, Number(qty) - e.short[`QC ${action}`]), by: e.by, factoryId: e.factoryId, mouldNumber
          });
          for (const type of ['HOLD', 'REWORK']) {
            if (!(`QC ${type}` in e.short)) continue;
            const held = await client.query(
              `SELECT COALESCE(SUM(COALESCE(qty_on_hold, $2::numeric)), 0) AS qty FROM qc_holds
                WHERE dpr_entry_id = $1 AND status = 'ACTIVE' AND COALESCE(hold_type, 'HOLD') = $3`, [entryId, good, type]);
            await wait(type, held.rows[0].qty);
          }
          if ('QC REJECT' in e.short) await wait('REJECT', good);
          if ('QC OK' in e.short) await wait('OK', await qcGood(client, entryId));
        }
      }
    });
  return n;
}

/**
 * Check the print queue of this server against the STD: a new qty may have been entered or
 * confirmed on the other server, or a job's qty rejected there. Runs before printing and
 * every minute.
 */
async function recheckQueued(pool, labelQueue) {
  await ensureSfgStdSchema(pool);
  await labelQueue.ensureLabelQueueSchema(pool);
  const { rows } = await pool.query(
    `SELECT DISTINCT UPPER(TRIM(j.labels->0->>'mould_no')) AS mould, COALESCE(d.factory_id, j.factory_id) AS factory_id, j.labels->0->>'sfg_std_packing' AS std, d.plan_id
       FROM label_print_jobs j JOIN dpr_hourly d ON d.id = j.dpr_entry_id
      WHERE j.status = 'QUEUED' AND j.labels->0->>'mould_no' <> ''`);
  let n = 0;
  for (const r of rows) {
    const q = { mouldNumber: r.mould, factoryId: r.factory_id };
    if (await queuedStdIsOld(pool, { ...q, std: r.std })) {
      n += await pullBackQueued(pool, labelQueue, { ...q, by: 'System' });
    } else if (await jobHoldError(pool, { planId: r.plan_id, factoryId: r.factory_id })) {
      n += await pullBackQueued(pool, labelQueue, { ...q, planId: r.plan_id, by: 'System' });
    }
  }
  return n;
}

/**
 * Make the labels of every check whose qty is decided. play(ref, action, qty, by, factoryId)
 * issues them (queueQcLabels). One server process at a time.
 */
async function releaseWaits(pool, play) {
  await ensureSfgStdSchema(pool);
  if (!(await pool.query(`SELECT 1 FROM label_std_waits WHERE status = 'WAITING' LIMIT 1`)).rows.length) return 0;
  const client = await pool.connect();
  let locked = false;
  let done = 0;
  try {
    locked = (await client.query(`SELECT pg_try_advisory_lock(hashtext('label_std_waits')) AS ok`)).rows[0].ok === true;
    if (!locked) return 0;
    const states = new Map();
    const finish = (id, status, note) => pool.query(
      `UPDATE label_std_waits SET status = $2, note = $3, done_at = NOW() WHERE id = $1 AND status = 'WAITING'`, [id, status, note || null]);
    // All of them: many undecided checks must not keep a decided one waiting.
    for (let last = 0, rows = null; !rows || rows.length === BATCH;) {
      ({ rows } = await pool.query(`SELECT * FROM label_std_waits WHERE status = 'WAITING' AND id > $1 ORDER BY id LIMIT ${BATCH}`, [last]));
      if (rows.length) last = rows[rows.length - 1].id;
      for (const w of rows) {
        try {
          if (!states.has(w.dpr_entry_id)) states.set(w.dpr_entry_id, await entryState(pool, w.dpr_entry_id));
          if (states.get(w.dpr_entry_id).wait) {
            if (Date.now() - new Date(w.created_at).getTime() > 30 * 86400000) await finish(w.id, 'CANCELLED', 'Not decided in 30 days');
            continue;
          }
          await play({ dpr_entry_id: w.dpr_entry_id }, w.action, Number(w.qty), w.requested_by, w.factory_id);
          await finish(w.id, 'DONE');
          done += 1;
        } catch (e) {
          if (e && e.sfgStdWait) continue; // a new qty came in just now: keep waiting
          // An answer for people (job full, labels switched off) is final; anything else is tried again.
          if (e && e.printStatus) { await finish(w.id, 'DONE', e.message); continue; }
          console.error('[sfg-std] waiting label failed', w.id, e);
          await pool.query(
            `UPDATE label_std_waits SET tries = tries + 1, note = $2, status = CASE WHEN tries + 1 >= $3 THEN 'FAILED' ELSE status END WHERE id = $1`,
            [w.id, String(e.message || e).slice(0, 300), MAX_TRIES]);
        }
      }
    }
    return done;
  } finally {
    if (locked) await client.query(`SELECT pg_advisory_unlock(hashtext('label_std_waits'))`).catch(() => {});
    client.release();
  }
}

module.exports = { holdCheck, pullBackQueued, recheckQueued, releaseWaits };
