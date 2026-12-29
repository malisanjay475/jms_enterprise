'use strict';

/**
 * HRMS Phase 4a: exit (separation, clearance, exit interview, full & final settlement),
 * gratuity liability and the yearly statutory bonus.
 *
 * Rules live in ./exitCore.js. The final month's salary is worked out with the payroll engine
 * (./payrollCore.js) on the attendance up to the last working day; leave balance comes from the
 * attendance module. Payroll skips a month already paid inside an approved settlement.
 *
 * Tables (MAIN only, not synced; a LOCAL refuses writes):
 *   hr_exit_settings   key -> JSON (notice days, gratuity, bonus, encashment)
 *   hr_separations     one per exit: requested -> open -> settled -> paid (or cancelled)
 *   hr_bonus_runs      one per financial year: draft -> added (to a payroll month)
 *   hr_bonus_lines     per employee: wage, days, amount, the payroll adjustment it became
 *
 * Who: HR only (admin / superadmin / hr_manager). Website routes on /api/hrms.
 *   GET  exit/setup, POST exit/settings
 *   GET  exit/list?status=, GET exit/:id, POST exit (new separation), POST exit/:id/update
 *   POST exit/:id/checklist, POST exit/:id/interview, POST exit/:id/extra
 *   GET  exit/:id/settlement (fresh while open, frozen after approval)
 *   POST exit/:id/approve, POST exit/:id/reopen, POST exit/:id/paid, POST exit/:id/cancel
 *   GET  exit/gratuity                    liability if everyone left today
 *   GET  bonus?fy=, POST bonus/compute { fy, pct }, POST bonus/pay { fy, month }, POST bonus/undo { fy }
 */

const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');
const x = require('./exitCore');
const pc = require('./payrollCore');
const ac = require('./attendanceCore');

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const dayStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const money = (v) => `Rs ${Math.round(num(v)).toLocaleString('en-IN')}`;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

