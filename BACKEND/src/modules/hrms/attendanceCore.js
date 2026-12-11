'use strict';

/**
 * HRMS Phase 2: attendance and leave rules (no database here, so it is easy to test).
 *
 * Times: punches are instants (epoch ms). Everything is worked out in IST, as "local
 * minutes" = minutes since 1970-01-01 00:00 IST, so a day is simply 1440 local minutes.
 *
 * Punch -> work day ("session"):
 *   Punches are sorted; a session starts at a punch and takes every later punch within
 *   SESSION_SPAN (15 h). The session's work day is the date of the shift start nearest to
 *   its first punch (a C-shift in at 21:55 on the 10th is the 10th; its out at 06:02 on the
 *   11th stays in the same session). With "auto shift" every active shift is tried and the
 *   nearest start wins, so weekly A / B / C rotation needs no change in JMS.
 *
 * Day result (Factories Act 1948 based defaults; HR can change the numbers per shift):
 *   worked   = last punch - first punch, minus the shift break when over 5 h (s.55 rest
 *              interval after 5 hours of work).
 *   P        worked >= full_day_minutes (default 7 h)
 *   HD       worked >= half_day_minutes (default 4 h)
 *   A        less than that, or no punch on a working day (after the day is over)
 *   MP       one punch only (missed punch): unpaid until the employee regularises it
 *   WO / H   weekly off / holiday (WOW / HW when the person still worked: earns comp-off)
 *   L        approved leave (half-day leave = HL)
 *   OD       on duty (official work outside, approved): counts as present
 *   late     in after shift start + grace; early = out before shift end
 *   OT       worked beyond full_day_minutes, in whole 30-min blocks (min ot_min_minutes);
 *            over_limit when the day is above 9 h (s.51/54 daily limit).
 *
 * Leave:
 *   EL  Factories Act s.79: 1 day per 20 days worked in the previous calendar year, only
 *       when at least 240 days were worked; carry forward up to 30 days.
 *   Yearly quotas (CL / SL) are pro-rata for people who join during the year (whole
 *   months left incl. the joining month, rounded down to half days).
 *   Leave days exclude weekly offs and holidays inside the range (no sandwich rule).
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const IST_OFFSET = 330;
const SESSION_SPAN = 15 * 60;
const BREAK_AFTER = 5 * 60;
const DAILY_LIMIT = 9 * 60;
const OT_BLOCK = 30;

const STATUS_LABEL = {
  P: 'Present', HD: 'Half day', A: 'Absent', MP: 'Missed punch', WO: 'Weekly off', WOW: 'Worked on weekly off',
  H: 'Holiday', HW: 'Worked on holiday', L: 'Leave', HL: 'Half-day leave', OD: 'On duty', NA: 'Not employed',
  PENDING: 'Today', FUTURE: ''
};
const OVERRIDE_STATUSES = ['P', 'HD', 'A', 'OD', 'WO', 'H'];
const ACCRUALS = ['yearly', 'factories_act', 'earned', 'none'];

const DEFAULT_SHIFTS = [
  { code: 'GEN', name: 'General', start_time: '09:00', end_time: '17:30', break_minutes: 30, grace_minutes: 10, half_day_minutes: 240, full_day_minutes: 420 },
  { code: 'A', name: 'Shift A', start_time: '06:00', end_time: '14:00', break_minutes: 30, grace_minutes: 10, half_day_minutes: 240, full_day_minutes: 420 },
  { code: 'B', name: 'Shift B', start_time: '14:00', end_time: '22:00', break_minutes: 30, grace_minutes: 10, half_day_minutes: 240, full_day_minutes: 420 },
  { code: 'C', name: 'Shift C', start_time: '22:00', end_time: '06:00', break_minutes: 30, grace_minutes: 10, half_day_minutes: 240, full_day_minutes: 420 }
];

const DEFAULT_LEAVE_TYPES = [
  { code: 'EL', name: 'Earned leave', paid: true, accrual: 'factories_act', annual_quota: null, carry_forward_max: 30, max_per_request: null, allow_half: true, balance_check: true, gender: null, sort_order: 1 },
  { code: 'CL', name: 'Casual leave', paid: true, accrual: 'yearly', annual_quota: 7, carry_forward_max: 0, max_per_request: 3, allow_half: true, balance_check: true, gender: null, sort_order: 2 },
  { code: 'SL', name: 'Sick leave', paid: true, accrual: 'yearly', annual_quota: 7, carry_forward_max: 0, max_per_request: null, allow_half: true, balance_check: true, gender: null, sort_order: 3 },
  { code: 'CO', name: 'Comp-off', paid: true, accrual: 'earned', annual_quota: null, carry_forward_max: 0, max_per_request: null, allow_half: true, balance_check: true, gender: null, sort_order: 4 },
  { code: 'ML', name: 'Maternity leave', paid: true, accrual: 'none', annual_quota: null, carry_forward_max: 0, max_per_request: 182, allow_half: false, balance_check: false, gender: 'female', sort_order: 5 },
  { code: 'LWP', name: 'Leave without pay', paid: false, accrual: 'none', annual_quota: null, carry_forward_max: 0, max_per_request: null, allow_half: true, balance_check: false, gender: null, sort_order: 6 }
];

const DEFAULT_POLICY = { late_marks_per_half_day: 3, ot_min_minutes: 30, default_weekly_off: [0], default_shift: 'AUTO' };

/* ---------------- time helpers ---------------- */

