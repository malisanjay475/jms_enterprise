'use strict';

/**
 * HRMS Phase 3: payroll.
 *
 * Rules live in ./payrollCore.js (tested without a database). Paid days come from the phase 2
 * attendance builder, so leave, holidays, late cut and corrections flow straight into pay.
 *
 * Tables (MAIN only, not synced to factory LOCAL servers; a LOCAL refuses writes):
 *   hr_payroll_settings     key -> JSON (state, PT slabs, LWF, PF / ESIC rates, OT rule, minimum wages)
 *   hr_salary_structures    salary per employee with an effective date (history kept)
 *   hr_payroll_adjustments  one-off earnings / deductions for a month (incentive, arrears, canteen ...)
 *   hr_advances             salary advance / loan with a monthly EMI and running balance
 *   hr_advance_recoveries   what each locked month recovered (undone on unlock)
 *   hr_payroll_runs         one per month: draft -> locked -> paid
 *   hr_payroll_lines        one payslip per employee per run (statutory columns + full detail)
 *
 * Who: salary is private. The employee sees their own locked payslips and current salary;
 * HR (admin / superadmin / hr_manager) does everything else. Reporting managers see nothing here.
 * Unlocking a locked month is admin / superadmin only, and never after it is marked paid.
 *
 * Routes on /api/hrms and /api/chat/hr (self):
 *   GET  payroll/payslips                  my locked payslips
 *   GET  payroll/payslip?month=&user=      one payslip (self: locked only; HR: draft too)
 *   GET  payroll/my-salary                 my current salary and yearly CTC
 * Website only, HR:
 *   GET  payroll/setup, POST payroll/settings
 *   GET  payroll/structures, GET payroll/structure?user=, POST payroll/structure
 *   GET  payroll/adjustments?month=, POST payroll/adjustments, POST payroll/adjustments/:id/delete
 *   GET  payroll/advances, POST payroll/advances, POST payroll/advances/:id/close
 *   GET  payroll/runs, GET payroll/run?month=
 *   POST payroll/process { month }, payroll/lock { month }, payroll/unlock { month }, payroll/paid { month, paid_on }
 *   GET  payroll/export?month=&kind=register|bank|ecr|esic|pt   (file download)
 */

const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');
const pc = require('./payrollCore');
const ac = require('./attendanceCore');

const UNLOCK_ROLES = new Set(['admin', 'superadmin']);
const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const bool = (v, d = true) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === 1 || v === '1');
const dayStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) {
    const d = new Date(v.getTime() - v.getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 10);
  }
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

