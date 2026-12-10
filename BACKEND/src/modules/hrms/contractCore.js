'use strict';

/**
 * HRMS Phase 6: contract labour rules (Contract Labour (Regulation & Abolition) Act 1970, Gujarat rules).
 * No database here (unit-tested in tests/hrmsContractCore.test.js).
 *
 *  Muster   P = present (1 day), H = half day (0.5), PH = paid holiday (1), WO = weekly off, L = leave, A = absent.
 *           Weekly offs are paid only when the setting says so (daily-rated workers usually are not).
 *  Wages    daily wage x paid days; overtime = hours x (daily wage / 8) x OT multiplier (Factories Act s.59: 2x).
 *           PF on wages (not OT) capped at the PF ceiling; ESIC when daily wage x 26 is within the ESIC ceiling
 *           (employee share waived when the daily wage is at or below the exempt limit); PT on the month's gross.
 *  Bill     wages + employer PF (PF + EDLI + admin) + employer ESIC = cost; service charge on cost;
 *           GST on the service charge only, or on the whole bill (pure manpower supply); TDS u/s 194C on the bill
 *           before GST. The principal employer pays the contractor; the contractor pays the workers.
 *  Checks   licence expired / ending in 30 days, more workers than the licence allows, under-18 workers,
 *           wage below the minimum wage for the skill, wages not paid by the 7th (or 10th) of next month.
 */

const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const rupee = (v) => Math.round(num(v));
const up = (v) => Math.ceil(Math.round(num(v) * 100) / 100);
const r2 = (v) => Math.round(num(v) * 100) / 100;

const SKILLS = { unskilled: 'Unskilled', semi_skilled: 'Semi-skilled', skilled: 'Skilled', highly_skilled: 'Highly skilled' };
const MUSTER = {
  P: { label: 'Present', paid: 1, worked: 1 },
  H: { label: 'Half day', paid: 0.5, worked: 0.5 },
  PH: { label: 'Paid holiday', paid: 1, worked: 0 },
  WO: { label: 'Weekly off', paid: 0, worked: 0 },
  L: { label: 'Leave (unpaid)', paid: 0, worked: 0 },
  A: { label: 'Absent', paid: 0, worked: 0 }
};

const DEFAULT_CONTRACT_SETTINGS = {
  service_pct: 10,          // contractor's service charge on cost
  gst_pct: 18,
  gst_on: 'charge',         // 'charge' (service charge only) or 'total' (whole bill)
  tds_pct: 1,               // 194C: 1% individual / HUF, 2% others (set per contractor)
  weekly_off_paid: false,
  wage_due_day: 7,          // wages due by the 7th of next month (10th when 1000+ workers)
  pass_valid_days: 365,
  min_age: 18,
  ot_hours_per_day: 8
};

