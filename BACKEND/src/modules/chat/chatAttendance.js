'use strict';

// JMS Chat personal attendance tracker.
// Each person keeps their OWN diary: Present / Half day / Absent per date, with in / out time
// and a note, plus their weekly off days. Only the person can see or change their own rows.
// This is a personal record, not the HR attendance (that stays in hr.html). Not synced.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// leave = paid leave: a paid day off; not counted in attendance %, does not break the streak
const STATUSES = ['present', 'half', 'absent', 'leave'];

let schemaReady = null;
function ensureAttendanceSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS chat_attendance (
        username_lower TEXT NOT NULL,
        day DATE NOT NULL,
        status TEXT NOT NULL,
        in_time TEXT,
        out_time TEXT,
        note TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (username_lower, day)
      );
      CREATE TABLE IF NOT EXISTS chat_attendance_settings (
        username_lower TEXT PRIMARY KEY,
        weekly_off INTEGER[] NOT NULL DEFAULT '{0}',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** Today's date in IST as YYYY-MM-DD. */
function todayIst(now = Date.now()) {
  return new Date(now + 330 * 60000).toISOString().slice(0, 10);
}

/** Minutes between "HH:MM" in and out; an out before in counts as past midnight (night shift). */
function workedMinutes(inT, outT) {
  if (!TIME_RE.test(inT || '') || !TIME_RE.test(outT || '')) return 0;
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let d = m(outT) - m(inT);
  if (d < 0) d += 24 * 60;
  return d;
}

function cleanWeeklyOff(v) {
  const arr = Array.isArray(v) ? v : [];
  return [...new Set(arr.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
}

/**
 * Month summary. days in month up to today (future days not counted); weekly off days that
 * have no mark are "off"; working days with no mark are "unmarked".
 */
function summarize(month, records, weeklyOff, today) {
  const [y, mo] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const byDay = new Map(records.map((r) => [r.day, r]));
  const s = { present: 0, half: 0, absent: 0, leave: 0, off: 0, unmarked: 0, working_days: 0, minutes: 0, percent: null };
  for (let d = 1; d <= last; d++) {
    const key = `${month}-${String(d).padStart(2, '0')}`;
    if (key > today) break;
    const r = byDay.get(key);
    const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    const isOff = weeklyOff.includes(dow);
    if (r) {
      s[r.status]++;
      s.minutes += workedMinutes(r.in_time, r.out_time);
      if (!isOff) s.working_days++;
    } else if (isOff) s.off++;
    else { s.unmarked++; s.working_days++; }
  }
  const counted = s.present + s.half + s.absent;
  if (counted > 0) s.percent = Math.round(((s.present + s.half * 0.5) / counted) * 1000) / 10;
  return s;
}

/** Days in a row (back from today) marked present or half, skipping weekly offs. */
function streak(records, weeklyOff, today) {
  const byDay = new Map(records.map((r) => [r.day, r]));
  let n = 0;
  const d = new Date(`${today}T00:00:00Z`);
  for (let i = 0; i < 400; i++) {
    const key = d.toISOString().slice(0, 10);
    const r = byDay.get(key);
    if (r && (r.status === 'present' || r.status === 'half')) n++;
    else if (r && r.status === 'leave') { /* paid leave: skip */ } else if (r) break; // absent
    else if (i > 0 && !weeklyOff.includes(d.getUTCDay())) break; // unmarked working day (today is fine)
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return n;
}

function registerAttendanceRoutes(app, pool, h) {
  const { ready, fail } = h;
  const me = (req) => String(req.auth.username).toLowerCase();
  const rowOut = (r) => ({
    day: typeof r.day === 'string' ? r.day : r.day_txt, status: r.status,
    in_time: r.in_time || null, out_time: r.out_time || null, note: r.note || null,
    minutes: workedMinutes(r.in_time, r.out_time)
  });

  async function weeklyOffOf(user) {
    const { rows: [s] } = await pool.query('SELECT weekly_off FROM chat_attendance_settings WHERE username_lower = $1', [user]);
    return s ? cleanWeeklyOff(s.weekly_off) : [0];
  }

  // ?month=YYYY-MM (default this month): records, weekly off, summary, streak
  app.get('/api/chat/attendance', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureAttendanceSchema(pool);
      const today = todayIst();
      const month = MONTH_RE.test(String(req.query.month || '')) ? String(req.query.month) : today.slice(0, 7);
      const user = me(req);
      const weeklyOff = await weeklyOffOf(user);
      const { rows } = await pool.query(
        `SELECT TO_CHAR(day, 'YYYY-MM-DD') AS day_txt, status, in_time, out_time, note
           FROM chat_attendance WHERE username_lower = $1 AND TO_CHAR(day, 'YYYY-MM') = $2 ORDER BY day`, [user, month]
      );
      const records = rows.map(rowOut);
      const { rows: recent } = await pool.query(
        `SELECT TO_CHAR(day, 'YYYY-MM-DD') AS day_txt, status FROM chat_attendance
          WHERE username_lower = $1 AND day > ($2::date - 400) AND day <= $2::date`, [user, today]
      );
      const { rows: [yr] } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present,
                COUNT(*) FILTER (WHERE status = 'half')::int AS half,
                COUNT(*) FILTER (WHERE status = 'absent')::int AS absent,
                COUNT(*) FILTER (WHERE status = 'leave')::int AS leave
           FROM chat_attendance WHERE username_lower = $1 AND EXTRACT(YEAR FROM day) = $2`, [user, Number(month.slice(0, 4))]
      );
      res.json({
        ok: true, month, today, weekly_off: weeklyOff, records,
        summary: summarize(month, records, weeklyOff, today),
        streak: streak(recent.map(rowOut), weeklyOff, today),
        year: yr || { present: 0, half: 0, absent: 0, leave: 0 }
      });
    } catch (err) { fail(res, err, 'attendance'); }
  });

  // mark a day: { day, status: present|half|absent|leave, in_time?, out_time?, note? }
  app.post('/api/chat/attendance', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureAttendanceSchema(pool);
      const b = req.body || {};
      const day = String(b.day || '');
      if (!DAY_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return res.status(400).json({ ok: false, error: 'Bad date.' });
      if (day > todayIst()) return res.status(400).json({ ok: false, error: 'You cannot mark a future day.' });
      const status = String(b.status || '');
      if (!STATUSES.includes(status)) return res.status(400).json({ ok: false, error: 'Pick Present, Half day, Absent or Paid leave.' });
      const t = (v) => { const s = String(v || '').trim(); return TIME_RE.test(s) ? s : null; };
      const inT = (status === 'absent' || status === 'leave') ? null : t(b.in_time);
      const outT = (status === 'absent' || status === 'leave') ? null : t(b.out_time);
      const note = String(b.note || '').trim().slice(0, 300) || null;
      const { rows: [r] } = await pool.query(
        `INSERT INTO chat_attendance (username_lower, day, status, in_time, out_time, note) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (username_lower, day) DO UPDATE SET status = EXCLUDED.status, in_time = EXCLUDED.in_time,
           out_time = EXCLUDED.out_time, note = EXCLUDED.note, updated_at = NOW()
         RETURNING TO_CHAR(day, 'YYYY-MM-DD') AS day_txt, status, in_time, out_time, note`,
        [me(req), day, status, inT, outT, note]
      );
      res.json({ ok: true, record: rowOut(r) });
    } catch (err) { fail(res, err, 'attendance mark'); }
  });

  app.delete('/api/chat/attendance/:day', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureAttendanceSchema(pool);
      const day = String(req.params.day || '');
      if (!DAY_RE.test(day)) return res.status(400).json({ ok: false, error: 'Bad date.' });
      await pool.query('DELETE FROM chat_attendance WHERE username_lower = $1 AND day = $2', [me(req), day]);
      res.json({ ok: true });
    } catch (err) { fail(res, err, 'attendance clear'); }
  });

  // weekly off: { weekly_off: [0..6] } (0 = Sunday)
  app.post('/api/chat/attendance/settings', async (req, res) => {
    try {
      if (!(await ready(req, res))) return;
      await ensureAttendanceSchema(pool);
      const off = cleanWeeklyOff(req.body && req.body.weekly_off);
      if (off.length > 3) return res.status(400).json({ ok: false, error: 'Pick at most 3 weekly off days.' });
      await pool.query(
        `INSERT INTO chat_attendance_settings (username_lower, weekly_off) VALUES ($1, $2)
         ON CONFLICT (username_lower) DO UPDATE SET weekly_off = EXCLUDED.weekly_off, updated_at = NOW()`, [me(req), off]
      );
      res.json({ ok: true, weekly_off: off });
    } catch (err) { fail(res, err, 'attendance settings'); }
  });
}

module.exports = { ensureAttendanceSchema, registerAttendanceRoutes, __test: { summarize, streak, workedMinutes, cleanWeeklyOff, todayIst } };
