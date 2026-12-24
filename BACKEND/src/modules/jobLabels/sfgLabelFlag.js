'use strict';

/**
 * Mould Master "SFG LABEL PRINT" (moulds.sfg_label_print): 'Yes' = SFG labels print for
 * this mould; 'No' or empty = they do not. The label routes check it before issuing.
 *
 * The column is filled once, when it is created: SFG std below 10 -> No, 10 and above ->
 * Yes, no std -> empty. After that only Mould Master changes it.
 *
 * Moulds sync MAIN -> LOCAL, so sync (ensureSyncRuntimeSchema) runs this before it reads
 * the table's columns. updated_at is kept (jms.sync_apply), so the fill is not pushed as
 * an edit. A LOCAL sets it 1 second back: its first full pull of moulds
 * (FIRST_FULL_PULL_SFG_PRINT_V1) then takes MAIN's values, including ones changed on
 * MAIN before this LOCAL was updated.
 */
async function ensureSfgLabelFlag(pool, { local = process.env.SERVER_TYPE === 'LOCAL' } = {}) {
  await pool.query(`
    DO $$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('moulds_sfg_label_print'));
      IF EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'moulds' AND column_name = 'sfg_std_packing')
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'moulds' AND column_name = 'sfg_label_print') THEN
        ALTER TABLE moulds ADD COLUMN sfg_label_print TEXT;
        PERFORM set_config('jms.sync_apply', 'on', true);
        UPDATE moulds m
           SET sfg_label_print = CASE WHEN s.std IS NULL THEN NULL WHEN s.std < 10 THEN 'No' ELSE 'Yes' END
               ${local ? ", updated_at = m.updated_at - INTERVAL '1 second'" : ''}
          FROM (SELECT id, substring(replace(sfg_std_packing::text, ',', '') from '[0-9]+(?:[.][0-9]+)?')::numeric AS std FROM moulds) s
         WHERE s.id = m.id${local ? '' : ' AND s.std IS NOT NULL'};
      END IF;
    END $$`);
}

/** 'Yes', 'No' or null (not set) from what a form or an Excel cell holds. */
function normalizeSfgLabelPrint(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(s)) return 'Yes';
  if (['no', 'n', 'false', '0'].includes(s)) return 'No';
  return null;
}

/** Why SFG labels must not print for this mould; null when they may. */
function sfgLabelBlockReason(flag, mould) {
  const f = normalizeSfgLabelPrint(flag);
  if (f === 'Yes') return null;
  const name = String(mould || '').trim() || 'this mould';
  return f === 'No'
    ? `SFG label printing is set to No for ${name} in Mould Master.`
    : `SFG Label Print is not set for ${name} in Mould Master. Choose Yes there to print labels.`;
}

module.exports = { ensureSfgLabelFlag, normalizeSfgLabelPrint, sfgLabelBlockReason };
