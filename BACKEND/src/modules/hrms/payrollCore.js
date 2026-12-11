'use strict';

/**
 * HRMS Phase 3: payroll rules, with no database (unit-tested in tests/hrmsPayrollCore.test.js).
 *
 * One employee, one month: salary structure + attendance summary + adjustments -> payslip.
 *
 *  Earnings   monthly-rated: each fixed component x paid days / calendar days.
 *             daily-rated:   daily rate x paid units (paid days minus weekly offs not worked).
 *             Overtime:      OT hours x multiplier (2, Factories Act s.59) x hourly rate, where
 *                            hourly = (basic + DA, or full gross) / divisor days (26) / 8.
 *  PF         wage = earned basic + DA (+ other allowances except HRA when pf_wage_mode =
 *             'all_but_hra'), capped at 15,000 unless the employee has pf_on_full_wage.
 *             Employee 12%; employer EPS 8.33% of the capped wage (max 1,250; none from age 58),
 *             EPF employer = 12% - EPS; EDLI 0.5%, admin 0.5%. Rounded to the rupee.
 *  ESIC       covered when the fixed gross <= 21,000. Employee 0.75%, employer 3.25% of the
 *             earned gross (OT included), rounded up. No employee share when the average
 *             daily wage is <= 176.
 *  PT         state slab on the month's gross (Gujarat: 200 from 12,000).
 *  LWF        fixed amounts in the listed months (Gujarat: June and December, 6 + 12).
 *  TDS        projected yearly tax (new or old regime, FY 2025-26 slabs, 87A rebate with
 *             marginal relief, 4% cess) less TDS already cut this year, spread over the months
 *             left. Surcharge (income over 50 lakh) is not handled.
 *  Net        gross - all employee deductions. Advance recovery is cut short so net never
 *             goes below zero.
 */

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const rupee = (v) => Math.round(Number(v) || 0);
const up = (v) => Math.ceil(Math.round((Number(v) || 0) * 100) / 100);
const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));

const COMPONENTS = [
  { key: 'basic', label: 'Basic' },
  { key: 'da', label: 'Dearness allowance' },
  { key: 'hra', label: 'House rent allowance' },
  { key: 'conveyance', label: 'Conveyance' },
  { key: 'special', label: 'Special allowance' },
  { key: 'other', label: 'Other allowance' }
];

/** Professional tax and LWF presets by state. HR can change the numbers on the Setup tab. */
const STATE_PRESETS = {
  GJ: { name: 'Gujarat', pt: [{ from: 0, amount: 0 }, { from: 12000, amount: 200 }], pt_feb_extra: 0,
    lwf: { employee: 6, employer: 12, months: [6, 12] } },
  MH: { name: 'Maharashtra', pt: [{ from: 0, amount: 0 }, { from: 7500, amount: 175 }, { from: 10000, amount: 200 }], pt_feb_extra: 100,
    lwf: { employee: 12, employer: 36, months: [6, 12] } },
  DD: { name: 'Dadra & Nagar Haveli and Daman & Diu', pt: [{ from: 0, amount: 0 }], pt_feb_extra: 0,
    lwf: { employee: 0, employer: 0, months: [] } }
};

const DEFAULT_SETTINGS = {
  state: 'GJ',
  pt_slabs: STATE_PRESETS.GJ.pt,
  pt_feb_extra: 0,
  lwf: STATE_PRESETS.GJ.lwf,
  pf_ceiling: 15000,
  pf_ee_pct: 12,
  pf_er_pct: 12,
  eps_pct: 8.33,
  edli_pct: 0.5,
  pf_admin_pct: 0.5,
  pf_wage_mode: 'basic_da',
  esic_ceiling: 21000,
  esic_ee_pct: 0.75,
  esic_er_pct: 3.25,
  esic_ee_exempt_daily: 176,
  ot_multiplier: 2,
  ot_divisor_days: 26,
  ot_hours_per_day: 8,
  ot_rate_basis: 'basic_da',
  min_wage: {}
};

const TAX = {
  new: { slabs: [[400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15], [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30]],
    std: 75000, rebate_limit: 1200000 },
  old: { slabs: [[250000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]], std: 50000, rebate_limit: 500000 }
};

