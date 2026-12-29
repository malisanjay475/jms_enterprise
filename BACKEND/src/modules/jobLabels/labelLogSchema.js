'use strict';

// job_card_label_print_log: one row per printed identification label (planning board
// Print Label and the QC app). It syncs LOCAL <-> MAIN, so sync (ensureSyncRuntimeSchema)
// runs this before it reads the table's columns; otherwise synced rows would lose the
// v1.281.0 columns (qc_status, source, ...). The label routes run it too.

const CREATE_SQL = `
  CREATE TABLE IF NOT EXISTS job_card_label_print_log (
    id SERIAL PRIMARY KEY,
    label_uid TEXT UNIQUE NOT NULL,
    order_no TEXT,
    jc_no TEXT,
    plan_id TEXT,
    our_code TEXT,
    machine_name TEXT,
    mould_no TEXT,
    mould_name TEXT,
    client_name TEXT,
    item_name TEXT,
    colour TEXT,
    label_no INTEGER,
    total_labels INTEGER,
    label_qty NUMERIC,
    plan_qty NUMERIC,
    sfg_std_packing NUMERIC,
    qr_payload JSONB,
    printed_by TEXT,
    printed_at TIMESTAMP DEFAULT NOW(),
    factory_id INTEGER
  )
`;

// v1.281.0: QC status labels and the plan-qty limit (issueJobLabels)
const ALTER_SQL = `
  ALTER TABLE job_card_label_print_log
    ADD COLUMN IF NOT EXISTS qc_status TEXT,
    ADD COLUMN IF NOT EXISTS source TEXT,
    ADD COLUMN IF NOT EXISTS print_reason TEXT,
    ADD COLUMN IF NOT EXISTS over_plan BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS shift_text TEXT,
    ADD COLUMN IF NOT EXISTS dpr_entry_id INTEGER
`;

let ready = null;

/** Create the table and its v1.281.0 columns once per process. */
function ensureLabelLogSchema(pool) {
  if (!ready) {
    ready = (async () => {
      await pool.query(CREATE_SQL);
      await pool.query(ALTER_SQL);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

module.exports = { ensureLabelLogSchema };
