'use strict';

/**
 * label_print_history: one row each time a label job really comes out of the printer, for
 * the Daily report on DPR > Print STD Label. label_print_jobs keeps only the last print,
 * so a second print of the same job is a new row here with reprint = true.
 *
 * Local to the server that prints, like label_print_jobs. Jobs printed before v1.299.0
 * were copied in once (last print only; their reprints are not known).
 */

const TZ = 'Asia/Kolkata';
const PIECES = `(SELECT COALESCE(SUM((l->>'label_qty')::numeric), 0) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.labels) = 'array' THEN x.labels ELSE '[]'::jsonb END) l)`;
const COLS = 'job_id, factory_id, printed_at, line, machine, qc_status, labels, pieces, separators, reprint, by_user';
const values = (reprint) => `x.id, x.factory_id, COALESCE(x.printed_at, NOW()), x.line, x.machine, x.qc_status,
    COALESCE(x.label_count, 0), ${PIECES}, CASE WHEN x.separator IS NULL THEN 0 ELSE 1 END, ${reprint}, COALESCE(x.released_by, x.printed_by)`;

const SCHEMA_SQL = `
  SELECT pg_advisory_xact_lock(hashtext('label_print_history'));
  CREATE TABLE IF NOT EXISTS label_print_history (
    id SERIAL PRIMARY KEY, job_id INTEGER NOT NULL, factory_id INTEGER, printed_at TIMESTAMPTZ NOT NULL,
    line TEXT, machine TEXT, qc_status TEXT, labels INTEGER NOT NULL, pieces NUMERIC NOT NULL DEFAULT 0,
    separators INTEGER NOT NULL DEFAULT 0, reprint BOOLEAN NOT NULL DEFAULT false, by_user TEXT);
  CREATE INDEX IF NOT EXISTS idx_label_print_history_time ON label_print_history (printed_at);
  CREATE INDEX IF NOT EXISTS idx_label_print_history_job ON label_print_history (job_id);
  INSERT INTO label_print_history (${COLS})
  SELECT ${values('false')} FROM label_print_jobs x
   WHERE x.status = 'PRINTED' AND x.printed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM label_print_history h WHERE h.job_id = x.id);`;

const ready = new WeakMap();
/** Needs label_print_jobs (ensureLabelQueueSchema). Looks only, once the table is there. */
function ensurePrintHistory(pool) {
  let p = ready.get(pool);
  if (!p) {
    p = (async () => {
      const { rows } = await pool.query(`SELECT to_regclass('label_print_history') AS t`);
      if (!rows[0].t) await pool.query(SCHEMA_SQL);
    })().catch((e) => { ready.delete(pool); throw e; });
    ready.set(pool, p);
  }
  return p;
}

/**
 * Wrap the UPDATE of label_print_jobs that ends a print: the jobs it turns into PRINTED get
 * their history row in the same statement, so a print is never counted twice or missed.
 */
const withHistory = (updateSql) => `
  WITH x AS (${updateSql} RETURNING *)
  INSERT INTO label_print_history (${COLS})
  SELECT ${values('EXISTS (SELECT 1 FROM label_print_history h WHERE h.job_id = x.id)')} FROM x WHERE x.status = 'PRINTED'`;

const IN_FACTORY = '($1::int IS NULL OR h.factory_id = $1 OR h.factory_id IS NULL)';
const SUMS = `COALESCE(SUM(h.labels) FILTER (WHERE NOT h.reprint), 0)::int AS labels,
  COALESCE(SUM(h.labels) FILTER (WHERE h.reprint), 0)::int AS reprints,
  COALESCE(SUM(h.separators), 0)::int AS separators`;

/** Printed since midnight, India time: { date, labels, reprints, separators }. */
async function printedToday(pool, factoryId) {
  const { rows } = await pool.query(
    `SELECT (NOW() AT TIME ZONE '${TZ}')::date::text AS date, ${SUMS} FROM label_print_history h
      WHERE ${IN_FACTORY} AND h.printed_at >= (NOW() AT TIME ZONE '${TZ}')::date::timestamp AT TIME ZONE '${TZ}'`, [factoryId]);
  return rows[0];
}

/** Printed labels per day, line, machine, QC status and person, from..to (YYYY-MM-DD, both included). */
async function dailyReport(pool, factoryId, from, to) {
  // Before v1.292.0 the line was the QC person's login line ("B -L1,C -L1"): take the machine's own.
  const { rows } = await pool.query(
    `SELECT (h.printed_at AT TIME ZONE '${TZ}')::date::text AS day,
            CASE WHEN h.line IS NULL OR h.line LIKE '%,%' THEN COALESCE(m.line, h.line) ELSE h.line END AS line,
            h.machine, h.qc_status, h.by_user, ${SUMS}, COALESCE(SUM(h.pieces) FILTER (WHERE NOT h.reprint), 0)::float8 AS pieces
       FROM label_print_history h
       LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(TRIM(m0.line), ''), NULLIF(TRIM(m0.building), '')) AS line FROM machines m0
                           WHERE m0.machine = h.machine ORDER BY (m0.factory_id = h.factory_id) DESC NULLS LAST, m0.id LIMIT 1) m ON true
      WHERE ${IN_FACTORY}
        AND h.printed_at >= $2::date::timestamp AT TIME ZONE '${TZ}'
        AND h.printed_at < ($3::date + 1)::timestamp AT TIME ZONE '${TZ}'
      GROUP BY 1, 2, 3, 4, 5 ORDER BY 1`, [factoryId, from, to]);
  return rows;
}

module.exports = { ensurePrintHistory, withHistory, printedToday, dailyReport };
