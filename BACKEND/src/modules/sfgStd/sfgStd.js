'use strict';

/**
 * STD SFG Qty check (pieces per bag, moulds.sfg_std_packing).
 *
 * For every setup (job + shift + machine) the Moulding Supervisor says whether the STD SFG
 * Qty of the mould is right. "Wrong" makes a request with the correct qty. Mould Master
 * changes only after the JMS Supervisor confirms the request (DPR > Print STD Label >
 * SFG STD). Until the supervisor answered, DPR entries and QC Verify are refused; while a
 * request waits, the mould's labels wait too (labelWaits.js).
 *
 * Moulds are written on MAIN only. A request confirmed on a factory server travels to MAIN,
 * which applies it (applyConfirmed) and sends the mould back. The factory server puts the
 * qty in its own copy at once, keeping the row's old updated_at: the copy is never pushed
 * and MAIN's row replaces it.
 *
 *   std_actual.sfg_std_*   the answer of this setup (syncs with the setup)
 *   sfg_std_changes        one row per request (syncs by sync_id)
 *   label_std_waits        QC checks whose labels wait (this server only)
 */

const SINCE_KEY = 'SFG_STD_CONFIRM_SINCE';
const MAX_QTY = 100000;

const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';

/** "20", " 1,200 ", "50 PCS" -> number; empty or 0 -> null. */
function stdNumber(v) {
  const m = String(v ?? '').replace(/,/g, '').trim().match(/^\d+(\.\d+)?/);
  const n = m ? Number(m[0]) : 0;
  return n > 0 ? n : null;
}

/** A qty typed by a person: whole number above 0, or null. */
function wholeQty(v) {
  const s = String(v ?? '').trim();
  const n = /^\d{1,7}$/.test(s) ? Number(s) : 0;
  return n > 0 && n <= MAX_QTY ? n : null;
}

function userError(message, code, status = 400) {
  return Object.assign(new Error(message), { sfgStd: true, code, httpStatus: status });
}

// ---- schema ----
const CHANGES_SQL = `
  CREATE TABLE IF NOT EXISTS sfg_std_changes (
    id SERIAL PRIMARY KEY,
    sync_id UUID NOT NULL DEFAULT gen_random_uuid(),
    factory_id INTEGER,
    mould_number TEXT NOT NULL,
    mould_factory_id INTEGER,
    mould_name TEXT NOT NULL DEFAULT '',
    old_std TEXT,
    entered_qty INTEGER NOT NULL,
    final_qty INTEGER,
    status TEXT NOT NULL DEFAULT 'PENDING',
    plan_id TEXT, order_no TEXT, machine TEXT, line TEXT, shift TEXT, dpr_date DATE,
    entered_by TEXT, entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by TEXT, decided_at TIMESTAMPTZ,
    reason TEXT,
    applied_at TIMESTAMPTZ, apply_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_sfg_std_changes ON sfg_std_changes(sync_id);
  CREATE INDEX IF NOT EXISTS idx_sfg_std_changes_mould ON sfg_std_changes(UPPER(TRIM(mould_number)), status);
  CREATE INDEX IF NOT EXISTS idx_sfg_std_changes_open ON sfg_std_changes(status, applied_at) WHERE applied_at IS NULL;
  CREATE TABLE IF NOT EXISTS label_std_waits (
    id SERIAL PRIMARY KEY, factory_id INTEGER, dpr_entry_id INTEGER NOT NULL,
    action TEXT NOT NULL, qty NUMERIC, requested_by TEXT, mould_number TEXT,
    status TEXT NOT NULL DEFAULT 'WAITING', note TEXT, tries INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), done_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS idx_label_std_waits_open ON label_std_waits(status, id);
  CREATE INDEX IF NOT EXISTS idx_label_std_waits_entry ON label_std_waits(dpr_entry_id);
`;

/**
 * std_actual is only altered when a column is missing: ALTER TABLE waits for a running
 * backup, and every query on the table would then queue behind it.
 */
