'use strict';

/**
 * HRMS Phase 1: shared rules (no database here, so it is easy to test).
 *
 *  * Periods: a goal sheet / appraisal belongs to a month ("2026-12"), a quarter
 *    ("2026-Q4", calendar quarters) or a year ("2026").
 *  * Goal achievement: "higher is better" = actual / target, "lower is better" =
 *    target / actual, "yes / no" = done or not. Capped at 120 %. A manager score, when
 *    given, replaces the calculated one.
 *  * KRA score for a period = 70 % goals + 30 % daily checklist when both exist,
 *    otherwise whichever exists.
 *  * KYC: PAN, UAN, ESIC IP number, IFSC, bank account checks. Only the last 4 digits
 *    of Aadhaar are ever stored (Aadhaar Act: do not keep the full number without need).
 */

const HR_ROLES = new Set(['admin', 'superadmin', 'hr_manager']);
const CHECK_FACTOR = { completed: 1, partial: 0.5, not_done: 0 };
const DIRECTIONS = ['higher', 'lower', 'yes_no'];
const GOAL_WEIGHT = 70; // share of the goals in the final KRA score (daily checklist gets the rest)
const MAX_ACHIEVEMENT = 120;
const MAX_GOALS = 15;
const APPRAISAL_STATUSES = ['open', 'self_done', 'manager_done', 'final'];
const APPRAISAL_LABEL = { open: 'Not started', self_done: 'Self review done', manager_done: 'Manager reviewed', final: 'Final' };
const EMPLOYMENT_TYPES = ['permanent', 'probation', 'contract', 'fixed_term', 'trainee', 'apprentice'];
const WORKER_SKILLS = ['highly_skilled', 'skilled', 'semi_skilled', 'unskilled', 'staff'];
const GENDERS = ['male', 'female', 'other'];
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const cleanText = (v, max = 2000) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const isHrRole = (role) => HR_ROLES.has(lower(role));

/* ---------------- periods ---------------- */

function istNow(now = Date.now()) { return new Date(now + 330 * 60000); }
function istToday(now) { return istNow(now).toISOString().slice(0, 10); }

function lastDay(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
const pad = (n) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Parse "2026-12" | "2026-Q4" | "2026" into { key, type, start, end, label } or null. */
function parsePeriod(value) {
  const v = String(value || '').trim().toUpperCase();
  let m = v.match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const y = +m[1]; const mo = +m[2];
    if (mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
    return { key: `${y}-${pad(mo)}`, type: 'month', start: `${y}-${pad(mo)}-01`, end: `${y}-${pad(mo)}-${pad(lastDay(y, mo))}`, label: `${MONTHS[mo - 1]} ${y}` };
  }
  m = v.match(/^(\d{4})-Q([1-4])$/);
  if (m) {
    const y = +m[1]; const q = +m[2];
    if (y < 2000 || y > 2100) return null;
    const s = (q - 1) * 3 + 1; const e = s + 2;
    return { key: `${y}-Q${q}`, type: 'quarter', start: `${y}-${pad(s)}-01`, end: `${y}-${pad(e)}-${pad(lastDay(y, e))}`, label: `Q${q} ${y} (${MONTHS[s - 1]}-${MONTHS[e - 1]})` };
  }
  m = v.match(/^(\d{4})$/);
  if (m) {
    const y = +m[1];
    if (y < 2000 || y > 2100) return null;
    return { key: `${y}`, type: 'year', start: `${y}-01-01`, end: `${y}-12-31`, label: `Year ${y}` };
  }
  return null;
}

/** The month, quarter and year that contain `day` (YYYY-MM-DD, default today in IST). */
function currentPeriods(day) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : istToday();
  const y = +d.slice(0, 4); const mo = +d.slice(5, 7);
  return { month: `${y}-${pad(mo)}`, quarter: `${y}-Q${Math.ceil(mo / 3)}`, year: `${y}` };
}

