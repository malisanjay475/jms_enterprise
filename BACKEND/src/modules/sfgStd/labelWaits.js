'use strict';

/**
 * Labels that wait for the STD SFG Qty.
 *
 * QC may always Hold, Rework or Reject, and may Verify while a new qty waits for the JMS
 * Supervisor. The labels of such a check are not made yet: the check itself is kept in
 * label_std_waits and played again, in order, once the qty is decided - so the labels carry
 * the final qty. This table belongs to the server the QC app uses, like the print queue.
 */

const { ensureSfgStdSchema, entryState } = require('./sfgStd');
const { normalizeSfgLabelPrint } = require('../jobLabels/sfgLabelFlag');

const ALL_QC = ['QC OK', 'QC HOLD', 'QC REWORK', 'QC REJECT'];
const MAX_TRIES = 5;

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
 * A new qty was entered: labels of this mould that are queued but not printed carry the old
 * one. Take them back and let their checks wait. Returns how many checks.
 */
async function pullBackQueued(pool, labelQueue, { mouldNumber, factoryId, by }) {
  await labelQueue.ensureLabelQueueSchema(pool);
  const { rows } = await pool.query(
    `SELECT j.dpr_entry_id AS id, array_agg(DISTINCT j.qc_status) AS st, MAX(j.requested_by) AS by, MAX(j.factory_id) AS factory_id,
            MAX(d.good_qty) AS good_qty
       FROM label_print_jobs j JOIN dpr_hourly d ON d.id = j.dpr_entry_id
      WHERE j.status = 'QUEUED' AND UPPER(TRIM(j.labels->0->>'mould_no')) = UPPER(TRIM($1::text))
        AND ($2::int IS NULL OR j.factory_id = $2 OR j.factory_id IS NULL)
      GROUP BY j.dpr_entry_id ORDER BY MIN(j.id)`, [mouldNumber, factoryId || null]);
  let n = 0;
  for (const e of rows) {
    const undone = await labelQueue.undoEntry(pool, e.id, ALL_QC, { reason: 'New STD SFG Qty waits for the JMS Supervisor', by });
    if (!undone) continue; // sent to the printer meanwhile
    n += 1;
    const w = { entryId: e.id, by: e.by, factoryId: e.factory_id, mouldNumber };
    for (const type of ['HOLD', 'REWORK']) {
      if (!e.st.includes(`QC ${type}`)) continue;
      const held = await pool.query(
        `SELECT COALESCE(SUM(COALESCE(qty_on_hold, $2::numeric)), 0) AS qty FROM qc_holds
          WHERE dpr_entry_id = $1 AND status = 'ACTIVE' AND COALESCE(hold_type, 'HOLD') = $3`, [e.id, Number(e.good_qty) || 0, type]);
      await add(pool, { ...w, action: type, qty: held.rows[0].qty });
    }
    if (e.st.includes('QC REJECT')) await add(pool, { ...w, action: 'REJECT', qty: e.good_qty });
    if (e.st.includes('QC OK')) await add(pool, { ...w, action: 'OK', qty: await qcGood(pool, e.id) });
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
    const { rows } = await pool.query(`SELECT * FROM label_std_waits WHERE status = 'WAITING' ORDER BY id LIMIT 500`);
    const states = new Map();
    const finish = (id, status, note) => pool.query(
      `UPDATE label_std_waits SET status = $2, note = $3, done_at = NOW() WHERE id = $1 AND status = 'WAITING'`, [id, status, note || null]);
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
        // An answer for people (job full, labels switched off) is final; anything else is tried again.
        if (e && e.printStatus) { await finish(w.id, 'DONE', e.message); continue; }
        console.error('[sfg-std] waiting label failed', w.id, e);
        await pool.query(
          `UPDATE label_std_waits SET tries = tries + 1, note = $2, status = CASE WHEN tries + 1 >= $3 THEN 'FAILED' ELSE status END WHERE id = $1`,
          [w.id, String(e.message || e).slice(0, 300), MAX_TRIES]);
      }
    }
    return done;
  } finally {
    if (locked) await client.query(`SELECT pg_advisory_unlock(hashtext('label_std_waits'))`).catch(() => {});
    client.release();
  }
}

module.exports = { holdCheck, pullBackQueued, releaseWaits };