/** Yearly income tax (with cess) on taxable income after deductions. */
function slabTax(taxable, regime = 'new') {
  const t = TAX[regime] || TAX.new;
  const inc = Math.max(0, num(taxable));
  let tax = 0;
  let prev = 0;
  for (const [limit, rate] of t.slabs) {
    if (inc > prev) tax += (Math.min(inc, limit) - prev) * rate;
    prev = limit;
  }
  if (inc <= t.rebate_limit) tax = 0;
  else tax = Math.min(tax, inc - t.rebate_limit); // marginal relief over the rebate limit
  return rupee(tax * 1.04);
}

/** Taxable income from a projected gross: standard deduction, employee PF (old regime only) and declared deductions. */
function taxableIncome(annualGross, { regime = 'new', declared = 0, pfYear = 0 } = {}) {
  const t = TAX[regime] || TAX.new;
  const ded = regime === 'old' ? Math.min(150000, num(declared) + num(pfYear)) : 0;
  return Math.max(0, num(annualGross) - t.std - ded);
}

/**
 * Monthly TDS. `monthIndex` 1..12 in the financial year (April = 1). `ytd` = gross and TDS of the
 * earlier locked months of this financial year.
 */
function monthlyTds({ grossThisMonth, fixedGross, monthIndex, ytd = {}, regime = 'new', declared = 0, pfThisMonth = 0, override = null }) {
  if (override !== null && override !== undefined && override !== '') return Math.max(0, rupee(override));
  const left = Math.max(0, 12 - monthIndex);
  const annual = num(ytd.gross) + num(grossThisMonth) + num(fixedGross) * left;
  const pfYear = num(ytd.pf) + num(pfThisMonth) * (left + 1);
  const tax = slabTax(taxableIncome(annual, { regime, declared, pfYear }), regime);
  const due = Math.max(0, tax - num(ytd.tds));
  return rupee(due / (left + 1));
}

/** Financial-year month number: April 1 ... March 12. */
function fyMonthIndex(month) {
  const m = Number(String(month).slice(5, 7));
  return m >= 4 ? m - 3 : m + 9;
}