const daysInMonth = (month) => {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const validDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

function ageOn(dob, day) {
  if (!validDay(dob) || !validDay(day)) return null;
  const [y1, m1, d1] = dob.split('-').map(Number);
  const [y2, m2, d2] = day.split('-').map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

/** Muster for a month: { 'YYYY-MM-DD': { status, ot_hours } } -> counts. */
function musterSummary(days, settings = {}) {
  const st = { ...DEFAULT_CONTRACT_SETTINGS, ...settings };
  const out = { present: 0, half: 0, holidays: 0, weekly_off: 0, leave: 0, absent: 0, paid_days: 0, worked_days: 0, ot_hours: 0 };
  for (const d of Object.values(days || {})) {
    const s = MUSTER[d.status] ? d.status : null;
    if (!s) continue;
    if (s === 'P') out.present += 1;
    else if (s === 'H') out.half += 1;
    else if (s === 'PH') out.holidays += 1;
    else if (s === 'WO') out.weekly_off += 1;
    else if (s === 'L') out.leave += 1;
    else out.absent += 1;
    out.paid_days += MUSTER[s].paid + (s === 'WO' && st.weekly_off_paid ? 1 : 0);
    out.worked_days += MUSTER[s].worked;
    out.ot_hours += Math.max(0, num(d.ot_hours));
  }
  out.paid_days = r2(out.paid_days);
  out.worked_days = r2(out.worked_days);
  out.ot_hours = r2(out.ot_hours);
  return out;
}

/**
 * One worker's wages for the month.
 *  worker: { daily_wage, skill, pf, esic, other_allowance? }
 *  summary: musterSummary(); payroll: payroll settings (PF / ESIC / PT / min wage); deduction: advance or fine
 */
function wageLine({ worker, summary, payroll = {}, settings = {}, month, deduction = 0, allowance = 0 }) {
  const st = { ...DEFAULT_CONTRACT_SETTINGS, ...settings };
  const rate = num(worker.daily_wage);
  const warnings = [];
  const basic = rupee(rate * summary.paid_days);
  const otRate = (rate / num(st.ot_hours_per_day, 8)) * num(payroll.ot_multiplier, 2);
  const ot = rupee(summary.ot_hours * otRate);
  const allow = rupee(allowance);
  const gross = basic + ot + allow;

  const minMonthly = num((payroll.min_wage || {})[String(worker.skill || '').toLowerCase()]);
  const minDaily = minMonthly > 0 ? minMonthly / 26 : 0;
  if (minDaily > 0 && rate + 0.005 < minDaily) warnings.push(`Daily wage ₹${r2(rate)} is below the minimum wage ₹${r2(minDaily)} a day for ${SKILLS[worker.skill] || 'this skill'}`);
  if (num(payroll.ot_hours_cap) > 0 && summary.ot_hours > num(payroll.ot_hours_cap)) warnings.push(`Overtime ${summary.ot_hours} h is above the limit`);

  let pf = { wage: 0, ee: 0, er: 0, edli: 0, admin: 0 };
  if (worker.pf !== false && basic > 0) {
    const wage = Math.min(basic, num(payroll.pf_ceiling, 15000));
    pf = {
      wage: rupee(wage),
      ee: rupee((wage * num(payroll.pf_ee_pct, 12)) / 100),
      er: rupee((wage * num(payroll.pf_er_pct, 12)) / 100),
      edli: rupee((wage * num(payroll.edli_pct, 0.5)) / 100),
      admin: rupee((wage * num(payroll.pf_admin_pct, 0.5)) / 100)
    };
  }
  let esic = { covered: false, wage: 0, ee: 0, er: 0 };
  if (worker.esic !== false && rate * 26 <= num(payroll.esic_ceiling, 21000) && gross > 0) {
    const exempt = rate <= num(payroll.esic_ee_exempt_daily, 176);
    esic = { covered: true, wage: gross, ee: exempt ? 0 : up((gross * num(payroll.esic_ee_pct, 0.75)) / 100), er: up((gross * num(payroll.esic_er_pct, 3.25)) / 100) };
  }
  const slabs = [...(payroll.pt_slabs || [{ from: 0, amount: 0 }, { from: 12000, amount: 200 }])].sort((a, b) => num(a.from) - num(b.from));
  let pt = 0;
  for (const s of slabs) if (gross >= num(s.from)) pt = num(s.amount);
  if (pt > 0 && Number(String(month || '').slice(5, 7)) === 2) pt += num(payroll.pt_feb_extra);
  const ded = Math.max(0, rupee(deduction));
  const totalDed = pf.ee + esic.ee + rupee(pt) + ded;
  const net = gross - totalDed;
  if (net < 0) warnings.push('Deductions are more than the wages');
  // Payment of Wages Act s.7(3): deductions other than statutory ones are capped at 50% of wages.
  if (ded > gross * 0.5) warnings.push('Advance / fine recovery is more than half the wages');
  return {
    rate: r2(rate), paid_days: summary.paid_days, worked_days: summary.worked_days, ot_hours: summary.ot_hours, ot_rate: r2(otRate),
    basic, ot, allowance: allow, gross, pf, esic, pt: rupee(pt), deduction: ded, total_deductions: totalDed, net,
    employer: { pf: pf.er + pf.edli + pf.admin, esic: esic.er }, warnings
  };
}

/** Contractor's bill for a month from the wage lines. */
function bill(lines, { service_pct, gst_pct, gst_on, tds_pct } = {}) {
  const st = { ...DEFAULT_CONTRACT_SETTINGS, ...(service_pct !== undefined && service_pct !== null ? { service_pct } : {}),
    ...(gst_pct !== undefined && gst_pct !== null ? { gst_pct } : {}), ...(gst_on ? { gst_on } : {}), ...(tds_pct !== undefined && tds_pct !== null ? { tds_pct } : {}) };
  const sum = (f) => (lines || []).reduce((t, l) => t + num(f(l)), 0);
  const wages = sum((l) => l.gross);
  const pfEr = sum((l) => l.employer.pf);
  const esicEr = sum((l) => l.employer.esic);
  const cost = wages + pfEr + esicEr;
  const charge = rupee((cost * num(st.service_pct)) / 100);
  const taxable = st.gst_on === 'total' ? cost + charge : charge;
  const gst = rupee((taxable * num(st.gst_pct)) / 100);
  const invoice = cost + charge + gst;
  const tds = rupee(((cost + charge) * num(st.tds_pct)) / 100);
  return {
    workers: (lines || []).length, man_days: r2(sum((l) => l.paid_days)), ot_hours: r2(sum((l) => l.ot_hours)),
    wages, pf_ee: sum((l) => l.pf.ee), esic_ee: sum((l) => l.esic.ee), pt: sum((l) => l.pt), net_wages: sum((l) => l.net),
    pf_er: pfEr, esic_er: esicEr, pf_total: sum((l) => l.pf.ee) + pfEr, esic_total: sum((l) => l.esic.ee) + esicEr,
    cost, service_pct: num(st.service_pct), service_charge: charge, gst_on: st.gst_on, gst_pct: num(st.gst_pct), gst_base: taxable, gst,
    invoice, tds_pct: num(st.tds_pct), tds, payable: invoice - tds
  };
}

/** Date wages are due: wage_due_day of the next month (10th when 1000+ workers, Payment of Wages Act s.5). */
function wageDueDate(month, workers, settings = {}) {
  const st = { ...DEFAULT_CONTRACT_SETTINGS, ...settings };
  const [y, m] = month.split('-').map(Number);
  const d = workers >= 1000 ? Math.max(10, num(st.wage_due_day, 7)) : num(st.wage_due_day, 7);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Contractor checks: [{ level: 'bad'|'warn', text }]. */
function contractorChecks(c, { today, activeWorkers = 0 } = {}) {
  const out = [];
  if (!c.licence_no) out.push({ level: 'warn', text: 'No CLRA licence number (needed when the contractor has 20 or more workers)' });
  if (c.licence_valid_to) {
    const left = Math.round((Date.parse(`${String(c.licence_valid_to).slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
    if (left < 0) out.push({ level: 'bad', text: `Licence expired ${-left} day${-left === 1 ? '' : 's'} ago` });
    else if (left <= 30) out.push({ level: 'warn', text: `Licence ends in ${left} day${left === 1 ? '' : 's'}` });
  } else if (c.licence_no) out.push({ level: 'warn', text: 'Licence end date missing' });
  if (num(c.licence_max_workers) > 0 && activeWorkers > num(c.licence_max_workers)) out.push({ level: 'bad', text: `${activeWorkers} workers, licence allows ${c.licence_max_workers}` });
  if (activeWorkers > 0 && !c.pf_code) out.push({ level: 'warn', text: 'No PF establishment code' });
  if (activeWorkers > 0 && !c.esic_code) out.push({ level: 'warn', text: 'No ESIC code' });
  return out;
}

/** Next worker code: CW-0001 style from the highest existing number. */
function nextWorkerCode(codes, prefix = 'CW-') {
  let max = 0;
  for (const c of codes || []) {
    const m = String(c || '').match(/(\d+)\s*$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

/** Muster from device punches of one day: first and last punch; 4h+ = P, less = H. */
function musterFromPunches(times) {
  const ms = (times || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!ms.length) return null;
  const span = (ms[ms.length - 1] - ms[0]) / 3600000;
  return { status: ms.length === 1 || span >= 4 ? 'P' : 'H', first: ms[0], last: ms[ms.length - 1], hours: r2(span) };
}

const cleanAadhaarLast4 = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : null;
};
const validIfsc = (v) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(v || '').toUpperCase());
const validPan = (v) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(v || '').toUpperCase());
const validGstin = (v) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(String(v || '').toUpperCase());

module.exports = {
  SKILLS, MUSTER, DEFAULT_CONTRACT_SETTINGS, daysInMonth, validMonth, validDay, ageOn, musterSummary, wageLine, bill, wageDueDate,
  contractorChecks, nextWorkerCode, musterFromPunches, cleanAadhaarLast4, validIfsc, validPan, validGstin
};
