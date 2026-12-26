-- Index the exact expressions hot read paths compare on, so the planner can use an index
-- instead of reading the whole table once per row.
--
-- 1. plan_board ((id::text))
--    Many queries pick "the plan" of a DPR / hold / shifting row with
--      (pb.plan_id = d.plan_id OR CAST(pb.id AS TEXT) = CAST(d.plan_id AS TEXT))
--    inside a per-row LATERAL (DPR Compliance Summary /api/dpr/summary-matrix,
--    /api/dpr/change-counts, QC holds list, shifting record joins). Without an index on
--    the id::text branch the OR cannot use idx_plan_board_plan_factory_unique, so every
--    DPR hourly row read the whole plan_board table. With it the planner can BitmapOr the
--    two index lookups. Same rows returned, only the access path changes.
--
-- 2. jc_details ((data->>'or_jr_no')) and ((TRIM(data->>'or_jr_no')))
--    jc_details had only the unique job_card_no index, so every lookup by OR number read
--    the whole table: the per-row Colour fallback in /api/dpr/recent (Supervisor app),
--    job card detail / print (WHERE TRIM(data->>'or_jr_no') = TRIM($1)) and the
--    job colour fallback.
--
-- Each index is created only when the table exists AND no btree index on it already leads
-- with the same expression (checked on pg_indexes.indexdef; some servers carry hand-made
-- indexes under other names, see migration 013), so this never adds a duplicate.
-- No traffic reaches the tables while migrations run, so a plain CREATE INDEX is safe.
-- On a fresh DB plan_board is created later by the inline schema bootstrap, which also
-- creates idx_plan_board_id_text (registerLegacyRoutes.js).
-- Rollback: DROP INDEX IF EXISTS idx_plan_board_id_text, idx_jc_details_or_jr_no,
--           idx_jc_details_or_jr_no_trim;
DO $$
BEGIN
  IF to_regclass('public.plan_board') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'plan_board'
          AND indexdef LIKE '%USING btree (((id)::text)%'
     ) THEN
    CREATE INDEX IF NOT EXISTS idx_plan_board_id_text ON plan_board ((id::text));
  END IF;

  IF to_regclass('public.jc_details') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'jc_details'
         AND indexdef LIKE '%USING btree (((data ->> ''or_jr_no''::text))%'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_jc_details_or_jr_no ON jc_details ((data->>'or_jr_no'));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'jc_details'
         AND indexdef LIKE '%USING btree (btrim((data ->> ''or_jr_no''::text))%'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_jc_details_or_jr_no_trim ON jc_details ((TRIM(data->>'or_jr_no')));
    END IF;
  END IF;
END
$$;
