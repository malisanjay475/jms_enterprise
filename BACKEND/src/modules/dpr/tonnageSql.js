'use strict';

/**
 * Shared "per_entry" CTE for GET /api/reports/tonnage.
 *
 * Each hourly DPR entry must appear exactly ONCE. Plan ids (PLN-...) repeat from
 * factory to factory, so joining dpr_hourly straight to plan_board returned one
 * row per plan with that id and multiplied the tonnage (Unit 2 showed about
 * double). The STD weight is therefore resolved to a single row per mould and
 * per plan first, and only then joined to the entries.
 *
 * STD weight (kg per piece): the entry's own mould, else the planned mould.
 * Only the entry's own factory (or a row with no factory) is used.
 */
function buildTonnagePerEntryCte({ truncUnit, split = false, factoryCond = '', shiftCond = '' }) {
  if (!['day', 'week', 'month', 'year'].includes(truncUnit)) throw new Error('Invalid tonnage period');
  return `
      WITH entries AS MATERIALIZED (
        SELECT
          to_char(date_trunc('${truncUnit}', h.dpr_date), 'YYYY-MM-DD') AS period_start,
          h.shift, h.machine, h.mould_no,
          h.plan_id::text AS plan_id,
          COALESCE(h.factory_id, 0) AS fid,
          COALESCE(h.good_qty, 0) AS good_qty,
          COALESCE(h.reject_qty, 0) AS reject_qty
        FROM dpr_hourly h
        WHERE h.is_deleted = false
          AND h.dpr_date BETWEEN $1::date AND $2::date${factoryCond}${shiftCond}
      ),
      mould_wt AS (
        SELECT DISTINCT ON (k.fid, k.mould_no) k.fid, k.mould_no, m.std_wt_kg
          FROM (SELECT DISTINCT fid, mould_no FROM entries) k
          JOIN moulds m ON m.mould_number = k.mould_no
           AND (m.factory_id = k.fid OR m.factory_id IS NULL)
         WHERE m.std_wt_kg IS NOT NULL
         ORDER BY k.fid, k.mould_no, (m.factory_id IS NULL), m.id
      ),
      plan_keys AS (
        SELECT DISTINCT fid, plan_id FROM entries WHERE plan_id IS NOT NULL
      ),
      plan_match AS (
        SELECT k.fid, k.plan_id, pb.id, pb.item_code, pb.factory_id
          FROM plan_keys k JOIN plan_board pb ON pb.plan_id = k.plan_id
        UNION
        SELECT k.fid, k.plan_id, pb.id, pb.item_code, pb.factory_id
          FROM plan_keys k JOIN plan_board pb ON pb.id::text = k.plan_id
      ),
      plan_wt AS (
        SELECT DISTINCT ON (p.fid, p.plan_id) p.fid, p.plan_id, m.std_wt_kg
          FROM plan_match p
          JOIN moulds m ON m.mould_number = p.item_code
           AND (m.factory_id = p.fid OR m.factory_id IS NULL)
         WHERE m.std_wt_kg IS NOT NULL
           AND (p.factory_id = p.fid OR p.factory_id IS NULL OR p.fid = 0)
         ORDER BY p.fid, p.plan_id, (p.factory_id IS NULL), (m.factory_id IS NULL), p.id DESC
      ),
      per_entry AS (
        SELECT
          e.period_start,
          ${split ? 'e.shift AS shift,' : ''}
          e.machine,
          (e.good_qty   * COALESCE(mw.std_wt_kg, pw.std_wt_kg, 0)) / 1000.0 AS good_ton,
          (e.reject_qty * COALESCE(mw.std_wt_kg, pw.std_wt_kg, 0)) / 1000.0 AS reject_ton
        FROM entries e
        LEFT JOIN mould_wt mw ON mw.fid = e.fid AND mw.mould_no = e.mould_no
        LEFT JOIN plan_wt  pw ON pw.fid = e.fid AND pw.plan_id  = e.plan_id
      )`;
}

module.exports = { buildTonnagePerEntryCte };