async function ensureExitSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_exit_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_separations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      notice_date DATE,
      last_working_day DATE NOT NULL,
      notice_days INTEGER NOT NULL DEFAULT 30,
      notice_waived BOOLEAN NOT NULL DEFAULT FALSE,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      checklist JSONB NOT NULL DEFAULT '{}',
      exit_interview JSONB,
      extra JSONB NOT NULL DEFAULT '[]',
      settlement JSONB,
      net NUMERIC(14,2),
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      approved_by TEXT, approved_at TIMESTAMPTZ,
      paid_by TEXT, paid_at TIMESTAMPTZ, paid_on DATE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS hr_separations_one_active ON hr_separations (user_id) WHERE status IN ('requested', 'open', 'settled');
    CREATE TABLE IF NOT EXISTS hr_bonus_runs (
      id SERIAL PRIMARY KEY,
      fy TEXT NOT NULL UNIQUE,
      pct NUMERIC(5,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      pay_month TEXT,
      total NUMERIC(14,2) NOT NULL DEFAULT 0,
      computed_by TEXT, computed_at TIMESTAMPTZ,
      added_by TEXT, added_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS hr_bonus_lines (
      id SERIAL PRIMARY KEY,
      run_id INTEGER NOT NULL REFERENCES hr_bonus_runs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      employee_code TEXT, full_name TEXT, department TEXT,
      eligible BOOLEAN NOT NULL,
      reason TEXT,
      months INTEGER NOT NULL DEFAULT 0,
      days NUMERIC(8,2) NOT NULL DEFAULT 0,
      wage NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      adjustment_id INTEGER,
      UNIQUE (run_id, user_id)
    );
  `);
}

function registerHrmsExitRoutes(app, pool, { notify = () => {}, attendance, payroll } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = Promise.resolve()
        .then(() => (attendance && attendance.ready ? attendance.ready() : null))
        .then(() => (payroll && payroll.ready ? payroll.ready() : null))
        .then(() => ensureExitSchema(pool))
        .catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-exit] schema (will retry on first use):', err.message));

  // Payroll must not pay a month again that a settlement already paid.
  if (payroll && payroll.setSettledSkip) {
    payroll.setSettledSkip(async (month) => {
      await ready();
      const { rows } = await pool.query(
        `SELECT user_id FROM hr_separations WHERE status IN ('settled', 'paid') AND settlement->>'salary_month' = $1`, [month]);
      return new Set(rows.map((r) => Number(r.user_id)));
    });
  }

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query(
      `SELECT u.id, u.username, u.role_code, p.full_name FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    const role = lower(u.role_code);
    const a = { id: Number(u.id), username: u.username, name: u.full_name || u.username, role, is_hr: accessEngine.hasRight(u, 'hr.manage') };
    if (!a.is_hr) throw forbidden('Only HR can open exits, settlements and bonus');
    return a;
  }

  async function log(a, action, userId, detail) {
    await pool.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [userId || a.id, a.username, action, JSON.stringify(detail || {})]).catch(() => {});
  }

  async function settings() {
    const { rows } = await pool.query('SELECT key, value FROM hr_exit_settings');
    const s = JSON.parse(JSON.stringify(x.DEFAULT_EXIT_SETTINGS));
    for (const r of rows) s[r.key] = r.value;
    return s;
  }

  async function settingsSave(a, b) {
    mainOnly();
    const ranges = { notice_days: [0, 180], gratuity_min_years: [0, 10], gratuity_cap: [0, 100000000], bonus_eligibility_limit: [0, 1000000],
      bonus_ceiling: [0, 100000], bonus_pct: [8.33, 20], bonus_min_amount: [0, 10000], encash_divisor: [20, 31] };
    const next = {};
    for (const [k, [lo, hi]] of Object.entries(ranges)) {
      if (b[k] === undefined || b[k] === '') continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw bad(`${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}`);
      next[k] = v;
    }
    if (Array.isArray(b.encash_codes)) next.encash_codes = b.encash_codes.map((c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)).filter(Boolean).slice(0, 6);
    for (const [k, v] of Object.entries(next)) {
      await pool.query(`INSERT INTO hr_exit_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [k, JSON.stringify(v), a.username]);
    }
    await log(a, 'exit_settings', null, { changed: Object.keys(next) });
    return { ok: true, settings: await settings() };
  }

  /* ---------- employees ---------- */

  async function empOf(userId) {
    const [e] = await attendance.employees('p.user_id = $1', [userId]);
    if (!e) throw bad('No HR profile for this employee');
    const { rows: [d] } = await pool.query('SELECT date_of_birth, bank_name, bank_account, uan FROM hr_employee_details WHERE user_id = $1', [userId]);
    return { ...e, details: d || {} };
  }
  const basicDaOf = (s) => (!s ? 0 : s.pay_type === 'daily' ? num(s.daily_rate) * 26 : num(s.basic) + num(s.da));

  const sepOut = (r) => r && ({
    ...r, id: Number(r.id), user_id: Number(r.user_id), notice_date: dayStr(r.notice_date), last_working_day: dayStr(r.last_working_day), paid_on: dayStr(r.paid_on),
    net: r.net === null ? null : num(r.net), type_label: x.SEPARATION_TYPES[r.type] || r.type
  });

  async function sepOf(id) {
    const { rows: [r] } = await pool.query('SELECT * FROM hr_separations WHERE id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Exit not found');
    return sepOut(r);
  }

  /* ---------- separations ---------- */

  async function list(a, q) {
    const { rows } = await pool.query(
      `SELECT s.*, p.full_name, p.employee_code, p.department, p.designation, d.date_of_joining
         FROM hr_separations s JOIN hr_employee_profiles p ON p.user_id = s.user_id LEFT JOIN hr_employee_details d ON d.user_id = s.user_id
        WHERE ($1::text IS NULL OR s.status = $1) ORDER BY CASE s.status WHEN 'requested' THEN 0 WHEN 'open' THEN 1 WHEN 'settled' THEN 2 ELSE 3 END, s.last_working_day DESC
        LIMIT 300`, [q.status || null]);
    return { ok: true, rows: rows.map((r) => ({ ...sepOut(r), full_name: r.full_name, employee_code: r.employee_code, department: r.department, designation: r.designation,
      date_of_joining: dayStr(r.date_of_joining), checklist_done: Object.values(r.checklist || {}).filter(Boolean).length, checklist_total: x.CHECKLIST.length })) };
  }

  async function create(a, b) {
    mainOnly();
    const userId = Number(b.user_id);
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const emp = await empOf(userId);
    const type = String(b.type || '');
    if (!x.SEPARATION_TYPES[type]) throw bad('Pick the type of exit');
    const lwd = String(b.last_working_day || '').slice(0, 10);
    if (!ac.validDay(lwd)) throw bad('Pick the last working day');
    if (emp.date_of_joining && lwd < emp.date_of_joining) throw bad('Last working day is before the joining date');
    const notice = b.notice_date ? String(b.notice_date).slice(0, 10) : null;
    if (notice && (!ac.validDay(notice) || notice > lwd)) throw bad('Notice date must be on or before the last working day');
    const st = await settings();
    const noticeDays = b.notice_days === undefined || b.notice_days === '' ? st.notice_days : Math.max(0, Math.min(180, Math.round(num(b.notice_days))));
    let row;
    try {
      ({ rows: [row] } = await pool.query(
        `INSERT INTO hr_separations (user_id, type, notice_date, last_working_day, notice_days, notice_waived, reason, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8) RETURNING *`,
        [userId, type, notice, lwd, noticeDays, b.notice_waived === true, clean(b.reason, 500), a.username]));
    } catch (err) {
      if (err.code === '23505') throw bad(`${emp.full_name} already has an exit in progress`);
      throw err;
    }
    await pool.query(`INSERT INTO hr_employee_details (user_id, exit_date, exit_reason, updated_by) VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id) DO UPDATE SET exit_date = EXCLUDED.exit_date, exit_reason = EXCLUDED.exit_reason, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [userId, lwd, x.SEPARATION_TYPES[type], a.username]);
    await log(a, 'exit_open', userId, { type, lwd });
    const mgr = emp.manager_username ? [emp.manager_username] : [];
    notify(mgr, `${emp.full_name} (${emp.employee_code}) leaves on ${lwd} (${x.SEPARATION_TYPES[type].toLowerCase()}). Please plan the handover.`);
    return { ok: true, exit: sepOut(row) };
  }

  async function update(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    if (s.status !== 'open') throw bad('Only an open exit can be changed. Reopen the settlement first.');
    const lwd = b.last_working_day ? String(b.last_working_day).slice(0, 10) : s.last_working_day;
    if (!ac.validDay(lwd)) throw bad('Pick the last working day');
    const notice = b.notice_date === '' ? null : b.notice_date ? String(b.notice_date).slice(0, 10) : s.notice_date;
    if (notice && notice > lwd) throw bad('Notice date must be on or before the last working day');
    const type = b.type && x.SEPARATION_TYPES[b.type] ? b.type : s.type;
    await pool.query(`UPDATE hr_separations SET type = $2, notice_date = $3, last_working_day = $4, notice_days = $5, notice_waived = $6, reason = $7, updated_at = NOW() WHERE id = $1`,
      [s.id, type, notice, lwd, b.notice_days === undefined ? s.notice_days : Math.max(0, Math.min(180, Math.round(num(b.notice_days)))),
        b.notice_waived === undefined ? s.notice_waived : b.notice_waived === true, b.reason === undefined ? s.reason : clean(b.reason, 500)]);
    await pool.query('UPDATE hr_employee_details SET exit_date = $2, exit_reason = $3, updated_at = NOW() WHERE user_id = $1', [s.user_id, lwd, x.SEPARATION_TYPES[type]]);
    await log(a, 'exit_update', s.user_id, { lwd, type });
    return detail(a, s.id);
  }

  let assetsCheck = null;

  async function checklist(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    if (!['open', 'settled'].includes(s.status)) throw bad('This exit is closed');
    if (!x.CHECKLIST.some((c) => c.key === b.key)) throw bad('Unknown checklist item');
    if (b.key === 'assets' && b.done && assetsCheck) {
      const out = await assetsCheck(s.user_id);
      if (out.length) throw bad(`Still with the employee: ${out.map((i) => `${i.name} (${i.asset_code})`).join(', ')}. Take them back in HR > Expenses & Assets first.`);
    }
    const cl = { ...(s.checklist || {}) };
    cl[b.key] = b.done ? { by: a.username, at: new Date().toISOString() } : false;
    await pool.query('UPDATE hr_separations SET checklist = $2::jsonb, updated_at = NOW() WHERE id = $1', [s.id, JSON.stringify(cl)]);
    return { ok: true, checklist: cl };
  }

  const EXIT_REASONS = ['Better salary', 'Career growth', 'Work timing / shifts', 'Distance / transport', 'Family / personal', 'Health', 'Relationship with supervisor',
    'Work environment', 'Higher studies', 'Moving to another city', 'Other'];

  async function interview(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    const reasons = (Array.isArray(b.reasons) ? b.reasons : []).filter((r) => EXIT_REASONS.includes(r)).slice(0, 5);
    const rating = Math.max(0, Math.min(5, Math.round(num(b.rating))));
    const iv = { reasons, rating: rating || null, would_rejoin: b.would_rejoin === true ? true : b.would_rejoin === false ? false : null,
      liked: clean(b.liked, 600), improve: clean(b.improve, 600), by: a.username, at: new Date().toISOString() };
    await pool.query('UPDATE hr_separations SET exit_interview = $2::jsonb, updated_at = NOW() WHERE id = $1', [s.id, JSON.stringify(iv)]);
    const cl = { ...(s.checklist || {}), exit_interview: { by: a.username, at: iv.at } };
    await pool.query('UPDATE hr_separations SET checklist = $2::jsonb WHERE id = $1', [s.id, JSON.stringify(cl)]);
    await log(a, 'exit_interview', s.user_id, { reasons, rating });
    return { ok: true, exit_interview: iv };
  }

  async function extra(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    if (s.status !== 'open') throw bad('Reopen the settlement to change it');
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 20).map((l) => ({ kind: l.kind === 'deduction' ? 'deduction' : 'earning', label: clean(l.label, 80) || 'Other',
      amount: Math.max(0, Math.round(num(l.amount))) })).filter((l) => l.amount > 0);
    await pool.query('UPDATE hr_separations SET extra = $2::jsonb, updated_at = NOW() WHERE id = $1', [s.id, JSON.stringify(lines)]);
    return { ok: true, extra: lines };
  }

  /** Locked payroll months of one FY for bonus: [{ month, basic_da_earned, basic_da_fixed, paid_days }]. */
  async function bonusMonths(userIds, fy) {
    const { rows } = await pool.query(
      `SELECT l.user_id, r.month, l.paid_days, l.detail FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
        WHERE r.status <> 'draft' AND r.month >= $1 AND r.month <= $2 AND l.user_id = ANY($3::int[]) ORDER BY r.month`, [fy.from, fy.to, userIds]);
    const m = new Map();
    for (const r of rows) {
      const det = r.detail || {};
      const earned = ((det.slip && det.slip.earnings) || []).filter((e) => e.key === 'basic' || e.key === 'da').reduce((t, e) => t + num(e.amount), 0);
      const k = Number(r.user_id);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push({ month: r.month, basic_da_earned: earned, basic_da_fixed: basicDaOf(det.structure), paid_days: num(r.paid_days) });
    }
    return m;
  }

  /** Fresh settlement for an open exit. */
  async function compute(s) {
    const emp = await empOf(s.user_id);
    const lwd = s.last_working_day;
    const month = lwd.slice(0, 7);
    const [pset, xset] = await Promise.all([payroll.settings(), settings()]);
    const struct = (await payroll.structuresOn(lwd, [s.user_id])).get(s.user_id) || null;
    const warnings = [];
    if (lwd > ac.todayIst()) warnings.push(`The last working day (${lwd}) is still ahead, so salary counts attendance only up to today. This is a preview; approve after the last day.`);
    if (!struct) warnings.push('No salary is set for this employee, so salary, gratuity and encashment are 0. Set it on Payroll > Salaries.');
    const basicDa = basicDaOf(struct);

    // Final month salary, unless that month is already locked in payroll with this employee.
    let finalSalary = null;
    let salaryMonth = null;
    const run = await payroll.runOf(month);
    let inRun = false;
    if (run && run.status !== 'draft') {
      const { rows } = await pool.query('SELECT 1 FROM hr_payroll_lines WHERE run_id = $1 AND user_id = $2', [run.id, s.user_id]);
      inRun = rows.length > 0;
    }
    if (inRun) warnings.push(`${monthLabel(month)} salary was already paid in payroll.`);
    else if (struct) {
      const md = ac.monthDays(month);
      const from = emp.date_of_joining && emp.date_of_joining > md[0] ? emp.date_of_joining : md[0];
      const built = await attendance.buildFor([{ ...emp, exit_date: lwd }], from, lwd);
      const att = built.get(s.user_id);
      const { rows: adj } = await pool.query('SELECT kind, label, amount, esic, pf FROM hr_payroll_adjustments WHERE month = $1 AND user_id = $2', [month, s.user_id]);
      const slip = pc.computePayslip({ month, calendar_days: md.length, structure: { ...struct, tds_override: 0 }, summary: att.summary, days: att.days, settings: pset,
        adjustments: adj.map((j) => ({ kind: j.kind, label: j.label, amount: num(j.amount), esic: j.esic, pf: j.pf })), employee: { date_of_birth: dayStr(emp.details.date_of_birth) } });
      finalSalary = { label: monthLabel(month), gross: slip.gross, deductions: slip.deductions, net: slip.net, paid_days: slip.paid_days, calendar_days: slip.calendar_days,
        earnings: slip.earnings, employer: slip.employer, pf: slip.pf, esic: slip.esic };
      salaryMonth = month;
      // Earlier months not yet locked?
      const { rows: [last] } = await pool.query(
        `SELECT MAX(r.month) AS m FROM hr_payroll_runs r JOIN hr_payroll_lines l ON l.run_id = r.id WHERE r.status <> 'draft' AND l.user_id = $1`, [s.user_id]);
      const lastPaid = last && last.m;
      const [yy, mm] = month.split('-').map(Number);
      const expectPrev = new Date(Date.UTC(yy, mm - 2, 1)).toISOString().slice(0, 7);
      if ( (!lastPaid || lastPaid < expectPrev) && (!emp.date_of_joining || emp.date_of_joining.slice(0, 7) <= expectPrev)) {
        warnings.push(`Salary up to ${monthLabel(expectPrev)} is not locked in payroll yet. Lock it in payroll, or add it below as an earning.`);
      }
    }

    // Leave encashment
    let encash = { days: 0, per_day: 0, amount: 0 };
    if (struct) {
      const bals = await attendance.balances(s.user_id, Number(lwd.slice(0, 4)), emp);
      const days = bals.filter((b) => (xset.encash_codes || ['EL']).includes(b.code)).reduce((t, b) => t + Math.max(0, num(b.available)), 0);
      encash = x.leaveEncashment(days, basicDa, xset);
    }

    // Gratuity
    const grat = emp.date_of_joining ? x.gratuity({ doj: emp.date_of_joining, lwd, basicDa, type: s.type, settings: xset })
      : { eligible: false, years: 0, amount: 0, reason: 'Joining date is not set', service: x.serviceLength(null, null) };
    if (!emp.date_of_joining) warnings.push('Joining date is not set on People & KRA, so gratuity cannot be worked out.');

    // Bonus pro-rata for the current financial year (if that year's bonus is not paid yet)
    const fy = pc.fyOf(month);
    let bon = { eligible: false, amount: 0, reason: null, fy: fy.label };
    const { rows: [brun] } = await pool.query(`SELECT r.status, l.amount FROM hr_bonus_runs r LEFT JOIN hr_bonus_lines l ON l.run_id = r.id AND l.user_id = $2 WHERE r.fy = $1`, [fy.label, s.user_id]);
    if (brun && brun.status !== 'draft') bon.reason = `Bonus for FY ${fy.label} already added to payroll`;
    else {
      const months = (await bonusMonths([s.user_id], fy)).get(s.user_id) || [];
      if (finalSalary) {
        const earned = finalSalary.earnings.filter((e) => e.key === 'basic' || e.key === 'da').reduce((t, e) => t + num(e.amount), 0);
        months.push({ month, basic_da_earned: earned, basic_da_fixed: basicDa, paid_days: finalSalary.paid_days });
      }
      bon = { ...x.bonus(months, xset), fy: fy.label };
    }

    // Notice, advances
    const notice = x.noticePay({ type: s.type, noticeDate: s.notice_date, lwd, required: s.notice_days, gross: pc.fixedGross(struct), waived: s.notice_waived });
    const { rows: advances } = await pool.query(`SELECT id, kind, balance FROM hr_advances WHERE user_id = $1 AND status = 'active' AND balance > 0`, [s.user_id]).catch(() => ({ rows: [] }));
    const stmt = x.settlement({ finalSalary, encash, gratuity: grat, bonus: bon, notice, advances: advances.map((v) => ({ balance: num(v.balance) })), extra: s.extra });
    return {
      ...stmt, salary_month: salaryMonth, final_salary: finalSalary, encash, gratuity: { ...grat, basic_da: basicDa }, bonus: bon, notice,
      advances: advances.map((v) => ({ id: Number(v.id), kind: v.kind, balance: num(v.balance) })), warnings, computed_at: new Date().toISOString(),
      employee: { full_name: emp.full_name, employee_code: emp.employee_code, department: emp.department, designation: emp.designation, date_of_joining: emp.date_of_joining,
        uan: emp.details.uan || null, bank: emp.details.bank_name || null, account: emp.details.bank_account ? `••••${String(emp.details.bank_account).slice(-4)}` : null },
      net_words: pc.inWords(Math.abs(stmt.net))
    };
  }

  async function detail(a, id) {
    const s = await sepOf(id);
    const emp = await empOf(s.user_id);
    return { ok: true, exit: s, employee: { user_id: emp.user_id, full_name: emp.full_name, employee_code: emp.employee_code, department: emp.department, designation: emp.designation,
      date_of_joining: emp.date_of_joining, manager_username: emp.manager_username, is_active: emp.is_active },
    service: x.serviceLength(emp.date_of_joining, s.last_working_day), checklist_items: x.CHECKLIST, exit_reasons: EXIT_REASONS, types: x.SEPARATION_TYPES,
    assets_held: assetsCheck ? await assetsCheck(s.user_id).catch(() => []) : null };
  }

  async function settlementView(a, id) {
    const s = await sepOf(id);
    if (s.status === 'cancelled') throw bad('This exit was cancelled');
    if (s.settlement && s.status !== 'open') return { ok: true, status: s.status, frozen: true, settlement: s.settlement };
    return { ok: true, status: s.status, frozen: false, settlement: await compute(s) };
  }

  async function approve(a, id) {
    mainOnly();
    const s = await sepOf(id);
    if (s.status !== 'open') throw bad('Only an open exit can be settled');
    if (s.last_working_day > ac.todayIst()) throw bad(`Approve the settlement on or after the last working day (${s.last_working_day})`);
    const st = await compute(s);
    await pool.query(`UPDATE hr_separations SET status = 'settled', settlement = $2::jsonb, net = $3, approved_by = $4, approved_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [s.id, JSON.stringify(st), st.net, a.username]);
    await log(a, 'exit_settle', s.user_id, { net: st.net });
    return settlementView(a, s.id);
  }

  async function reopen(a, id) {
    mainOnly();
    const s = await sepOf(id);
    if (s.status !== 'settled') throw bad('Only a settled (not yet paid) exit can be reopened');
    await pool.query(`UPDATE hr_separations SET status = 'open', settlement = NULL, net = NULL, approved_by = NULL, approved_at = NULL, updated_at = NOW() WHERE id = $1`, [s.id]);
    await log(a, 'exit_reopen', s.user_id, {});
    return detail(a, s.id);
  }

  async function markPaid(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    if (s.status !== 'settled') throw bad('Approve the settlement before marking it paid');
    const paidOn = String(b.paid_on || ac.todayIst()).slice(0, 10);
    if (!ac.validDay(paidOn)) throw bad('Pick the payment date');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE hr_separations SET status = 'paid', paid_by = $2, paid_at = NOW(), paid_on = $3, updated_at = NOW() WHERE id = $1`, [s.id, a.username, paidOn]);
      await client.query('UPDATE hr_employee_profiles SET is_active = FALSE, updated_at = NOW() WHERE user_id = $1', [s.user_id]);
      // Advance balances were recovered in the settlement.
      for (const v of (s.settlement && s.settlement.advances) || []) {
        await client.query(`UPDATE hr_advances SET balance = 0, status = 'closed', note = COALESCE(note || ' · ', '') || 'Recovered in full & final' WHERE id = $1 AND status = 'active'`, [v.id]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'exit_paid', s.user_id, { paid_on: paidOn, net: s.net });
    const { rows: [u] } = await pool.query('SELECT username FROM users WHERE id = $1', [s.user_id]);
    if (u) notify([u.username], `Your full & final settlement of ${money(s.net)} was paid on ${paidOn}. Thank you for your work with us, and all the best.`);
    return detail(a, s.id);
  }

  async function cancel(a, id, b) {
    mainOnly();
    const s = await sepOf(id);
    if (!['requested', 'open'].includes(s.status)) throw bad('Only an exit that is not settled can be cancelled');
    await pool.query(`UPDATE hr_separations SET status = 'cancelled', reason = COALESCE(reason, '') || $2, updated_at = NOW() WHERE id = $1`, [s.id, b.note ? ` [Cancelled: ${clean(b.note, 200)}]` : ' [Cancelled]']);
    await pool.query('UPDATE hr_employee_details SET exit_date = NULL, exit_reason = NULL, updated_at = NOW() WHERE user_id = $1', [s.user_id]);
    await log(a, 'exit_cancel', s.user_id, { note: clean(b.note, 200) });
    return { ok: true };
  }

  /* ---------- gratuity liability ---------- */

  async function gratuityReport() {
    const today = ac.todayIst();
    const emps = await attendance.employees('COALESCE(p.is_active, TRUE) = TRUE');
    const structs = await payroll.structuresOn(today, emps.map((e) => e.user_id));
    const xset = await settings();
    const rows = emps.map((e) => {
      const s = structs.get(e.user_id);
      const bd = basicDaOf(s);
      const g = e.date_of_joining ? x.gratuity({ doj: e.date_of_joining, lwd: today, basicDa: bd, settings: xset }) : null;
      const svc = x.serviceLength(e.date_of_joining, today);
      // Accrued = the formula on service so far, whether or not 5 years are done (for the books).
      const accrued = e.date_of_joining && bd ? Math.min(num(xset.gratuity_cap), Math.round((bd * 15 * x.gratuityYears(svc)) / 26)) : 0;
      return { user_id: e.user_id, employee_code: e.employee_code, full_name: e.full_name, department: e.department, date_of_joining: e.date_of_joining,
        service: svc, basic_da: bd, eligible: !!(g && g.eligible), payable_now: g ? g.amount : 0, accrued, missing: !e.date_of_joining ? 'Joining date' : !s ? 'Salary' : null };
    });
    return { ok: true, as_on: today, rows, total_payable: rows.reduce((t, r) => t + r.payable_now, 0), total_accrued: rows.reduce((t, r) => t + r.accrued, 0) };
  }

  /* ---------- bonus ---------- */

  function fyOfLabel(label) {
    const m = String(label || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) throw bad('Financial year must look like 2025-26');
    const start = Number(m[1]);
    if ((start + 1) % 100 !== Number(m[2])) throw bad('Financial year must look like 2025-26');
    return { label, from: `${start}-04`, to: `${start + 1}-03` };
  }

  async function bonusView(a, q) {
    const fy = fyOfLabel(q.fy || pc.fyOf(ac.todayIst().slice(0, 7)).label);
    const { rows: [run] } = await pool.query('SELECT * FROM hr_bonus_runs WHERE fy = $1', [fy.label]);
    const xset = await settings();
    if (!run) return { ok: true, fy: fy.label, run: null, lines: [], settings: xset };
    const { rows } = await pool.query('SELECT * FROM hr_bonus_lines WHERE run_id = $1 ORDER BY eligible DESC, department, full_name', [run.id]);
    return { ok: true, fy: fy.label, settings: xset, run: { ...run, id: Number(run.id), pct: num(run.pct), total: num(run.total) },
      lines: rows.map((l) => ({ ...l, id: Number(l.id), user_id: Number(l.user_id), days: num(l.days), wage: num(l.wage), amount: num(l.amount) })) };
  }

  async function bonusCompute(a, b) {
    mainOnly();
    const fy = fyOfLabel(b.fy);
    const xset = await settings();
    const pct = b.pct === undefined || b.pct === '' ? num(xset.bonus_pct) : Number(b.pct);
    if (!(pct >= 8.33 && pct <= 20)) throw bad('Bonus rate must be between 8.33% and 20%');
    const { rows: [old] } = await pool.query('SELECT * FROM hr_bonus_runs WHERE fy = $1', [fy.label]);
    if (old && old.status !== 'draft') throw bad(`Bonus for FY ${fy.label} is already added to payroll. Undo it first.`);
    const { rows: who } = await pool.query(
      `SELECT DISTINCT l.user_id, p.employee_code, p.full_name, p.department FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
         JOIN hr_employee_profiles p ON p.user_id = l.user_id WHERE r.status <> 'draft' AND r.month >= $1 AND r.month <= $2`, [fy.from, fy.to]);
    // Anyone already given this year's bonus in a full & final is left out.
    const { rows: ff } = await pool.query(`SELECT user_id FROM hr_separations WHERE status IN ('settled', 'paid') AND settlement->'bonus'->>'fy' = $1 AND (settlement->'bonus'->>'amount')::numeric > 0`, [fy.label]);
    const ffSet = new Set(ff.map((r) => Number(r.user_id)));
    const months = await bonusMonths(who.map((w) => Number(w.user_id)), fy);
    const client = await pool.connect();
    let total = 0;
    try {
      await client.query('BEGIN');
      const { rows: [run] } = await client.query(
        `INSERT INTO hr_bonus_runs (fy, pct, status, computed_by, computed_at) VALUES ($1, $2, 'draft', $3, NOW())
         ON CONFLICT (fy) DO UPDATE SET pct = EXCLUDED.pct, computed_by = EXCLUDED.computed_by, computed_at = NOW() RETURNING id`, [fy.label, pct, a.username]);
      await client.query('DELETE FROM hr_bonus_lines WHERE run_id = $1', [run.id]);
      for (const w of who) {
        const uid = Number(w.user_id);
        const ms = months.get(uid) || [];
        const r = ffSet.has(uid) ? { eligible: false, reason: 'Paid in full & final', wage: 0, amount: 0, days: ms.reduce((t, m) => t + m.paid_days, 0) } : x.bonus(ms, xset, pct);
        if (r.eligible) total += r.amount;
        await client.query(`INSERT INTO hr_bonus_lines (run_id, user_id, employee_code, full_name, department, eligible, reason, months, days, wage, amount)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [run.id, uid, w.employee_code, w.full_name, w.department, r.eligible, r.reason, ms.length, r.days, r.wage, r.eligible ? r.amount : 0]);
      }
      await client.query('UPDATE hr_bonus_runs SET total = $2 WHERE id = $1', [run.id, total]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'bonus_compute', null, { fy: fy.label, pct, total });
    return bonusView(a, { fy: fy.label });
  }

  async function bonusPay(a, b) {
    mainOnly();
    const fy = fyOfLabel(b.fy);
    const month = String(b.month || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Pick the payroll month to pay it in');
    const { rows: [run] } = await pool.query('SELECT * FROM hr_bonus_runs WHERE fy = $1', [fy.label]);
    if (!run) throw bad('Work out the bonus first');
    if (run.status !== 'draft') throw bad('Already added to payroll');
    const pr = await payroll.runOf(month);
    if (pr && pr.status !== 'draft') throw bad(`Payroll for ${monthLabel(month)} is locked. Pick a later month.`);
    const { rows: lines } = await pool.query('SELECT * FROM hr_bonus_lines WHERE run_id = $1 AND eligible AND amount > 0', [run.id]);
    if (!lines.length) throw bad('Nobody is eligible');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const l of lines) {
        const { rows: [adj] } = await client.query(
          `INSERT INTO hr_payroll_adjustments (month, user_id, kind, label, amount, esic, pf, note, created_by) VALUES ($1, $2, 'earning', $3, $4, FALSE, FALSE, $5, $6) RETURNING id`,
          [month, l.user_id, `Bonus FY ${fy.label}`, l.amount, `Statutory bonus ${num(run.pct)}%`, a.username]);
        await client.query('UPDATE hr_bonus_lines SET adjustment_id = $2 WHERE id = $1', [l.id, adj.id]);
      }
      await client.query(`UPDATE hr_bonus_runs SET status = 'added', pay_month = $2, added_by = $3, added_at = NOW() WHERE id = $1`, [run.id, month, a.username]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'bonus_pay', null, { fy: fy.label, month, employees: lines.length });
    return bonusView(a, { fy: fy.label });
  }

  async function bonusUndo(a, b) {
    mainOnly();
    const fy = fyOfLabel(b.fy);
    const { rows: [run] } = await pool.query('SELECT * FROM hr_bonus_runs WHERE fy = $1', [fy.label]);
    if (!run || run.status === 'draft') throw bad('Nothing to undo');
    const pr = await payroll.runOf(run.pay_month);
    if (pr && pr.status !== 'draft') throw bad(`Payroll for ${monthLabel(run.pay_month)} is locked, so the bonus is paid. It cannot be undone.`);
    await pool.query('DELETE FROM hr_payroll_adjustments WHERE id IN (SELECT adjustment_id FROM hr_bonus_lines WHERE run_id = $1 AND adjustment_id IS NOT NULL)', [run.id]);
    await pool.query('UPDATE hr_bonus_lines SET adjustment_id = NULL WHERE run_id = $1', [run.id]);
    await pool.query(`UPDATE hr_bonus_runs SET status = 'draft', pay_month = NULL, added_by = NULL, added_at = NULL WHERE id = $1`, [run.id]);
    await log(a, 'bonus_undo', null, { fy: fy.label });
    return bonusView(a, { fy: fy.label });
  }

  async function setup() {
    const emps = await attendance.employees('COALESCE(p.is_active, TRUE) = TRUE');
    return { ok: true, settings: await settings(), types: x.SEPARATION_TYPES, checklist: x.CHECKLIST, exit_reasons: EXIT_REASONS,
      employees: emps.map((e) => ({ user_id: e.user_id, employee_code: e.employee_code, full_name: e.full_name, department: e.department, date_of_joining: e.date_of_joining })),
      fy_now: pc.fyOf(ac.todayIst().slice(0, 7)).label };
  }

  /* ---------- routes ---------- */

  const wrap = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      res.json(await fn(a, req));
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  };
  const W = '/api/hrms';
  app.get(`${W}/exit/setup`, wrap(() => setup()));
  app.post(`${W}/exit/settings`, wrap((a, req) => settingsSave(a, req.body || {})));
  app.get(`${W}/exit/list`, wrap((a, req) => list(a, req.query || {})));
  app.get(`${W}/exit/gratuity`, wrap(() => gratuityReport()));
  app.post(`${W}/exit`, wrap((a, req) => create(a, req.body || {})));
  app.get(`${W}/exit/:id`, wrap((a, req) => detail(a, req.params.id)));
  app.post(`${W}/exit/:id/update`, wrap((a, req) => update(a, req.params.id, req.body || {})));
  app.post(`${W}/exit/:id/checklist`, wrap((a, req) => checklist(a, req.params.id, req.body || {})));
  app.post(`${W}/exit/:id/interview`, wrap((a, req) => interview(a, req.params.id, req.body || {})));
  app.post(`${W}/exit/:id/extra`, wrap((a, req) => extra(a, req.params.id, req.body || {})));
  app.get(`${W}/exit/:id/settlement`, wrap((a, req) => settlementView(a, req.params.id)));
  app.post(`${W}/exit/:id/approve`, wrap((a, req) => approve(a, req.params.id)));
  app.post(`${W}/exit/:id/reopen`, wrap((a, req) => reopen(a, req.params.id)));
  app.post(`${W}/exit/:id/paid`, wrap((a, req) => markPaid(a, req.params.id, req.body || {})));
  app.post(`${W}/exit/:id/cancel`, wrap((a, req) => cancel(a, req.params.id, req.body || {})));
  app.get(`${W}/bonus`, wrap((a, req) => bonusView(a, req.query || {})));
  app.post(`${W}/bonus/compute`, wrap((a, req) => bonusCompute(a, req.body || {})));
  app.post(`${W}/bonus/pay`, wrap((a, req) => bonusPay(a, req.body || {})));
  app.post(`${W}/bonus/undo`, wrap((a, req) => bonusUndo(a, req.body || {})));

  return { ready, setAssetsCheck: (fn) => { assetsCheck = fn; } };
}

module.exports = { registerHrmsExitRoutes, ensureExitSchema };
