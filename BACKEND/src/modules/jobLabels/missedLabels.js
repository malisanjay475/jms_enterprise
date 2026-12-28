'use strict';

/**
 * Missed labels (DPR > Print STD Label > Missed labels).
 *
 * QC checks put their labels in the queue at that moment. When that was not possible (SFG
 * Label Print not set yet, no STD, plan qty full ...) nothing comes back to them later.
 * This lists the hours of a period whose labels were never made, with the reason, and
 * makes them on request - with the same rules as the QC check itself (deps.play =
 * queueQcLabels), so an hour can never get its labels twice.
 *
 * A "unit" is one hour (dpr_hourly row) and one QC status: an hour partly on hold has two.
 */

const QC = { OK: 'QC OK', HOLD: 'QC HOLD', REWORK: 'QC REWORK', REJECT: 'QC REJECT' };
const MAX_DAYS = 7;
const MAX_UNITS = 50; // per request; the page sends more in turns
const TEXT = {
  unverified: 'QC has not verified this hour',
  deviation: 'QC found a deviation. QC must choose the labels in the QC app',
  waiting: 'Waits for the SFG STD confirmation, then comes by itself',
  noOrder: 'This DPR entry has no order',
  flagLate: 'SFG Label Print was set to Yes after QC checked',
  stdLate: 'SFG STD was filled after QC checked',
  other: 'Not made when QC checked'
};

// This server's label log starts here; nobody missed a label before it.
const STARTED = `(SELECT (MIN(created_at) AT TIME ZONE 'Asia/Kolkata')::date FROM qc_label_carry_log)`;

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v) => Number(v) || 0;

// Hours with good pieces or an active hold. $1 factory; the caller adds which ones.
const entriesSql = (where) => `
  SELECT d.id, d.machine, d.dpr_date::text AS dpr_date, d.shift, d.hour_slot, d.colour, COALESCE(d.good_qty, 0)::float8 AS good_qty,
         d.plan_id, d.order_no, d.jobcard_no, pb.our_code, pb.order_no AS plan_order_no, pb.mould_name,
         COALESCE(ml.line, d.line) AS line,
         v.status AS v_status, v.qc_good_qty::float8 AS qc_good_qty, v.verified_by, v.verified_at,
         COALESCE(h.hold, 0)::float8 AS hold_qty, COALESCE(h.rework, 0)::float8 AS rework_qty,
         COALESCE(made.st, '{}') AS made, COALESCE(w.st, '{}') AS waiting, c.error AS removed, c.printed_by AS removed_by
    FROM dpr_hourly d
    LEFT JOIN LATERAL (
      SELECT our_code, order_no, mould_name FROM plan_board pb0
       WHERE TRIM(COALESCE(pb0.plan_id, '')) = TRIM(COALESCE(d.plan_id, ''))
         AND (pb0.factory_id = d.factory_id OR pb0.factory_id IS NULL OR d.factory_id IS NULL)
       ORDER BY pb0.id DESC LIMIT 1) pb ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(NULLIF(TRIM(m.line), ''), NULLIF(TRIM(m.building), '')) AS line FROM machines m
       WHERE m.machine = d.machine ORDER BY (m.factory_id = d.factory_id) DESC NULLS LAST, m.id LIMIT 1) ml ON true
    LEFT JOIN LATERAL (
      SELECT status, qc_good_qty, verified_by, verified_at FROM qc_verifications v0
       WHERE v0.dpr_entry_id = d.id ORDER BY v0.id DESC LIMIT 1) v ON true
    LEFT JOIN (
      SELECT q.dpr_entry_id,
             SUM(COALESCE(q.qty_on_hold, d1.good_qty)) FILTER (WHERE COALESCE(q.hold_type, 'HOLD') <> 'REWORK') AS hold,
             SUM(COALESCE(q.qty_on_hold, d1.good_qty)) FILTER (WHERE q.hold_type = 'REWORK') AS rework
        FROM qc_holds q JOIN dpr_hourly d1 ON d1.id = q.dpr_entry_id
       WHERE q.status = 'ACTIVE' GROUP BY 1) h ON h.dpr_entry_id = d.id
    LEFT JOIN (
      SELECT dpr_entry_id, array_agg(DISTINCT qc_status) AS st FROM (
        SELECT dpr_entry_id, qc_status FROM qc_label_carry_log WHERE dpr_entry_id IS NOT NULL
        UNION ALL
        SELECT dpr_entry_id, qc_status FROM job_card_label_print_log
         WHERE dpr_entry_id IS NOT NULL AND source = 'qc' AND ($1::int IS NULL OR factory_id = $1 OR factory_id IS NULL)) x
       GROUP BY 1) made ON made.dpr_entry_id = d.id
    LEFT JOIN (
      SELECT dpr_entry_id, array_agg(DISTINCT action) AS st FROM label_std_waits WHERE status = 'WAITING' GROUP BY 1) w ON w.dpr_entry_id = d.id
    LEFT JOIN LATERAL (
      SELECT j.error, j.printed_by FROM label_print_jobs j
       WHERE j.dpr_entry_id = d.id AND j.status = 'CANCELLED' ORDER BY j.id DESC LIMIT 1) c ON true
   WHERE d.is_deleted = false AND ($1::int IS NULL OR d.factory_id = $1 OR d.factory_id IS NULL)
     AND (COALESCE(d.good_qty, 0) > 0 OR h.dpr_entry_id IS NOT NULL) AND ${where}`;

