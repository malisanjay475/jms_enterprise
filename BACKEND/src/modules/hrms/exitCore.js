'use strict';

/**
 * HRMS Phase 4: exit settlement (full & final), gratuity and statutory bonus. No database here
 * (unit-tested in tests/hrmsExitCore.test.js).
 *
 *  Gratuity   Payment of Gratuity Act s.4: 15/26 x last monthly Basic + DA x completed years,
 *             where a part year of more than 6 months counts as a full year. Due after 5 years
 *             of continuous service (no minimum on death or disablement). Capped at 20 lakh.
 *  Bonus      Payment of Bonus Act: employees whose Basic + DA is up to 21,000 a month and who
 *             worked at least 30 days in the year. Bonus wage per month = earned Basic + DA,
 *             capped at the calculation ceiling (7,000 or the minimum wage, whichever is more).
 *             Bonus = rate (8.33% to 20%) x yearly bonus wage, at least 100.
 *  Leave      Earned leave balance x (Basic + DA) / 26 per day (encashment).
 *  Notice     Short notice by the employee is recovered at gross / 30 per day unless waived;
 *             notice not given by the company is paid the same way.
 */

const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const rupee = (v) => Math.round(num(v));

const SEPARATION_TYPES = {
  resignation: 'Resignation',
  termination: 'Termination by company',
  retirement: 'Retirement',
  contract_end: 'End of contract',
  absconding: 'Absconding',
  death: 'Death',
  disablement: 'Disablement'
};

const DEFAULT_EXIT_SETTINGS = {
  notice_days: 30,
  gratuity_min_years: 5,
  gratuity_cap: 2000000,
  bonus_eligibility_limit: 21000,
  bonus_ceiling: 7000,
  bonus_pct: 8.33,
  bonus_min_amount: 100,
  encash_divisor: 26,
  encash_codes: ['EL']
};

const CHECKLIST = [
  { key: 'handover', label: 'Work handed over' },
  { key: 'assets', label: 'Company assets returned (tools, phone, laptop, uniform)' },
  { key: 'id_card', label: 'ID card and keys returned' },
  { key: 'access', label: 'JMS / email / biometric access removed' },
  { key: 'dues', label: 'Canteen and store dues checked' },
  { key: 'exit_interview', label: 'Exit interview done' }
];

/** Whole days from a to b inclusive (YYYY-MM-DD). */
function daysInclusive(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(x) || Number.isNaN(y)) return 0;
  return Math.floor((y - x) / 86400000) + 1;
}

/** Service between joining and the last working day: { years, months, days, total_days, label }. */
function serviceLength(doj, lwd) {
  if (!doj || !lwd || lwd < doj) return { years: 0, months: 0, days: 0, total_days: 0, label: '-' };
  const a = new Date(`${doj}T00:00:00Z`);
  const b = new Date(`${lwd}T00:00:00Z`);
  b.setUTCDate(b.getUTCDate() + 1); // the last day counts
  let years = b.getUTCFullYear() - a.getUTCFullYear();
  let months = b.getUTCMonth() - a.getUTCMonth();
  let days = b.getUTCDate() - a.getUTCDate();
  if (days < 0) {
    months -= 1;
    days += new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 0)).getUTCDate();
  }
  if (months < 0) { years -= 1; months += 12; }
  const total = daysInclusive(doj, lwd);
  return { years, months, days, total_days: total, label: `${years} y ${months} m ${days} d` };
}

/** Years counted for gratuity: completed years, plus one if the part year is more than 6 months. */
function gratuityYears(service) {
  const extra = service.months > 6 || (service.months === 6 && service.days > 0) ? 1 : 0;
  return service.years + extra;
}

/**
 * Gratuity. { eligible, years, amount, reason }
 * basicDa = last drawn monthly Basic + DA (for daily-rated: daily rate x 26).
 */
function gratuity({ doj, lwd, basicDa, type = 'resignation', settings = {} }) {
  const st = { ...DEFAULT_EXIT_SETTINGS, ...settings };
  const svc = serviceLength(doj, lwd);
  const years = gratuityYears(svc);
  const noMinimum = type === 'death' || type === 'disablement';
  const eligible = noMinimum ? years > 0 || svc.total_days > 0 : svc.years >= num(st.gratuity_min_years, 5);
  if (!eligible) return { eligible: false, years, service: svc, amount: 0, reason: `Needs ${st.gratuity_min_years} years of service (has ${svc.label})` };
  const counted = Math.max(years, noMinimum ? 1 : 0);
  const amount = Math.min(num(st.gratuity_cap, 2000000), rupee((num(basicDa) * 15 * counted) / 26));
  return { eligible: true, years: counted, service: svc, amount, reason: null };
}

/**
 * Statutory bonus for one employee over a list of months.
 *  months: [{ month, basic_da_earned, basic_da_fixed, paid_days }]
 */
function bonus(months, settings = {}, pct = null) {
  const st = { ...DEFAULT_EXIT_SETTINGS, ...settings };
  const rate = num(pct ?? st.bonus_pct, 8.33);
  const days = months.reduce((t, m) => t + num(m.paid_days), 0);
  const maxFixed = months.reduce((t, m) => Math.max(t, num(m.basic_da_fixed)), 0);
  if (!months.length) return { eligible: false, reason: 'No salary this year', wage: 0, amount: 0, days };
  if (maxFixed > num(st.bonus_eligibility_limit, 21000)) return { eligible: false, reason: `Basic + DA above ${num(st.bonus_eligibility_limit)}`, wage: 0, amount: 0, days };
  if (days < 30) return { eligible: false, reason: 'Worked less than 30 days', wage: 0, amount: 0, days };
  const ceiling = num(st.bonus_ceiling, 7000);
  const wage = months.reduce((t, m) => t + Math.min(num(m.basic_da_earned), ceiling), 0);
  const amount = Math.max(num(st.bonus_min_amount, 100), rupee((wage * rate) / 100));
  return { eligible: true, reason: null, wage: rupee(wage), amount, days, rate };
}

