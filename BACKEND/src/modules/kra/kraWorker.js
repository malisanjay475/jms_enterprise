'use strict';

/**
 * KRA reminders (MAIN only, one worker at a time, every 5 minutes):
 *  - at each person's reminder time (default 18:00 IST, Monday..Saturday): today not submitted
 *    -> "fill your KRA" (Saturday adds the weekly rows, the last 3 days add the monthly rows);
 *  - 10:00 IST: reviewers with entries waiting more than a day -> "please review";
 *  - 1st..5th of a month, 10:00 IST: reviewers whose people's last month is not closed yet.
 * hr_kra_reminder_done makes each message go once a day.
 */

const C = require('./kraCore');
const notify = require('./kraNotify');

const LOCK = 'jms_kra_worker';
const EVERY_MS = 5 * 60 * 1000;
let poolRef = null;
let timer = null;
let running = false;

async function once(db, username, day, kind) {
  const { rowCount } = await db.query(
    'INSERT INTO hr_kra_reminder_done (username, remind_date, kind) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING',
    [username, day, kind]);
  return rowCount > 0;
}

const hm = (s) => { const m = String(s || '18:00').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : 18 * 60; };

async function remindFill(db, today, now) {
  if (C.dow(today) === 0) return;
  const { rows } = await db.query(
    `SELECT a.id, a.reminder_time, u.username,
            EXISTS (SELECT 1 FROM hr_kra_day_logs l WHERE l.employee_user_id = a.employee_user_id AND l.log_date = $1::date AND l.state = 'submitted') AS done
       FROM hr_kra_assignments a JOIN users u ON u.id = a.employee_user_id
      WHERE a.kra_online AND COALESCE(a.is_active, TRUE) AND COALESCE(u.is_active, TRUE)
        AND a.start_date <= $1::date AND (a.end_date IS NULL OR a.end_date >= $1::date)`, [today]);
  for (const r of rows) {
    if (r.done || now < hm(r.reminder_time)) continue;
    if (!(await once(db, r.username, today, 'fill'))) continue;
    const extra = [];
    if (C.dow(today) === 6) extra.push('this week’s weekly rows');
    if (today >= C.addDays(C.monthEnd(today), -2)) extra.push('this month’s monthly rows');
    await notify.send(db, [r.username], 'Fill your KRA',
      `⏰ Please fill today's KRA${extra.length ? ` and ${extra.join(' and ')}` : ''} before you leave.`);
  }
}

async function remindReview(db, today, now) {
  if (now < 10 * 60) return;
  const { rows } = await db.query(
    `SELECT ru.username, COUNT(*)::int AS n
       FROM hr_kra_daily_entries e
       JOIN hr_kra_assignments a ON a.id = e.assignment_id AND a.kra_online
       JOIN users ru ON ru.id = a.reviewer_user_id
      WHERE e.entry_state = 'submitted' AND e.submitted_at < NOW() - INTERVAL '20 hours'
      GROUP BY ru.username`);
  for (const r of rows) {
    if (!(await once(db, r.username, today, 'review'))) continue;
    await notify.send(db, [r.username], 'KRA to review', `📝 ${r.n} KRA ${r.n === 1 ? 'entry is' : 'entries are'} waiting for your review.`, '/kra.html#review');
  }
  if (Number(today.slice(8, 10)) <= 5) {
    const prev = C.addDays(C.monthStart(today), -1).slice(0, 7);
    const { rows: open } = await db.query(
      `SELECT ru.username, COUNT(*)::int AS n
         FROM hr_kra_assignments a
         JOIN users ru ON ru.id = a.reviewer_user_id
         LEFT JOIN hr_kra_month_results m ON m.assignment_id = a.id AND m.month = ($1 || '-01')::date
        WHERE a.kra_online AND COALESCE(a.is_active, TRUE)
          AND a.start_date <= (($1 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')
          AND (a.end_date IS NULL OR a.end_date >= ($1 || '-01')::date)
          AND COALESCE(m.state, 'open') = 'open'
        GROUP BY ru.username`, [prev]);
    for (const r of open) {
      if (!(await once(db, r.username, today, 'month_close'))) continue;
      await notify.send(db, [r.username], 'Close last month’s KRA',
        `📅 ${prev}: ${r.n} KRA ${r.n === 1 ? 'sheet is' : 'sheets are'} not closed yet. Review and close the month so it goes for approval.`, '/kra.html#team');
    }
  }
}

async function runOnce() {
  if (running || !poolRef || notify.isLocal()) return;
  running = true;
  let client;
  try {
    client = await poolRef.connect();
    const { rows: [l] } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK]);
    if (!l.ok) return;
    try {
      await C.ensureSchema(poolRef);
      const today = C.todayIst();
      const now = C.minuteOfDayIst();
      await remindFill(client, today, now);
      await remindReview(client, today, now);
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK]).catch(() => {});
    }
  } catch (err) {
    if (!/not ready yet/.test(err.message)) console.warn('[kra] worker:', err.message);
  } finally {
    if (client) client.release();
    running = false;
  }
}

function start(pool) {
  poolRef = pool;
  if (notify.isLocal() || timer || process.env.KRA_WORKER === '0') return;
  timer = setInterval(runOnce, EVERY_MS);
  if (timer.unref) timer.unref();
  const first = setTimeout(runOnce, 60000);
  if (first.unref) first.unref();
}

module.exports = { start, runOnce };