const pad = (n) => String(n).padStart(2, '0');
const toLocalMin = (ms) => Math.floor(ms / 60000) + IST_OFFSET;
const fromLocalMin = (lm) => (lm - IST_OFFSET) * 60000;
const timeMin = (t) => (TIME_RE.test(t || '') ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
const dayStartMin = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 60000;
function dayOfMin(lm) {
  const d = new Date(Math.floor(lm / 1440) * 1440 * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
const hhmm = (lm) => `${pad(Math.floor((((lm % 1440) + 1440) % 1440) / 60))}:${pad((((lm % 1440) + 1440) % 1440) % 60)}`;
const addDays = (day, n) => dayOfMin(dayStartMin(day) + n * 1440);
const weekday = (day) => new Date(dayStartMin(day) * 60000).getUTCDay();
const todayIst = (now = Date.now()) => dayOfMin(toLocalMin(now));

function validDay(v) {
  if (!DAY_RE.test(String(v || ''))) return false;
  return dayOfMin(dayStartMin(v)) === v;
}

function monthDays(month) {
  if (!MONTH_RE.test(month || '')) return [];
  const [y, m] = month.split('-').map(Number);
  if (m < 1 || m > 12) return [];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${pad(i + 1)}`);
}

function daysBetween(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/* ---------------- shifts ---------------- */

function shiftSpan(shift) {
  const s = timeMin(shift.start_time);
  let e = timeMin(shift.end_time);
  if (s === null || e === null) return 0;
  if (e <= s) e += 1440;
  return e - s;
}

function validateShift(input) {
  const src = input || {};
  const code = String(src.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,10}$/.test(code) || code === 'AUTO') throw new Error('Shift code: 1-10 letters or digits (not AUTO)');
  const name = String(src.name || '').trim().slice(0, 60);
  if (!name) throw new Error('Give the shift a name');
  for (const k of ['start_time', 'end_time']) if (!TIME_RE.test(src[k] || '')) throw new Error(`${k.replace('_', ' ')} must look like 09:00`);
  if (src.start_time === src.end_time) throw new Error('Shift start and end cannot be the same');
  const n = (k, def, min, max) => {
    const v = src[k] === undefined || src[k] === '' || src[k] === null ? def : Number(src[k]);
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${k.replace(/_/g, ' ')} must be ${min}-${max} minutes`);
    return v;
  };
  const out = {
    code, name, start_time: src.start_time, end_time: src.end_time,
    break_minutes: n('break_minutes', 30, 0, 180), grace_minutes: n('grace_minutes', 10, 0, 120),
    half_day_minutes: n('half_day_minutes', 240, 30, 900), full_day_minutes: n('full_day_minutes', 420, 60, 960)
  };
  if (out.half_day_minutes >= out.full_day_minutes) throw new Error('Half day must be less than a full day');
  if (out.full_day_minutes > shiftSpan(out)) throw new Error('Full day cannot be longer than the shift');
  return out;
}

/** Shift start (local minute) nearest to local minute `lm` among `shifts`. */
function nearestShiftStart(lm, shifts) {
  let best = null;
  for (const sh of shifts) {
    const s = timeMin(sh.start_time);
    if (s === null) continue;
    const base = Math.floor(lm / 1440) * 1440;
    for (const k of [-1, 0, 1]) {
      const start = base + k * 1440 + s;
      const dist = Math.abs(lm - start);
      if (!best || dist < best.dist) best = { dist, start, shift: sh, day: dayOfMin(base + k * 1440) };
    }
  }
  return best;
}

/**
 * Group punches (epoch ms) into work days. `shifts` = the shift(s) to try (one = fixed, many
 * = auto). Returns Map day -> { shift, shift_start (local min), punches: [local min] }.
 */
function sessionsByDay(punchesMs, shifts) {
  const lms = [...new Set((punchesMs || []).map((ms) => toLocalMin(Number(ms))).filter(Number.isFinite))].sort((a, b) => a - b);
  const out = new Map();
  let i = 0;
  while (i < lms.length) {
    const first = lms[i];
    const group = [first];
    i++;
    while (i < lms.length && lms[i] - first < SESSION_SPAN) group.push(lms[i++]);
    const near = nearestShiftStart(first, shifts);
    if (!near) continue;
    const prev = out.get(near.day);
    if (prev) prev.punches.push(...group);
    else out.set(near.day, { shift: near.shift, shift_start: near.start, punches: group });
  }
  return out;
}

/** Worked / late / early / OT for one day's punches (local minutes) on `shift`. */
function evaluatePunches(punches, shift, shiftStart, policy = DEFAULT_POLICY) {
  const p = [...punches].sort((a, b) => a - b);
  const res = { in_min: p.length ? p[0] : null, out_min: p.length > 1 ? p[p.length - 1] : null, punch_count: p.length,
    worked_minutes: 0, late_minutes: 0, early_minutes: 0, ot_minutes: 0, over_limit: false, status: 'A' };
  if (!p.length) return res;
  const span = shiftSpan(shift);
  const late = p[0] - shiftStart;
  if (late > Number(shift.grace_minutes || 0)) res.late_minutes = late;
  if (p.length < 2 || p[p.length - 1] - p[0] < 1) { res.status = 'MP'; return res; }
  const gross = p[p.length - 1] - p[0];
  const worked = gross > BREAK_AFTER ? gross - Number(shift.break_minutes || 0) : gross;
  res.worked_minutes = Math.max(0, worked);
  const early = shiftStart + span - p[p.length - 1];
  if (early > 0) res.early_minutes = early;
  const full = Number(shift.full_day_minutes || 420);
  const half = Number(shift.half_day_minutes || 240);
  res.status = res.worked_minutes >= full ? 'P' : res.worked_minutes >= half ? 'HD' : 'A';
  const extra = res.worked_minutes - Math.max(full, span - Number(shift.break_minutes || 0));
  const otMin = Number(policy.ot_min_minutes ?? 30);
  if (extra >= Math.max(otMin, 1)) res.ot_minutes = Math.floor(extra / OT_BLOCK) * OT_BLOCK;
  res.over_limit = res.worked_minutes > DAILY_LIMIT;
  return res;
}

/* ---------------- one month for one employee ---------------- */

/**
 * ctx: {
 *   days: [YYYY-MM-DD], today, doj, exit_date,
 *   shifts: [all active shifts], assigned: shift row | null (null = auto), weekly_off: [0..6],
 *   holidays: Map day -> name, punches: [epoch ms] (cover the days +/- 1),
 *   leaves: Map day -> { code, paid, half: 'none'|'first'|'second' },
 *   overrides: Map day -> { status|null, in_time, out_time, reason, source },
 *   policy
 * }
 * Returns [{ day, status, label, present, absent, leave, leave_code, leave_paid, in, out, worked_minutes,
 *            late_minutes, early_minutes, ot_minutes, over_limit, shift, holiday, override, comp_off }]
 */
function buildDays(ctx) {
  const policy = { ...DEFAULT_POLICY, ...(ctx.policy || {}) };
  const tryShifts = ctx.assigned ? [ctx.assigned] : (ctx.shifts || []).filter((s) => s.is_active !== false);
  const sessions = sessionsByDay(ctx.punches || [], tryShifts.length ? tryShifts : DEFAULT_SHIFTS);
  const weeklyOff = new Set((ctx.weekly_off && ctx.weekly_off.length ? ctx.weekly_off : policy.default_weekly_off).map(Number));
  const today = ctx.today || todayIst();
  const fallbackShift = ctx.assigned || tryShifts[0] || DEFAULT_SHIFTS[0];
  return (ctx.days || []).map((day) => {
    const r = { day, status: 'A', present: 0, absent: 0, leave: 0, leave_code: null, leave_paid: null, in: null, out: null,
      worked_minutes: 0, late_minutes: 0, early_minutes: 0, ot_minutes: 0, over_limit: false, punch_count: 0,
      shift: null, holiday: null, override: null, comp_off: 0 };
    if ((ctx.doj && day < ctx.doj) || (ctx.exit_date && day > ctx.exit_date)) return finish(r, 'NA');
    const sess = sessions.get(day);
    const sh = sess ? sess.shift : fallbackShift;
    r.shift = sh ? sh.code : null;
    const ov = ctx.overrides && ctx.overrides.get(day);
    let ev = null;
    if (ov && (ov.in_time || ov.out_time)) {
      const base = dayStartMin(day);
      const s = timeMin(sh.start_time);
      const pts = [];
      if (ov.in_time) pts.push(base + timeMin(ov.in_time) + (s >= 18 * 60 && timeMin(ov.in_time) < 12 * 60 ? 1440 : 0));
      if (ov.out_time) {
        let o = base + timeMin(ov.out_time);
        if (pts.length && o <= pts[0]) o += 1440;
        pts.push(o);
      }
      ev = evaluatePunches(pts, sh, base + s, policy);
    } else if (sess) ev = evaluatePunches(sess.punches, sh, sess.shift_start, policy);
    if (ev) {
      r.in = ev.in_min === null ? null : hhmm(ev.in_min);
      r.out = ev.out_min === null ? null : hhmm(ev.out_min);
      Object.assign(r, { worked_minutes: ev.worked_minutes, late_minutes: ev.late_minutes, early_minutes: ev.early_minutes,
        ot_minutes: ev.ot_minutes, over_limit: ev.over_limit, punch_count: ev.punch_count });
    }
    const hol = ctx.holidays && ctx.holidays.get(day);
    const off = weeklyOff.has(weekday(day));
    const lv = ctx.leaves && ctx.leaves.get(day);
    if (hol) r.holiday = hol;
    if (ov) r.override = { status: ov.status || null, in_time: ov.in_time || null, out_time: ov.out_time || null, reason: ov.reason || null, source: ov.source || null };

    if (ov && ov.status) {
      if (ov.status === 'OD' || ov.status === 'P') { r.present = 1; return finish(r, ov.status); }
      if (ov.status === 'HD') { r.present = 0.5; r.absent = 0.5; return finish(r, 'HD'); }
      if (ov.status === 'A') { r.absent = 1; return finish(r, 'A'); }
      return finish(r, ov.status); // WO / H set by HR
    }
    if (lv && lv.half === 'none') {
      Object.assign(r, { leave: 1, leave_code: lv.code, leave_paid: !!lv.paid });
      return finish(r, 'L');
    }
    const worked = ev && (ev.status === 'P' || ev.status === 'HD');
    if (hol || off) {
      if (worked) { r.comp_off = ev.status === 'P' ? 1 : 0.5; return finish(r, hol ? 'HW' : 'WOW'); }
      return finish(r, hol ? 'H' : 'WO');
    }
    if (lv) {
      Object.assign(r, { leave: 0.5, leave_code: lv.code, leave_paid: !!lv.paid });
      if (ev && (ev.status === 'P' || ev.status === 'HD')) r.present = 0.5;
      else if (day < today) r.absent = 0.5;
      return finish(r, 'HL');
    }
    if (ev && ev.status === 'P') { r.present = 1; return finish(r, 'P'); }
    if (ev && ev.status === 'HD') { r.present = 0.5; r.absent = 0.5; return finish(r, 'HD'); }
    if (day > today) return finish(r, 'FUTURE');
    if (day === today) return finish(r, ev && ev.status === 'MP' ? 'MP' : 'PENDING');
    r.absent = 1;
    return finish(r, ev && ev.status === 'MP' ? 'MP' : 'A');
  });
}

function finish(r, status) {
  r.status = status;
  r.label = STATUS_LABEL[status] || status;
  return r;
}

/** Month totals; late marks beyond the policy cut half days. */
function summarizeDays(days, policy = DEFAULT_POLICY) {
  const s = { present: 0, absent: 0, half_days: 0, paid_leave: 0, unpaid_leave: 0, weekly_off: 0, holidays: 0, missed_punch: 0,
    late_marks: 0, late_cut: 0, ot_minutes: 0, worked_minutes: 0, comp_off_earned: 0, over_limit_days: 0,
    calendar_days: 0, payable_days: 0, leave_by_code: {} };
  for (const d of days) {
    if (d.status === 'NA' || d.status === 'FUTURE') continue;
    s.calendar_days++;
    s.present += d.present;
    s.absent += d.absent;
    if (d.status === 'HD') s.half_days++;
    if (d.status === 'MP') s.missed_punch++;
    if (d.status === 'WO' || d.status === 'WOW') s.weekly_off++;
    if (d.status === 'H' || d.status === 'HW') s.holidays++;
    if (d.leave) {
      if (d.leave_paid) s.paid_leave += d.leave; else s.unpaid_leave += d.leave;
      s.leave_by_code[d.leave_code] = (s.leave_by_code[d.leave_code] || 0) + d.leave;
    }
    if (d.late_minutes > 0 && (d.present > 0 || d.status === 'MP')) s.late_marks++;
    s.ot_minutes += d.ot_minutes || 0;
    s.worked_minutes += d.worked_minutes || 0;
    s.comp_off_earned += d.comp_off || 0;
    if (d.over_limit) s.over_limit_days++;
  }
  const per = Number(policy.late_marks_per_half_day ?? DEFAULT_POLICY.late_marks_per_half_day);
  if (per > 0) s.late_cut = Math.floor(s.late_marks / per) * 0.5;
  // Paid days: everything except absences, unpaid leave and the late cut. PENDING (today) counts as paid.
  s.payable_days = Math.max(0, s.calendar_days - s.absent - s.unpaid_leave - s.late_cut);
  s.attendance_pct = s.present + s.absent > 0 ? Math.round((s.present / (s.present + s.absent)) * 1000) / 10 : null;
  return s;
}

/* ---------------- punch import ---------------- */

/** "10/12/2026", "10-12-2026", "2026-12-10", "10.12.2026" -> "2026-12-10" (day first). */
function parseDate(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return fmt(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return fmt(m[3], m[2], m[1]);
  m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{4})$/);
  if (m) {
    const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
    if (mi >= 0) return fmt(m[3], mi + 1, m[1]);
  }
  return null;
  function fmt(y, mo, d) {
    const day = `${y}-${pad(Number(mo))}-${pad(Number(d))}`;
    return validDay(day) ? day : null;
  }
}