async function ensurePayrollSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_payroll_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_salary_structures (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      effective_from DATE NOT NULL,
      pay_type TEXT NOT NULL DEFAULT 'monthly',
      daily_rate NUMERIC(12,2) NOT NULL DEFAULT 0,
      basic NUMERIC(12,2) NOT NULL DEFAULT 0,
      da NUMERIC(12,2) NOT NULL DEFAULT 0,
      hra NUMERIC(12,2) NOT NULL DEFAULT 0,
      conveyance NUMERIC(12,2) NOT NULL DEFAULT 0,
      special NUMERIC(12,2) NOT NULL DEFAULT 0,
      other NUMERIC(12,2) NOT NULL DEFAULT 0,
      pf_applicable BOOLEAN NOT NULL DEFAULT TRUE,
      pf_on_full_wage BOOLEAN NOT NULL DEFAULT FALSE,
      vpf_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
      esic_applicable BOOLEAN NOT NULL DEFAULT TRUE,
      pt_applicable BOOLEAN NOT NULL DEFAULT TRUE,
      lwf_applicable BOOLEAN NOT NULL DEFAULT TRUE,
      ot_eligible BOOLEAN NOT NULL DEFAULT TRUE,
      tax_regime TEXT NOT NULL DEFAULT 'new',
      declared_deductions NUMERIC(12,2) NOT NULL DEFAULT 0,
      tds_override NUMERIC(12,2),
      payment_mode TEXT NOT NULL DEFAULT 'bank',
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (user_id, effective_from)
    );
    CREATE TABLE IF NOT EXISTS hr_payroll_adjustments (
      id SERIAL PRIMARY KEY,
      month TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      esic BOOLEAN NOT NULL DEFAULT TRUE,
      pf BOOLEAN NOT NULL DEFAULT FALSE,
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_payroll_adjustments_month_idx ON hr_payroll_adjustments (month);
    CREATE TABLE IF NOT EXISTS hr_advances (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'advance',
      amount NUMERIC(12,2) NOT NULL,
      emi NUMERIC(12,2) NOT NULL,
      start_month TEXT NOT NULL,
      balance NUMERIC(12,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_payroll_runs (
      id SERIAL PRIMARY KEY,
      month TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'draft',
      employees INTEGER NOT NULL DEFAULT 0,
      gross NUMERIC(14,2) NOT NULL DEFAULT 0,
      deductions NUMERIC(14,2) NOT NULL DEFAULT 0,
      net NUMERIC(14,2) NOT NULL DEFAULT 0,
      employer NUMERIC(14,2) NOT NULL DEFAULT 0,
      skipped JSONB NOT NULL DEFAULT '[]',
      processed_by TEXT, processed_at TIMESTAMPTZ,
      locked_by TEXT, locked_at TIMESTAMPTZ,
      paid_by TEXT, paid_at TIMESTAMPTZ, paid_on DATE,
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS hr_advance_recoveries (
      id SERIAL PRIMARY KEY,
      advance_id INTEGER NOT NULL REFERENCES hr_advances(id) ON DELETE CASCADE,
      run_id INTEGER NOT NULL REFERENCES hr_payroll_runs(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      UNIQUE (advance_id, run_id)
    );
    CREATE TABLE IF NOT EXISTS hr_payroll_lines (
      id SERIAL PRIMARY KEY,
      run_id INTEGER NOT NULL REFERENCES hr_payroll_runs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      employee_code TEXT, full_name TEXT, department TEXT, designation TEXT, factory_id INTEGER,
      structure_id INTEGER,
      paid_days NUMERIC(6,2), lop_days NUMERIC(6,2), ot_hours NUMERIC(8,2),
      gross NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_deductions NUMERIC(12,2) NOT NULL DEFAULT 0,
      net NUMERIC(12,2) NOT NULL DEFAULT 0,
      pf_wage NUMERIC(12,2) DEFAULT 0, eps_wage NUMERIC(12,2) DEFAULT 0, pf_ee NUMERIC(12,2) DEFAULT 0, vpf NUMERIC(12,2) DEFAULT 0,
      eps NUMERIC(12,2) DEFAULT 0, epf_er NUMERIC(12,2) DEFAULT 0, edli NUMERIC(12,2) DEFAULT 0, pf_admin NUMERIC(12,2) DEFAULT 0,
      esic_wage NUMERIC(12,2) DEFAULT 0, esic_ee NUMERIC(12,2) DEFAULT 0, esic_er NUMERIC(12,2) DEFAULT 0,
      pt NUMERIC(12,2) DEFAULT 0, lwf_ee NUMERIC(12,2) DEFAULT 0, lwf_er NUMERIC(12,2) DEFAULT 0, tds NUMERIC(12,2) DEFAULT 0,
      employer_total NUMERIC(12,2) DEFAULT 0,
      detail JSONB NOT NULL DEFAULT '{}',
      warnings JSONB NOT NULL DEFAULT '[]',
      UNIQUE (run_id, user_id)
    );
  `);
}

function registerHrmsPayrollRoutes(app, pool, { notify = () => {}, attendance } = {}) {
  let readyPromise = null;
  // Phase 4 sets this: users already paid this month through a full & final settlement.
  let settledSkip = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = (attendance && attendance.ready ? attendance.ready() : Promise.resolve())
        .then(() => ensurePayrollSchema(pool))
        .catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-payroll] schema (will retry on first use):', err.message));

  const mainOnly = () => {
    if (isLocal()) throw bad('Payroll is run on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query(
      `SELECT u.id, u.username, u.role_code, p.full_name FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id
        WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    const role = lower(u.role_code);
    return { id: Number(u.id), username: u.username, name: u.full_name || u.username, role, is_hr: accessEngine.hasRight(u, 'hr.manage'), can_unlock: UNLOCK_ROLES.has(role) };
  }
  const requireHr = (a) => { if (!a.is_hr) throw forbidden('Only HR can see or change payroll'); };

  async function log(a, action, userId, detail) {
    await pool.query(`INSERT INTO hr_activity (actor, action, employee_user_id, detail) VALUES ($1, $2, $3, $4)`,
      [a.username, action, userId || a.id, JSON.stringify(detail || {})]).catch(() => {});
  }

  function monthOf(raw) {
    const m = String(raw || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Month must look like 2026-12');
    return m;
  }
  const monthEnd = (m) => { const d = ac.monthDays(m); return d[d.length - 1]; };

  /* ---------- settings ---------- */

  async function settings() {
    const { rows } = await pool.query('SELECT key, value FROM hr_payroll_settings');
    const s = JSON.parse(JSON.stringify(pc.DEFAULT_SETTINGS));
    for (const r of rows) s[r.key] = r.value;
    return s;
  }

  async function settingsSave(a, b) {
    requireHr(a); mainOnly();
    const cur = await settings();
    const next = {};
    if (b.state !== undefined) {
      const st = String(b.state).toUpperCase();
      if (!pc.STATE_PRESETS[st] && st !== 'OTHER') throw bad('Unknown state');
      next.state = st;
      if (b.apply_preset && pc.STATE_PRESETS[st]) {
        next.pt_slabs = pc.STATE_PRESETS[st].pt;
        next.pt_feb_extra = pc.STATE_PRESETS[st].pt_feb_extra;
        next.lwf = pc.STATE_PRESETS[st].lwf;
      }
    }
    if (Array.isArray(b.pt_slabs)) {
      const slabs = b.pt_slabs.map((x) => ({ from: Math.max(0, num(x.from)), amount: Math.max(0, num(x.amount)) })).sort((x, y) => x.from - y.from);
      if (slabs.length > 12) throw bad('Too many PT slabs');
      next.pt_slabs = slabs;
    }
    if (b.lwf && typeof b.lwf === 'object') {
      const months = (Array.isArray(b.lwf.months) ? b.lwf.months : []).map(Number).filter((m) => m >= 1 && m <= 12);
      next.lwf = { employee: Math.max(0, num(b.lwf.employee)), employer: Math.max(0, num(b.lwf.employer)), months: [...new Set(months)].sort((x, y) => x - y) };
    }
    const nums = { pt_feb_extra: [0, 1000], pf_ceiling: [0, 1000000], pf_ee_pct: [0, 20], pf_er_pct: [0, 20], eps_pct: [0, 20], edli_pct: [0, 5], pf_admin_pct: [0, 5],
      esic_ceiling: [0, 1000000], esic_ee_pct: [0, 5], esic_er_pct: [0, 10], esic_ee_exempt_daily: [0, 10000], ot_multiplier: [1, 3], ot_divisor_days: [20, 31], ot_hours_per_day: [4, 12] };
    for (const [k, [lo, hi]] of Object.entries(nums)) {
      if (b[k] === undefined || b[k] === '') continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw bad(`${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}`);
      next[k] = v;
    }
    if (b.pf_wage_mode !== undefined) {
      if (!['basic_da', 'all_but_hra'].includes(b.pf_wage_mode)) throw bad('PF wage must be basic_da or all_but_hra');
      next.pf_wage_mode = b.pf_wage_mode;
    }
    if (b.ot_rate_basis !== undefined) {
      if (!['basic_da', 'gross'].includes(b.ot_rate_basis)) throw bad('OT rate must be on basic_da or gross');
      next.ot_rate_basis = b.ot_rate_basis;
    }
    if (b.min_wage && typeof b.min_wage === 'object') {
      const mw = {};
      for (const [k, v] of Object.entries(b.min_wage)) if (num(v) > 0) mw[lower(k).slice(0, 30)] = Math.round(num(v));
      next.min_wage = mw;
    }
    for (const [k, v] of Object.entries(next)) {
      await pool.query(`INSERT INTO hr_payroll_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
                        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [k, JSON.stringify(v), a.username]);
    }
    await log(a, 'payroll_settings', null, { changed: Object.keys(next) });
    return { ok: true, settings: { ...cur, ...next } };
  }

  async function setup(a) {
    requireHr(a);
    return { ok: true, settings: await settings(), presets: pc.STATE_PRESETS, components: pc.COMPONENTS, defaults: pc.DEFAULT_SETTINGS, can_unlock: a.can_unlock };
  }

  /* ---------- salary structures ---------- */

  const STRUCT_COLS = `id, user_id, effective_from, pay_type, daily_rate, basic, da, hra, conveyance, special, other, pf_applicable, pf_on_full_wage, vpf_pct,
    esic_applicable, pt_applicable, lwf_applicable, ot_eligible, tax_regime, declared_deductions, tds_override, payment_mode, note, created_by, created_at`;
  const structOut = (r) => {
    if (!r) return null;
    const o = { ...r, id: Number(r.id), user_id: Number(r.user_id), effective_from: dayStr(r.effective_from) };
    for (const k of ['daily_rate', 'basic', 'da', 'hra', 'conveyance', 'special', 'other', 'vpf_pct', 'declared_deductions']) o[k] = num(r[k]);
    o.tds_override = r.tds_override === null ? null : num(r.tds_override);
    o.fixed_gross = pc.fixedGross(o);
    return o;
  };

  /** Latest structure per user effective on or before `day`. Map userId -> structure. */
  async function structuresOn(day, ids = null) {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (user_id) ${STRUCT_COLS} FROM hr_salary_structures
        WHERE effective_from <= $1::date ${ids ? 'AND user_id = ANY($2::int[])' : ''}
        ORDER BY user_id, effective_from DESC`, ids ? [day, ids] : [day]);
    return new Map(rows.map((r) => [Number(r.user_id), structOut(r)]));
  }

  async function structureList(a) {
    requireHr(a);
    const emps = await attendance.employees('COALESCE(p.is_active, TRUE) = TRUE');
    const today = ac.todayIst();
    const cur = await structuresOn('9999-12-31');
    const live = await structuresOn(today);
    const st = await settings();
    const rows = emps.map((e) => {
      const s = live.get(e.user_id) || cur.get(e.user_id) || null;
      const slip = s ? pc.computePayslip({ month: today.slice(0, 7), calendar_days: 30, structure: s, summary: { calendar_days: 30, payable_days: 30 }, settings: st, employee: e }) : null;
      return { user_id: e.user_id, employee_code: e.employee_code, full_name: e.full_name, department: e.department, designation: e.designation,
        factory_id: e.factory_id, structure: s, upcoming: cur.get(e.user_id) && s && cur.get(e.user_id).id !== s.id ? cur.get(e.user_id) : null,
        estimate: slip ? { gross: slip.gross, net: slip.net, ctc_month: slip.ctc_month, ctc_year: slip.ctc_month * 12 } : null };
    });
    return { ok: true, rows, missing: rows.filter((r) => !r.structure).length };
  }

  async function structureHistory(a, q) {
    requireHr(a);
    const userId = Number(q.user);
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const { rows } = await pool.query(`SELECT ${STRUCT_COLS} FROM hr_salary_structures WHERE user_id = $1 ORDER BY effective_from DESC`, [userId]);
    const [emp] = await attendance.employees('p.user_id = $1', [userId]);
    const { rows: [d] } = await pool.query(`SELECT uan, esic_ip_no, bank_name, bank_account, bank_ifsc, pan, date_of_birth, worker_skill FROM hr_employee_details WHERE user_id = $1`, [userId]);
    const mask = (v) => (v ? `${'•'.repeat(Math.max(0, String(v).length - 4))}${String(v).slice(-4)}` : null);
    return { ok: true, employee: emp || null, rows: rows.map(structOut),
      statutory: d ? { uan: d.uan, esic_ip_no: d.esic_ip_no, bank: d.bank_name, account: mask(d.bank_account), ifsc: d.bank_ifsc, pan: mask(d.pan), skill: d.worker_skill } : null };
  }

  async function structureSave(a, b) {
    requireHr(a); mainOnly();
    const userId = Number(b.user_id);
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const [emp] = await attendance.employees('p.user_id = $1', [userId]);
    if (!emp) throw bad('This user has no HR profile');
    const s = {
      pay_type: b.pay_type === 'daily' ? 'daily' : 'monthly', effective_from: String(b.effective_from || '').slice(0, 10),
      daily_rate: num(b.daily_rate), basic: num(b.basic), da: num(b.da), hra: num(b.hra), conveyance: num(b.conveyance), special: num(b.special), other: num(b.other),
      pf_applicable: bool(b.pf_applicable), pf_on_full_wage: bool(b.pf_on_full_wage, false), vpf_pct: num(b.vpf_pct), esic_applicable: bool(b.esic_applicable),
      pt_applicable: bool(b.pt_applicable), lwf_applicable: bool(b.lwf_applicable), ot_eligible: bool(b.ot_eligible), tax_regime: b.tax_regime === 'old' ? 'old' : 'new',
      declared_deductions: Math.max(0, num(b.declared_deductions)), tds_override: b.tds_override === '' || b.tds_override === null || b.tds_override === undefined ? null : Math.max(0, num(b.tds_override)),
      payment_mode: ['bank', 'cash', 'cheque'].includes(b.payment_mode) ? b.payment_mode : 'bank', note: clean(b.note, 300)
    };
    if (s.pay_type === 'daily') { for (const c of pc.COMPONENTS) s[c.key] = 0; } else s.daily_rate = 0;
    const err = pc.validateStructure(s);
    if (err) throw bad(err);
    // A month that is already locked cannot get a new salary back-dated into it.
    const { rows: [locked] } = await pool.query(`SELECT month FROM hr_payroll_runs WHERE status <> 'draft' AND month >= $1 ORDER BY month DESC LIMIT 1`, [s.effective_from.slice(0, 7)]);
    if (locked) throw bad(`Payroll for ${monthLabel(locked.month)} is locked. Start the new salary after it, or put the difference in as arrears.`);
    const { rows: [row] } = await pool.query(
      `INSERT INTO hr_salary_structures (user_id, effective_from, pay_type, daily_rate, basic, da, hra, conveyance, special, other, pf_applicable, pf_on_full_wage,
         vpf_pct, esic_applicable, pt_applicable, lwf_applicable, ot_eligible, tax_regime, declared_deductions, tds_override, payment_mode, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
       ON CONFLICT (user_id, effective_from) DO UPDATE SET pay_type = EXCLUDED.pay_type, daily_rate = EXCLUDED.daily_rate, basic = EXCLUDED.basic, da = EXCLUDED.da,
         hra = EXCLUDED.hra, conveyance = EXCLUDED.conveyance, special = EXCLUDED.special, other = EXCLUDED.other, pf_applicable = EXCLUDED.pf_applicable,
         pf_on_full_wage = EXCLUDED.pf_on_full_wage, vpf_pct = EXCLUDED.vpf_pct, esic_applicable = EXCLUDED.esic_applicable, pt_applicable = EXCLUDED.pt_applicable,
         lwf_applicable = EXCLUDED.lwf_applicable, ot_eligible = EXCLUDED.ot_eligible, tax_regime = EXCLUDED.tax_regime, declared_deductions = EXCLUDED.declared_deductions,
         tds_override = EXCLUDED.tds_override, payment_mode = EXCLUDED.payment_mode, note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = NOW()
       RETURNING ${STRUCT_COLS}`,
      [userId, s.effective_from, s.pay_type, s.daily_rate, s.basic, s.da, s.hra, s.conveyance, s.special, s.other, s.pf_applicable, s.pf_on_full_wage, s.vpf_pct,
        s.esic_applicable, s.pt_applicable, s.lwf_applicable, s.ot_eligible, s.tax_regime, s.declared_deductions, s.tds_override, s.payment_mode, s.note, a.username]);
    // Log only the amounts' total, not the break-up.
    await log(a, 'salary_structure', userId, { effective_from: s.effective_from, pay_type: s.pay_type, fixed_gross: pc.fixedGross(s) });
    return { ok: true, structure: structOut(row) };
  }

  /* ---------- adjustments and advances ---------- */

  async function runOf(month) {
    const { rows: [r] } = await pool.query('SELECT * FROM hr_payroll_runs WHERE month = $1', [month]);
    return r || null;
  }
  const draftOnly = async (month) => {
    const r = await runOf(month);
    if (r && r.status !== 'draft') throw bad(`Payroll for ${monthLabel(month)} is locked`);
  };

  async function adjustmentList(a, q) {
    requireHr(a);
    const month = monthOf(q.month);
    const { rows } = await pool.query(
      `SELECT j.*, p.full_name, p.employee_code FROM hr_payroll_adjustments j LEFT JOIN hr_employee_profiles p ON p.user_id = j.user_id
        WHERE j.month = $1 ORDER BY p.full_name, j.id`, [month]);
    return { ok: true, rows: rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), amount: num(r.amount) })) };
  }

  async function adjustmentSave(a, b) {
    requireHr(a); mainOnly();
    const month = monthOf(b.month);
    await draftOnly(month);
    const userId = Number(b.user_id);
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const kind = b.kind === 'deduction' ? 'deduction' : 'earning';
    const label = clean(b.label, 60);
    if (!label) throw bad('Say what it is for, e.g. Incentive or Canteen');
    const amount = Math.round(num(b.amount) * 100) / 100;
    if (!(amount > 0) || amount > 10000000) throw bad('Enter an amount');
    const { rows: [r] } = await pool.query(
      `INSERT INTO hr_payroll_adjustments (month, user_id, kind, label, amount, esic, pf, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [month, userId, kind, label, amount, bool(b.esic), bool(b.pf, false), clean(b.note, 300), a.username]);
    await log(a, 'payroll_adjustment', userId, { month, kind, label, amount });
    return { ok: true, id: Number(r.id) };
  }

  async function adjustmentDelete(a, id) {
    requireHr(a); mainOnly();
    const { rows: [r] } = await pool.query('SELECT * FROM hr_payroll_adjustments WHERE id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Not found');
    if (r.kind === 'reimbursement') throw bad('This is an approved expense claim. Take it back from HR > Expenses & Assets.');
    await draftOnly(r.month);
    await pool.query('DELETE FROM hr_payroll_adjustments WHERE id = $1', [r.id]);
    await log(a, 'payroll_adjustment_delete', r.user_id, { month: r.month, label: r.label, amount: num(r.amount) });
    return { ok: true };
  }

  async function advanceList(a, q) {
    requireHr(a);
    const { rows } = await pool.query(
      `SELECT v.*, p.full_name, p.employee_code,
              COALESCE((SELECT json_agg(json_build_object('month', r.month, 'amount', r.amount) ORDER BY r.month) FROM hr_advance_recoveries r WHERE r.advance_id = v.id), '[]') AS recoveries
         FROM hr_advances v LEFT JOIN hr_employee_profiles p ON p.user_id = v.user_id
        WHERE ($1::text IS NULL OR v.status = $1) ORDER BY v.status, p.full_name, v.id DESC`, [q.status || null]);
    return { ok: true, rows: rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), amount: num(r.amount), emi: num(r.emi), balance: num(r.balance) })) };
  }

  async function advanceSave(a, b) {
    requireHr(a); mainOnly();
    const userId = Number(b.user_id);
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const amount = Math.round(num(b.amount));
    const emi = Math.round(num(b.emi));
    if (!(amount > 0)) throw bad('Enter the advance amount');
    if (!(emi > 0) || emi > amount) throw bad('Monthly recovery must be more than 0 and not more than the amount');
    const start = monthOf(b.start_month);
    await draftOnly(start);
    const kind = b.kind === 'loan' ? 'loan' : 'advance';
    const { rows: [r] } = await pool.query(
      `INSERT INTO hr_advances (user_id, kind, amount, emi, start_month, balance, note, created_by) VALUES ($1,$2,$3,$4,$5,$3,$6,$7) RETURNING id`,
      [userId, kind, amount, emi, start, clean(b.note, 300), a.username]);
    await log(a, 'advance_add', userId, { kind, amount, emi, start });
    const { rows: [e] } = await pool.query('SELECT u.username FROM users u WHERE u.id = $1', [userId]);
    if (e) notify([e.username], `Your salary ${kind} of ${money(amount)} is recorded. ${money(emi)} will be recovered from salary each month from ${monthLabel(start)}.`);
    return { ok: true, id: Number(r.id) };
  }

  async function advanceClose(a, id) {
    requireHr(a); mainOnly();
    const { rowCount } = await pool.query(`UPDATE hr_advances SET status = 'closed' WHERE id = $1 AND status = 'active'`, [Number(id)]);
    if (!rowCount) throw bad('Advance not found or already closed');
    await log(a, 'advance_close', null, { id: Number(id) });
    return { ok: true };
  }

  /* ---------- runs ---------- */

  async function ytdOf(userIds, month) {
    const fy = pc.fyOf(month);
    const { rows } = await pool.query(
      `SELECT l.user_id, SUM(l.gross) AS gross, SUM(l.tds) AS tds, SUM(l.pf_ee + l.vpf) AS pf
         FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
        WHERE r.status <> 'draft' AND r.month >= $1 AND r.month < $2 AND l.user_id = ANY($3::int[]) GROUP BY l.user_id`, [fy.from, month, userIds]);
    return new Map(rows.map((r) => [Number(r.user_id), { gross: num(r.gross), tds: num(r.tds), pf: num(r.pf) }]));
  }

  async function processRun(a, b) {
    requireHr(a); mainOnly();
    const month = monthOf(b.month);
    if (month > ac.todayIst().slice(0, 7)) throw bad('This month has not started yet');
    const existing = await runOf(month);
    if (existing && existing.status !== 'draft') throw bad(`Payroll for ${monthLabel(month)} is already locked`);
    const md = ac.monthDays(month);
    const from = md[0];
    const to = md[md.length - 1];
    const all = await attendance.employees('TRUE');
    const emps = all.filter((e) => (e.is_active || (e.exit_date && e.exit_date >= from))
      && (!e.date_of_joining || e.date_of_joining <= to) && (!e.exit_date || e.exit_date >= from));
    const ids = emps.map((e) => e.user_id);
    const structs = await structuresOn(to, ids);
    const settled = settledSkip ? await settledSkip(month) : new Set();
    const skipped = emps.filter((e) => !structs.has(e.user_id) || settled.has(e.user_id)).map((e) => ({ user_id: e.user_id, employee_code: e.employee_code, full_name: e.full_name,
      reason: settled.has(e.user_id) ? 'Paid in full & final settlement' : 'No salary set' }));
    const pay = emps.filter((e) => structs.has(e.user_id) && !settled.has(e.user_id));
    const payIds = pay.map((e) => e.user_id);
    const [built, st, ytd, adjRes, advRes, detRes] = await Promise.all([
      attendance.buildFor(pay, from, to), settings(), ytdOf(payIds, month),
      pool.query('SELECT * FROM hr_payroll_adjustments WHERE month = $1', [month]),
      pool.query(`SELECT * FROM hr_advances WHERE status = 'active' AND balance > 0 AND start_month <= $1 ORDER BY id`, [month]),
      pool.query('SELECT user_id, date_of_birth, worker_skill, uan, esic_ip_no FROM hr_employee_details WHERE user_id = ANY($1::int[])', [payIds])
    ]);
    const by = (rows) => {
      const m = new Map();
      for (const r of rows) { const k = Number(r.user_id); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
      return m;
    };
    const adjBy = by(adjRes.rows);
    const advBy = by(advRes.rows);
    const detBy = new Map(detRes.rows.map((r) => [Number(r.user_id), r]));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [run] } = await client.query(
        `INSERT INTO hr_payroll_runs (month, status, processed_by, processed_at) VALUES ($1, 'draft', $2, NOW())
         ON CONFLICT (month) DO UPDATE SET processed_by = EXCLUDED.processed_by, processed_at = NOW() RETURNING id`, [month, a.username]);
      await client.query('DELETE FROM hr_payroll_lines WHERE run_id = $1', [run.id]);
      const tot = { gross: 0, deductions: 0, net: 0, employer: 0 };
      for (const e of pay) {
        const s = structs.get(e.user_id);
        const att = built.get(e.user_id);
        const det = detBy.get(e.user_id) || {};
        const slip = pc.computePayslip({
          month, calendar_days: md.length, structure: s, summary: att.summary, days: att.days, settings: st,
          adjustments: (adjBy.get(e.user_id) || []).map((j) => ({ kind: j.kind, label: j.label, amount: num(j.amount), esic: j.esic, pf: j.pf })),
          advances: (advBy.get(e.user_id) || []).map((v) => ({ id: Number(v.id), emi: num(v.emi), balance: num(v.balance), label: v.kind === 'loan' ? 'Loan EMI' : 'Advance recovery' })),
          employee: { date_of_birth: dayStr(det.date_of_birth), worker_skill: det.worker_skill }, ytd: ytd.get(e.user_id) || {}
        });
        const employerTotal = slip.employer.reduce((t, x) => t + x.amount, 0);
        const detail = { slip, attendance: att.summary, structure: s, uan: det.uan || null, esic_ip_no: det.esic_ip_no || null };
        await client.query(
          `INSERT INTO hr_payroll_lines (run_id, user_id, employee_code, full_name, department, designation, factory_id, structure_id, paid_days, lop_days, ot_hours,
             gross, total_deductions, net, pf_wage, eps_wage, pf_ee, vpf, eps, epf_er, edli, pf_admin, esic_wage, esic_ee, esic_er, pt, lwf_ee, lwf_er, tds, employer_total, detail, warnings)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31::jsonb,$32::jsonb)`,
          [run.id, e.user_id, e.employee_code, e.full_name, e.department, e.designation, e.factory_id || null, s.id, slip.paid_days, slip.lop_days, slip.ot_hours,
            slip.gross, slip.total_deductions, slip.net, slip.pf.wage, slip.pf.eps_wage, slip.pf.ee, slip.pf.vpf, slip.pf.eps, slip.pf.er, slip.pf.edli, slip.pf.admin,
            slip.esic.wage, slip.esic.ee, slip.esic.er, slip.pt, slip.lwf.ee, slip.lwf.er, slip.tds, employerTotal, JSON.stringify(detail), JSON.stringify(slip.warnings)]);
        tot.gross += slip.gross; tot.deductions += slip.total_deductions; tot.net += slip.net; tot.employer += employerTotal;
      }
      await client.query(`UPDATE hr_payroll_runs SET employees = $2, gross = $3, deductions = $4, net = $5, employer = $6, skipped = $7::jsonb WHERE id = $1`,
        [run.id, pay.length, tot.gross, tot.deductions, tot.net, tot.employer, JSON.stringify(skipped)]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'payroll_process', null, { month, employees: pay.length, skipped: skipped.length });
    return runView(a, { month });
  }

  const lineOut = (l) => {
    const o = { ...l, id: Number(l.id), run_id: Number(l.run_id), user_id: Number(l.user_id) };
    for (const k of ['paid_days', 'lop_days', 'ot_hours', 'gross', 'total_deductions', 'net', 'pf_wage', 'eps_wage', 'pf_ee', 'vpf', 'eps', 'epf_er', 'edli', 'pf_admin',
      'esic_wage', 'esic_ee', 'esic_er', 'pt', 'lwf_ee', 'lwf_er', 'tds', 'employer_total']) o[k] = num(l[k]);
    return o;
  };
  const runOut = (r) => r && ({ ...r, id: Number(r.id), gross: num(r.gross), deductions: num(r.deductions), net: num(r.net), employer: num(r.employer), paid_on: dayStr(r.paid_on),
    label: monthLabel(r.month), month_over: r.month < ac.todayIst().slice(0, 7) });

  async function runView(a, q) {
    requireHr(a);
    const month = monthOf(q.month);
    const run = await runOf(month);
    if (!run) return { ok: true, month, label: monthLabel(month), run: null, lines: [] };
    const { rows } = await pool.query(`SELECT * FROM hr_payroll_lines WHERE run_id = $1 ORDER BY department, full_name`, [run.id]);
    const lines = rows.map(lineOut).map((l) => { const { detail, ...rest } = l; return { ...rest, earnings: detail.slip ? detail.slip.earnings : [], deductions: detail.slip ? detail.slip.deductions : [] }; });
    const sums = (k) => lines.reduce((t, l) => t + num(l[k]), 0);
    const stat = { pf_ee: sums('pf_ee') + sums('vpf'), eps: sums('eps'), epf_er: sums('epf_er'), edli: sums('edli'), pf_admin: sums('pf_admin'), esic_ee: sums('esic_ee'),
      esic_er: sums('esic_er'), pt: sums('pt'), lwf_ee: sums('lwf_ee'), lwf_er: sums('lwf_er'), tds: sums('tds') };
    return { ok: true, month, label: monthLabel(month), run: runOut(run), lines, statutory: stat, can_unlock: a.can_unlock,
      warnings: lines.filter((l) => (l.warnings || []).length).length };
  }

  async function runList(a) {
    requireHr(a);
    const { rows } = await pool.query('SELECT * FROM hr_payroll_runs ORDER BY month DESC LIMIT 36');
    return { ok: true, rows: rows.map(runOut) };
  }

  async function lockRun(a, b) {
    requireHr(a); mainOnly();
    const month = monthOf(b.month);
    if (month >= ac.todayIst().slice(0, 7)) throw bad('A month can be locked only after it is over, so attendance is final');
    const run = await runOf(month);
    if (!run) throw bad('Process the payroll first');
    if (run.status !== 'draft') throw bad('Already locked');
    const { rows: lines } = await pool.query('SELECT user_id, net, detail FROM hr_payroll_lines WHERE run_id = $1', [run.id]);
    if (!lines.length) throw bad('No payslips in this run');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query(`UPDATE hr_payroll_runs SET status = 'locked', locked_by = $2, locked_at = NOW() WHERE id = $1 AND status = 'draft'`, [run.id, a.username]);
      if (!rowCount) throw bad('Already locked');
      for (const l of lines) {
        for (const rec of (l.detail.slip && l.detail.slip.recoveries) || []) {
          const { rows: [adv] } = await client.query('SELECT balance FROM hr_advances WHERE id = $1 FOR UPDATE', [rec.id]);
          if (!adv) continue;
          const amt = Math.min(num(rec.amount), num(adv.balance));
          if (amt <= 0) continue;
          await client.query(`INSERT INTO hr_advance_recoveries (advance_id, run_id, month, amount) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [rec.id, run.id, month, amt]);
          await client.query(`UPDATE hr_advances SET balance = balance - $2, status = CASE WHEN balance - $2 <= 0 THEN 'closed' ELSE status END WHERE id = $1`, [rec.id, amt]);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'payroll_lock', null, { month, employees: lines.length });
    const { rows: users } = await pool.query(`SELECT l.net, u.username FROM hr_payroll_lines l JOIN users u ON u.id = l.user_id WHERE l.run_id = $1`, [run.id]);
    for (const u of users) notify([u.username], `Your payslip for ${monthLabel(month)} is ready. Net pay ${money(u.net)}. Open My HR > Payslips to see it.`);
    return runView(a, { month });
  }

  async function unlockRun(a, b) {
    requireHr(a); mainOnly();
    if (!a.can_unlock) throw forbidden('Only an admin can unlock a locked month');
    const month = monthOf(b.month);
    const run = await runOf(month);
    if (!run || run.status === 'draft') throw bad('This month is not locked');
    if (run.status === 'paid') throw bad('Salary for this month is already marked paid. Put any correction in next month as arrears or a deduction.');
    const later = await pool.query(`SELECT month FROM hr_payroll_runs WHERE month > $1 AND status <> 'draft' LIMIT 1`, [month]);
    if (later.rows.length) throw bad(`${monthLabel(later.rows[0].month)} is locked after this month. Unlock that first.`);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: recs } = await client.query('DELETE FROM hr_advance_recoveries WHERE run_id = $1 RETURNING advance_id, amount', [run.id]);
      for (const r of recs) await client.query(`UPDATE hr_advances SET balance = balance + $2, status = 'active' WHERE id = $1`, [r.advance_id, r.amount]);
      await client.query(`UPDATE hr_payroll_runs SET status = 'draft', locked_by = NULL, locked_at = NULL WHERE id = $1`, [run.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await log(a, 'payroll_unlock', null, { month, reason: clean(b.reason, 300) });
    return runView(a, { month });
  }

  async function markPaid(a, b) {
    requireHr(a); mainOnly();
    const month = monthOf(b.month);
    const paidOn = String(b.paid_on || ac.todayIst()).slice(0, 10);
    if (!ac.validDay(paidOn)) throw bad('Pick the payment date');
    const { rowCount } = await pool.query(`UPDATE hr_payroll_runs SET status = 'paid', paid_by = $2, paid_at = NOW(), paid_on = $3 WHERE month = $1 AND status = 'locked'`, [month, a.username, paidOn]);
    if (!rowCount) throw bad('Lock the month before marking it paid');
    await log(a, 'payroll_paid', null, { month, paid_on: paidOn });
    return runView(a, { month });
  }

  /* ---------- payslips (self) ---------- */

  async function myPayslips(a) {
    const { rows } = await pool.query(
      `SELECT r.month, r.status, r.paid_on, l.gross, l.total_deductions, l.net, l.paid_days
         FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
        WHERE l.user_id = $1 AND r.status <> 'draft' ORDER BY r.month DESC LIMIT 36`, [a.id]);
    return { ok: true, rows: rows.map((r) => ({ month: r.month, label: monthLabel(r.month), status: r.status, paid_on: dayStr(r.paid_on), gross: num(r.gross),
      deductions: num(r.total_deductions), net: num(r.net), paid_days: num(r.paid_days) })) };
  }

  async function payslip(a, q) {
    const month = monthOf(q.month);
    const userId = q.user ? Number(q.user) : a.id;
    if (userId !== a.id) requireHr(a);
    const { rows: [l] } = await pool.query(
      `SELECT l.*, r.status, r.paid_on FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id WHERE r.month = $1 AND l.user_id = $2`, [month, userId]);
    if (!l || (l.status === 'draft' && !a.is_hr)) throw new HttpError(404, `No payslip for ${monthLabel(month)} yet`);
    const { rows: [d] } = await pool.query(`SELECT bank_name, bank_account, pan, date_of_joining FROM hr_employee_details WHERE user_id = $1`, [userId]);
    const mask = (v) => (v ? `••••${String(v).slice(-4)}` : null);
    const line = lineOut(l);
    const det = l.detail || {};
    const slip = det.slip || {};
    const fy = pc.fyOf(month);
    const { rows: [y] } = await pool.query(
      `SELECT SUM(l.gross) AS gross, SUM(l.tds) AS tds, SUM(l.pf_ee + l.vpf) AS pf, SUM(l.net) AS net FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
        WHERE l.user_id = $1 AND r.status <> 'draft' AND r.month >= $2 AND r.month <= $3`, [userId, fy.from, month]);
    return {
      ok: true, month, label: monthLabel(month), status: l.status, paid_on: dayStr(l.paid_on), fy: fy.label,
      employee: { user_id: userId, employee_code: l.employee_code, full_name: l.full_name, department: l.department, designation: l.designation,
        uan: det.uan || null, esic_ip_no: det.esic_ip_no || null, bank: d ? d.bank_name : null, account: d ? mask(d.bank_account) : null, pan: d ? mask(d.pan) : null,
        date_of_joining: d ? dayStr(d.date_of_joining) : null },
      calendar_days: slip.calendar_days, pay_type: slip.pay_type || 'monthly', paid_units: slip.paid_units, paid_days: line.paid_days, lop_days: line.lop_days, ot_hours: line.ot_hours,
      earnings: slip.earnings || [], deductions: slip.deductions || [], employer: slip.employer || [], reimbursements: slip.reimbursements || [],
      gross: line.gross, total_deductions: line.total_deductions, net: line.net, net_words: pc.inWords(line.net),
      attendance: det.attendance ? { present: det.attendance.present, absent: det.attendance.absent, paid_leave: det.attendance.paid_leave, unpaid_leave: det.attendance.unpaid_leave,
        weekly_off: det.attendance.weekly_off, holidays: det.attendance.holidays, late_cut: det.attendance.late_cut } : null,
      ytd: { gross: num(y && y.gross), tds: num(y && y.tds), pf: num(y && y.pf), net: num(y && y.net) },
      warnings: a.is_hr ? line.warnings : []
    };
  }

  async function mySalary(a) {
    const today = ac.todayIst();
    const [s] = [...(await structuresOn(today, [a.id])).values()];
    if (!s) return { ok: true, structure: null };
    const st = await settings();
    const est = pc.computePayslip({ month: today.slice(0, 7), calendar_days: 30, structure: s, summary: { calendar_days: 30, payable_days: 30 }, settings: st });
    return { ok: true, structure: { effective_from: s.effective_from, pay_type: s.pay_type, daily_rate: s.daily_rate, fixed_gross: s.fixed_gross, tax_regime: s.tax_regime,
      components: s.pay_type === 'daily' ? [] : pc.COMPONENTS.filter((c) => s[c.key]).map((c) => ({ label: c.label, amount: s[c.key] })) },
    estimate: { gross: est.gross, deductions: est.deductions, net: est.net, employer: est.employer, ctc_month: est.ctc_month, ctc_year: est.ctc_month * 12 } };
  }

  /* ---------- exports ---------- */

  async function exportFile(a, q) {
    requireHr(a);
    const month = monthOf(q.month);
    const run = await runOf(month);
    if (!run) throw bad('Process the payroll first');
    const { rows } = await pool.query(
      `SELECT l.*, d.bank_name, d.bank_account, d.bank_ifsc, d.uan, d.esic_ip_no, s.payment_mode
         FROM hr_payroll_lines l LEFT JOIN hr_employee_details d ON d.user_id = l.user_id LEFT JOIN hr_salary_structures s ON s.id = l.structure_id
        WHERE l.run_id = $1 ORDER BY l.department, l.full_name`, [run.id]);
    const lines = rows.map((r) => ({ ...lineOut(r), bank_name: r.bank_name, bank_account: r.bank_account, bank_ifsc: r.bank_ifsc, uan: r.uan, esic_ip_no: r.esic_ip_no, payment_mode: r.payment_mode }));
    const kind = String(q.kind || 'register');
    const c = pc.csv;
    let body;
    let ext = 'csv';
    if (kind === 'register') {
      const head = ['Code', 'Name', 'Department', 'Designation', 'Paid days', 'LOP days', 'OT hours', 'Gross', 'PF', 'VPF', 'ESIC', 'PT', 'LWF', 'TDS', 'Other deductions',
        'Total deductions', 'Net pay', 'PF employer', 'EPS', 'ESIC employer', 'LWF employer', 'Cost to company'];
      body = [head.join(',')].concat(lines.map((l) => {
        const other = l.total_deductions - l.pf_ee - l.vpf - l.esic_ee - l.pt - l.lwf_ee - l.tds;
        return [l.employee_code, l.full_name, l.department, l.designation, l.paid_days, l.lop_days, l.ot_hours, l.gross, l.pf_ee, l.vpf, l.esic_ee, l.pt, l.lwf_ee, l.tds,
          Math.round(other * 100) / 100, l.total_deductions, l.net, l.epf_er, l.eps, l.esic_er, l.lwf_er, l.gross + l.employer_total].map(c).join(',');
      })).join('\r\n');
    } else if (kind === 'bank') {
      const bank = lines.filter((l) => l.net > 0 && (l.payment_mode || 'bank') === 'bank');
      body = [['Code', 'Name', 'Bank', 'Account number', 'IFSC', 'Amount', 'Narration'].join(',')].concat(bank.map((l) =>
        [l.employee_code, l.full_name, l.bank_name, l.bank_account ? `="${String(l.bank_account).replace(/"/g, '')}"` : 'MISSING', l.bank_ifsc || 'MISSING', l.net, `Salary ${monthLabel(month)}`]
          .map((v, i) => (i === 3 && v !== 'MISSING' ? v : c(v))).join(','))).join('\r\n');
    } else if (kind === 'ecr') {
      ext = 'txt';
      body = lines.filter((l) => l.pf_ee > 0).map((l) => pc.ecrLine({ uan: l.uan || 'UAN_MISSING', name: l.full_name, gross: l.gross, pf_wage: l.pf_wage,
        pf_wage_capped: Math.min(l.pf_wage, 15000), eps_wage: l.eps_wage, pf_ee: l.pf_ee + l.vpf, eps: l.eps, epf_er: l.epf_er, ncp_days: l.lop_days })).join('\n');
    } else if (kind === 'esic') {
      body = [['IP number', 'Name', 'Days paid', 'Wages', 'Employee share', 'Employer share', 'Reason code'].join(',')].concat(lines.filter((l) => l.esic_er > 0).map((l) =>
        [l.esic_ip_no || 'MISSING', l.full_name, Math.floor(l.paid_days), Math.round(l.esic_wage), l.esic_ee, l.esic_er, l.paid_days === 0 ? 1 : ''].map(c).join(','))).join('\r\n');
    } else if (kind === 'pt') {
      body = [['Code', 'Name', 'Gross', 'PT', 'LWF employee', 'LWF employer'].join(',')].concat(lines.filter((l) => l.pt > 0 || l.lwf_ee > 0 || l.lwf_er > 0).map((l) =>
        [l.employee_code, l.full_name, l.gross, l.pt, l.lwf_ee, l.lwf_er].map(c).join(','))).join('\r\n');
    } else throw bad('Unknown export');
    await log(a, 'payroll_export', null, { month, kind });
    return { name: `payroll_${kind}_${month}.${ext}`, body, type: ext === 'txt' ? 'text/plain' : 'text/csv' };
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

  for (const base of ['/api/hrms', '/api/chat/hr']) {
    app.get(`${base}/payroll/payslips`, wrap((a) => myPayslips(a)));
    app.get(`${base}/payroll/payslip`, wrap((a, req) => payslip(a, req.query || {})));
    app.get(`${base}/payroll/my-salary`, wrap((a) => mySalary(a)));
  }
  const W = '/api/hrms';
  app.get(`${W}/payroll/setup`, wrap((a) => setup(a)));
  app.post(`${W}/payroll/settings`, wrap((a, req) => settingsSave(a, req.body || {})));
  app.get(`${W}/payroll/structures`, wrap((a) => structureList(a)));
  app.get(`${W}/payroll/structure`, wrap((a, req) => structureHistory(a, req.query || {})));
  app.post(`${W}/payroll/structure`, wrap((a, req) => structureSave(a, req.body || {})));
  app.get(`${W}/payroll/adjustments`, wrap((a, req) => adjustmentList(a, req.query || {})));
  app.post(`${W}/payroll/adjustments`, wrap((a, req) => adjustmentSave(a, req.body || {})));
  app.post(`${W}/payroll/adjustments/:id/delete`, wrap((a, req) => adjustmentDelete(a, req.params.id)));
  app.get(`${W}/payroll/advances`, wrap((a, req) => advanceList(a, req.query || {})));
  app.post(`${W}/payroll/advances`, wrap((a, req) => advanceSave(a, req.body || {})));
  app.post(`${W}/payroll/advances/:id/close`, wrap((a, req) => advanceClose(a, req.params.id)));
  app.get(`${W}/payroll/runs`, wrap((a) => runList(a)));
  app.get(`${W}/payroll/run`, wrap((a, req) => runView(a, req.query || {})));
  app.post(`${W}/payroll/process`, wrap((a, req) => processRun(a, req.body || {})));
  app.post(`${W}/payroll/lock`, wrap((a, req) => lockRun(a, req.body || {})));
  app.post(`${W}/payroll/unlock`, wrap((a, req) => unlockRun(a, req.body || {})));
  app.post(`${W}/payroll/paid`, wrap((a, req) => markPaid(a, req.body || {})));
  app.get(`${W}/payroll/export`, async (req, res) => {
    try {
      const a = await actorOf(req);
      const f = await exportFile(a, req.query || {});
      res.setHeader('Content-Type', `${f.type}; charset=utf-8`);
      res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(f.type === 'text/csv' ? `﻿${f.body}` : f.body);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  });

  // Phase 4 (exit settlement, bonus) reads salary and payroll through these.
  return { ready, settings, structuresOn, runOf, setSettledSkip: (fn) => { settledSkip = fn; } };
}

module.exports = { registerHrmsPayrollRoutes, ensurePayrollSchema };