/**
 * The labels an hour should have and does not: [{ status, qty, good }]; blocked = why they
 * cannot be made now. good = what queueQcLabels takes (it leaves out the held pieces itself).
 */
function unitsOf(e) {
  const out = [];
  if (e.hold_qty > 0) out.push({ status: 'HOLD', qty: e.hold_qty });
  if (e.rework_qty > 0) out.push({ status: 'REWORK', qty: e.rework_qty });
  const held = e.hold_qty + e.rework_qty;
  if (!e.v_status) {
    if (e.good_qty > held) out.push({ status: 'OK', qty: e.good_qty - held, blocked: TEXT.unverified });
  } else if (e.v_status === 'Deviation') {
    if (e.good_qty > held) out.push({ status: 'OK', qty: e.good_qty - held, blocked: TEXT.deviation });
  } else if (e.v_status === 'Rejected') {
    if (e.good_qty > 0) out.push({ status: 'REJECT', qty: e.good_qty });
  } else if (num(e.qc_good_qty) > held) {
    out.push({ status: 'OK', qty: num(e.qc_good_qty) - held, good: num(e.qc_good_qty) });
  }
  return out.filter((u) => !e.made.includes(QC[u.status])
    // QC chose the labels of a deviation in the app: done, whatever the status.
    && !(u.blocked === TEXT.deviation && e.made.length))
    .map((u) => (e.waiting.includes(u.status) ? { ...u, blocked: TEXT.waiting } : u));
}

const jobOf = (e) => ({
  or_jr_no: clean(e.order_no || e.plan_order_no), jc_no: clean(e.jobcard_no), plan_id: clean(e.plan_id), our_code: clean(e.our_code)
});
const jobKey = (j) => [j.plan_id, j.or_jr_no, j.jc_no, j.our_code].join('|');

/** Run fn over list, a few at a time. */
async function each(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const x = list[i]; i += 1; await fn(x); }
  }));
}

/** When SFG Label Print became Yes / the STD was filled last, per mould (audit times are UTC). */
async function lateChanges(pool, moulds, factoryId) {
  const out = new Map();
  if (!moulds.length) return out;
  const { rows } = await pool.query(
    `SELECT mould_id,
            MAX(changed_at) FILTER (WHERE changed_fields->'sfg_label_print'->>'new' = 'Yes') AT TIME ZONE 'UTC' AS flag,
            MAX(changed_at) FILTER (WHERE changed_fields ? 'sfg_std_packing' AND COALESCE(changed_fields->'sfg_std_packing'->>'old', '') = '') AT TIME ZONE 'UTC' AS std
       FROM mould_audit_logs
      WHERE mould_id = ANY($1::text[]) AND action_type = 'UPDATE' AND ($2::int IS NULL OR factory_id = $2 OR factory_id IS NULL)
      GROUP BY 1`, [moulds, factoryId]).catch((e) => { if (e.code === '42P01') return { rows: [] }; throw e; });
  rows.forEach((r) => out.set(r.mould_id, r));
  return out;
}

