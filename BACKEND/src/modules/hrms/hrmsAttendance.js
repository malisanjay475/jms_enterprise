'use strict';

/**
 * HRMS Phase 2: attendance and leave.
 *
 * Rules live in ./attendanceCore.js (tested without a database). This file is the tables
 * and the routes. Attendance is not stored per day: it is worked out from punches, leave,
 * holidays and HR corrections every time, so it never goes stale. (Payroll, phase 3, will
 * freeze a month.)
 *
 * Tables (MAIN only, not synced to factory LOCAL servers; a LOCAL refuses writes):
 *   hr_shifts                 shift master (code, times, break, grace, half / full day minutes)
 *   hr_attendance_assign      per employee: shift code or AUTO, weekly off days
 *   hr_attendance_policy      key -> JSON value (late marks per half day, OT minimum, defaults)
 *   hr_holidays               holiday list (all factories or one factory)
 *   hr_punches                raw punches (device import / manual), one row per instant
 *   hr_attendance_overrides   HR correction or approved regularisation for one day
 *   hr_regularizations        employee request: missed punch (times) or on duty
 *   hr_leave_types            leave master (EL / CL / SL / CO / ML / LWP seeded)
 *   hr_leave_requests         applications: pending -> approved / rejected / cancelled
 *   hr_leave_ledger           every credit / debit; balance = SUM(days) per user, code, year.
 *                             `ref` is unique, so year opening / comp-off credits can be run
 *                             again safely.
 *
 * Who: self (own record, apply, regularise), reporting manager (team, approve), HR =
 * admin / superadmin / hr_manager (everything incl. setup, import, corrections).
 *
 * Routes on /api/hrms (website) and /api/chat/hr (JMS Chat app):
 *   GET  attendance/month?user=&month=      one employee, one month (days + totals)
 *   GET  attendance/team?month=             muster: manager's team / HR everyone
 *   POST attendance/regularize              self { day, kind: missed_punch|on_duty, in_time, out_time, od_half, reason }
 *   GET  regularizations?scope=mine|approvals
 *   POST regularizations/:id/decide         manager / HR { approve, note }
 *   POST regularizations/:id/cancel         self (pending)
 *   GET  leave/types
 *   GET  leave/balances?user=&year=
 *   POST leave/apply                        self { leave_code, from_day, to_day, half, reason }
 *   GET  leave/requests?scope=mine|approvals|all&user=&status=
 *   POST leave/requests/:id/decide          manager / HR { approve, note }
 *   POST leave/requests/:id/cancel          self (pending, or approved and not started) / HR
 *   GET  approvals/count
 *   GET  holidays?year=
 * Website only, HR:
 *   GET/POST attendance/setup, shifts, assign, holidays, leave types, policy, punch import,
 *   manual punch, day correction, leave adjust, year opening, comp-off credit, muster CSV.
 */

const { sendServerError } = require('../../app/httpErrors');
const c = require('./attendanceCore');

const HR_ROLES = new Set(['admin', 'superadmin', 'hr_manager']);
const SELF_APPROVE_ROLES = new Set(['admin', 'superadmin']);
const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const SHORT = { P: 'P', HD: 'HD', A: 'A', MP: 'MP', WO: 'WO', WOW: 'WO*', H: 'H', HW: 'H*', OD: 'OD', NA: '-', PENDING: '·', FUTURE: '' };
const NATIONAL_HOLIDAYS = [['01-26', 'Republic Day'], ['05-01', 'Labour Day / Gujarat Day'], ['08-15', 'Independence Day'], ['10-02', 'Gandhi Jayanti']];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

function shortCode(d) {
  if (d.status === 'L') return d.leave_code || 'L';
  if (d.status === 'HL') return `${d.leave_code || 'L'}½`;
  return SHORT[d.status] ?? d.status;
}

const dayStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
};

/* ---------------- schema ---------------- */

