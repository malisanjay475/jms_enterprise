'use strict';

/**
 * HRMS Phase 7: expense claims and company assets. No database here (unit-tested in tests/hrmsExpenseCore.test.js).
 *
 *  Claims   draft -> submitted -> manager_ok -> approved -> paid; rejected or withdrawn on the way.
 *           The reporting manager approves first (skipped when there is none, or the manager is the claimant);
 *           then HR. Approvers may cut a line (never raise it). Approved claims are paid with the next open
 *           payroll month as a reimbursement (not wages: no PF / ESIC / PT / TDS), or marked paid in cash / bank.
 *  Policy   per category: limit per line, bill needed above an amount; travel by own vehicle = km x rate;
 *           a grade band can have its own limits. Lines older than max_age_days or in the future are refused.
 *  Assets   returnable items (phone, laptop, tools...) are issued one at a time and must come back (exit
 *           clearance lists what is still out); consumables (uniform, safety shoes) are issued by quantity.
 */

const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const rupee = (v) => Math.round(num(v));
const r2 = (v) => Math.round(num(v) * 100) / 100;

const CATEGORIES = {
  travel: { label: 'Travel (bus / train / auto / taxi)', limit: 3000, bill_above: 200 },
  own_vehicle: { label: 'Own vehicle (km)', limit: 2000, bill_above: null, km: true },
  fuel: { label: 'Fuel', limit: 3000, bill_above: 0 },
  food: { label: 'Food / meals', limit: 500, bill_above: 200 },
  lodging: { label: 'Hotel / lodging', limit: 3000, bill_above: 0 },
  phone: { label: 'Phone / internet', limit: 1000, bill_above: 0 },
  purchase: { label: 'Small purchase for work', limit: 5000, bill_above: 0 },
  other: { label: 'Other', limit: 2000, bill_above: 0 }
};

const DEFAULT_EXPENSE_SETTINGS = {
  limits: {},                 // { category: limit } overrides of CATEGORIES
  bill_above: {},             // { category: amount } overrides
  km_rate: { two_wheeler: 4, four_wheeler: 10 },
  band_limits: {},            // { 'Grade A': { travel: 6000 } }
  max_age_days: 60,
  max_claim: 50000,
  manager_step: true
};

const STATUS = {
  draft: 'Draft', submitted: 'With manager', manager_ok: 'With HR', approved: 'Approved, to pay', paid: 'Paid', rejected: 'Rejected', withdrawn: 'Withdrawn'
};

const ASSET_CATEGORIES = {
  phone: { label: 'Mobile phone', returnable: true },
  sim: { label: 'SIM card', returnable: true },
  laptop: { label: 'Laptop / computer', returnable: true },
  tool: { label: 'Tool / instrument', returnable: true },
  vehicle: { label: 'Vehicle', returnable: true },
  id_card: { label: 'ID card / access card / key', returnable: true },
  furniture: { label: 'Furniture', returnable: true },
  uniform: { label: 'Uniform', returnable: false },
  safety: { label: 'Safety gear (shoes, gloves, helmet)', returnable: false },
  other: { label: 'Other', returnable: true }
};
const CONDITIONS = { new: 'New', good: 'Good', fair: 'Fair', damaged: 'Damaged', lost: 'Lost' };

const validDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** Effective policy for one category and grade band. */
function policyFor(category, settings = {}, band = null) {
  const st = { ...DEFAULT_EXPENSE_SETTINGS, ...settings };
  const c = CATEGORIES[category];
  if (!c) return null;
  const bandLimit = band && st.band_limits && st.band_limits[band] ? st.band_limits[band][category] : undefined;
  const limit = num(bandLimit, num((st.limits || {})[category], c.limit));
  const billAbove = (st.bill_above || {})[category] !== undefined ? (st.bill_above[category] === null ? null : num(st.bill_above[category])) : c.bill_above;
  return { category, label: c.label, limit, bill_above: billAbove, km: !!c.km };
}

/**
 * Check one claim line. line = { date, category, description, amount, km, vehicle, has_bill }
 * Returns { amount, errors: [] (block submit), warnings: [] (shown to approvers) }.
 */
function checkLine(line, { settings = {}, band = null, today } = {}) {
  const st = { ...DEFAULT_EXPENSE_SETTINGS, ...settings };
  const errors = [];
  const warnings = [];
  const p = policyFor(line.category, st, band);
  if (!p) return { amount: 0, errors: ['Pick a category'], warnings };
  if (!validDay(line.date)) errors.push('Give the date');
  else {
    if (line.date > today) errors.push('Date is in the future');
    else if (daysBetween(line.date, today) > num(st.max_age_days, 60)) errors.push(`Older than ${st.max_age_days} days; claims must be made within ${st.max_age_days} days`);
  }
  if (!String(line.description || '').trim()) errors.push('Say what it was for');
  let amount;
  if (p.km) {
    const km = num(line.km);
    const rate = num((st.km_rate || {})[line.vehicle]);
    if (!(km > 0) || km > 2000) errors.push('Give the kilometres');
    if (!rate) errors.push('Pick the vehicle');
    amount = rupee(km * rate);
  } else {
    amount = rupee(line.amount);
    if (!(amount > 0)) errors.push('Give the amount');
  }
  if (p.bill_above !== null && amount > p.bill_above && !line.has_bill) errors.push(p.bill_above === 0 ? 'Attach the bill' : `Attach the bill (needed above ₹${p.bill_above})`);
  if (amount > p.limit) warnings.push(`₹${amount} is above the ₹${p.limit} limit for ${p.label}`);
  return { amount, errors, warnings };
}