const SETUP_COLUMNS_SQL = `
  DO $$
  BEGIN
    IF to_regclass('std_actual') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = current_schema() AND table_name = 'std_actual' AND column_name = 'sfg_std_change') THEN
      ALTER TABLE std_actual
        ADD COLUMN IF NOT EXISTS sfg_std_answer TEXT,
        ADD COLUMN IF NOT EXISTS sfg_std_qty NUMERIC,
        ADD COLUMN IF NOT EXISTS sfg_std_by TEXT,
        ADD COLUMN IF NOT EXISTS sfg_std_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS sfg_std_change UUID;
    END IF;
  END $$;
`;

async function createSchema(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sfg_std_schema'))`);
    const { rows } = await client.query(`SELECT to_regclass('label_std_waits') IS NOT NULL AS ready, to_regclass('std_actual') IS NOT NULL AS setups`);
    if (!rows[0] || !rows[0].ready) await client.query(CHANGES_SQL);
    await client.query(SETUP_COLUMNS_SQL);
    // From this moment new entries need the answer. Older ones: see entryState().
    await client.query(
      `INSERT INTO server_config (key, value)
       SELECT $1, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        WHERE NOT EXISTS (SELECT 1 FROM server_config WHERE key = $1)
       ON CONFLICT DO NOTHING`, [SINCE_KEY]);
    await client.query('COMMIT');
    return Boolean(rows[0] && rows[0].setups);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const readyByPool = new WeakMap();
/** Once per process; asked again while std_actual does not exist yet (first boot). */
function ensureSfgStdSchema(pool) {
  let p = readyByPool.get(pool);
  if (!p) {
    p = createSchema(pool).then((done) => { if (!done) readyByPool.delete(pool); },
      (e) => { readyByPool.delete(pool); throw e; });
    readyByPool.set(pool, p);
  }
  return p;
}

// ---- reading ----
/**
 * The mould of a plan and its standards. Plan ids repeat per factory: the plan of this
 * machine and factory comes first, and the mould of the plan's own factory (the same rule
 * as DPR Compliance). Returns null when the plan is not found; mould_number is null when
 * the plan's mould is not in Mould Master.
 */
async function planMould(db, { planId, machine, factoryId }) {
  const { rows } = await db.query(`
    SELECT m.std_wt_kg, m.runner_weight, m.no_of_cav, m.cycle_time,
           m.pcs_per_hour, m.manpower, m.sfg_std_packing, m.sfg_label_print,
           m.mould_number, m.mould_name, m.factory_id AS mould_factory_id,
           pb.order_no, pb.status AS plan_status, pb.factory_id AS plan_factory_id
      FROM plan_board pb
      LEFT JOIN mould_planning_summary mps
        ON mps.or_jr_no = pb.order_no AND mps.mould_name = pb.mould_name
      LEFT JOIN LATERAL (
        SELECT mm.* FROM moulds mm
        WHERE UPPER(TRIM(mm.mould_number)) = UPPER(TRIM(COALESCE(NULLIF(TRIM(mps.mould_no),''), NULLIF(TRIM(pb.mould_code),''), '')))
          AND TRIM(COALESCE(NULLIF(TRIM(mps.mould_no),''), NULLIF(TRIM(pb.mould_code),''), '')) <> ''
        ORDER BY (mm.factory_id IS NOT DISTINCT FROM pb.factory_id) DESC,
                 mm.updated_at DESC NULLS LAST, mm.id DESC
        LIMIT 1
      ) m ON TRUE
     WHERE pb.plan_id = $1
       AND ($3::int IS NULL OR pb.factory_id = $3 OR pb.factory_id IS NULL)
     ORDER BY (TRIM(COALESCE(pb.machine, '')) = $2::text) DESC,
              (pb.factory_id IS NOT DISTINCT FROM $3::int) DESC,
              (mps.mould_no IS NOT NULL) DESC,
              (m.no_of_cav IS NOT NULL) DESC NULLS LAST,
              m.updated_at DESC NULLS LAST, m.id DESC
     LIMIT 1`, [String(planId), clean(machine), factoryId || null]);
  return rows[0] || null;
}

const SAME_MOULD = (t, n) => `UPPER(TRIM(${t}.mould_number)) = UPPER(TRIM($${n}::text)) AND ${t}.mould_factory_id IS NOT DISTINCT FROM $${n + 1}::int`;

const lockMould = (client, m) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
  [`sfg_std:${m.mould_number.trim().toUpperCase()}|${m.mould_factory_id ?? ''}`]);

