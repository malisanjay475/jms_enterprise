-- Index for the Production Completion Report (GET /api/planning/completed): it lists
-- a factory's COMPLETED plans newest-first with a LIMIT (500 on screen, up to
-- 100000 for Excel export). With this partial index the newest completed plans are
-- read in order straight from the index instead of filtering + sorting every
-- completed plan of the factory on each open. The second index serves the
-- "All Factories" view (no factory filter): measured on a synthetic 24k-plan copy,
-- 1.47 s -> ~20 ms for the default 500 rows. The fields=lookup variant used by the
-- Planning page (same filter and order) benefits too.
-- No traffic reaches the table while migrations run, so a plain CREATE INDEX is safe
-- (CONCURRENTLY is not allowed inside the migration transaction).
-- Guarded: on a fresh DB plan_board / its completed_at column are created later by
-- the inline schema bootstrap, which also creates this index (registerLegacyRoutes.js).
-- Rollback: DROP INDEX IF EXISTS idx_plan_board_completed_factory_at;
--           DROP INDEX IF EXISTS idx_plan_board_completed_at;
DO $$
BEGIN
  IF to_regclass('public.plan_board') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'plan_board' AND column_name = 'completed_at')
     AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'plan_board' AND column_name = 'factory_id') THEN
    CREATE INDEX IF NOT EXISTS idx_plan_board_completed_factory_at
      ON plan_board (factory_id, completed_at DESC)
      WHERE status = 'COMPLETED';
    CREATE INDEX IF NOT EXISTS idx_plan_board_completed_at
      ON plan_board (completed_at DESC)
      WHERE status = 'COMPLETED';
  END IF;
END
$$;