/** The `count` months up to and including `monthKey`, oldest first. */
function lastMonths(monthKey, count) {
  const p = parsePeriod(monthKey);
  if (!p || p.type !== 'month') return [];
  let y = +p.key.slice(0, 4); let m = +p.key.slice(5, 7);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.unshift(`${y}-${pad(m)}`);
    m -= 1; if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

/** The period before this one, same type (for "copy last period's goals"). */
function previousPeriod(key) {
  const p = parsePeriod(key);
  if (!p) return null;
  const y = +p.key.slice(0, 4);
  if (p.type === 'year') return `${y - 1}`;
  if (p.type === 'quarter') { const q = +p.key.slice(6); return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`; }
  const m = +p.key.slice(5, 7);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

/* ---------------- scoring ---------------- */

function checklistStatus(value) {
  const raw = lower(value);
  if (raw === 'completed' || raw === 'done' || raw === 'yes') return 'completed';
  if (raw === 'partial' || raw === 'partially_done' || raw === 'half') return 'partial';
  return 'not_done';
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Achievement % of one goal, or null when nothing is entered yet. */
function goalAchievement(goal) {
  const ms = num(goal.manager_score);
  if (ms !== null) return Math.max(0, Math.min(MAX_ACHIEVEMENT, round2(ms)));
  const actual = num(goal.actual_value);
  if (actual === null) return null;
  const dir = DIRECTIONS.includes(goal.direction) ? goal.direction : 'higher';
  if (dir === 'yes_no') return actual >= 1 ? 100 : 0;
  const target = num(goal.target_value);
  if (target === null) return null;
  let pct;
  if (dir === 'lower') {
    if (actual <= 0) pct = target >= 0 ? MAX_ACHIEVEMENT : 0;
    else pct = (target / actual) * 100;
  } else if (target === 0) {
    pct = actual >= 0 ? 100 : 0;
  } else {
    pct = (actual / target) * 100;
  }
  return Math.max(0, Math.min(MAX_ACHIEVEMENT, round2(pct)));
}

/** Weighted goal score. Goals with nothing entered count as 0 (they still weigh). */
function goalsScore(goals) {
  const list = (goals || []).filter((g) => g && g.status !== 'cancelled');
  const totalWeight = list.reduce((s, g) => s + (num(g.weightage) || 0), 0);
  let entered = 0;
  let sum = 0;
  for (const g of list) {
    const a = goalAchievement(g);
    if (a !== null) entered += 1;
    sum += (a || 0) * (num(g.weightage) || 0);
  }
  return {
    count: list.length,
    entered,
    total_weight: round2(totalWeight),
    percent: totalWeight > 0 ? round2(sum / totalWeight) : null
  };
}

/** Final KRA score from goals % and daily checklist % (either may be null). */
function finalScore(goalsPct, dailyPct) {
  const g = num(goalsPct); const d = num(dailyPct);
  if (g === null && d === null) return null;
  if (g === null) return round2(d);
  if (d === null) return round2(g);
  return round2((g * GOAL_WEIGHT + d * (100 - GOAL_WEIGHT)) / 100);
}

function grade(score) {
  const s = num(score);
  if (s === null) return { grade: '-', label: 'No data', rating: null };
  if (s >= 90) return { grade: 'A+', label: 'Outstanding', rating: 5 };
  if (s >= 80) return { grade: 'A', label: 'Excellent', rating: 4 };
  if (s >= 65) return { grade: 'B', label: 'Good', rating: 3 };
  if (s >= 50) return { grade: 'C', label: 'Average', rating: 2 };
  return { grade: 'D', label: 'Needs improvement', rating: 1 };
}

/**
 * Validate a goal sheet. Returns { goals } (cleaned) or throws Error(message).
 * Weightage must add up to 100 when there is at least one goal.
 */
function validateGoalSheet(input) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > MAX_GOALS) throw new Error(`Keep it to ${MAX_GOALS} goals or fewer`);
  const goals = list.map((g, i) => {
    const title = clean(g && g.title, 200);
    if (!title) throw new Error(`Goal ${i + 1}: write what the goal is`);
    const direction = DIRECTIONS.includes(g.direction) ? g.direction : 'higher';
    const target = num(g.target_value);
    if (direction !== 'yes_no' && target === null) throw new Error(`Goal ${i + 1} (${title}): enter a target number`);
    const weightage = num(g.weightage);
    if (weightage === null || weightage <= 0 || weightage > 100) throw new Error(`Goal ${i + 1} (${title}): weightage must be between 1 and 100`);
    return {
      id: Number.isInteger(Number(g.id)) && Number(g.id) > 0 ? Number(g.id) : null,
      title,
      description: cleanText(g.description, 1000),
      measure: clean(g.measure, 300),
      unit: clean(g.unit, 30),
      direction,
      target_value: direction === 'yes_no' ? 1 : target,
      weightage: round2(weightage),
      display_order: i + 1
    };
  });
  if (goals.length) {
    const total = round2(goals.reduce((s, g) => s + g.weightage, 0));
    if (total !== 100) throw new Error(`Weightage must add up to 100 (now ${total})`);
  }
  return { goals };
}

/* ---------------- KYC ---------------- */

const KYC_RULES = {
  pan: { re: /^[A-Z]{5}[0-9]{4}[A-Z]$/, msg: 'PAN must look like ABCDE1234F' },
  uan: { re: /^\d{12}$/, msg: 'UAN must be 12 digits' },
  esic_ip_no: { re: /^\d{10}$|^\d{17}$/, msg: 'ESIC IP number must be 10 (or 17) digits' },
  bank_ifsc: { re: /^[A-Z]{4}0[A-Z0-9]{6}$/, msg: 'IFSC must look like SBIN0001234' },
  bank_account: { re: /^\d{9,18}$/, msg: 'Bank account number must be 9 to 18 digits' },
  emergency_phone: { re: /^[6-9]\d{9}$/, msg: 'Emergency phone must be a 10-digit mobile number' }
};

const DATE_FIELDS = ['date_of_joining', 'date_of_birth', 'confirmation_date', 'exit_date'];
const TEXT_FIELDS = { bank_name: 100, address: 500, emergency_name: 100, shift_name: 50, grade_band: 50, exit_reason: 300 };

function validDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Clean the personal / statutory details of one employee. Only keys present in the
 * input are returned (so a partial save leaves the rest alone). Throws Error(message).
 */
function validateDetails(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(src, k);
  for (const [k, rule] of Object.entries(KYC_RULES)) {
    if (!has(k)) continue;
    let v = String(src[k] == null ? '' : src[k]).replace(/\s+/g, '');
    if (k === 'pan' || k === 'bank_ifsc') v = v.toUpperCase();
    if (k === 'emergency_phone') v = v.replace(/^(\+91|0)/, '');
    if (!v) { out[k] = null; continue; }
    if (!rule.re.test(v)) throw new Error(rule.msg);
    out[k] = v;
  }
  if (has('aadhaar')) {
    const v = String(src.aadhaar == null ? '' : src.aadhaar).replace(/\s+/g, '');
    if (!v) out.aadhaar_last4 = null;
    else if (/^\d{12}$/.test(v)) {
      if (/^[01]/.test(v)) throw new Error('Aadhaar number cannot start with 0 or 1');
      out.aadhaar_last4 = v.slice(-4);
    } else if (/^\d{4}$/.test(v)) out.aadhaar_last4 = v;
    else throw new Error('Aadhaar must be 12 digits (only the last 4 are kept)');
  }
  for (const k of DATE_FIELDS) {
    if (!has(k)) continue;
    const v = String(src[k] == null ? '' : src[k]).trim();
    if (!v) { out[k] = null; continue; }
    if (!validDate(v)) throw new Error(`${k.replace(/_/g, ' ')} is not a valid date`);
    out[k] = v;
  }
  if (out.date_of_birth) {
    const age = (Date.now() - new Date(`${out.date_of_birth}T00:00:00Z`).getTime()) / (365.25 * 86400000);
    if (age < 14) throw new Error('Date of birth: under 14 cannot be employed in a factory');
    if (age > 100) throw new Error('Date of birth looks wrong');
  }
  if (out.date_of_joining && out.exit_date && out.exit_date < out.date_of_joining) throw new Error('Exit date is before the joining date');
  const pick = (k, list) => {
    if (!has(k)) return;
    const v = String(src[k] == null ? '' : src[k]).trim();
    if (!v) { out[k] = null; return; }
    if (!list.includes(v)) throw new Error(`${k.replace(/_/g, ' ')} is not one of: ${list.join(', ')}`);
    out[k] = v;
  };
  pick('employment_type', EMPLOYMENT_TYPES);
  pick('worker_skill', WORKER_SKILLS);
  pick('gender', GENDERS);
  pick('blood_group', BLOOD_GROUPS);
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    if (has(k)) out[k] = k === 'address' ? cleanText(src[k], max) : clean(src[k], max);
  }
  return out;
}

function maskTail(v, keep = 4) {
  const s = String(v || '');
  if (!s) return null;
  if (s.length <= keep) return s;
  return '•'.repeat(Math.min(8, s.length - keep)) + s.slice(-keep);
}
function maskPan(v) {
  const s = String(v || '');
  return s.length === 10 ? `${s.slice(0, 2)}•••••${s.slice(7)}` : (s ? maskTail(s) : null);
}

/** What the employee (or their manager) sees: bank account and PAN masked. */
function maskDetails(d) {
  if (!d) return null;
  return {
    ...d,
    pan: maskPan(d.pan),
    bank_account: maskTail(d.bank_account),
    aadhaar_last4: d.aadhaar_last4 ? `•••• •••• ${d.aadhaar_last4}` : null
  };
}

/** Years and months of service, e.g. "3 y 4 m". */
function serviceLength(doj, today) {
  if (!doj || !validDate(String(doj).slice(0, 10))) return null;
  const a = String(doj).slice(0, 10); const b = today || istToday();
  let months = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  if (+b.slice(8, 10) < +a.slice(8, 10)) months -= 1;
  if (months < 0) return null;
  const y = Math.floor(months / 12); const m = months % 12;
  return y ? `${y} y ${m} m` : `${m} m`;
}

module.exports = {
  HR_ROLES, CHECK_FACTOR, DIRECTIONS, GOAL_WEIGHT, MAX_ACHIEVEMENT, MAX_GOALS,
  APPRAISAL_STATUSES, APPRAISAL_LABEL, EMPLOYMENT_TYPES, WORKER_SKILLS, GENDERS, BLOOD_GROUPS,
  isLocal, lower, clean, cleanText, round2, isHrRole, num,
  istToday, parsePeriod, currentPeriods, lastMonths, previousPeriod,
  checklistStatus, goalAchievement, goalsScore, finalScore, grade, validateGoalSheet,
  validateDetails, maskDetails, maskPan, maskTail, serviceLength
};