async function pendingFor(db, mould) {
  const { rows } = await db.query(
    `SELECT * FROM sfg_std_changes c WHERE c.status = 'PENDING' AND ${SAME_MOULD('c', 1)} ORDER BY c.entered_at DESC, c.id DESC LIMIT 1`,
    [mould.mould_number, mould.mould_factory_id]);
  return rows[0] || null;
}

/**
 * Factory server only: a qty confirmed on MAIN whose Mould Master row is still on its way.
 * Labels wait for it, at most 15 minutes. Returns the qty or null.
 */
async function arrivingQty(db, { mouldNumber, factoryId, std }) {
  if (!isLocal()) return null;
  const { rows } = await db.query(
    `SELECT final_qty FROM sfg_std_changes
      WHERE status = 'CONFIRMED' AND apply_note IS NULL AND decided_at > NOW() - INTERVAL '15 minutes'
        AND UPPER(TRIM(mould_number)) = UPPER(TRIM($1::text)) AND ($2::int IS NULL OR factory_id = $2 OR factory_id IS NULL)
      ORDER BY decided_at DESC LIMIT 1`, [mouldNumber, factoryId || null]);
  return rows[0] && rows[0].final_qty !== std ? rows[0].final_qty : null;
}
const onItsWay = (qty) => `Labels wait. The new STD SFG Qty ${qty} is on its way from the main server.`;

/**
 * What holds a job (all its setups), or null. The newest answer of the job decides:
 *   { rejection }  the JMS Supervisor rejected it. It holds until any setup of the job is
 *                  answered again, or a qty of the mould is confirmed later.
 *   { arriving }   a new qty whose request has not come here by sync yet.
 */
async function jobHold(db, { planId, factoryId }) {
  if (!clean(planId)) return null;
  const { rows } = await db.query(
    `SELECT c.status AS change_status, c.entered_qty, c.final_qty, c.reason, c.decided_by, c.decided_at, c.mould_number,
            s.sfg_std_qty, (c.id IS NULL AND s.sfg_std_change IS NOT NULL AND s.sfg_std_at > NOW() - INTERVAL '1 day') AS arriving,
            EXISTS (SELECT 1 FROM sfg_std_changes k
                     WHERE k.status = 'CONFIRMED' AND k.decided_at > c.decided_at
                       AND UPPER(TRIM(k.mould_number)) = UPPER(TRIM(c.mould_number)) AND k.mould_factory_id IS NOT DISTINCT FROM c.mould_factory_id) AS settled
       FROM std_actual s LEFT JOIN sfg_std_changes c ON c.sync_id = s.sfg_std_change
      WHERE s.plan_id = $1 AND ($2::int IS NULL OR s.factory_id = $2 OR s.factory_id IS NULL) AND s.sfg_std_at IS NOT NULL
      ORDER BY s.sfg_std_at DESC, s.id DESC LIMIT 1`, [clean(planId), factoryId || null]);
  if (!rows[0]) return null;
  const { arriving, settled, sfg_std_qty: qty, mould_number: mouldNumber, ...rejection } = rows[0];
  if (arriving) return { arriving: stdNumber(qty), mouldNumber: null };
  return rejection.change_status === 'REJECTED' && !settled ? { rejection, mouldNumber } : null;
}

const holdText = (h) => (h.rejection
  ? `Labels wait. The JMS Supervisor rejected ${h.rejection.entered_qty}. The Moulding Supervisor must confirm STD SFG Qty again in the Supervisor app.`
  : `Labels wait. The new STD SFG Qty ${h.arriving || ''} has not arrived on this server yet.`);

/** Why a job prints no labels now (rejected, or a new qty on its way), or null. */
async function jobHoldError(pool, key) {
  await ensureSfgStdSchema(pool);
  const h = await jobHold(pool, key);
  return h ? holdText(h) : null;
}

/**
 * The same for a label request, which may name its plan, only its batch (our_code), or just
 * the order: then every plan of the order counts whose rejected qty is of this mould.
 */