/**
 * Hours from (from, shift) up to (to) whose labels were not made.
 * deps: summary(job, factoryId) = jobLabelSummary, carryKey(sum, colour, status, factoryId),
 * sort(rows) = line > machine > hour.
 * Returns { rows, jobs }: jobs[key] = { std, remaining, carry } for the count on the page.
 */
async function listMissed(pool, deps, { factoryId, from, shift, to }) {
  const { rows } = await pool.query(
    entriesSql(`d.dpr_date BETWEEN $2::date AND $3::date AND NOT (d.dpr_date = $2::date AND $4::boolean AND d.shift = 'Day')
      AND d.dpr_date >= ${STARTED}`),
    [factoryId, from, to, shift === 'Night']);
  const units = [];
  rows.forEach((e) => unitsOf(e).forEach((u) => units.push({ e, u, job: jobOf(e) })));

  const jobs = new Map();
  units.forEach((x) => { const k = jobKey(x.job); if (!jobs.has(k)) jobs.set(k, { job: x.job }); });
  await each([...jobs.values()], 4, async (j) => {
    if (!j.job.or_jr_no) { j.error = TEXT.noOrder; return; }
    try { j.sum = await deps.summary(j.job, factoryId); } catch (err) {
      if (!err || !err.printStatus) throw err;
      j.off = !!err.sfgLabelOff; // this mould prints no labels: nothing is missing
      j.error = err.message;
    }
  });
  const mouldNo = (j) => (j.sum ? clean(j.sum.header.mould_no) : '');
  const late = await lateChanges(pool, [...new Set([...jobs.values()].map(mouldNo).filter(Boolean))], factoryId);

  const carries = new Map();
  const outJobs = {};
  const out = [];
  units.forEach(({ e, u, job }) => {
    const k = jobKey(job);
    const j = jobs.get(k);
    if (j.off) return;
    let why = u.blocked || j.error || null;
    let carryKey = null;
    if (j.sum) {
      outJobs[k] = { std: j.sum.sfg_std, remaining: j.sum.remaining_labels, plan_qty: j.sum.plan_qty };
      carryKey = deps.carryKey(j.sum, e.colour, u.status, factoryId);
      carries.set(carryKey, 0);
      if (!why && !j.sum.remaining_labels) why = `All labels for this job are printed (plan ${j.sum.plan_qty} pcs). Ask PPC to print more.`;
    }
    const blocked = !!why;
    if (!blocked) {
      const l = late.get(mouldNo(j)) || {};
      const at = new Date(e.verified_at || 0).getTime();
      why = e.removed ? `Removed by ${clean(e.removed_by) || 'System'}: ${clean(e.removed)}`
        : at && l.flag && new Date(l.flag).getTime() > at ? TEXT.flagLate
          : at && l.std && new Date(l.std).getTime() > at ? TEXT.stdLate : TEXT.other;
    }
    out.push({
      id: e.id, status: u.status, qc_status: QC[u.status], qty: Math.round(u.qty), blocked, reason: why, removed: !blocked && !!e.removed,
      line: e.line, machine: e.machine, dpr_date: e.dpr_date, shift: e.shift, hour_slot: e.hour_slot, colour: e.colour,
      order_no: job.or_jr_no, jc_no: j.sum ? j.sum.jc_no : job.jc_no, plan_id: job.plan_id,
      mould_name: j.sum ? clean(j.sum.header.mould_name) : clean(e.mould_name), verified_by: e.verified_by, verified_at: e.verified_at,
      job: j.sum ? k : null, carry_key: carryKey
    });
  });
  if (carries.size) {
    const c = await pool.query('SELECT carry_key, qty FROM qc_label_carry WHERE carry_key = ANY($1::text[])', [[...carries.keys()]]);
    c.rows.forEach((r) => carries.set(r.carry_key, Math.max(0, num(r.qty))));
  }
  return { rows: deps.sort(out), jobs: outJobs, carry: Object.fromEntries(carries) };
}