/** Leave encashment: days x (Basic + DA) / divisor. */
function leaveEncashment(daysBalance, basicDa, settings = {}) {
  const st = { ...DEFAULT_EXIT_SETTINGS, ...settings };
  const d = Math.max(0, Math.floor(num(daysBalance) * 2) / 2);
  return { days: d, per_day: Math.round((num(basicDa) / num(st.encash_divisor, 26)) * 100) / 100, amount: rupee((d * num(basicDa)) / num(st.encash_divisor, 26)) };
}

/**
 * Notice period. Served = notice date to last working day.
 * Returns { required, served, short, amount, direction: 'recover'|'pay'|null }.
 */
function noticePay({ type, noticeDate, lwd, required, gross, waived = false }) {
  const req = Math.max(0, Math.round(num(required)));
  const served = noticeDate && lwd && lwd >= noticeDate ? daysInclusive(noticeDate, lwd) : 0;
  const short = Math.max(0, req - served);
  const perDay = num(gross) / 30;
  if (!short || waived || ['death', 'disablement', 'retirement', 'contract_end'].includes(type)) return { required: req, served, short, amount: 0, direction: null };
  if (type === 'termination') return { required: req, served, short, amount: rupee(short * perDay), direction: 'pay' };
  if (type === 'resignation' || type === 'absconding') return { required: req, served, short, amount: rupee(short * perDay), direction: 'recover' };
  return { required: req, served, short, amount: 0, direction: null };
}

/**
 * Settlement statement.
 *  ctx = { finalSalary: { gross, deductions: [...], net } | null, encash, gratuity, bonus, notice, advances, extra: [{ kind, label, amount }] }
 * Returns { earnings: [], deductions: [], total_earnings, total_deductions, net }.
 */
function settlement(ctx) {
  const earnings = [];
  const deductions = [];
  const fs = ctx.finalSalary;
  if (fs && num(fs.gross) > 0) {
    earnings.push({ key: 'salary', label: `Salary ${fs.label || ''}`.trim(), amount: rupee(fs.gross) });
    for (const d of fs.deductions || []) if (num(d.amount)) deductions.push({ key: `salary_${d.key}`, label: d.label, amount: rupee(d.amount) });
  }
  if (ctx.encash && ctx.encash.amount) earnings.push({ key: 'encash', label: `Leave encashment (${ctx.encash.days} days)`, amount: ctx.encash.amount });
  if (ctx.gratuity && ctx.gratuity.amount) earnings.push({ key: 'gratuity', label: `Gratuity (${ctx.gratuity.years} years)`, amount: ctx.gratuity.amount });
  if (ctx.bonus && ctx.bonus.amount) earnings.push({ key: 'bonus', label: `Bonus ${ctx.bonus.fy || ''} (pro-rata)`.trim(), amount: ctx.bonus.amount });
  if (ctx.notice && ctx.notice.amount) {
    const row = { key: 'notice', label: `Notice pay (${ctx.notice.short} days short)`, amount: ctx.notice.amount };
    if (ctx.notice.direction === 'pay') earnings.push(row);
    else if (ctx.notice.direction === 'recover') deductions.push({ ...row, label: `Notice recovery (${ctx.notice.short} days short)` });
  }
  const adv = (ctx.advances || []).reduce((t, a) => t + num(a.balance), 0);
  if (adv > 0) deductions.push({ key: 'advance', label: 'Advance / loan balance', amount: rupee(adv) });
  for (const x of ctx.extra || []) {
    if (!num(x.amount)) continue;
    (x.kind === 'deduction' ? deductions : earnings).push({ key: 'extra', label: String(x.label || 'Other').slice(0, 80), amount: rupee(x.amount) });
  }
  const te = earnings.reduce((t, e) => t + e.amount, 0);
  const td = deductions.reduce((t, e) => t + e.amount, 0);
  return { earnings, deductions, total_earnings: te, total_deductions: td, net: te - td };
}

const STAGES = ['applied', 'screening', 'interview', 'offer', 'joined', 'rejected', 'withdrawn'];
const STAGE_LABEL = { applied: 'Applied', screening: 'Screening', interview: 'Interview', offer: 'Offer', joined: 'Joined', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const STAGE_NEXT = {
  applied: ['screening', 'interview', 'rejected', 'withdrawn'],
  screening: ['interview', 'rejected', 'withdrawn'],
  interview: ['offer', 'rejected', 'withdrawn', 'screening'],
  offer: ['joined', 'rejected', 'withdrawn', 'interview'],
  joined: [],
  rejected: ['screening'],
  withdrawn: ['screening']
};
const canMove = (from, to) => (STAGE_NEXT[from] || []).includes(to);

/** Indian mobile: 10 digits starting 6-9, optional +91 / 0. Returns the 10 digits or null. */
function cleanPhone(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=[6-9]\d{9}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

module.exports = {
  SEPARATION_TYPES, DEFAULT_EXIT_SETTINGS, CHECKLIST, daysInclusive, serviceLength, gratuityYears, gratuity, bonus, leaveEncashment, noticePay,
  settlement, STAGES, STAGE_LABEL, STAGE_NEXT, canMove, cleanPhone
};