async function labelHoldError(pool, { planId, ourCode, orderNo, mouldNumber, factoryId }) {
  await ensureSfgStdSchema(pool);
  const [plan, code] = [clean(planId), clean(ourCode)];
  const { rows } = await pool.query(
    `SELECT DISTINCT TRIM(plan_id) AS plan_id, factory_id FROM plan_board
      WHERE TRIM(COALESCE(order_no, '')) = $1 AND ($2 = '' OR TRIM(plan_id) = $2) AND ($3 = '' OR TRIM(COALESCE(our_code, '')) = $3)
        AND ($4::int IS NULL OR factory_id = $4 OR factory_id IS NULL)`, [clean(orderNo), plan, code, factoryId || null]);
  const jobs = rows.length ? rows : [{ plan_id: plan, factory_id: factoryId }];
  const same = (n) => !n || !clean(mouldNumber) || clean(n).toUpperCase() === clean(mouldNumber).toUpperCase();
  for (const j of jobs) {
    const h = await jobHold(pool, { planId: j.plan_id, factoryId: j.factory_id || factoryId });
    if (h && (plan || code || (h.mouldNumber && same(h.mouldNumber)))) return holdText(h);
  }
  return null;
}

async function setupRow(db, { planId, shift, date, machine, factoryId }) {
  const { rows } = await db.query(
    `SELECT s.id, s.sfg_std_answer, s.sfg_std_qty, s.sfg_std_by, s.sfg_std_at, s.sfg_std_change::text AS sfg_std_change,
            c.status AS change_status, c.entered_qty, c.final_qty, c.reason, c.decided_by, c.decided_at
       FROM std_actual s
       LEFT JOIN sfg_std_changes c ON c.sync_id = s.sfg_std_change AND c.status <> 'REJECTED'
      WHERE s.plan_id = $1 AND s.shift = $2 AND s.dpr_date::date = $3::date AND s.machine = $4
        AND ($5::int IS NULL OR s.factory_id = $5 OR s.factory_id IS NULL)
      ORDER BY s.id DESC LIMIT 1`, [String(planId), shift, date, machine, factoryId || null]);
  return rows[0] || null;
}

/** Answered, and not rejected: after a Reject the supervisor must confirm again. */
const isConfirmed = (setup) => Boolean(setup && setup.sfg_std_at) && setup.change_status !== 'REJECTED';

/** Everything about one setup. mould: pass planMould()'s row when it is already loaded. */
async function setupState(pool, key, mould) {
  await ensureSfgStdSchema(pool);
  const m = mould === undefined ? await planMould(pool, key) : mould;
  const own = await setupRow(pool, key);
  if (!m || !m.mould_number) return { mould: null, setup: own, std: null, pending: null, hold: null, confirmed: true };
  // Plan ids repeat per factory: the factory of the plan that was found.
  const hold = await jobHold(pool, { planId: key.planId, factoryId: key.factoryId || m.plan_factory_id });
  const setup = own && hold && hold.rejection ? { ...own, ...hold.rejection } : own;
  const std = stdNumber(m.sfg_std_packing);
  return { mould: m, setup, std, pending: await pendingFor(pool, m), hold, confirmed: isConfirmed(setup) };
}

/** What the Supervisor app shows (part of /api/std-actual/status). */
function publicState(st) {
  const s = st.setup;
  return {
    mould: st.mould ? st.mould.mould_number : null,
    std: st.std,
    saved: Boolean(s),
    confirmed: st.confirmed,
    answer: s && s.sfg_std_at ? s.sfg_std_answer : null,
    qty: s && s.sfg_std_at ? stdNumber(s.sfg_std_qty) : null,
    change: s && s.change_status
      ? { status: s.change_status, entered_qty: s.entered_qty, final_qty: s.final_qty, reason: s.reason, decided_by: s.decided_by }
      : null,
    pending: st.pending ? { qty: st.pending.entered_qty, by: st.pending.entered_by, machine: st.pending.machine } : null
  };
}

const NOT_SAVED = 'Setup not saved. Confirm STD SFG Qty first.';
const OLD_APP = ' If you do not see the question, close the app and open it again.';

/** The answer sent by the app -> { answer, qty, seen }; null when there is none. */
function readAnswer(p) {
  const answer = clean(p && p.SfgStdAnswer, 10).toUpperCase();
  if (!answer) return null;
  if (!['RIGHT', 'WRONG'].includes(answer)) throw userError(NOT_SAVED, 'SFG_STD_CONFIRM');
  return { answer, qty: p.SfgStdQty, seen: p.SfgStdSeen === undefined ? undefined : stdNumber(p.SfgStdSeen) };
}