function parseTime(v) {
  const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2]);
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    const pm = m[4].toLowerCase() === 'pm';
    if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12;
  }
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

function splitCsv(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t' || c === ';') { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse a biometric export: one punch per line, "code, date time" or "code, date, time"
 * (comma, tab or semicolon). Header / blank lines are skipped. Returns
 * { punches: [{ line, code, day, time, ms }], errors: [{ line, text, error }] }.
 */
function parsePunchFile(text, maxLines = 50000) {
  const punches = [];
  const errors = [];
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  if (lines.length > maxLines) throw new Error(`File has more than ${maxLines} lines; split it by month`);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    if (!raw.trim()) return;
    const cols = splitCsv(raw).filter((c, i, arr) => c !== '' || i < arr.length - 1);
    if (cols.length < 2) { errors.push({ line, text: raw.slice(0, 80), error: 'Need employee code and date-time' }); return; }
    const code = cols[0].trim();
    let day = null;
    let time = null;
    if (cols.length >= 3) { day = parseDate(cols[1]); time = parseTime(cols[2]); }
    if (!day || !time) {
      const dt = cols[1].trim().split(/[ T]+/);
      day = parseDate(dt[0]);
      time = parseTime(dt.slice(1).join(' '));
    }
    if (!day || !time) {
      if (idx === 0 || !/\d/.test(raw)) return; // header row (first line, or a line with no digits)
      errors.push({ line, text: raw.slice(0, 80), error: 'Could not read the date / time' });
      return;
    }
    if (!code) { errors.push({ line, text: raw.slice(0, 80), error: 'Employee code missing' }); return; }
    punches.push({ line, code, day, time, ms: fromLocalMin(dayStartMin(day) + timeMin(time)) });
  });
  return { punches, errors };
}