/** Whole claim: totals, errors and warnings, plus duplicates against earlier lines of the same person. */
function checkClaim(lines, { settings = {}, band = null, today, earlier = [] } = {}) {
  const st = { ...DEFAULT_EXPENSE_SETTINGS, ...settings };
  const out = [];
  let total = 0;
  const errors = [];
  const warnings = [];
  if (!lines || !lines.length) errors.push('Add at least one expense');
  (lines || []).forEach((l, i) => {
    const r = checkLine(l, { settings: st, band, today });
    total += r.amount;
    const n = `Line ${i + 1}`;
    r.errors.forEach((e) => errors.push(`${n}: ${e}`));
    r.warnings.forEach((w) => warnings.push(`${n}: ${w}`));
    const dupe = earlier.find((e) => e.date === l.date && e.category === l.category && rupee(e.amount) === r.amount);
    if (dupe) warnings.push(`${n}: same date, type and amount as claim ${dupe.claim_no}`);
    const same = (lines || []).slice(0, i).findIndex((e) => e.date === l.date && e.category === l.category && rupee(e.amount) === r.amount);
    if (same >= 0) warnings.push(`${n}: same as line ${same + 1}`);
    out.push({ ...l, amount: r.amount });
  });
  if (total > num(st.max_claim, 50000)) errors.push(`Claim total ₹${total} is above ₹${st.max_claim}; split it or ask HR`);
  return { lines: out, total, errors, warnings };
}

/** Next step for a submitted claim. */
function firstStep({ managerId, claimantId, managerIsHr = false }, settings = {}) {
  const st = { ...DEFAULT_EXPENSE_SETTINGS, ...settings };
  if (!st.manager_step || !managerId || Number(managerId) === Number(claimantId) || managerIsHr) return 'manager_ok';
  return 'submitted';
}

/** Who may act on a claim now: 'manager' | 'hr' | null. HR may also act at the manager step. */
function canAct(claim, actor) {
  if (actor.id === Number(claim.user_id)) return null;
  if (claim.status === 'submitted') {
    if (Number(claim.manager_user_id) === actor.id) return 'manager';
    if (actor.is_hr) return 'hr';
    return null;
  }
  if (claim.status === 'manager_ok' && actor.is_hr) return 'hr';
  return null;
}

/** Approved line amounts: an approver may cut a line, not raise it. */
function applyCuts(lines, cuts = {}) {
  return lines.map((l) => {
    const want = cuts[l.id];
    if (want === undefined || want === null || want === '') return { ...l, approved: rupee(l.approved ?? l.amount) };
    const v = rupee(want);
    if (v < 0) throw new Error('An approved amount is below zero');
    if (v > rupee(l.approved ?? l.amount)) throw new Error('An approved amount is more than claimed');
    return { ...l, approved: v };
  });
}

/** First payroll month a reimbursement can go into: this month, or the next one when it is locked or paid. */
function payMonth(today, runs = {}) {
  let m = String(today).slice(0, 7);
  for (let i = 0; i < 24; i++) {
    const st = runs[m];
    if (!st || st === 'draft') return m;
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  return m;
}

/** Receipt file check: JPEG / PNG / WebP / PDF by signature, max size. */
function parseReceipt(dataUrl, maxBytes = 2 * 1024 * 1024) {
  const m = String(dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > maxBytes) return null;
  const type = m[1].toLowerCase();
  const hex = buf.subarray(0, 4).toString('hex');
  const ok = (type === 'image/jpeg' && hex.startsWith('ffd8')) || (type === 'image/png' && hex === '89504e47')
    || (type === 'image/webp' && buf.subarray(0, 4).toString() === 'RIFF') || (type === 'application/pdf' && buf.subarray(0, 4).toString() === '%PDF');
  return ok ? { type, buf } : null;
}

/** Next code like AST-0001 from the highest existing number. */
function nextCode(codes, prefix) {
  let max = 0;
  for (const c of codes || []) {
    const m = String(c || '').match(/(\d+)\s*$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

/** What an employee still holds: returnable issues not returned. */
function stillHeld(issues) {
  return (issues || []).filter((i) => i.returnable && !i.returned_on);
}

/** Recovery for a damaged / lost item: depreciated value (straight line over years), never below zero. */
function recoveryValue({ cost, purchase_date: bought, life_years: life = 3 }, onDay, condition) {
  if (!['damaged', 'lost'].includes(condition) || !(num(cost) > 0)) return 0;
  const age = validDay(bought) && validDay(onDay) ? Math.max(0, daysBetween(bought, onDay)) / 365 : 0;
  const left = Math.max(0, 1 - age / Math.max(1, num(life, 3)));
  const v = num(cost) * left;
  return rupee(condition === 'damaged' ? v * 0.5 : v);
}

module.exports = {
  CATEGORIES, DEFAULT_EXPENSE_SETTINGS, STATUS, ASSET_CATEGORIES, CONDITIONS, validDay, policyFor, checkLine, checkClaim, firstStep, canAct,
  applyCuts, payMonth, parseReceipt, nextCode, stillHeld, recoveryValue, r2
};
