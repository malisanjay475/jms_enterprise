'use strict';

/**
 * What a QC label gets when its job is taken for printing (so labels already waiting in
 * the queue get it too):
 *   label_date  production (DPR) date, DD-MM-YYYY
 *   entry_by    who made the JMS entry (dpr_hourly.supervisor: the line logins are shared)
 *   qc_by       QC Supervisor of the line that date and shift (Line Team in the QC app)
 *   print_time  when it prints, DD-MM HH:MM India time; a reprint gets the new time
 */

const NO_NAME = '-';

/** "laxman" / "ABHISHEK" -> "Laxman" / "Abhishek"; ".", "," and "NA" are not names. */
function personName(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!/\p{L}/u.test(s) || /^n\.?\/?a\.?$/i.test(s)) return NO_NAME;
  return s.split(' ').map((w) => (w === w.toLowerCase() || w === w.toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');
}

const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function printTime(at = new Date()) {
  const p = Object.fromEntries(IST.formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month} ${p.hour}:${p.minute}`;
}

async function readNames(db, ids) {
  const { rows } = await db.query(
    `SELECT j.id, d.supervisor AS entry_by, t.qc_supervisor AS qc_by
       FROM label_print_jobs j
       LEFT JOIN dpr_hourly d ON d.id = j.dpr_entry_id
       LEFT JOIN LATERAL (
         SELECT qc_supervisor FROM qc_line_teams t
          WHERE TRIM(t.line) = TRIM(j.line) AND t.dpr_date = j.dpr_date AND t.shift = j.shift
            AND (t.factory_id = j.factory_id OR t.factory_id IS NULL OR j.factory_id IS NULL)
          ORDER BY t.factory_id NULLS LAST, t.saved_at DESC NULLS LAST LIMIT 1) t ON true
      WHERE j.id = ANY($1::int[])`, [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

/** jobs: rows with `id`, `labels` and `dpr_date` as YYYY-MM-DD text (dpr_date::text). */
async function stampJobs(db, jobs, at) {
  if (!jobs.length) return jobs;
  let names = new Map();
  // The jobs are already taken: a name that cannot be read must not stop the print.
  try { names = await readNames(db, jobs.map((j) => j.id)); } catch (e) { console.error('[labels] names not read', e.message); }
  const print_time = printTime(at);
  for (const j of jobs) {
    if (!Array.isArray(j.labels)) continue;
    const n = names.get(j.id) || {};
    const stamp = { entry_by: personName(n.entry_by), qc_by: personName(n.qc_by), print_time };
    const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(j.dpr_date || ''));
    if (m) stamp.label_date = `${m[3]}-${m[2]}-${m[1]}`;
    j.labels = j.labels.map((l) => ({ ...l, ...stamp }));
  }
  return jobs;
}

module.exports = { stampJobs, personName, printTime };