/**
 * Make the labels of these units: [{ id, status }]. They are read again from the database;
 * what was made or is not checked by QC is skipped, whatever the page sent.
 * deps: play = queueQcLabels, hold(entry, action, qty, by, factoryId) = labels wait for the STD.
 * Oldest first: pieces short of a box go into the next hour's label.
 */
async function addMissed(pool, deps, { units, by, factoryId }) {
  const want = new Map();
  units.forEach((u) => { if (!want.has(u.id)) want.set(u.id, new Set()); want.get(u.id).add(u.status); });
  const { rows } = await pool.query(entriesSql('d.id = ANY($2::int[])'), [factoryId, [...want.keys()]]);
  const out = { labels: 0, hours: 0, waiting: 0, skipped: [] };
  const found = new Set();
  for (const e of deps.sort(rows)) {
    const place = `${e.machine} ${e.hour_slot || ''}`.trim();
    for (const u of unitsOf(e)) {
      if (!want.get(e.id).has(u.status)) continue;
      found.add(`${e.id}|${u.status}`);
      if (u.blocked) { out.skipped.push({ id: e.id, place, error: u.blocked }); continue; }
      try {
        if (await deps.hold({ id: e.id }, u.status, u.good || u.qty, by, factoryId)) { out.waiting += 1; continue; }
        const r = await deps.play({ dpr_entry_id: e.id }, u.status, u.good || u.qty, by, factoryId);
        out.labels += r.queued;
        out.hours += 1;
      } catch (err) {
        if (!err || !err.printStatus) throw err;
        out.skipped.push({ id: e.id, place, error: err.message });
      }
    }
  }
  out.already = units.filter((u) => !found.has(`${u.id}|${u.status}`)).length;
  return out;
}

/** Printed (or failed) label jobs of the hours in this period, to print again. */
async function listPrinted(pool, cols, sort, { factoryId, from, shift, to }) {
  const { rows } = await pool.query(
    `SELECT ${cols}, j.labels->0->>'order_no' AS order_no, j.labels->0->>'plan_id' AS plan_id, j.labels->0->>'mould_name' AS mould_name FROM label_print_jobs j
      WHERE ($1::int IS NULL OR j.factory_id = $1 OR j.factory_id IS NULL) AND j.status IN ('PRINTED', 'FAILED')
        AND j.dpr_date BETWEEN $2::date AND $3::date AND NOT (j.dpr_date = $2::date AND $4::boolean AND j.shift = 'Day')`,
    [factoryId, from, to, shift === 'Night']);
  return sort(rows);
}

/** Query string -> { from, shift, to }, or { error }. */
function period(query) {
  const day = (v) => {
    const t = /^\d{4}-\d\d-\d\d$/.test(String(v)) ? Date.parse(`${v}T00:00:00Z`) : NaN;
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v ? t : NaN;
  };
  const days = (day(query.to) - day(query.from)) / 86400000 + 1;
  if (!(days >= 1)) return { error: 'Choose a From date and a To date after it.' };
  if (days > MAX_DAYS) return { error: `Choose at most ${MAX_DAYS} days.` };
  return { from: query.from, to: query.to, shift: query.shift === 'Night' ? 'Night' : 'Day' };
}

/** Body units -> [{ id, status }], no repeats. */
function unitList(v) {
  if (!Array.isArray(v)) return [];
  const m = new Map();
  v.forEach((u) => {
    const id = Number(u && u.id);
    const status = String((u && u.status) || '').toUpperCase();
    if (Number.isInteger(id) && id > 0 && id < 2 ** 31 && Object.hasOwn(QC, status)) m.set(`${id}|${status}`, { id, status });
  });
  return [...m.values()];
}

module.exports = { listMissed, addMissed, listPrinted, unitsOf, period, unitList, MAX_UNITS, TEXT };