/** Financial year label of a month, e.g. 2026-12 -> "2026-27"; its first and last months. */
function fyOf(month) {
  const y = Number(String(month).slice(0, 4));
  const m = Number(String(month).slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return { label: `${start}-${String((start + 1) % 100).padStart(2, '0')}`, from: `${start}-04`, to: `${start + 1}-03` };
}

function ageOn(dob, day) {
  if (!dob) return null;
  const b = new Date(`${String(dob).slice(0, 10)}T00:00:00Z`);
  const d = new Date(`${String(day).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(b.getTime()) || Number.isNaN(d.getTime())) return null;
  let a = d.getUTCFullYear() - b.getUTCFullYear();
  if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) a--;
  return a;
}

function fixedGross(s) {
  if (!s) return 0;
  if (s.pay_type === 'daily') return r2(num(s.daily_rate) * 26);
  return r2(COMPONENTS.reduce((t, c) => t + num(s[c.key]), 0));
}

/** Suggested split of a monthly gross: basic + DA at least 50% (wage rule of the labour codes). */
function splitGross(gross, { basicPct = 50, hraPct = 20 } = {}) {
  const g = Math.max(0, rupee(gross));
  const basic = rupee((g * basicPct) / 100);
  const hra = rupee((g * hraPct) / 100);
  return { basic, da: 0, hra, conveyance: 0, special: Math.max(0, g - basic - hra), other: 0 };
}

/** Check a structure before saving. Returns an error message or null. */
function validateStructure(s) {
  if (!['monthly', 'daily'].includes(s.pay_type)) return 'Pay type must be monthly or daily';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s.effective_from || ''))) return 'Pick the date this salary starts from';
  if (s.pay_type === 'daily') {
    if (!(num(s.daily_rate) > 0)) return 'Enter the daily rate';
  } else {
    for (const c of COMPONENTS) if (num(s[c.key]) < 0) return `${c.label} cannot be negative`;
    if (!(num(s.basic) > 0)) return 'Enter the basic salary';
  }
  if (!['new', 'old'].includes(s.tax_regime || 'new')) return 'Tax regime must be new or old';
  if (num(s.vpf_pct) < 0 || num(s.vpf_pct) > 88) return 'VPF must be between 0 and 88%';
  return null;
}

/** PT for one month from slabs [{from, amount}] (highest slab whose `from` <= gross). */
function professionalTax(gross, settings, month) {
  const slabs = [...(settings.pt_slabs || [])].sort((a, b) => num(a.from) - num(b.from));
  let amt = 0;
  for (const s of slabs) if (num(gross) >= num(s.from)) amt = num(s.amount);
  if (amt > 0 && Number(String(month).slice(5, 7)) === 2) amt += num(settings.pt_feb_extra);
  return rupee(amt);
}

/**
 * Days that earn pay for a daily-rated worker: paid days minus weekly offs not worked
 * (holidays stay paid: National and Festival Holidays Act).
 */
function dailyUnits(summary, days = []) {
  const restOffs = days.filter((d) => d.status === 'WO').length;
  return Math.max(0, num(summary.payable_days) - restOffs);
}

/**
 * The payslip.
 *  ctx = { month, structure, summary, days, settings, adjustments: [{ kind: 'earning'|'deduction', label, amount, esic }],
 *          advances: [{ id, emi, balance }], employee: { date_of_birth, worker_skill }, ytd: { gross, tds, pf } }
 */
function computePayslip(ctx) {
  const st = { ...DEFAULT_SETTINGS, ...(ctx.settings || {}) };
  const s = ctx.structure;
  const sum = ctx.summary || {};
  // Month length, not days employed: a mid-month joiner is paid for the days from joining only.
  const cal = Math.max(1, num(ctx.calendar_days) || num(sum.calendar_days) || 30);
  const paidDays = Math.max(0, Math.min(cal, num(sum.payable_days)));
  const warnings = [];
  const earnings = [];
  let units;
  if (s.pay_type === 'daily') {
    units = dailyUnits(sum, ctx.days);
    earnings.push({ key: 'basic', label: 'Wages', fixed: num(s.daily_rate), amount: rupee(num(s.daily_rate) * units) });
  } else {
    units = paidDays;
    for (const c of COMPONENTS) {
      const fixed = num(s[c.key]);
      if (!fixed) continue;
      earnings.push({ key: c.key, label: c.label, fixed, amount: rupee((fixed * paidDays) / cal) });
    }
  }
  const earned = (k) => earnings.filter((e) => e.key === k).reduce((t, e) => t + e.amount, 0);
  const basicDaFixed = s.pay_type === 'daily' ? num(s.daily_rate) * st.ot_divisor_days : num(s.basic) + num(s.da);
  const fixedTotal = fixedGross(s);

  // Overtime
  const otHours = r2(num(sum.ot_minutes) / 60);
  let otAmount = 0;
  if (otHours > 0 && s.ot_eligible !== false) {
    const base = st.ot_rate_basis === 'gross' ? fixedTotal : basicDaFixed;
    const hourly = base / num(st.ot_divisor_days, 26) / num(st.ot_hours_per_day, 8);
    otAmount = rupee(hourly * num(st.ot_multiplier, 2) * otHours);
    earnings.push({ key: 'ot', label: `Overtime (${otHours} h)`, fixed: null, amount: otAmount });
  }

  // Extra earnings (incentive, arrears, bonus ...)
  let esicExtra = 0;
  let pfExtra = 0;
  for (const a of ctx.adjustments || []) {
    if (a.kind !== 'earning' || !num(a.amount)) continue;
    const amount = rupee(a.amount);
    earnings.push({ key: 'adj', label: a.label || 'Other earning', fixed: null, amount });
    if (a.esic !== false) esicExtra += amount;
    if (a.pf) pfExtra += amount;
  }
  const gross = earnings.reduce((t, e) => t + e.amount, 0);

  // Minimum wage check (monthly, per skill, if HR filled it in)
  const minWage = num((st.min_wage || {})[String((ctx.employee || {}).worker_skill || '').toLowerCase()]);
  if (minWage > 0 && basicDaFixed < minWage) warnings.push(`Basic + DA ${rupee(basicDaFixed)} is below the minimum wage ${rupee(minWage)} for this skill`);

  // PF
  const deductions = [];
  const employer = [];
  let pf = { wage: 0, eps_wage: 0, ee: 0, vpf: 0, eps: 0, er: 0, edli: 0, admin: 0 };
  if (s.pf_applicable !== false) {
    let wage = earned('basic') + earned('da') + pfExtra;
    if (st.pf_wage_mode === 'all_but_hra') wage += earned('conveyance') + earned('special') + earned('other');
    const capped = Math.min(wage, num(st.pf_ceiling, 15000));
    const pfWage = s.pf_on_full_wage ? wage : capped;
    const age = ageOn((ctx.employee || {}).date_of_birth, `${ctx.month}-01`);
    const epsWage = age !== null && age >= 58 ? 0 : capped;
    const ee = rupee((pfWage * num(st.pf_ee_pct, 12)) / 100);
    const eps = Math.min(1250, rupee((epsWage * num(st.eps_pct, 8.33)) / 100));
    const erTotal = rupee((pfWage * num(st.pf_er_pct, 12)) / 100);
    pf = { wage: rupee(pfWage), eps_wage: rupee(epsWage), ee, vpf: rupee((pfWage * num(s.vpf_pct)) / 100), eps, er: Math.max(0, erTotal - eps),
      edli: rupee((capped * num(st.edli_pct, 0.5)) / 100), admin: rupee((pfWage * num(st.pf_admin_pct, 0.5)) / 100) };
    deductions.push({ key: 'pf', label: 'Provident fund', amount: pf.ee });
    if (pf.vpf) deductions.push({ key: 'vpf', label: 'Voluntary PF', amount: pf.vpf });
    employer.push({ key: 'eps', label: 'Pension (EPS)', amount: pf.eps }, { key: 'epf_er', label: 'PF employer', amount: pf.er },
      { key: 'edli', label: 'EDLI', amount: pf.edli }, { key: 'pf_admin', label: 'PF admin charges', amount: pf.admin });
  }

  // ESIC (coverage by fixed gross, contribution on earned gross incl. OT)
  let esic = { covered: false, wage: 0, ee: 0, er: 0 };
  if (s.esic_applicable !== false && fixedTotal <= num(st.esic_ceiling, 21000)) {
    const wage = gross - earnings.filter((e) => e.key === 'adj').reduce((t, e) => t + e.amount, 0) + esicExtra;
    const avgDaily = units > 0 ? wage / units : 0;
    const exempt = avgDaily > 0 && avgDaily <= num(st.esic_ee_exempt_daily, 176);
    esic = { covered: true, wage: rupee(wage), ee: exempt || wage <= 0 ? 0 : up((wage * num(st.esic_ee_pct, 0.75)) / 100), er: wage > 0 ? up((wage * num(st.esic_er_pct, 3.25)) / 100) : 0 };
    if (esic.ee) deductions.push({ key: 'esic', label: 'ESIC', amount: esic.ee });
    employer.push({ key: 'esic_er', label: 'ESIC employer', amount: esic.er });
  }

  // PT, LWF
  const pt = s.pt_applicable === false || gross <= 0 ? 0 : professionalTax(gross, st, ctx.month);
  if (pt) deductions.push({ key: 'pt', label: 'Professional tax', amount: pt });
  const monthNo = Number(String(ctx.month).slice(5, 7));
  const lwfOn = s.lwf_applicable !== false && gross > 0 && ((st.lwf || {}).months || []).map(Number).includes(monthNo);
  const lwf = { ee: lwfOn ? rupee(st.lwf.employee) : 0, er: lwfOn ? rupee(st.lwf.employer) : 0 };
  if (lwf.ee) deductions.push({ key: 'lwf', label: 'Labour welfare fund', amount: lwf.ee });
  if (lwf.er) employer.push({ key: 'lwf_er', label: 'LWF employer', amount: lwf.er });

  // TDS
  const tds = gross <= 0 ? 0 : monthlyTds({ grossThisMonth: gross, fixedGross: fixedTotal, monthIndex: fyMonthIndex(ctx.month), ytd: ctx.ytd || {},
    regime: s.tax_regime || 'new', declared: s.declared_deductions, pfThisMonth: pf.ee + pf.vpf, override: s.tds_override });
  if (tds) deductions.push({ key: 'tds', label: 'Income tax (TDS)', amount: tds });

  // Other deductions
  for (const a of ctx.adjustments || []) {
    if (a.kind !== 'deduction' || !num(a.amount)) continue;
    deductions.push({ key: 'adj', label: a.label || 'Other deduction', amount: rupee(a.amount) });
  }

  // Advance recovery, never below zero net
  let room = gross - deductions.reduce((t, d) => t + d.amount, 0);
  const recoveries = [];
  for (const adv of ctx.advances || []) {
    const want = Math.min(num(adv.emi), num(adv.balance));
    const take = Math.max(0, Math.min(want, room));
    if (want > take) warnings.push(`Advance recovery cut to ${rupee(take)} (pay too low for ${rupee(want)})`);
    if (take > 0) {
      deductions.push({ key: 'advance', label: adv.label || 'Advance recovery', amount: rupee(take), advance_id: adv.id });
      recoveries.push({ id: adv.id, amount: rupee(take) });
      room -= take;
    }
  }
  const totalDed = deductions.reduce((t, d) => t + d.amount, 0);
  // Reimbursements (approved expense claims): paid with the salary, not wages (no PF / ESIC / PT / TDS)
  const reimbursements = [];
  for (const a of ctx.adjustments || []) {
    if (a.kind !== 'reimbursement' || !num(a.amount)) continue;
    reimbursements.push({ key: 'reimb', label: a.label || 'Reimbursement', amount: rupee(a.amount) });
  }
  const reimbursed = reimbursements.reduce((t, e) => t + e.amount, 0);
  const net = gross - totalDed + reimbursed;
  if (net - reimbursed < 0) warnings.push('Deductions are more than the pay this month');
  if (paidDays === 0) warnings.push('No paid days this month');
  return {
    month: ctx.month, pay_type: s.pay_type, calendar_days: cal, paid_days: r2(paidDays), paid_units: r2(units), lop_days: r2(cal - paidDays),
    ot_hours: otHours, fixed_gross: r2(fixedTotal), earnings, deductions, employer, gross: rupee(gross), total_deductions: rupee(totalDed),
    net: rupee(net), reimbursements, reimbursed: rupee(reimbursed), pf, esic, pt, lwf, tds, recoveries, warnings,
    ctc_month: rupee(gross + employer.reduce((t, e) => t + e.amount, 0))
  };
}

/** Number in Indian words for the payslip ("Rupees Twelve Thousand Three Hundred Only"). */
function inWords(n) {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
    'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x) => (x < 20 ? a[x] : `${b[Math.floor(x / 10)]}${x % 10 ? ` ${a[x % 10]}` : ''}`);
  const three = (x) => `${x >= 100 ? `${a[Math.floor(x / 100)]} Hundred${x % 100 ? ' ' : ''}` : ''}${x % 100 ? two(x % 100) : ''}`;
  let v = Math.max(0, Math.round(num(n)));
  if (!v) return 'Rupees Zero Only';
  const parts = [];
  const crore = Math.floor(v / 10000000); v %= 10000000;
  const lakh = Math.floor(v / 100000); v %= 100000;
  const thousand = Math.floor(v / 1000); v %= 1000;
  if (crore) parts.push(`${two(crore) || three(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (v) parts.push(three(v));
  return `Rupees ${parts.join(' ')} Only`;
}

/** EPFO ECR 2.0 line: UAN#~#Name#~#Gross#~#EPF wage#~#EPS wage#~#EDLI wage#~#EE#~#EPS#~#ER diff#~#NCP days#~#Refund */
function ecrLine(r) {
  const name = String(r.name || '').replace(/[^A-Za-z .]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  return [r.uan, name, rupee(r.gross), rupee(r.pf_wage), rupee(r.eps_wage), rupee(Math.min(r.pf_wage_capped ?? r.pf_wage, 15000)),
    rupee(r.pf_ee), rupee(r.eps), rupee(r.epf_er), Math.round(num(r.ncp_days)), 0].join('#~#');
}

/** CSV cell. */
function csv(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
}

module.exports = {
  COMPONENTS, STATE_PRESETS, DEFAULT_SETTINGS, TAX, slabTax, taxableIncome, monthlyTds, fyMonthIndex, fyOf, ageOn, fixedGross, splitGross,
  validateStructure, professionalTax, dailyUnits, computePayslip, inWords, ecrLine, csv, rupee, r2
};