/** Refuse an answer that cannot be saved. Returns the qty the person confirms. */
function checkAnswer(a, { std, pending }) {
  if (a.seen !== undefined && a.seen !== std) {
    throw userError(`STD SFG Qty in Mould Master is now ${std || 'blank'}. Check it again.`, 'SFG_STD_CHANGED', 409);
  }
  if (a.answer === 'RIGHT') {
    if (!std) throw userError('STD SFG Qty is not filled in Mould Master. Enter the correct qty.', 'SFG_STD_CONFIRM');
    return std;
  }
  const qty = wholeQty(a.qty);
  if (!qty) throw userError(`Enter a whole number above 0${Number(a.qty) > MAX_QTY ? `, up to ${MAX_QTY}` : ''}.`, 'SFG_STD_QTY');
  if (qty === std && !pending) throw userError('This is the same as STD. Go back and press "Yes, right".', 'SFG_STD_QTY');
  return qty;
}

/** Save the supervisor's answer on a saved setup. Returns the request it made or joined. */
async function saveAnswer(pool, key, a, { by, line, orderNo }) {
  await ensureSfgStdSchema(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const m = await planMould(client, key);
    if (!m || !m.mould_number) { await client.query('ROLLBACK'); return null; }
    // One at a time per mould, so there is one open request (JMS Supervisor decides under it too).
    await lockMould(client, m);
    const setup = await setupRow(client, key);
    if (!setup) throw userError('Save the setup first.', 'SFG_STD_NO_SETUP', 409);
    const std = stdNumber((await planMould(client, key)).sfg_std_packing);
    const pending = await pendingFor(client, m);
    const qty = checkAnswer(a, { std, pending });
    const right = qty === std;
    let change = null;

    if (!right && pending && pending.entered_qty === qty) {
      change = pending; // the same correct qty is already waiting
    } else if (!right) {
      const vals = [qty, m.sfg_std_packing || null, String(key.planId), orderNo || m.order_no || null, key.machine || null,
        clean(line, 50) || null, key.shift, key.date, by];
      change = (await client.query(
        pending
          ? `UPDATE sfg_std_changes SET entered_qty = $1, old_std = $2, plan_id = $3, order_no = $4, machine = $5, line = $6,
                    shift = $7, dpr_date = $8::date, entered_by = $9, entered_at = NOW(), updated_at = NOW()
              WHERE id = $10 RETURNING *`
          : `INSERT INTO sfg_std_changes (entered_qty, old_std, plan_id, order_no, machine, line, shift, dpr_date, entered_by,
                    factory_id, mould_number, mould_factory_id, mould_name)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13) RETURNING *`,
        pending ? [...vals, pending.id]
          : [...vals, key.factoryId || m.plan_factory_id || null, m.mould_number, m.mould_factory_id, m.mould_name || ''])).rows[0];
    }
    await client.query(
      `UPDATE std_actual SET sfg_std_answer = $2, sfg_std_qty = $3, sfg_std_by = $4, sfg_std_at = NOW(),
              sfg_std_change = $5::uuid, sfgqty_act = $3, updated_at = NOW() WHERE id = $1`,
      [setup.id, right ? 'RIGHT' : 'WRONG', qty, by, change ? change.sync_id : null]);
    // Changed their mind: take back the request only this setup asked for.
    if (right && setup.sfg_std_change) {
      await client.query(
        `UPDATE sfg_std_changes c SET status = 'CANCELLED', reason = 'The supervisor confirmed the old STD', decided_by = $2, decided_at = NOW(), updated_at = NOW()
          WHERE c.sync_id = $1::uuid AND c.status = 'PENDING'
            AND NOT EXISTS (SELECT 1 FROM std_actual s WHERE s.sfg_std_change = c.sync_id)`,
        [setup.sfg_std_change, by]);
    }
    await client.query('COMMIT');
    return { mould: m, change, right };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// ---- DPR and QC ----
/**
 * Error for a DPR entry on a setup without an answer, or null. Production always needs it.
 * A downtime entry needs it only when the setup was saved; "No plan" never does.
 */
async function dprBlock(pool, key, { production, entryType }) {
  if (!key.planId || !key.machine || (!production && /^NoPlan$/i.test(entryType || ''))) return null;
  const st = await setupState(pool, key);
  if (!st.mould || st.confirmed) return null;
  if (!st.setup) return production ? 'DPR not saved. Save the One-time Setup and confirm STD SFG Qty first.' + OLD_APP : null;
  if (st.setup.change_status === 'REJECTED') {
    return `DPR not saved. The JMS Supervisor rejected ${st.setup.entered_qty}. Confirm STD SFG Qty again, then submit again.`;
  }
  return 'DPR not saved. This setup was saved before the update. Confirm STD SFG Qty first, then submit again.' + OLD_APP;
}

/** Until when a setup's shift takes entries (the app changes shift at 08:10 and 20:10). */
const SHIFT_END = `((CASE WHEN d.shift = 'Night' THEN d.dpr_date::date + 1 + TIME '08:10' ELSE d.dpr_date::date + TIME '20:10' END) AT TIME ZONE 'Asia/Kolkata')`;

/**
 * State of one DPR entry for QC: { needsAnswer, wait, message, mould }.
 *   needsAnswer  Verify is refused
 *   wait         why its labels wait: CONFIRM | DECISION | REJECTED | null
 * An entry made before this check existed is free once its shift is over or its job stopped:
 * no next DPR entry will ask the supervisor.
 */
async function entryState(pool, entryId) {
  await ensureSfgStdSchema(pool);
  const { rows } = await pool.query(
    `SELECT d.id, d.plan_id, d.machine, d.shift, d.dpr_date::date::text AS date, d.factory_id,
            (COALESCE(d.good_qty, 0) > 0 OR COALESCE(d.shots, 0) > 0) AS production,
            d.created_at < (SELECT value::timestamptz FROM server_config WHERE key = $2) AS old,
            NOW() >= ${SHIFT_END} AS shift_over
       FROM dpr_hourly d WHERE d.id = $1`, [entryId, SINCE_KEY]);
  const d = rows[0];
  const free = { needsAnswer: false, wait: null, message: null, mould: null };
  if (!d || !clean(d.plan_id)) return free;
  const st = await setupState(pool, { planId: d.plan_id, shift: d.shift, date: d.date, machine: d.machine, factoryId: d.factory_id });
  if (!st.mould) return free;
  const running = /^running$/i.test(st.mould.plan_status || '');
  const answered = Boolean(st.setup && st.setup.sfg_std_at);
  // A downtime entry of a job without a setup has nobody to ask.
  const asked = d.production || Boolean(st.setup);
  // After a Reject it waits while the job runs; a stopped job has nobody left to ask.
  const needsAnswer = asked && (st.hold && st.hold.rejection ? running : !answered && !(d.old && (d.shift_over || !running)));
  const out = { ...free, needsAnswer, mould: st.mould };
  if (st.hold) {
    out.wait = st.hold.rejection ? 'REJECTED' : 'DECISION';
    out.message = holdText(st.hold);
  } else if (needsAnswer) {
    out.wait = 'CONFIRM';
    out.message = 'Labels wait. Moulding has still not confirmed the SFG Qty for this job.';
  } else if (st.pending) {
    out.wait = 'DECISION';
    out.message = `Labels wait. The JMS Supervisor must confirm the new STD SFG Qty ${st.pending.entered_qty} first (DPR > Print STD Label > SFG STD).`;
  } else {
    const qty = await arrivingQty(pool, { mouldNumber: st.mould.mould_number, factoryId: d.factory_id, std: st.std });
    if (qty) { out.wait = 'DECISION'; out.message = onItsWay(qty); }
  }
  return out;
}

const CANNOT_VERIFY = 'Cannot verify. Moulding has still not confirmed the SFG Qty for this job. Ask the Moulding Supervisor to confirm STD SFG Qty in the Supervisor app.';

/** Error text while a new qty waits for this mould (labels printed without a QC check). */
async function pendingLabelError(pool, mouldNumber, factoryId, std) {
  if (!clean(mouldNumber)) return null;
  await ensureSfgStdSchema(pool);
  const { rows } = await pool.query(
    `SELECT entered_qty FROM sfg_std_changes
      WHERE status = 'PENDING' AND UPPER(TRIM(mould_number)) = UPPER(TRIM($1::text))
        AND ($2::int IS NULL OR factory_id = $2 OR mould_factory_id = $2 OR mould_factory_id IS NULL)
      ORDER BY entered_at DESC LIMIT 1`, [mouldNumber, factoryId || null]);
  if (!rows[0]) {
    const qty = await arrivingQty(pool, { mouldNumber, factoryId, std: stdNumber(std) });
    return qty ? onItsWay(qty) : null;
  }
  return `Labels wait. A new STD SFG Qty (${rows[0].entered_qty}) of this mould is waiting for the JMS Supervisor: DPR > Print STD Label > SFG STD.`;
}

/**
 * Labels in the print queue were made with this STD. True when a new qty waits for a
 * decision, or was confirmed since: they must not print. The answer may have been given on
 * the other server, so the queue is checked against the synced table, not only on saving.
 */
async function queuedStdIsOld(pool, { mouldNumber, factoryId, std }) {
  if (await pendingLabelError(pool, mouldNumber, factoryId, std)) return true;
  const { rows } = await pool.query(
    `SELECT c.final_qty, (SELECT m.sfg_std_packing FROM moulds m
                           WHERE UPPER(TRIM(m.mould_number)) = UPPER(TRIM($1::text)) AND ($2::int IS NULL OR m.factory_id = $2 OR m.factory_id IS NULL)
                           ORDER BY (m.factory_id = $2) DESC NULLS LAST, m.id LIMIT 1) AS std_now
       FROM sfg_std_changes c
      WHERE c.status = 'CONFIRMED' AND c.apply_note IS NULL AND c.decided_at > NOW() - INTERVAL '30 days'
        AND UPPER(TRIM(c.mould_number)) = UPPER(TRIM($1::text)) AND ($2::int IS NULL OR c.factory_id = $2 OR c.factory_id IS NULL)
      ORDER BY c.decided_at DESC LIMIT 1`, [mouldNumber, factoryId || null]);
  const c = rows[0];
  return Boolean(c) && stdNumber(std) !== c.final_qty && stdNumber(c.std_now) === c.final_qty;
}

// ---- JMS Supervisor ----
/**
 * Confirm or reject one waiting request. entered = the qty the JMS Supervisor saw: when the
 * supervisor changed it meanwhile, nothing is decided.
 */
async function decide(pool, { id, action, qty, entered, reason, by, factoryId }) {
  await ensureSfgStdSchema(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const find = async (lock) => (await client.query(
      `SELECT * FROM sfg_std_changes WHERE sync_id::text = $1 AND ($2::int IS NULL OR factory_id = $2 OR factory_id IS NULL) ${lock}`,
      [String(id), factoryId || null])).rows[0];
    const first = await find('');
    if (first) await lockMould(client, first);
    const c = await find('FOR UPDATE');
    if (!c || c.status !== 'PENDING') throw userError('This change was already confirmed, rejected or taken back. The list is refreshed.', 'SFG_STD_DONE', 409);
    if (entered !== undefined && Number(entered) !== c.entered_qty) {
      throw userError(`${c.mould_name || c.mould_number}: the supervisor changed the qty to ${c.entered_qty}. Check it again.`, 'SFG_STD_CHANGED', 409);
    }
    const confirm = action === 'CONFIRM';
    const final = confirm ? wholeQty(qty) : null;
    if (confirm && !final) throw userError('Enter a whole number above 0.', 'SFG_STD_QTY');
    const why = clean(reason, 300);
    if (!confirm && !why) throw userError('Type the reason for rejecting.', 'SFG_STD_REASON');
    const row = (await client.query(
      `UPDATE sfg_std_changes SET status = $2, final_qty = $3, reason = $4, decided_by = $5, decided_at = NOW(), updated_at = NOW()
        WHERE id = $1 RETURNING *`, [c.id, confirm ? 'CONFIRMED' : 'REJECTED', final, confirm ? null : why, by])).rows[0];
    if (confirm) {
      if (isLocal()) await previewOnLocal(client, row);
      else await applyRow(client, row);
    }
    await client.query('COMMIT');
    return row;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Factory server: use the new qty now. updated_at stays, so MAIN's row still wins. */
async function previewOnLocal(client, c) {
  await client.query(`SELECT set_config('jms.sync_apply', 'on', true)`);
  await client.query(
    `UPDATE moulds SET sfg_std_packing = $1 WHERE UPPER(TRIM(mould_number)) = UPPER(TRIM($2)) AND factory_id IS NOT DISTINCT FROM $3::int`,
    [String(c.final_qty), c.mould_number, c.mould_factory_id]);
  await client.query(`SELECT set_config('jms.sync_apply', 'off', true)`);
}

/** MAIN: write one confirmed request into Mould Master, with its history line. */
async function applyRow(client, c) {
  const m = (await client.query(
    `SELECT id, mould_number, factory_id, sfg_std_packing FROM moulds
      WHERE UPPER(TRIM(mould_number)) = UPPER(TRIM($1)) AND factory_id IS NOT DISTINCT FROM $2::int
      ORDER BY id LIMIT 1 FOR UPDATE`, [c.mould_number, c.mould_factory_id])).rows[0];
  let note = null;
  if (!m) {
    note = 'Mould not found in Mould Master';
  } else if (stdNumber(m.sfg_std_packing) !== c.final_qty) {
    // Confirmed in a factory without internet, and Mould Master changed after that: keep the later one.
    const later = await client.query(
      `SELECT 1 FROM mould_audit_logs WHERE mould_id = $1 AND factory_id IS NOT DISTINCT FROM $2::int
          AND changed_at > $3::timestamptz AND changed_fields::text LIKE '%"sfg_std_packing"%' LIMIT 1`,
      [m.mould_number, m.factory_id, c.decided_at]);
    if (later.rows.length) {
      note = `Not used: Mould Master was changed later to ${m.sfg_std_packing || 'blank'}`;
    } else {
      await client.query('UPDATE moulds SET sfg_std_packing = $1, updated_at = NOW() WHERE id = $2', [String(c.final_qty), m.id]);
      await client.query(
        `INSERT INTO mould_audit_logs(mould_id, action_type, changed_fields, changed_by, factory_id) VALUES ($1, 'UPDATE', $2, $3, $4)`,
        [m.mould_number, JSON.stringify({ sfg_std_packing: { old: m.sfg_std_packing, new: String(c.final_qty) } }),
          `${c.decided_by || 'JMS Supervisor'} (SFG STD, entered by ${c.entered_by || 'supervisor'})`, m.factory_id]);
    }
  }
  await client.query('UPDATE sfg_std_changes SET applied_at = NOW(), apply_note = $2, updated_at = NOW() WHERE id = $1', [c.id, note]);
}

/** MAIN: apply what factory servers confirmed. Safe to run at once in several workers. */
async function applyConfirmed(pool) {
  if (isLocal()) return 0;
  await ensureSfgStdSchema(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM sfg_std_changes WHERE status = 'CONFIRMED' AND applied_at IS NULL ORDER BY decided_at, id LIMIT 200 FOR UPDATE SKIP LOCKED`);
    for (const c of rows) await applyRow(client, c);
    await client.query('COMMIT');
    return rows.length;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Sync: newer row wins, but what MAIN wrote into Mould Master is final. An older or a
 * not-yet-applied copy never replaces it, whatever the clocks say.
 */
const SFG_STD_UPSERT_RULE = (t) => `(
       ((EXCLUDED.updated_at > ${t}.updated_at OR ${t}.updated_at IS NULL) AND NOT (${t}.applied_at IS NOT NULL AND EXCLUDED.applied_at IS NULL))
    OR (EXCLUDED.applied_at IS NOT NULL AND ${t}.applied_at IS NULL))`;

module.exports = {
  ensureSfgStdSchema, planMould, setupState, publicState, isConfirmed, readAnswer, checkAnswer, saveAnswer,
  dprBlock, entryState, pendingLabelError, jobHoldError, labelHoldError, queuedStdIsOld, decide, applyConfirmed, SFG_STD_UPSERT_RULE,
  stdNumber, wholeQty, userError, clean, isLocal, NOT_SAVED, OLD_APP, CANNOT_VERIFY, SINCE_KEY
};