async function ensureAttendanceSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_shifts (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      break_minutes INTEGER NOT NULL DEFAULT 30,
      grace_minutes INTEGER NOT NULL DEFAULT 10,
      half_day_minutes INTEGER NOT NULL DEFAULT 240,
      full_day_minutes INTEGER NOT NULL DEFAULT 420,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_attendance_assign (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      shift_code TEXT NOT NULL DEFAULT 'AUTO',
      weekly_off INTEGER[] NOT NULL DEFAULT '{0}',
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_attendance_policy (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_holidays (
      id SERIAL PRIMARY KEY,
      day DATE NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'festival',
      factory_id INTEGER,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS hr_holidays_day_factory ON hr_holidays (day, COALESCE(factory_id, 0));
    CREATE TABLE IF NOT EXISTS hr_punches (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      punch_at TIMESTAMPTZ NOT NULL,
      source TEXT NOT NULL DEFAULT 'import',
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, punch_at)
    );
    CREATE INDEX IF NOT EXISTS hr_punches_at ON hr_punches (punch_at);
    CREATE TABLE IF NOT EXISTS hr_attendance_overrides (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      status TEXT,
      in_time TEXT,
      out_time TEXT,
      reason TEXT,
      source TEXT NOT NULL DEFAULT 'hr',
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, day)
    );
    CREATE TABLE IF NOT EXISTS hr_regularizations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      kind TEXT NOT NULL,
      in_time TEXT,
      out_time TEXT,
      od_half BOOLEAN NOT NULL DEFAULT FALSE,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decided_by TEXT,
      decided_at TIMESTAMPTZ,
      decision_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_regularizations_user ON hr_regularizations (user_id, day);
    CREATE TABLE IF NOT EXISTS hr_leave_types (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      paid BOOLEAN NOT NULL DEFAULT TRUE,
      accrual TEXT NOT NULL DEFAULT 'none',
      annual_quota NUMERIC(6,1),
      carry_forward_max NUMERIC(6,1) NOT NULL DEFAULT 0,
      max_per_request NUMERIC(6,1),
      allow_half BOOLEAN NOT NULL DEFAULT TRUE,
      balance_check BOOLEAN NOT NULL DEFAULT TRUE,
      gender TEXT,
      sort_order INTEGER NOT NULL DEFAULT 50,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_leave_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      leave_code TEXT NOT NULL,
      from_day DATE NOT NULL,
      to_day DATE NOT NULL,
      half TEXT NOT NULL DEFAULT 'none',
      days NUMERIC(6,1) NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      applied_by TEXT,
      decided_by TEXT,
      decided_at TIMESTAMPTZ,
      decision_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_leave_requests_user ON hr_leave_requests (user_id, from_day);
    CREATE TABLE IF NOT EXISTS hr_leave_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      leave_code TEXT NOT NULL,
      year INTEGER NOT NULL,
      days NUMERIC(6,1) NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT,
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS hr_leave_ledger_ref ON hr_leave_ledger (ref) WHERE ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS hr_leave_ledger_user ON hr_leave_ledger (user_id, year, leave_code);
  `);
  for (const s of c.DEFAULT_SHIFTS) {
    await db.query(
      `INSERT INTO hr_shifts (code, name, start_time, end_time, break_minutes, grace_minutes, half_day_minutes, full_day_minutes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (code) DO NOTHING`,
      [s.code, s.name, s.start_time, s.end_time, s.break_minutes, s.grace_minutes, s.half_day_minutes, s.full_day_minutes]);
  }
  for (const t of c.DEFAULT_LEAVE_TYPES) {
    await db.query(
      `INSERT INTO hr_leave_types (code, name, paid, accrual, annual_quota, carry_forward_max, max_per_request, allow_half, balance_check, gender, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (code) DO NOTHING`,
      [t.code, t.name, t.paid, t.accrual, t.annual_quota, t.carry_forward_max, t.max_per_request, t.allow_half, t.balance_check, t.gender, t.sort_order]);
  }
}

/* ---------------- routes ---------------- */

function registerHrmsAttendanceRoutes(app, pool, { notify = () => {} } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) readyPromise = ensureAttendanceSchema(pool).catch((err) => { readyPromise = null; throw err; });
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-attendance] schema (will retry on first use):', err.message));

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query(
      `SELECT u.id, u.username, u.role_code, p.full_name,
              (SELECT COUNT(*)::int FROM hr_employee_profiles t WHERE t.manager_user_id = u.id AND COALESCE(t.is_active, TRUE)) AS team
         FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id
        WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    return { id: Number(u.id), username: u.username, name: u.full_name || u.username, role: lower(u.role_code),
      is_hr: HR_ROLES.has(lower(u.role_code)), team_count: Number(u.team) || 0 };
  }

  const requireHr = (a) => { if (!a.is_hr) throw forbidden('Only HR can do this'); };

  /** Employees with everything needed to build attendance. `where` filters hr_employee_profiles p. */
  async function employees(where = 'TRUE', params = []) {
    const { rows } = await pool.query(
      `SELECT p.user_id, p.employee_code, p.full_name, p.department, p.designation, p.manager_user_id, p.factory_id,
              COALESCE(p.is_active, TRUE) AS is_active, u.username, mu.username AS manager_username,
              d.date_of_joining, d.exit_date, d.gender, aa.shift_code, aa.weekly_off
         FROM hr_employee_profiles p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN users mu ON mu.id = p.manager_user_id
         LEFT JOIN hr_employee_details d ON d.user_id = p.user_id
         LEFT JOIN hr_attendance_assign aa ON aa.user_id = p.user_id
        WHERE ${where}
        ORDER BY p.department, p.full_name`, params);
    return rows.map((r) => ({ ...r, user_id: Number(r.user_id), manager_user_id: r.manager_user_id ? Number(r.manager_user_id) : null,
      date_of_joining: dayStr(r.date_of_joining), exit_date: dayStr(r.exit_date) }));
  }

  async function employeeOf(userId) {
    const [e] = await employees('p.user_id = $1', [userId]);
    return e || null;
  }

  /** { emp, self, manager, hr } or throw. need: view | lead | hr */
  async function target(a, raw, need = 'view') {
    const userId = raw ? Number(raw) : a.id;
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const emp = await employeeOf(userId);
    if (!emp) throw new HttpError(404, userId === a.id ? 'You do not have an HR profile yet. Ask HR to add you.' : 'No HR profile for this user yet');
    const self = userId === a.id;
    const manager = emp.manager_user_id === a.id;
    if (!(self || manager || a.is_hr)) throw forbidden('You can only see your own record and your team');
    if (need === 'lead' && !(manager || a.is_hr)) throw forbidden('Only the reporting manager or HR can do this');
    if (need === 'hr' && !a.is_hr) throw forbidden('Only HR can do this');
    return { userId, emp, self, manager, hr: a.is_hr };
  }

  async function policy() {
    const { rows } = await pool.query('SELECT key, value FROM hr_attendance_policy');
    const p = { ...c.DEFAULT_POLICY };
    for (const r of rows) p[r.key] = r.value;
    return p;
  }

  async function shifts() {
    const { rows } = await pool.query('SELECT * FROM hr_shifts ORDER BY start_time, code');
    return rows;
  }

  async function leaveTypes() {
    const { rows } = await pool.query('SELECT * FROM hr_leave_types ORDER BY sort_order, code');
    return rows.map((t) => ({ ...t, annual_quota: t.annual_quota === null ? null : Number(t.annual_quota),
      carry_forward_max: Number(t.carry_forward_max), max_per_request: t.max_per_request === null ? null : Number(t.max_per_request) }));
  }

  async function holidaysBetween(from, to) {
    const { rows } = await pool.query(
      `SELECT id, day, name, kind, factory_id FROM hr_holidays WHERE day BETWEEN $1::date AND $2::date ORDER BY day`, [from, to]);
    return rows.map((h) => ({ ...h, day: dayStr(h.day) }));
  }

  const holidayMapFor = (hols, emp) => new Map(hols.filter((h) => !h.factory_id || Number(h.factory_id) === Number(emp.factory_id)).map((h) => [h.day, h.name]));

  function offChecker(emp, hols, pol) {
    const hmap = holidayMapFor(hols, emp);
    const wo = new Set((emp.weekly_off && emp.weekly_off.length ? emp.weekly_off : pol.default_weekly_off).map(Number));
    return (d) => hmap.has(d) || wo.has(c.weekday(d));
  }

  /**
   * Attendance for many employees over [from, to]. Returns Map userId -> { days, summary }.
   * One query per data kind, whatever the head count.
   */
  async function buildFor(emps, from, to) {
    const out = new Map();
    if (!emps.length) return out;
    const ids = emps.map((e) => e.user_id);
    const today = c.todayIst();
    const [pol, sh, hols, punchRes, leaveRes, ovRes, types] = await Promise.all([
      policy(), shifts(), holidaysBetween(from, to),
      pool.query(`SELECT user_id, punch_at FROM hr_punches WHERE user_id = ANY($1::int[]) AND punch_at >= ($2::date - 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
                    AND punch_at < ($3::date + 2)::timestamp AT TIME ZONE 'Asia/Kolkata' ORDER BY punch_at`, [ids, from, to]),
      pool.query(`SELECT user_id, leave_code, from_day, to_day, half FROM hr_leave_requests
                   WHERE user_id = ANY($1::int[]) AND status = 'approved' AND from_day <= $3::date AND to_day >= $2::date`, [ids, from, to]),
      pool.query(`SELECT user_id, day, status, in_time, out_time, reason, source FROM hr_attendance_overrides
                   WHERE user_id = ANY($1::int[]) AND day BETWEEN $2::date AND $3::date`, [ids, from, to]),
      leaveTypes()
    ]);
    const typeBy = new Map(types.map((t) => [t.code, t]));
    const shiftBy = new Map(sh.map((s) => [s.code, s]));
    const group = (rows) => {
      const m = new Map();
      for (const r of rows) {
        const k = Number(r.user_id);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(r);
      }
      return m;
    };
    const punchesBy = group(punchRes.rows);
    const leavesBy = group(leaveRes.rows);
    const ovBy = group(ovRes.rows);
    const days = c.daysBetween(from, to);
    for (const e of emps) {
      const isOff = offChecker(e, hols, pol);
      const leaves = new Map();
      for (const l of leavesBy.get(e.user_id) || []) {
        const t = typeBy.get(l.leave_code);
        for (const d of c.daysBetween(dayStr(l.from_day), dayStr(l.to_day))) {
          if (d < from || d > to || isOff(d)) continue;
          leaves.set(d, { code: l.leave_code, paid: t ? t.paid : true, half: l.half || 'none' });
        }
      }
      const overrides = new Map((ovBy.get(e.user_id) || []).map((o) => [dayStr(o.day), o]));
      const assigned = e.shift_code && e.shift_code !== 'AUTO' ? shiftBy.get(e.shift_code) || null : null;
      const built = c.buildDays({
        days, today, doj: e.date_of_joining, exit_date: e.exit_date,
        shifts: sh.filter((s) => s.is_active), assigned, weekly_off: e.weekly_off || pol.default_weekly_off,
        holidays: holidayMapFor(hols, e), punches: (punchesBy.get(e.user_id) || []).map((p) => new Date(p.punch_at).getTime()),
        leaves, overrides, policy: pol
      });
      for (const d of built) d.code = shortCode(d);
      out.set(e.user_id, { days: built, summary: c.summarizeDays(built, pol) });
    }
    return out;
  }

  function monthOf(raw) {
    const m = String(raw || c.todayIst().slice(0, 7));
    if (!c.monthDays(m).length) throw bad('Month must look like 2026-12');
    return m;
  }

  /* ---------- attendance ---------- */

  async function monthView(a, q) {
    const t = await target(a, q.user);
    const month = monthOf(q.month);
    const md = c.monthDays(month);
    const built = await buildFor([t.emp], md[0], md[md.length - 1]);
    const { rows: punches } = await pool.query(
      `SELECT id, punch_at, source, note FROM hr_punches WHERE user_id = $1 AND punch_at >= ($2::date - 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
         AND punch_at < ($3::date + 2)::timestamp AT TIME ZONE 'Asia/Kolkata' ORDER BY punch_at`, [t.userId, md[0], md[md.length - 1]]);
    const { rows: regs } = await pool.query(
      `SELECT id, day, kind, in_time, out_time, od_half, reason, status, decided_by, decision_note, created_at
         FROM hr_regularizations WHERE user_id = $1 AND day BETWEEN $2::date AND $3::date ORDER BY day DESC, id DESC`, [t.userId, md[0], md[md.length - 1]]);
    const b = built.get(t.userId);
    return {
      ok: true, month, today: c.todayIst(), employee: publicEmp(t.emp), can: { lead: t.manager || t.hr, hr: t.hr, self: t.self },
      shift: t.emp.shift_code || 'AUTO', weekly_off: t.emp.weekly_off || (await policy()).default_weekly_off,
      days: b.days, summary: b.summary,
      punches: punches.map((p) => ({ id: Number(p.id), at: p.punch_at, local: c.hhmm(c.toLocalMin(new Date(p.punch_at).getTime())),
        day: c.dayOfMin(c.toLocalMin(new Date(p.punch_at).getTime())), source: p.source, note: p.note })),
      regularizations: regs.map((r) => ({ ...r, day: dayStr(r.day) })), labels: c.STATUS_LABEL
    };
  }

  function publicEmp(e) {
    return { user_id: e.user_id, employee_code: e.employee_code, full_name: e.full_name, department: e.department,
      designation: e.designation, username: e.username, manager_username: e.manager_username, factory_id: e.factory_id };
  }

  async function teamMuster(a, q) {
    const month = monthOf(q.month);
    const md = c.monthDays(month);
    let emps;
    if (a.is_hr && q.scope !== 'team') emps = await employees('COALESCE(p.is_active, TRUE) = TRUE');
    else emps = await employees('COALESCE(p.is_active, TRUE) = TRUE AND p.manager_user_id = $1', [a.id]);
    if (!a.is_hr && !emps.length) throw forbidden('You have no team members');
    if (q.factory) emps = emps.filter((e) => String(e.factory_id) === String(q.factory));
    if (q.department) emps = emps.filter((e) => lower(e.department) === lower(q.department));
    const built = await buildFor(emps, md[0], md[md.length - 1]);
    const rows = emps.map((e) => {
      const b = built.get(e.user_id);
      return { ...publicEmp(e), shift: e.shift_code || 'AUTO', codes: b.days.map((d) => d.code), late: b.days.map((d) => d.late_minutes > 0), summary: b.summary };
    });
    const today = c.todayIst();
    const todayIdx = md.indexOf(today);
    const totals = { employees: rows.length, present_today: 0, absent_today: 0, leave_today: 0, missed_today: 0 };
    if (todayIdx >= 0) {
      for (const e of emps) {
        const d = built.get(e.user_id).days[todayIdx];
        if (d.present > 0 || d.status === 'MP' || d.punch_count > 0) totals.present_today++;
        else if (d.status === 'L' || d.status === 'HL') totals.leave_today++;
        else if (d.status === 'PENDING') totals.absent_today++;
        if (d.status === 'MP') totals.missed_today++;
      }
    }
    return { ok: true, month, days: md, today, rows, totals, scope: a.is_hr && q.scope !== 'team' ? 'all' : 'team' };
  }

  async function regularize(a, b) {
    mainOnly();
    const t = await target(a, null);
    const day = String(b.day || '');
    const today = c.todayIst();
    if (!c.validDay(day)) throw bad('Pick the date');
    if (day > today) throw bad('You can only correct a past day or today');
    if (day < c.addDays(today, -45)) throw bad('Days older than 45 days cannot be corrected; ask HR');
    const kind = b.kind === 'on_duty' ? 'on_duty' : 'missed_punch';
    const reason = clean(b.reason, 500);
    if (!reason) throw bad('Write a short reason');
    let inT = null; let outT = null;
    if (kind === 'missed_punch') {
      inT = b.in_time ? String(b.in_time) : null;
      outT = b.out_time ? String(b.out_time) : null;
      if (!inT || !outT || !c.TIME_RE.test(inT) || !c.TIME_RE.test(outT)) throw bad('Give both in and out time (like 09:00)');
    }
    const { rows: [dup] } = await pool.query(
      `SELECT id FROM hr_regularizations WHERE user_id = $1 AND day = $2 AND status = 'pending'`, [t.userId, day]);
    if (dup) throw bad('You already have a pending correction for this day');
    const { rows: [r] } = await pool.query(
      `INSERT INTO hr_regularizations (user_id, day, kind, in_time, out_time, od_half, reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [t.userId, day, kind, inT, outT, kind === 'on_duty' && !!b.od_half, reason]);
    await log(t.userId, a.username, 'Attendance correction asked', `${day} ${kind === 'on_duty' ? 'on duty' : `${inT}-${outT}`}: ${reason}`);
    notify(await approversOf(t.emp), `${t.emp.full_name} asked to correct attendance for ${day} (${kind === 'on_duty' ? 'on duty' : `in ${inT}, out ${outT}`}). Reason: ${reason}`);
    return { ok: true, id: r.id };
  }

  async function approversOf(emp) {
    if (emp.manager_username) return [emp.manager_username];
    const { rows } = await pool.query(`SELECT username FROM users WHERE LOWER(role_code) = 'hr_manager' AND COALESCE(is_active, TRUE) = TRUE`);
    return rows.map((r) => r.username);
  }

  /** Approvals visible to `a`: requests of direct reports, or all for HR. */
  function approvalScope(a, alias = 'x') {
    if (a.is_hr) return { where: 'TRUE', params: [] };
    return { where: `p.manager_user_id = $1 AND ${alias}.user_id <> $1`, params: [a.id] };
  }

  async function regList(a, q) {
    const scope = q.scope === 'approvals' ? 'approvals' : 'mine';
    let where; let params;
    if (scope === 'mine') { where = 'r.user_id = $1'; params = [a.id]; }
    else {
      const s = approvalScope(a, 'r');
      where = `${s.where} AND r.status = 'pending'`; params = s.params;
      if (!a.is_hr && !a.team_count) return { ok: true, rows: [] };
    }
    const { rows } = await pool.query(
      `SELECT r.*, p.full_name, p.employee_code, p.department FROM hr_regularizations r JOIN hr_employee_profiles p ON p.user_id = r.user_id
        WHERE ${where} ORDER BY r.created_at DESC LIMIT 200`, params);
    return { ok: true, rows: rows.map((r) => ({ ...r, day: dayStr(r.day), user_id: Number(r.user_id) })) };
  }

  async function canDecide(a, userId) {
    const emp = await employeeOf(userId);
    if (!emp) throw new HttpError(404, 'Employee not found');
    if (userId === a.id && !SELF_APPROVE_ROLES.has(a.role)) throw forbidden('You cannot approve your own request');
    if (!(a.is_hr || emp.manager_user_id === a.id)) throw forbidden('Only the reporting manager or HR can decide this');
    return emp;
  }

  async function regDecide(a, id, b) {
    mainOnly();
    const { rows: [r] } = await pool.query('SELECT * FROM hr_regularizations WHERE id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Request not found');
    if (r.status !== 'pending') throw bad('This request is already decided');
    const emp = await canDecide(a, Number(r.user_id));
    const approve = b.approve === true || b.approve === 'true';
    const note = clean(b.note, 300);
    if (!approve && !note) throw bad('Say why it is rejected');
    await inTx(async (db) => {
      await db.query(`UPDATE hr_regularizations SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4 WHERE id = $1`,
        [r.id, approve ? 'approved' : 'rejected', a.username, note]);
      if (approve) {
        const status = r.kind === 'on_duty' ? (r.od_half ? 'HD' : 'OD') : null;
        await db.query(
          `INSERT INTO hr_attendance_overrides (user_id, day, status, in_time, out_time, reason, source, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'regularization',$7,NOW())
           ON CONFLICT (user_id, day) DO UPDATE SET status = EXCLUDED.status, in_time = EXCLUDED.in_time, out_time = EXCLUDED.out_time,
             reason = EXCLUDED.reason, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [r.user_id, r.day, status, r.in_time, r.out_time, r.reason, a.username]);
      }
    });
    const day = dayStr(r.day);
    await log(emp.user_id, a.username, approve ? 'Attendance correction approved' : 'Attendance correction rejected', `${day}${note ? `: ${note}` : ''}`);
    notify([emp.username], `${a.name} ${approve ? 'approved' : 'rejected'} your attendance correction for ${day}${note ? `: ${note}` : ''}`);
    return { ok: true };
  }

  async function regCancel(a, id) {
    mainOnly();
    const { rows: [r] } = await pool.query('SELECT * FROM hr_regularizations WHERE id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Request not found');
    if (Number(r.user_id) !== a.id) throw forbidden('You can only cancel your own request');
    if (r.status !== 'pending') throw bad('Only a pending request can be cancelled');
    await pool.query(`UPDATE hr_regularizations SET status = 'cancelled', decided_at = NOW() WHERE id = $1`, [r.id]);
    return { ok: true };
  }

  /* ---------- leave ---------- */

  async function balances(userId, year, emp) {
    const types = (await leaveTypes()).filter((t) => t.is_active && (!t.gender || !emp || !emp.gender || t.gender === emp.gender));
    const { rows: led } = await pool.query(
      `SELECT leave_code, kind, SUM(days)::float AS days FROM hr_leave_ledger WHERE user_id = $1 AND year = $2 GROUP BY 1, 2`, [userId, year]);
    const { rows: pend } = await pool.query(
      `SELECT leave_code, SUM(days)::float AS days FROM hr_leave_requests WHERE user_id = $1 AND status = 'pending'
         AND EXTRACT(YEAR FROM from_day) = $2 GROUP BY 1`, [userId, year]);
    return types.map((t) => {
      const mine = led.filter((l) => l.leave_code === t.code);
      const sum = (kinds) => mine.filter((l) => kinds.includes(l.kind)).reduce((s, l) => s + l.days, 0);
      const credited = sum(['opening', 'credit', 'comp_off']);
      const adjusted = sum(['adjust']);
      const taken = -(sum(['taken']) + sum(['reversal']));
      const balance = mine.reduce((s, l) => s + l.days, 0);
      const pending = (pend.find((p) => p.leave_code === t.code) || {}).days || 0;
      return { code: t.code, name: t.name, paid: t.paid, accrual: t.accrual, balance_check: t.balance_check, allow_half: t.allow_half,
        max_per_request: t.max_per_request, credited, adjusted, taken, balance, pending,
        available: t.balance_check ? Math.max(0, balance - pending) : null };
    });
  }

  async function balancesView(a, q) {
    const t = await target(a, q.user);
    const year = Number(q.year) || Number(c.todayIst().slice(0, 4));
    return { ok: true, year, employee: publicEmp(t.emp), balances: await balances(t.userId, year, t.emp) };
  }

  async function leaveApply(a, b) {
    mainOnly();
    const t = await target(a, b.user && a.is_hr ? b.user : null);
    const code = String(b.leave_code || '').toUpperCase();
    const type = (await leaveTypes()).find((x) => x.code === code);
    let req;
    try { req = c.validateLeaveRequest(b, type, c.todayIst()); } catch (e) { throw bad(e.message); }
    if (type.gender && t.emp.gender && type.gender !== t.emp.gender) throw bad(`${type.name} is not available for this employee`);
    const pol = await policy();
    const hols = await holidaysBetween(req.from, req.to);
    const days = c.leaveDays({ from: req.from, to: req.to, half: req.half }, offChecker(t.emp, hols, pol));
    if (days <= 0) throw bad('These dates are weekly off / holidays; no leave is needed');
    if (type.max_per_request && days > type.max_per_request) throw bad(`${type.name}: at most ${type.max_per_request} days in one application`);
    const { rows: [clash] } = await pool.query(
      `SELECT id, leave_code, from_day, to_day FROM hr_leave_requests WHERE user_id = $1 AND status IN ('pending', 'approved')
         AND from_day <= $3::date AND to_day >= $2::date
         AND NOT (half <> 'none' AND $4 <> 'none' AND half <> $4)`, [t.userId, req.from, req.to, req.half]);
    if (clash) throw bad(`You already have ${clash.leave_code} leave from ${dayStr(clash.from_day)} to ${dayStr(clash.to_day)}`);
    if (type.balance_check) {
      const bal = (await balances(t.userId, Number(req.from.slice(0, 4)), t.emp)).find((x) => x.code === code);
      const available = bal ? bal.available : 0;
      if (days > available) throw bad(`Not enough ${type.name}: ${available} day(s) available, ${days} asked`);
    }
    const { rows: [r] } = await pool.query(
      `INSERT INTO hr_leave_requests (user_id, leave_code, from_day, to_day, half, days, reason, applied_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [t.userId, code, req.from, req.to, req.half, days, req.reason, a.username]);
    const when = req.from === req.to ? req.from + (req.half !== 'none' ? ` (${req.half} half)` : '') : `${req.from} to ${req.to}`;
    await log(t.userId, a.username, 'Leave applied', `${type.name} ${days} day(s), ${when}: ${req.reason}`);
    notify(await approversOf(t.emp), `${t.emp.full_name} applied for ${type.name}: ${days} day(s), ${when}. Reason: ${req.reason}`);
    return { ok: true, id: r.id, days };
  }

  async function leaveRequests(a, q) {
    const scope = ['approvals', 'all'].includes(q.scope) ? q.scope : 'mine';
    const params = [];
    let where;
    if (scope === 'mine') {
      const t = await target(a, q.user);
      params.push(t.userId); where = 'r.user_id = $1';
    } else if (scope === 'approvals') {
      if (!a.is_hr && !a.team_count) return { ok: true, rows: [] };
      const s = approvalScope(a, 'r');
      params.push(...s.params); where = `${s.where} AND r.status = 'pending'`;
    } else {
      if (!a.is_hr) throw forbidden('Only HR can see all leave');
      where = 'TRUE';
    }
    if (q.status && ['pending', 'approved', 'rejected', 'cancelled'].includes(q.status)) { params.push(q.status); where += ` AND r.status = $${params.length}`; }
    if (q.year && /^\d{4}$/.test(q.year)) { params.push(Number(q.year)); where += ` AND EXTRACT(YEAR FROM r.from_day) = $${params.length}`; }
    const { rows } = await pool.query(
      `SELECT r.*, t.name AS leave_name, p.full_name, p.employee_code, p.department
         FROM hr_leave_requests r JOIN hr_employee_profiles p ON p.user_id = r.user_id LEFT JOIN hr_leave_types t ON t.code = r.leave_code
        WHERE ${where} ORDER BY r.from_day DESC, r.id DESC LIMIT 300`, params);
    return { ok: true, scope, rows: rows.map((r) => ({ ...r, user_id: Number(r.user_id), days: Number(r.days), from_day: dayStr(r.from_day), to_day: dayStr(r.to_day) })) };
  }

  async function leaveDecide(a, id, b) {
    mainOnly();
    const { rows: [r] } = await pool.query('SELECT r.*, t.name AS leave_name, t.balance_check FROM hr_leave_requests r LEFT JOIN hr_leave_types t ON t.code = r.leave_code WHERE r.id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Leave request not found');
    if (r.status !== 'pending') throw bad('This leave is already decided');
    const emp = await canDecide(a, Number(r.user_id));
    const approve = b.approve === true || b.approve === 'true';
    const note = clean(b.note, 300);
    if (!approve && !note) throw bad('Say why the leave is rejected');
    const from = dayStr(r.from_day);
    if (approve && r.balance_check) {
      const bal = (await balances(emp.user_id, Number(from.slice(0, 4)), emp)).find((x) => x.code === r.leave_code);
      // this request is in "pending", so the balance before pending must cover it
      if (!bal || bal.balance < Number(r.days)) throw bad(`Not enough ${r.leave_name || r.leave_code} left (${bal ? bal.balance : 0} day(s)); adjust the balance first`);
    }
    await inTx(async (db) => {
      await db.query(`UPDATE hr_leave_requests SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4 WHERE id = $1`,
        [r.id, approve ? 'approved' : 'rejected', a.username, note]);
      if (approve) {
        await db.query(
          `INSERT INTO hr_leave_ledger (user_id, leave_code, year, days, kind, ref, note, created_by) VALUES ($1,$2,$3,$4,'taken',$5,$6,$7)`,
          [r.user_id, r.leave_code, Number(from.slice(0, 4)), -Number(r.days), `req:${r.id}:taken`, `Leave ${from} to ${dayStr(r.to_day)}`, a.username]);
      }
    });
    const what = `${r.leave_name || r.leave_code} ${Number(r.days)} day(s) from ${from}`;
    await log(emp.user_id, a.username, approve ? 'Leave approved' : 'Leave rejected', `${what}${note ? `: ${note}` : ''}`);
    notify([emp.username], `${a.name} ${approve ? 'approved' : 'rejected'} your ${what}${note ? `. Note: ${note}` : ''}`);
    return { ok: true };
  }

  async function leaveCancel(a, id) {
    mainOnly();
    const { rows: [r] } = await pool.query('SELECT * FROM hr_leave_requests WHERE id = $1', [Number(id)]);
    if (!r) throw new HttpError(404, 'Leave request not found');
    const own = Number(r.user_id) === a.id;
    if (!own && !a.is_hr) throw forbidden('You can only cancel your own leave');
    if (!['pending', 'approved'].includes(r.status)) throw bad('This leave is already closed');
    const from = dayStr(r.from_day);
    if (r.status === 'approved' && !a.is_hr && from <= c.todayIst()) throw bad('Leave that has started can only be cancelled by HR');
    await inTx(async (db) => {
      await db.query(`UPDATE hr_leave_requests SET status = 'cancelled', decided_by = COALESCE(decided_by, $2), decided_at = NOW(),
        decision_note = TRIM(BOTH FROM COALESCE(decision_note, '') || ' (cancelled by ' || $2 || ')') WHERE id = $1`, [r.id, a.username]);
      if (r.status === 'approved') {
        await db.query(
          `INSERT INTO hr_leave_ledger (user_id, leave_code, year, days, kind, ref, note, created_by) VALUES ($1,$2,$3,$4,'reversal',$5,$6,$7)
           ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`,
          [r.user_id, r.leave_code, Number(from.slice(0, 4)), Number(r.days), `req:${r.id}:reversal`, 'Leave cancelled', a.username]);
      }
    });
    await log(Number(r.user_id), a.username, 'Leave cancelled', `${r.leave_code} ${Number(r.days)} day(s) from ${from}`);
    if (!own) {
      const emp = await employeeOf(Number(r.user_id));
      if (emp) notify([emp.username], `${a.name} cancelled your ${r.leave_code} leave from ${from}`);
    }
    return { ok: true };
  }

  async function approvalsCount(a) {
    if (!a.is_hr && !a.team_count) return { ok: true, leave: 0, corrections: 0 };
    const s = approvalScope(a, 'r');
    const [{ rows: [l] }, { rows: [g] }] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS n FROM hr_leave_requests r JOIN hr_employee_profiles p ON p.user_id = r.user_id WHERE ${s.where} AND r.status = 'pending'`, s.params),
      pool.query(`SELECT COUNT(*)::int AS n FROM hr_regularizations r JOIN hr_employee_profiles p ON p.user_id = r.user_id WHERE ${s.where} AND r.status = 'pending'`, s.params)
    ]);
    return { ok: true, leave: l.n, corrections: g.n };
  }

  async function holidayList(a, q) {
    const year = /^\d{4}$/.test(String(q.year || '')) ? q.year : c.todayIst().slice(0, 4);
    return { ok: true, year: Number(year), rows: await holidaysBetween(`${year}-01-01`, `${year}-12-31`) };
  }

  /* ---------- HR setup ---------- */

  async function setup(a) {
    requireHr(a);
    const [sh, types, pol, emps] = await Promise.all([shifts(), leaveTypes(), policy(), employees('COALESCE(p.is_active, TRUE) = TRUE')]);
    return { ok: true, shifts: sh, leave_types: types, policy: pol, accruals: c.ACCRUALS,
      employees: emps.map((e) => ({ ...publicEmp(e), shift: e.shift_code || 'AUTO', weekly_off: e.weekly_off || null, date_of_joining: e.date_of_joining, gender: e.gender })) };
  }

  async function shiftSave(a, b) {
    requireHr(a); mainOnly();
    let s;
    try { s = c.validateShift(b); } catch (e) { throw bad(e.message); }
    await pool.query(
      `INSERT INTO hr_shifts (code, name, start_time, end_time, break_minutes, grace_minutes, half_day_minutes, full_day_minutes, is_active, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
         break_minutes = EXCLUDED.break_minutes, grace_minutes = EXCLUDED.grace_minutes, half_day_minutes = EXCLUDED.half_day_minutes,
         full_day_minutes = EXCLUDED.full_day_minutes, is_active = EXCLUDED.is_active, updated_at = NOW()`,
      [s.code, s.name, s.start_time, s.end_time, s.break_minutes, s.grace_minutes, s.half_day_minutes, s.full_day_minutes, b.is_active !== false]);
    return setup(a);
  }

  async function assign(a, b) {
    requireHr(a); mainOnly();
    const users = (Array.isArray(b.users) ? b.users : [b.user]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (!users.length) throw bad('Pick at least one employee');
    const shift = String(b.shift || 'AUTO').toUpperCase();
    if (shift !== 'AUTO' && !(await shifts()).some((s) => s.code === shift)) throw bad('Unknown shift');
    const wo = [...new Set((Array.isArray(b.weekly_off) ? b.weekly_off : [0]).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (wo.length > 2) throw bad('At most 2 weekly off days');
    for (const u of users) {
      await pool.query(
        `INSERT INTO hr_attendance_assign (user_id, shift_code, weekly_off, updated_by, updated_at) VALUES ($1,$2,$3,$4,NOW())
         ON CONFLICT (user_id) DO UPDATE SET shift_code = EXCLUDED.shift_code, weekly_off = EXCLUDED.weekly_off, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [u, shift, wo, a.username]);
    }
    return setup(a);
  }

  async function policySave(a, b) {
    requireHr(a); mainOnly();
    const late = Number(b.late_marks_per_half_day);
    const ot = Number(b.ot_min_minutes);
    if (!Number.isInteger(late) || late < 0 || late > 10) throw bad('Late marks per half day: 0 (off) to 10');
    if (!Number.isInteger(ot) || ot < 0 || ot > 240) throw bad('Minimum OT: 0-240 minutes');
    const wo = [...new Set((Array.isArray(b.default_weekly_off) ? b.default_weekly_off : [0]).map(Number))].filter((d) => d >= 0 && d <= 6);
    const shift = String(b.default_shift || 'AUTO').toUpperCase();
    const vals = { late_marks_per_half_day: late, ot_min_minutes: ot, default_weekly_off: wo, default_shift: shift };
    for (const [k, v] of Object.entries(vals)) {
      await pool.query(`INSERT INTO hr_attendance_policy (key, value, updated_by, updated_at) VALUES ($1,$2,$3,NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [k, JSON.stringify(v), a.username]);
    }
    return setup(a);
  }

  async function holidaySave(a, b) {
    requireHr(a); mainOnly();
    const day = String(b.day || '');
    if (!c.validDay(day)) throw bad('Pick the holiday date');
    const name = clean(b.name, 80);
    if (!name) throw bad('Give the holiday a name');
    const kind = ['national', 'festival', 'optional'].includes(b.kind) ? b.kind : 'festival';
    const factory = b.factory_id ? Number(b.factory_id) : null;
    await pool.query(
      `INSERT INTO hr_holidays (day, name, kind, factory_id, created_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (day, (COALESCE(factory_id, 0))) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind`, [day, name, kind, factory, a.username]);
    return holidayList(a, { year: day.slice(0, 4) });
  }

  async function holidayNational(a, b) {
    requireHr(a); mainOnly();
    const year = Number(b.year);
    if (!Number.isInteger(year) || year < 2020 || year > 2100) throw bad('Pick the year');
    for (const [md, name] of NATIONAL_HOLIDAYS) {
      await pool.query(`INSERT INTO hr_holidays (day, name, kind, factory_id, created_by) VALUES ($1,$2,'national',NULL,$3)
        ON CONFLICT (day, (COALESCE(factory_id, 0))) DO NOTHING`, [`${year}-${md}`, name, a.username]);
    }
    return holidayList(a, { year });
  }

  async function holidayDelete(a, id) {
    requireHr(a); mainOnly();
    const { rows: [h] } = await pool.query('DELETE FROM hr_holidays WHERE id = $1 RETURNING day', [Number(id)]);
    if (!h) throw new HttpError(404, 'Holiday not found');
    return holidayList(a, { year: dayStr(h.day).slice(0, 4) });
  }

  async function leaveTypeSave(a, b) {
    requireHr(a); mainOnly();
    let t;
    try { t = c.validateLeaveType(b); } catch (e) { throw bad(e.message); }
    await pool.query(
      `INSERT INTO hr_leave_types (code, name, paid, accrual, annual_quota, carry_forward_max, max_per_request, allow_half, balance_check, gender, sort_order, is_active, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, paid = EXCLUDED.paid, accrual = EXCLUDED.accrual, annual_quota = EXCLUDED.annual_quota,
         carry_forward_max = EXCLUDED.carry_forward_max, max_per_request = EXCLUDED.max_per_request, allow_half = EXCLUDED.allow_half,
         balance_check = EXCLUDED.balance_check, gender = EXCLUDED.gender, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active, updated_at = NOW()`,
      [t.code, t.name, t.paid, t.accrual, t.annual_quota, t.carry_forward_max, t.max_per_request, t.allow_half, t.balance_check, t.gender, t.sort_order, t.is_active]);
    return setup(a);
  }

  /* ---------- HR: punches + corrections ---------- */

  async function punchImport(a, b) {
    requireHr(a); mainOnly();
    let parsed;
    try { parsed = c.parsePunchFile(b.text); } catch (e) { throw bad(e.message); }
    const { rows: codes } = await pool.query('SELECT user_id, employee_code FROM hr_employee_profiles');
    const byCode = new Map(codes.map((r) => [lower(r.employee_code), Number(r.user_id)]));
    const unknown = new Map();
    const matched = [];
    for (const p of parsed.punches) {
      const uid = byCode.get(lower(p.code));
      if (!uid) unknown.set(p.code, (unknown.get(p.code) || 0) + 1);
      else matched.push({ ...p, user_id: uid });
    }
    const days = matched.map((p) => p.day).sort();
    const result = { ok: true, lines_read: parsed.punches.length, matched: matched.length, errors: parsed.errors.slice(0, 50), error_count: parsed.errors.length,
      unknown_codes: [...unknown.entries()].map(([code, n]) => ({ code, punches: n })).slice(0, 100),
      from: days[0] || null, to: days[days.length - 1] || null, employees: new Set(matched.map((p) => p.user_id)).size, inserted: 0, duplicates: 0 };
    if (b.dry_run !== false && b.dry_run !== 'false') return { ...result, dry_run: true };
    let inserted = 0;
    for (let i = 0; i < matched.length; i += 500) {
      const chunk = matched.slice(i, i + 500);
      const { rowCount } = await pool.query(
        `INSERT INTO hr_punches (user_id, punch_at, source, created_by)
         SELECT u, to_timestamp(ms / 1000.0), 'import', $3 FROM UNNEST($1::int[], $2::bigint[]) AS x(u, ms)
         ON CONFLICT (user_id, punch_at) DO NOTHING`, [chunk.map((p) => p.user_id), chunk.map((p) => p.ms), a.username]);
      inserted += rowCount;
    }
    return { ...result, dry_run: false, inserted, duplicates: matched.length - inserted };
  }

  async function punchManual(a, b) {
    requireHr(a); mainOnly();
    const t = await target(a, b.user, 'hr');
    const day = String(b.day || '');
    const time = c.parseTime(b.time);
    if (!c.validDay(day) || !time) throw bad('Give the date and time');
    const ms = c.fromLocalMin(c.dayStartMin(day) + c.timeMin(time));
    await pool.query(`INSERT INTO hr_punches (user_id, punch_at, source, note, created_by) VALUES ($1, to_timestamp($2 / 1000.0), 'manual', $3, $4)
      ON CONFLICT (user_id, punch_at) DO NOTHING`, [t.userId, ms, clean(b.note, 200), a.username]);
    await log(t.userId, a.username, 'Punch added', `${day} ${time}${b.note ? `: ${clean(b.note, 200)}` : ''}`);
    return monthView(a, { user: t.userId, month: day.slice(0, 7) });
  }

  async function punchDelete(a, id) {
    requireHr(a); mainOnly();
    const { rows: [p] } = await pool.query(`DELETE FROM hr_punches WHERE id = $1 AND source = 'manual' RETURNING user_id, punch_at`, [Number(id)]);
    if (!p) throw bad('Only a punch added by hand can be deleted');
    const lm = c.toLocalMin(new Date(p.punch_at).getTime());
    await log(Number(p.user_id), a.username, 'Punch deleted', `${c.dayOfMin(lm)} ${c.hhmm(lm)}`);
    return monthView(a, { user: Number(p.user_id), month: c.dayOfMin(lm).slice(0, 7) });
  }

  async function override(a, b) {
    requireHr(a); mainOnly();
    const t = await target(a, b.user, 'hr');
    const day = String(b.day || '');
    if (!c.validDay(day)) throw bad('Pick the date');
    const status = b.status ? String(b.status).toUpperCase() : null;
    if (status && !c.OVERRIDE_STATUSES.includes(status)) throw bad(`Status must be one of ${c.OVERRIDE_STATUSES.join(', ')}`);
    const inT = b.in_time || null;
    const outT = b.out_time || null;
    for (const v of [inT, outT]) if (v && !c.TIME_RE.test(v)) throw bad('Times must look like 09:00');
    if (!status && !inT && !outT) {
      await pool.query('DELETE FROM hr_attendance_overrides WHERE user_id = $1 AND day = $2', [t.userId, day]);
      await log(t.userId, a.username, 'Attendance correction removed', day);
    } else {
      const reason = clean(b.reason, 300);
      if (!reason) throw bad('Write the reason for the correction');
      await pool.query(
        `INSERT INTO hr_attendance_overrides (user_id, day, status, in_time, out_time, reason, source, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,'hr',$7,NOW())
         ON CONFLICT (user_id, day) DO UPDATE SET status = EXCLUDED.status, in_time = EXCLUDED.in_time, out_time = EXCLUDED.out_time,
           reason = EXCLUDED.reason, source = 'hr', updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [t.userId, day, status, status ? null : inT, status ? null : outT, reason, a.username]);
      await log(t.userId, a.username, 'Attendance corrected by HR', `${day}: ${status || `${inT || '?'}-${outT || '?'}`} (${reason})`);
    }
    return monthView(a, { user: t.userId, month: day.slice(0, 7) });
  }

  /* ---------- HR: leave balances ---------- */

  async function leaveAdjust(a, b) {
    requireHr(a); mainOnly();
    const t = await target(a, b.user, 'hr');
    const code = String(b.leave_code || '').toUpperCase();
    if (!(await leaveTypes()).some((x) => x.code === code)) throw bad('Pick the leave type');
    const year = Number(b.year);
    const days = Number(b.days);
    if (!Number.isInteger(year) || year < 2020 || year > 2100) throw bad('Pick the year');
    if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 300 || days * 2 !== Math.floor(days * 2)) throw bad('Days: whole or half days, not 0');
    const note = clean(b.note, 200);
    if (!note) throw bad('Write why (for example: opening balance from old records)');
    await pool.query(`INSERT INTO hr_leave_ledger (user_id, leave_code, year, days, kind, note, created_by) VALUES ($1,$2,$3,$4,'adjust',$5,$6)`,
      [t.userId, code, year, days, note, a.username]);
    await log(t.userId, a.username, 'Leave balance adjusted', `${code} ${year}: ${days > 0 ? '+' : ''}${days} (${note})`);
    return balancesView(a, { user: t.userId, year });
  }

  async function ledger(a, q) {
    const t = await target(a, q.user);
    const year = Number(q.year) || Number(c.todayIst().slice(0, 4));
    const { rows } = await pool.query(
      `SELECT id, leave_code, days::float AS days, kind, note, created_by, created_at FROM hr_leave_ledger
        WHERE user_id = $1 AND year = $2 ORDER BY created_at, id`, [t.userId, year]);
    return { ok: true, year, rows };
  }

  /**
   * Year opening for `year` (safe to run again: every entry has a unique ref):
   *   carry forward last year's balance (capped), credit yearly quotas (pro-rata for joiners),
   *   credit Factories Act EL from last year's attendance.
   */
  async function yearOpen(a, b) {
    requireHr(a); mainOnly();
    const year = Number(b.year);
    if (!Number.isInteger(year) || year < 2020 || year > 2100) throw bad('Pick the year');
    const types = (await leaveTypes()).filter((t) => t.is_active);
    const emps = await employees('COALESCE(p.is_active, TRUE) = TRUE');
    const prev = year - 1;
    const needEl = types.some((t) => t.accrual === 'factories_act');
    const lastYear = needEl ? await buildFor(emps, `${prev}-01-01`, `${prev}-12-31`) : new Map();
    const entries = [];
    for (const e of emps) {
      if (e.date_of_joining && Number(e.date_of_joining.slice(0, 4)) > year) continue;
      if (e.exit_date && e.exit_date < `${year}-01-01`) continue;
      const { rows: prevBal } = await pool.query(
        'SELECT leave_code, SUM(days)::float AS days FROM hr_leave_ledger WHERE user_id = $1 AND year = $2 GROUP BY 1', [e.user_id, prev]);
      for (const t of types) {
        if (t.gender && e.gender && t.gender !== e.gender) continue;
        const pb = (prevBal.find((r) => r.leave_code === t.code) || {}).days || 0;
        const carry = Math.min(Math.max(0, pb), Number(t.carry_forward_max) || 0);
        if (carry > 0) entries.push([e.user_id, t.code, year, carry, 'opening', `open:${year}:${t.code}:${e.user_id}:carry`, `Carried from ${prev}`]);
        if (t.accrual === 'yearly' && t.annual_quota) {
          const q = c.proRataQuota(t.annual_quota, e.date_of_joining, year);
          if (q > 0) entries.push([e.user_id, t.code, year, q, 'credit', `open:${year}:${t.code}:${e.user_id}:quota`, `Yearly quota ${year}`]);
        }
        if (t.accrual === 'factories_act') {
          const s = (lastYear.get(e.user_id) || {}).summary;
          if (s) {
            const el = c.factoriesActEl(s.present, s.present + s.paid_leave);
            if (el > 0) entries.push([e.user_id, t.code, year, el, 'credit', `open:${year}:${t.code}:${e.user_id}:fa`,
              `Factories Act: ${s.present} days worked in ${prev} (${s.present + s.paid_leave} incl. leave)`]);
          }
        }
      }
    }
    let added = 0;
    for (const en of entries) {
      const { rowCount } = await pool.query(
        `INSERT INTO hr_leave_ledger (user_id, leave_code, year, days, kind, ref, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`, [...en, a.username]);
      added += rowCount;
    }
    return { ok: true, year, employees: emps.length, entries: entries.length, added, already: entries.length - added };
  }

  /** Comp-off: credit CO for every day worked on a weekly off / holiday in `month` (safe to re-run). */
  async function compOffCredit(a, b) {
    requireHr(a); mainOnly();
    const month = monthOf(b.month);
    if (!(await leaveTypes()).some((t) => t.code === 'CO' && t.is_active)) throw bad('Comp-off (CO) leave type is not active');
    const md = c.monthDays(month);
    const emps = await employees('COALESCE(p.is_active, TRUE) = TRUE');
    const built = await buildFor(emps, md[0], md[md.length - 1]);
    let added = 0; let found = 0;
    for (const e of emps) {
      for (const d of built.get(e.user_id).days) {
        if (!d.comp_off) continue;
        found++;
        const { rowCount } = await pool.query(
          `INSERT INTO hr_leave_ledger (user_id, leave_code, year, days, kind, ref, note, created_by) VALUES ($1,'CO',$2,$3,'comp_off',$4,$5,$6)
           ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`,
          [e.user_id, Number(d.day.slice(0, 4)), d.comp_off, `co:${e.user_id}:${d.day}`, `Worked on ${d.holiday || 'weekly off'} ${d.day}`, a.username]);
        added += rowCount;
      }
    }
    return { ok: true, month, days_found: found, added };
  }

  async function musterCsv(a, q) {
    const m = await teamMuster(a, q);
    const esc = (v) => {
      const s = String(v == null ? '' : v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Code', 'Name', 'Department', 'Shift', ...m.days.map((d) => d.slice(8)), 'Present', 'Absent', 'Half days', 'Paid leave', 'LWP',
      'Weekly off', 'Holidays', 'Missed punch', 'Late marks', 'Late cut', 'OT hours', 'Payable days'];
    const lines = [head.join(',')];
    for (const r of m.rows) {
      const s = r.summary;
      lines.push([r.employee_code, r.full_name, r.department, r.shift, ...r.codes, s.present, s.absent, s.half_days, s.paid_leave, s.unpaid_leave,
        s.weekly_off, s.holidays, s.missed_punch, s.late_marks, s.late_cut, Math.round((s.ot_minutes / 60) * 10) / 10, s.payable_days].map(esc).join(','));
    }
    return { month: m.month, csv: lines.join('\r\n') };
  }

  /* ---------- plumbing ---------- */

  async function log(userId, actor, action, detail) {
    await pool.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [userId, actor, action, detail ? String(detail).slice(0, 1000) : null]).catch((err) => console.warn('[hrms-attendance] log:', err.message));
  }

  async function inTx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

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
    app.get(`${base}/attendance/month`, wrap((a, req) => monthView(a, req.query || {})));
    app.get(`${base}/attendance/team`, wrap((a, req) => teamMuster(a, req.query || {})));
    app.post(`${base}/attendance/regularize`, wrap((a, req) => regularize(a, req.body || {})));
    app.get(`${base}/regularizations`, wrap((a, req) => regList(a, req.query || {})));
    app.post(`${base}/regularizations/:id/decide`, wrap((a, req) => regDecide(a, req.params.id, req.body || {})));
    app.post(`${base}/regularizations/:id/cancel`, wrap((a, req) => regCancel(a, req.params.id)));
    app.get(`${base}/leave/types`, wrap(async () => ({ ok: true, rows: (await leaveTypes()).filter((t) => t.is_active) })));
    app.get(`${base}/leave/balances`, wrap((a, req) => balancesView(a, req.query || {})));
    app.post(`${base}/leave/apply`, wrap((a, req) => leaveApply(a, req.body || {})));
    app.get(`${base}/leave/requests`, wrap((a, req) => leaveRequests(a, req.query || {})));
    app.post(`${base}/leave/requests/:id/decide`, wrap((a, req) => leaveDecide(a, req.params.id, req.body || {})));
    app.post(`${base}/leave/requests/:id/cancel`, wrap((a, req) => leaveCancel(a, req.params.id)));
    app.get(`${base}/leave/ledger`, wrap((a, req) => ledger(a, req.query || {})));
    app.get(`${base}/approvals/count`, wrap((a) => approvalsCount(a)));
    app.get(`${base}/holidays`, wrap((a, req) => holidayList(a, req.query || {})));
  }
  // Website only, HR.
  const W = '/api/hrms';
  app.get(`${W}/attendance/setup`, wrap((a) => setup(a)));
  app.post(`${W}/attendance/shifts`, wrap((a, req) => shiftSave(a, req.body || {})));
  app.post(`${W}/attendance/assign`, wrap((a, req) => assign(a, req.body || {})));
  app.post(`${W}/attendance/policy`, wrap((a, req) => policySave(a, req.body || {})));
  app.post(`${W}/attendance/override`, wrap((a, req) => override(a, req.body || {})));
  app.post(`${W}/attendance/punches/import`, wrap((a, req) => punchImport(a, req.body || {})));
  app.post(`${W}/attendance/punches/manual`, wrap((a, req) => punchManual(a, req.body || {})));
  app.post(`${W}/attendance/punches/:id/delete`, wrap((a, req) => punchDelete(a, req.params.id)));
  app.post(`${W}/holidays`, wrap((a, req) => holidaySave(a, req.body || {})));
  app.post(`${W}/holidays/national`, wrap((a, req) => holidayNational(a, req.body || {})));
  app.post(`${W}/holidays/:id/delete`, wrap((a, req) => holidayDelete(a, req.params.id)));
  app.post(`${W}/leave/types`, wrap((a, req) => leaveTypeSave(a, req.body || {})));
  app.post(`${W}/leave/adjust`, wrap((a, req) => leaveAdjust(a, req.body || {})));
  app.post(`${W}/leave/year-open`, wrap((a, req) => yearOpen(a, req.body || {})));
  app.post(`${W}/leave/comp-off`, wrap((a, req) => compOffCredit(a, req.body || {})));
  app.get(`${W}/attendance/muster.csv`, async (req, res) => {
    try {
      const a = await actorOf(req);
      const { month, csv } = await musterCsv(a, req.query || {});
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="attendance-${month}.csv"`);
      res.end(`﻿${csv}`);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  });
  // Phase 3 payroll reads attendance through these.
  return { ready, buildFor, employees, balances, notify };
}

module.exports = { registerHrmsAttendanceRoutes, ensureAttendanceSchema, shortCode, NATIONAL_HOLIDAYS };
