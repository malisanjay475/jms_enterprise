'use strict';

/**
 * One running job per packing table.
 *
 * Starting a job stops only the job that was running on the SAME table of the SAME station
 * in the SAME factory. Jobs on the station's other tables, and stations of the same name in
 * another factory, keep running. A plan with no table set counts as one more "table" of its
 * station, so it replaces only another plan with no table set.
 */

const { normalizeFactoryId } = require('../../app/requestContext');
const { parseCodes } = require('./registerPackingTableRoutes');

const OTHER_FACTORY_MESSAGE = 'This packing plan belongs to another factory. Select that factory first.';

/* Table codes in a plan's `tables` text as a text[]; {""} when no table is set. */
const codesSql = (col) => `regexp_split_to_array(UPPER(BTRIM(COALESCE(${col}, ''), E' ,;\\t\\n')), '[[:space:],;]+')`;

/* Codes a plan holds; [''] when no table is set. */
function planCodes(plan, table) {
  const own = parseCodes(table || (plan && plan.tables) || '');
  return own.length ? own : [''];
}

/* The plan is saved for another factory than the one selected (null = All Factories). */
function isOtherFactory(plan, factoryId) {
  const fid = normalizeFactoryId(factoryId);
  return Boolean(fid && plan && plan.factory_id && Number(plan.factory_id) !== fid);
}

/**
 * Stop what runs on the plan's table and run the plan. `db` is a client inside a transaction.
 * table: only this table's job stops (Production Scanning has one card per table).
 * finishPacked: a stopped job that reached its qty becomes DONE instead of PLANNED.
 */
async function runPlan(db, plan, { table = null, finishPacked = false, user = '' } = {}) {
  /* two starts on the same station wait for each other, so a table never ends up with two running jobs */
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`packing_run:${plan.factory_id || 0}:${String(plan.table_id).toLowerCase()}`]);
  const packed = 'COALESCE(scanned_qty, 0) >= COALESCE(plan_qty, 0) AND COALESCE(plan_qty, 0) > 0';
  const set = finishPacked
    ? `status = CASE WHEN ${packed} THEN 'DONE' ELSE 'PLANNED' END,
       finished_at = CASE WHEN ${packed} THEN LOCALTIMESTAMP ELSE finished_at END,
       finished_by = CASE WHEN ${packed} THEN $5 ELSE finished_by END,
       finish_qty = CASE WHEN ${packed} THEN NULL ELSE finish_qty END,`
    : `status = 'PLANNED',`;
  const params = [plan.table_id, plan.id, plan.factory_id ?? null, planCodes(plan, table)];
  if (finishPacked) params.push(user);
  const stopped = await db.query(
    `UPDATE assembly_plans SET ${set} updated_at = NOW()
      WHERE LOWER(table_id) = LOWER($1) AND id <> $2 AND factory_id IS NOT DISTINCT FROM $3::int
        AND UPPER(COALESCE(status, '')) = 'RUNNING' AND ${codesSql('tables')} && $4::text[]
      RETURNING id`, params);
  await db.query(
    `UPDATE assembly_plans SET status = 'RUNNING',${finishPacked ? ' finished_at = NULL, finished_by = NULL,' : ''} finish_qty = NULL, updated_at = NOW() WHERE id = $1`, [plan.id]);
  return stopped.rows.map(r => r.id);
}

/* runPlan in its own transaction. */
async function startPlan(pool, plan, opts) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const stopped = await runPlan(client, plan, opts);
    await client.query('COMMIT');
    return stopped;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

module.exports = { OTHER_FACTORY_MESSAGE, codesSql, planCodes, isOtherFactory, runPlan, startPlan };