/* ---------------- leave ---------------- */

const roundHalfDown = (n) => Math.floor(Number(n) * 2) / 2;

/** Number of leave days a request takes: working days only (weekly offs / holidays skipped). */
function leaveDays({ from, to, half = 'none' }, isOffDay) {
  if (!validDay(from) || !validDay(to) || to < from) return 0;
  if (half && half !== 'none') return from === to && !isOffDay(from) ? 0.5 : 0;
  return daysBetween(from, to).filter((d) => !isOffDay(d)).length;
}

function validateLeaveRequest(input, type, today) {
  const src = input || {};
  const from = String(src.from_day || '').trim();
  const to = String(src.to_day || src.from_day || '').trim();
  const half = ['first', 'second'].includes(src.half) ? src.half : 'none';
  if (!type || type.is_active === false) throw new Error('Pick a leave type');
  if (!validDay(from) || !validDay(to)) throw new Error('Pick the leave dates');
  if (to < from) throw new Error('"To" date is before "From" date');
  if (from.slice(0, 4) !== to.slice(0, 4)) throw new Error('Leave cannot cross the year end; apply in two parts');
  if (daysBetween(from, to).length > 200) throw new Error('Leave range is too long');
  if (half !== 'none' && from !== to) throw new Error('Half-day leave is for one date only');
  if (half !== 'none' && !type.allow_half) throw new Error(`${type.name} cannot be taken as a half day`);
  if (today && from < addDays(today, -60)) throw new Error('Leave older than 60 days cannot be applied; ask HR');
  const reason = String(src.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
  if (!reason) throw new Error('Write a short reason');
  return { from, to, half, reason };
}

/**
 * Factories Act s.79: 1 day per 20 days worked in the previous year, only when at least 240
 * days count. Leave taken counts towards the 240 (`eligibleDays`) but earns no leave itself.
 */
function factoriesActEl(daysWorked, eligibleDays = daysWorked) {
  const d = Number(daysWorked) || 0;
  return (Number(eligibleDays) || 0) >= 240 ? Math.floor(d / 20) : 0;
}

/** Yearly quota for someone who joined during `year` (from the joining month on). */
function proRataQuota(quota, doj, year) {
  const q = Number(quota) || 0;
  if (!doj || Number(doj.slice(0, 4)) < Number(year)) return q;
  if (Number(doj.slice(0, 4)) > Number(year)) return 0;
  const monthsLeft = 12 - Number(doj.slice(5, 7)) + 1;
  return roundHalfDown((q * monthsLeft) / 12);
}

function validateLeaveType(input) {
  const src = input || {};
  const code = String(src.code || '').trim().toUpperCase();
  if (!/^[A-Z]{1,6}$/.test(code)) throw new Error('Leave code: 1-6 letters');
  const name = String(src.name || '').trim().slice(0, 60);
  if (!name) throw new Error('Give the leave type a name');
  const accrual = ACCRUALS.includes(src.accrual) ? src.accrual : 'none';
  const numOrNull = (k, max) => {
    if (src[k] === null || src[k] === undefined || src[k] === '') return null;
    const v = Number(src[k]);
    if (!Number.isFinite(v) || v < 0 || v > max || v * 2 !== Math.floor(v * 2)) throw new Error(`${k.replace(/_/g, ' ')} must be 0-${max} (whole or half days)`);
    return v;
  };
  const out = {
    code, name, paid: src.paid !== false && src.paid !== 'false', accrual,
    annual_quota: numOrNull('annual_quota', 60), carry_forward_max: numOrNull('carry_forward_max', 300) || 0,
    max_per_request: numOrNull('max_per_request', 200), allow_half: src.allow_half !== false && src.allow_half !== 'false',
    balance_check: src.balance_check !== false && src.balance_check !== 'false',
    gender: src.gender === 'female' || src.gender === 'male' ? src.gender : null,
    sort_order: Number.isInteger(Number(src.sort_order)) ? Number(src.sort_order) : 50,
    is_active: src.is_active !== false && src.is_active !== 'false'
  };
  if (accrual === 'yearly' && !out.annual_quota) throw new Error('A yearly leave needs the days per year');
  return out;
}

module.exports = {
  DAY_RE, MONTH_RE, TIME_RE, STATUS_LABEL, OVERRIDE_STATUSES, ACCRUALS, DEFAULT_SHIFTS, DEFAULT_LEAVE_TYPES, DEFAULT_POLICY,
  SESSION_SPAN, toLocalMin, fromLocalMin, timeMin, dayStartMin, dayOfMin, hhmm, addDays, weekday, todayIst, validDay,
  monthDays, daysBetween, shiftSpan, validateShift, nearestShiftStart, sessionsByDay, evaluatePunches, buildDays,
  summarizeDays, parseDate, parseTime, parsePunchFile, leaveDays, validateLeaveRequest, factoriesActEl, proRataQuota,
  validateLeaveType, roundHalfDown
};
