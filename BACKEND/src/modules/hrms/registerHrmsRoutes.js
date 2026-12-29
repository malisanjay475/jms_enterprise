'use strict';

/**
 * HRMS Phase 1: employee master details, KRA goals with weightage, appraisal
 * (self -> manager -> HR) and "My HR" for the JMS Chat app.
 *
 * Builds on the KRA module in ../hrPerformance (templates, assignments, daily checklist,
 * hr_employee_profiles); those tables and routes are unchanged.
 *
 * New tables (MAIN only, NOT synced to factory LOCAL servers, so bank / PAN details never
 * leave the main server; a LOCAL refuses writes here):
 *   hr_employee_details  personal + statutory details per user (DOJ, DOB, UAN, ESIC, PAN,
 *                        Aadhaar last 4 only, bank, emergency contact, exit).
 *   hr_kra_goals         goal sheet per employee per period (month / quarter / year):
 *                        target, weightage (adds up to 100), actual, manager score.
 *   hr_appraisals        one per employee per period: self review -> manager review ->
 *                        HR final (score + grade frozen at final).
 *   hr_activity          who did what, per employee (the record / history).
 *
 * Who may do what:
 *   self     sees own profile (PAN / bank masked), ticks own checklist, enters own
 *            actuals, writes the self review.
 *   manager  (hr_employee_profiles.manager_user_id) sees direct reports, sets their goal
 *            sheet, enters actuals, scores goals, writes the manager review.
 *   HR       (admin / superadmin / hr_manager) everything, incl. details and final.
 *
 * The same handlers answer:
 *   /api/hrms/...     the website (JMS session)
 *   /api/chat/hr/...  the JMS Chat app (chat session, always MAIN)
 */

const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');
const core = require('./hrmsCore');

const { clean, cleanText, lower, num, round2 } = core;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SENDER = 'JMS HR';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

const DETAIL_COLUMNS = ['date_of_joining', 'date_of_birth', 'gender', 'blood_group', 'employment_type', 'worker_skill',
  'shift_name', 'grade_band', 'confirmation_date', 'uan', 'esic_ip_no', 'pan', 'aadhaar_last4', 'bank_name',
  'bank_account', 'bank_ifsc', 'address', 'emergency_name', 'emergency_phone', 'exit_date', 'exit_reason'];

async function ensureSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_employee_details (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      date_of_joining DATE,
      date_of_birth DATE,
      gender TEXT,
      blood_group TEXT,
      employment_type TEXT,
      worker_skill TEXT,
      shift_name TEXT,
      grade_band TEXT,
      confirmation_date DATE,
      uan TEXT,
      esic_ip_no TEXT,
      pan TEXT,
      aadhaar_last4 TEXT,
      bank_name TEXT,
      bank_account TEXT,
      bank_ifsc TEXT,
      address TEXT,
      emergency_name TEXT,
      emergency_phone TEXT,
      exit_date DATE,
      exit_reason TEXT,
      updated_by TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_kra_goals (
      id SERIAL PRIMARY KEY,
      employee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_key TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      measure TEXT,
      unit TEXT,
      direction TEXT NOT NULL DEFAULT 'higher',
      target_value NUMERIC(14,2),
      weightage NUMERIC(6,2) NOT NULL DEFAULT 0,
      actual_value NUMERIC(14,2),
      self_comment TEXT,
      actual_by TEXT,
      actual_at TIMESTAMPTZ,
      manager_score NUMERIC(6,2),
      manager_comment TEXT,
      reviewed_by TEXT,
      reviewed_at TIMESTAMPTZ,
      display_order INTEGER DEFAULT 0,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_hr_kra_goals_user_period ON hr_kra_goals(employee_user_id, period_key);
    CREATE TABLE IF NOT EXISTS hr_appraisals (
      id SERIAL PRIMARY KEY,
      employee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      self_rating SMALLINT,
      self_comment TEXT,
      self_at TIMESTAMPTZ,
      manager_user TEXT,
      manager_rating SMALLINT,
      manager_comment TEXT,
      strengths TEXT,
      improvements TEXT,
      manager_at TIMESTAMPTZ,
      hr_user TEXT,
      hr_comment TEXT,
      final_at TIMESTAMPTZ,
      goals_pct NUMERIC(6,2),
      daily_pct NUMERIC(6,2),
      final_score NUMERIC(6,2),
      grade TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (employee_user_id, period_key)
    );
    CREATE TABLE IF NOT EXISTS hr_activity (
      id SERIAL PRIMARY KEY,
      employee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor TEXT,
      action TEXT NOT NULL,
      detail TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_hr_activity_user ON hr_activity(employee_user_id, created_at DESC);
  `);
}

function registerHrmsRoutes(app, pool) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      // The KRA module makes users / hr_employee_profiles; retry later if they are not there yet.
      readyPromise = ensureSchema(pool).catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms] schema (will retry on first use):', err.message));

  /* ---------------- helpers ---------------- */

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query(
      'SELECT id, username, role_code FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    const { rows: [t] } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM hr_employee_profiles WHERE manager_user_id = $1 AND COALESCE(is_active, TRUE) = TRUE', [u.id]);
    return { id: Number(u.id), username: u.username, role: lower(u.role_code), is_hr: accessEngine.hasRight(u, 'hr.manage'), team_count: t ? t.n : 0 };
  }

  const mainOnly = () => {
    if (core.isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function profile(userId) {
    const { rows: [p] } = await pool.query(
      `SELECT p.user_id, p.employee_code, p.full_name, p.department, p.designation, p.manager_user_id,
              p.email, p.phone, p.factory_id, COALESCE(p.is_active, TRUE) AS is_active, u.username,
              mp.full_name AS manager_name, mu.username AS manager_username, f.name AS factory_name
         FROM hr_employee_profiles p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN users mu ON mu.id = p.manager_user_id
         LEFT JOIN hr_employee_profiles mp ON mp.user_id = p.manager_user_id
         LEFT JOIN factories f ON f.id = p.factory_id
        WHERE p.user_id = $1 LIMIT 1`, [userId]);
    return p || null;
  }

  /** { self, manager, hr, profile } for actor `a` looking at user `userId`. */
  async function access(a, userId) {
    const p = await profile(userId);
    const self = Number(userId) === a.id;
    const manager = !!p && Number(p.manager_user_id) === a.id;
    return { self, manager, hr: a.is_hr, profile: p, any: self || manager || a.is_hr };
  }

  async function targetOf(a, raw, need = 'view') {
    const userId = raw ? Number(raw) : a.id;
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const acc = await access(a, userId);
    if (!acc.any) throw forbidden('You can only see your own HR record and your team');
    if (need === 'lead' && !(acc.hr || acc.manager)) throw forbidden('Only HR or the reporting manager can do this');
    if (need === 'hr' && !acc.hr) throw forbidden('Only HR can do this');
    if (!acc.profile) throw new HttpError(404, 'No HR profile for this user yet. HR adds it on the Employees tab.');
    return { userId, ...acc };
  }

  function periodOf(raw, fallbackType = 'month') {
    const p = core.parsePeriod(raw || core.currentPeriods()[fallbackType]);
    if (!p) throw bad('Period must look like 2026-12, 2026-Q4 or 2026');
    return p;
  }

  async function log(db, userId, actor, action, detail) {
    await db.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [userId, actor, action, detail ? String(detail).slice(0, 1000) : null]);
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

  /* ---------------- notifications (JMS Chat message from "JMS HR" + bell) ---------------- */

  let chatOk = null;
  async function chatDm(username, text) {
    if (chatOk === null) {
      const { rows: [r] } = await pool.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
      chatOk = !!(r && r.ok);
    }
    if (!chatOk) return;
    const chatSync = require('../chat/chatSync');
    const MEMBER_ID = chatSync.deterministicIdSql('chat-member', '$1::uuid', 'LOWER($2::text)');
    const key = `jms-hr|${lower(username)}`;
    let { rows: [c] } = await pool.query(
      `INSERT INTO chat_conversations (type, dm_key, title, created_by, last_message_at)
       VALUES ('direct', $1, $2, $2, NOW()) ON CONFLICT DO NOTHING RETURNING sync_id`, [key, SENDER]);
    if (!c) ({ rows: [c] } = await pool.query('SELECT sync_id FROM chat_conversations WHERE dm_key = $1 LIMIT 1', [key]));
    if (!c) return;
    for (const u of [username, SENDER]) {
      await pool.query(
        `INSERT INTO chat_members (sync_id, conversation_sync_id, username, role)
         VALUES (${MEMBER_ID}, $1, $2, 'member')
         ON CONFLICT (conversation_sync_id, (LOWER(username)))
         DO UPDATE SET left_at = NULL, updated_at = NOW() WHERE chat_members.left_at IS NOT NULL`, [c.sync_id, u]);
    }
    const { rows: [m] } = await pool.query(
      `INSERT INTO chat_messages (conversation_sync_id, sender, body, kind, meta)
       VALUES ($1, $2, $3, 'text', $4) RETURNING server_ts`,
      [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, hr: true })]);
    await pool.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
  }

  /** Fire-and-forget: a failed notification never fails the HR action. */
  function notify(usernames, text) {
    if (core.isLocal()) return;
    const seen = new Set();
    (async () => {
      for (const u of usernames) {
        const k = lower(u);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        await pool.query(
          `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
           VALUES ($1, 'HR', 'JMS HR', $2, '/hr_performance.html#my', FALSE, $3)`, [u, text.slice(0, 500), SENDER]
        ).catch((err) => console.warn('[hrms] bell:', err.message));
        await chatDm(u, text).catch((err) => console.warn('[hrms] chat:', err.message));
      }
    })();
  }

  async function hrUsernames() {
    const { rows } = await pool.query(
      `SELECT username FROM users WHERE LOWER(role_code) IN ('hr_manager') AND COALESCE(is_active, TRUE) = TRUE`);
    return rows.map((r) => r.username);
  }

  /* ---------------- scores ---------------- */

  /** Daily checklist % per user between two days: Σ score / (days updated × marks per day). */
  async function dailyMany(userIds, start, end) {
    const out = new Map();
    if (!userIds.length) return out;
    const { rows } = await pool.query(`
      WITH mx AS (
        SELECT a.employee_user_id AS u, SUM(ai.marks) AS m
          FROM hr_kra_assignments a JOIN hr_kra_assignment_items ai ON ai.assignment_id = a.id
         WHERE COALESCE(a.is_active, TRUE) = TRUE AND a.employee_user_id = ANY($1::int[])
         GROUP BY 1),
      dy AS (
        SELECT employee_user_id AS u, entry_date, SUM(score) AS s
          FROM hr_kra_daily_entries
         WHERE employee_user_id = ANY($1::int[]) AND entry_date BETWEEN $2::date AND $3::date
         GROUP BY 1, 2)
      SELECT dy.u, COUNT(*)::int AS days, SUM(dy.s) AS score, MAX(mx.m) AS maxd
        FROM dy LEFT JOIN mx ON mx.u = dy.u GROUP BY dy.u`, [userIds, start, end]);
    for (const r of rows) {
      const maxd = Number(r.maxd) || 0;
      const pct = maxd > 0 && r.days > 0 ? Math.min(100, round2((Number(r.score) / (r.days * maxd)) * 100)) : null;
      out.set(Number(r.u), { percent: pct, days_updated: r.days });
    }
    return out;
  }

  async function goalsMany(userIds, periodKeys) {
    const out = new Map();
    if (!userIds.length) return out;
    const { rows } = await pool.query(
      `SELECT id, employee_user_id, period_key, title, description, measure, unit, direction,
              target_value::float AS target_value, weightage::float AS weightage, actual_value::float AS actual_value,
              self_comment, actual_by, actual_at, manager_score::float AS manager_score, manager_comment,
              reviewed_by, reviewed_at, display_order
         FROM hr_kra_goals
        WHERE employee_user_id = ANY($1::int[]) AND period_key = ANY($2::text[])
        ORDER BY period_key, display_order, id`, [userIds, periodKeys]);
    for (const g of rows) {
      g.achievement = core.goalAchievement(g);
      const k = Number(g.employee_user_id);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(g);
    }
    return out;
  }

  async function appraisalsMany(userIds, periodKey) {
    const out = new Map();
    if (!userIds.length) return out;
    const { rows } = await pool.query(
      `SELECT id, employee_user_id, period_key, status, self_rating, self_comment, self_at, manager_user, manager_rating,
              manager_comment, strengths, improvements, manager_at, hr_user, hr_comment, final_at,
              goals_pct::float AS goals_pct, daily_pct::float AS daily_pct, final_score::float AS final_score, grade
         FROM hr_appraisals WHERE employee_user_id = ANY($1::int[]) AND period_key = $2`, [userIds, periodKey]);
    rows.forEach((r) => out.set(Number(r.employee_user_id), r));
    return out;
  }

  function scoreBlock(goals, daily, appraisal) {
    const gs = core.goalsScore(goals || []);
    const dailyPct = daily ? daily.percent : null;
    // After HR final, the frozen numbers win (later edits do not move a closed appraisal).
    if (appraisal && appraisal.status === 'final' && appraisal.final_score !== null) {
      const gr = core.grade(appraisal.final_score);
      return { goals: gs, goals_pct: appraisal.goals_pct, daily_pct: appraisal.daily_pct, days_updated: daily ? daily.days_updated : 0,
        final: appraisal.final_score, grade: appraisal.grade || gr.grade, grade_label: gr.label, frozen: true };
    }
    const fin = core.finalScore(gs.percent, dailyPct);
    const gr = core.grade(fin);
    return { goals: gs, goals_pct: gs.percent, daily_pct: dailyPct, days_updated: daily ? daily.days_updated : 0,
      final: fin, grade: gr.grade, grade_label: gr.label, frozen: false };
  }

  function appraisalView(row, userId, periodKey) {
    const r = row || { id: null, employee_user_id: userId, period_key: periodKey, status: 'open' };
    return { ...r, status_label: core.APPRAISAL_LABEL[r.status] || r.status };
  }

  async function summaryOf(userId, period) {
    const [daily, goals, appr] = await Promise.all([
      dailyMany([userId], period.start, period.end),
      goalsMany([userId], [period.key]),
      appraisalsMany([userId], period.key)
    ]);
    const g = goals.get(userId) || [];
    const ap = appr.get(userId) || null;
    return { period: { key: period.key, type: period.type, label: period.label, start: period.start, end: period.end },
      goals: g, score: scoreBlock(g, daily.get(userId), ap), appraisal: appraisalView(ap, userId, period.key) };
  }

  async function isFinal(db, userId, periodKey) {
    const { rows: [r] } = await db.query('SELECT status FROM hr_appraisals WHERE employee_user_id = $1 AND period_key = $2', [userId, periodKey]);
    return !!r && r.status === 'final';
  }

  /* ---------------- checklist (same scoring as the KRA page) ---------------- */

  async function checklist(userId, day) {
    const { rows } = await pool.query(`
      SELECT a.id AS assignment_id, t.name AS template_name, ai.id AS assignment_item_id, ai.category, ai.key_area,
             ai.responsibility, ai.measurement, ai.frequency, ai.target_value, ai.marks::float AS marks,
             ai.is_daily_activity, e.status, e.remarks, e.score::float AS score
        FROM hr_kra_assignments a
        LEFT JOIN hr_kra_templates t ON t.id = a.template_id
        JOIN hr_kra_assignment_items ai ON ai.assignment_id = a.id
        LEFT JOIN hr_kra_daily_entries e ON e.assignment_item_id = ai.id AND e.employee_user_id = a.employee_user_id AND e.entry_date = $2::date
       WHERE a.employee_user_id = $1 AND COALESCE(a.is_active, TRUE) = TRUE
         AND (a.start_date IS NULL OR a.start_date <= $2::date) AND (a.end_date IS NULL OR a.end_date >= $2::date)
       ORDER BY a.created_at DESC, ai.display_order, ai.id`, [userId, day]);
    let possible = 0; let score = 0; let done = 0; let marked = 0;
    const items = rows.map((r) => {
      possible += r.marks || 0;
      score += r.score || 0;
      if (r.status) marked += 1;
      if (r.status === 'completed') done += 1;
      return { ...r, status: r.status || null, remarks: r.remarks || '', score: r.score || 0, is_daily_activity: !!r.is_daily_activity };
    });
    return { date: day, items, score: round2(score), possible: round2(possible), done, marked, total: items.length,
      percent: possible > 0 ? round2((score / possible) * 100) : null };
  }

  /* ---------------- handlers ---------------- */

  const H = {
    async me(a, q) {
      const p = await profile(a.id);
      const cur = core.currentPeriods();
      const day = DAY_RE.test(String(q.date || '')) ? q.date : core.istToday();
      const base = { username: a.username, user_id: a.id, is_hr: a.is_hr, team_count: a.team_count, has_profile: !!p };
      if (!p) return { ok: true, me: base, periods: cur };
      const month = core.parsePeriod(cur.month);
      const keys = [cur.month, cur.quarter, cur.year];
      const [today, monthSum, goalsAll, det, hist] = await Promise.all([
        checklist(a.id, day),
        summaryOf(a.id, month),
        goalsMany([a.id], keys),
        pool.query(`SELECT ${DETAIL_COLUMNS.join(', ')} FROM hr_employee_details WHERE user_id = $1`, [a.id]),
        H.historyRows(a.id, 6)
      ]);
      const labels = Object.fromEntries(keys.map((k) => [k, core.parsePeriod(k).label]));
      const goals = (goalsAll.get(a.id) || []).map((g) => ({ ...g, period_label: labels[g.period_key] }));
      const details = core.maskDetails(dateStrings(det.rows[0]));
      return {
        ok: true,
        me: { ...base, name: p.full_name, code: p.employee_code, department: p.department, designation: p.designation,
          manager_name: p.manager_name || p.manager_username || null, factory_name: p.factory_name || null, phone: p.phone, email: p.email,
          service: core.serviceLength(details && details.date_of_joining) },
        details,
        periods: { ...cur, labels },
        today,
        month: monthSum,
        goals,
        history: hist
      };
    },

    async historyRows(userId, months) {
      const keys = core.lastMonths(core.currentPeriods().month, months);
      if (!keys.length) return [];
      const first = core.parsePeriod(keys[0]); const last = core.parsePeriod(keys[keys.length - 1]);
      const [{ rows: daily }, { rows: apprs }, goalsMap] = await Promise.all([
        pool.query(`
          WITH mx AS (SELECT SUM(ai.marks) AS m FROM hr_kra_assignments a JOIN hr_kra_assignment_items ai ON ai.assignment_id = a.id
                       WHERE COALESCE(a.is_active, TRUE) = TRUE AND a.employee_user_id = $1),
               dy AS (SELECT entry_date, SUM(score) AS s FROM hr_kra_daily_entries
                       WHERE employee_user_id = $1 AND entry_date BETWEEN $2::date AND $3::date GROUP BY 1)
          SELECT to_char(entry_date, 'YYYY-MM') AS k, COUNT(*)::int AS days, SUM(s) AS score, (SELECT m FROM mx) AS maxd
            FROM dy GROUP BY 1`, [userId, first.start, last.end]),
        pool.query(`SELECT period_key, status, final_score::float AS final_score, grade FROM hr_appraisals
                     WHERE employee_user_id = $1 AND period_key = ANY($2::text[])`, [userId, keys]),
        goalsMany([userId], keys)
      ]);
      const dm = new Map(daily.map((r) => [r.k, r]));
      const am = new Map(apprs.map((r) => [r.period_key, r]));
      const goals = goalsMap.get(userId) || [];
      return keys.map((k) => {
        const d = dm.get(k);
        const maxd = d ? Number(d.maxd) || 0 : 0;
        const dailyInfo = d && maxd > 0 ? { percent: Math.min(100, round2((Number(d.score) / (d.days * maxd)) * 100)), days_updated: d.days } : null;
        const s = scoreBlock(goals.filter((g) => g.period_key === k), dailyInfo, am.get(k));
        return { period: k, label: core.parsePeriod(k).label, daily_pct: s.daily_pct, goals_pct: s.goals_pct, final: s.final,
          grade: s.grade, appraisal: (am.get(k) || {}).status || 'open', days_updated: s.days_updated };
      });
    },

    async checklistGet(a, q) {
      const t = await targetOf(a, q.user);
      const day = DAY_RE.test(String(q.date || '')) ? q.date : core.istToday();
      return { ok: true, employee: brief(t.profile), checklist: await checklist(t.userId, day) };
    },

    async checklistSave(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user);
      if (!t.self && !t.manager && !t.hr) throw forbidden('Not allowed');
      const day = DAY_RE.test(String(b.date || '')) ? b.date : core.istToday();
      if (day > core.istToday()) throw bad('You cannot fill the checklist for a future day');
      const entries = Array.isArray(b.entries) ? b.entries.slice(0, 200) : [];
      if (!entries.length) throw bad('Nothing to save');
      await inTx(async (db) => {
        for (const e of entries) {
          const itemId = Number(e.assignment_item_id);
          if (!Number.isInteger(itemId)) continue;
          const { rows: [row] } = await db.query(
            `SELECT ai.marks, a.id AS assignment_id, a.employee_user_id FROM hr_kra_assignment_items ai
               JOIN hr_kra_assignments a ON a.id = ai.assignment_id WHERE ai.id = $1`, [itemId]);
          if (!row || Number(row.employee_user_id) !== t.userId) continue;
          const status = core.checklistStatus(e.status);
          const score = round2((Number(row.marks) || 0) * core.CHECK_FACTOR[status]);
          await db.query(
            `INSERT INTO hr_kra_daily_entries (assignment_id, assignment_item_id, employee_user_id, entry_date, status, remarks, score, updated_by, updated_at)
             VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, NOW())
             ON CONFLICT (employee_user_id, assignment_item_id, entry_date)
             DO UPDATE SET status = EXCLUDED.status, remarks = EXCLUDED.remarks, score = EXCLUDED.score,
                           updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [row.assignment_id, itemId, t.userId, day, status, clean(e.remarks, 500), score, a.username]);
        }
      });
      return { ok: true, checklist: await checklist(t.userId, day) };
    },

    async goalsGet(a, q) {
      const t = await targetOf(a, q.user);
      const period = periodOf(q.period);
      const sum = await summaryOf(t.userId, period);
      const prev = core.previousPeriod(period.key);
      const { rows: [pc] } = await pool.query('SELECT COUNT(*)::int AS n FROM hr_kra_goals WHERE employee_user_id = $1 AND period_key = $2', [t.userId, prev]);
      const locked = sum.appraisal.status === 'final';
      return { ok: true, employee: brief(t.profile), ...sum, previous_period: prev, previous_count: pc ? pc.n : 0,
        can: { edit_sheet: !locked && (t.hr || t.manager), enter_actual: !locked && (t.self || t.manager || t.hr), review: !locked && (t.hr || t.manager) } };
    },

    async goalsPrevious(a, q) {
      const t = await targetOf(a, q.user, 'lead');
      const period = periodOf(q.period);
      const prev = core.previousPeriod(period.key);
      const g = (await goalsMany([t.userId], [prev])).get(t.userId) || [];
      return { ok: true, period: prev, goals: g.map((x) => ({ title: x.title, description: x.description, measure: x.measure, unit: x.unit,
        direction: x.direction, target_value: x.target_value, weightage: x.weightage })) };
    },

    async goalsSheet(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user, 'lead');
      const period = periodOf(b.period);
      let sheet;
      try { sheet = core.validateGoalSheet(b.goals); } catch (e) { throw bad(e.message); }
      await inTx(async (db) => {
        if (await isFinal(db, t.userId, period.key)) throw bad('This period is closed (appraisal final). HR can reopen it.');
        const { rows: existing } = await db.query('SELECT id FROM hr_kra_goals WHERE employee_user_id = $1 AND period_key = $2', [t.userId, period.key]);
        const keepIds = new Set();
        for (const g of sheet.goals) {
          const own = g.id && existing.some((r) => Number(r.id) === g.id);
          if (own) {
            keepIds.add(g.id);
            await db.query(
              `UPDATE hr_kra_goals SET title = $2, description = $3, measure = $4, unit = $5, direction = $6, target_value = $7,
                      weightage = $8, display_order = $9, updated_at = NOW() WHERE id = $1`,
              [g.id, g.title, g.description, g.measure, g.unit, g.direction, g.target_value, g.weightage, g.display_order]);
          } else {
            await db.query(
              `INSERT INTO hr_kra_goals (employee_user_id, period_key, title, description, measure, unit, direction, target_value, weightage, display_order, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [t.userId, period.key, g.title, g.description, g.measure, g.unit, g.direction, g.target_value, g.weightage, g.display_order, a.username]);
          }
        }
        const drop = existing.map((r) => Number(r.id)).filter((id) => !keepIds.has(id));
        if (drop.length) await db.query('DELETE FROM hr_kra_goals WHERE id = ANY($1::int[])', [drop]);
        await log(db, t.userId, a.username, 'goals_set', `${period.label}: ${sheet.goals.length} goal(s) - ${sheet.goals.map((g) => `${g.title} (${g.weightage}%)`).join(', ')}`);
      });
      if (!t.self) notify([t.profile.username], `🎯 Your KRA goals for ${period.label} are set by ${a.username}: ${sheet.goals.length} goal(s). Open My HR in JMS Chat to see targets and enter your progress.`);
      return H.goalsGet(a, { user: t.userId, period: period.key });
    },

    async goalLoad(a, id) {
      const { rows: [g] } = await pool.query('SELECT * FROM hr_kra_goals WHERE id = $1', [Number(id)]);
      if (!g) throw new HttpError(404, 'Goal not found');
      const t = await targetOf(a, g.employee_user_id);
      if (await isFinal(pool, t.userId, g.period_key)) throw bad('This period is closed (appraisal final). HR can reopen it.');
      return { g, t };
    },

    async goalActual(a, id, b) {
      mainOnly();
      const { g, t } = await H.goalLoad(a, id);
      if (!(t.self || t.manager || t.hr)) throw forbidden('Not allowed');
      const actual = num(b.actual_value);
      if (b.actual_value !== '' && b.actual_value !== null && b.actual_value !== undefined && actual === null) throw bad('Actual must be a number');
      await pool.query('UPDATE hr_kra_goals SET actual_value = $2, self_comment = COALESCE($3, self_comment), actual_by = $4, actual_at = NOW(), updated_at = NOW() WHERE id = $1',
        [g.id, actual, cleanText(b.comment, 1000), a.username]);
      await log(pool, t.userId, a.username, 'goal_actual', `${g.title}: actual ${actual === null ? 'cleared' : actual}${g.unit ? ` ${g.unit}` : ''}`);
      return H.goalsGet(a, { user: t.userId, period: g.period_key });
    },

    async goalReview(a, id, b) {
      mainOnly();
      const { g, t } = await H.goalLoad(a, id);
      if (!(t.manager || t.hr)) throw forbidden('Only HR or the reporting manager can score a goal');
      const score = num(b.manager_score);
      if (score !== null && (score < 0 || score > core.MAX_ACHIEVEMENT)) throw bad(`Score must be 0 to ${core.MAX_ACHIEVEMENT}`);
      await pool.query('UPDATE hr_kra_goals SET manager_score = $2, manager_comment = $3, reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW() WHERE id = $1',
        [g.id, score, cleanText(b.comment, 1000), a.username]);
      await log(pool, t.userId, a.username, 'goal_review', `${g.title}: score ${score === null ? 'auto' : `${score}%`}`);
      return H.goalsGet(a, { user: t.userId, period: g.period_key });
    },

    async appraisalGet(a, q) {
      const t = await targetOf(a, q.user);
      const period = periodOf(q.period);
      const sum = await summaryOf(t.userId, period);
      const st = sum.appraisal.status;
      return { ok: true, employee: brief(t.profile), ...sum,
        can: { self: t.self && (st === 'open' || st === 'self_done'), manager: (t.manager || t.hr) && st !== 'final' && !(t.self && !t.hr),
          final: t.hr && st !== 'final', reopen: t.hr && st === 'final' } };
    },

    async upsertAppraisal(db, userId, periodKey) {
      await db.query('INSERT INTO hr_appraisals (employee_user_id, period_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, periodKey]);
      const { rows: [r] } = await db.query('SELECT * FROM hr_appraisals WHERE employee_user_id = $1 AND period_key = $2 FOR UPDATE', [userId, periodKey]);
      return r;
    },

    async appraisalSelf(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user);
      if (!t.self) throw forbidden('Only the employee writes the self review');
      const period = periodOf(b.period);
      const rating = Number(b.self_rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw bad('Give yourself a rating from 1 to 5');
      const comment = cleanText(b.self_comment, 3000);
      if (!comment) throw bad('Write a few lines about your work in this period');
      await inTx(async (db) => {
        const r = await H.upsertAppraisal(db, t.userId, period.key);
        if (r.status !== 'open' && r.status !== 'self_done') throw bad('Your manager has already reviewed this period');
        await db.query(`UPDATE hr_appraisals SET status = 'self_done', self_rating = $2, self_comment = $3, self_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [r.id, rating, comment]);
        await log(db, t.userId, a.username, 'appraisal_self', `${period.label}: self rating ${rating}/5`);
      });
      if (t.profile.manager_username) notify([t.profile.manager_username], `📝 ${t.profile.full_name} has submitted the self review for ${period.label}. Please review it in HR · KRA (or My HR in JMS Chat).`);
      return H.appraisalGet(a, { user: t.userId, period: period.key });
    },

    async appraisalManager(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user, 'lead');
      if (t.self && !t.hr) throw forbidden('You cannot review yourself');
      const period = periodOf(b.period);
      const rating = Number(b.manager_rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw bad('Give a rating from 1 to 5');
      const comment = cleanText(b.manager_comment, 3000);
      if (!comment) throw bad('Write the manager review');
      await inTx(async (db) => {
        const r = await H.upsertAppraisal(db, t.userId, period.key);
        if (r.status === 'final') throw bad('This appraisal is final. HR can reopen it.');
        await db.query(`UPDATE hr_appraisals SET status = 'manager_done', manager_user = $2, manager_rating = $3, manager_comment = $4,
                               strengths = $5, improvements = $6, manager_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [r.id, a.username, rating, comment, cleanText(b.strengths, 1500), cleanText(b.improvements, 1500)]);
        await log(db, t.userId, a.username, 'appraisal_manager', `${period.label}: manager rating ${rating}/5`);
      });
      notify([t.profile.username, ...(await hrUsernames())].filter((u) => lower(u) !== lower(a.username)),
        `✅ Manager review done for ${t.profile.full_name} (${period.label}), rating ${rating}/5.`);
      return H.appraisalGet(a, { user: t.userId, period: period.key });
    },

    async appraisalFinal(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user, 'hr');
      const period = periodOf(b.period);
      const sum = await summaryOf(t.userId, period);
      const fin = sum.score.final;
      const gr = core.grade(fin);
      await inTx(async (db) => {
        const r = await H.upsertAppraisal(db, t.userId, period.key);
        if (r.status === 'final') throw bad('Already final');
        await db.query(`UPDATE hr_appraisals SET status = 'final', hr_user = $2, hr_comment = $3, final_at = NOW(), goals_pct = $4,
                               daily_pct = $5, final_score = $6, grade = $7, updated_at = NOW() WHERE id = $1`,
        [r.id, a.username, cleanText(b.hr_comment, 2000), sum.score.goals_pct, sum.score.daily_pct, fin, gr.grade]);
        await log(db, t.userId, a.username, 'appraisal_final', `${period.label}: final ${fin === null ? '-' : `${fin}%`} grade ${gr.grade}`);
      });
      notify([t.profile.username], `🏁 Your appraisal for ${period.label} is final: score ${fin === null ? '-' : `${fin}%`}, grade ${gr.grade} (${gr.label}).`);
      return H.appraisalGet(a, { user: t.userId, period: period.key });
    },

    async appraisalReopen(a, b) {
      mainOnly();
      const t = await targetOf(a, b.user, 'hr');
      const period = periodOf(b.period);
      const { rowCount } = await pool.query(
        `UPDATE hr_appraisals SET status = 'manager_done', final_at = NULL, updated_at = NOW() WHERE employee_user_id = $1 AND period_key = $2 AND status = 'final'`,
        [t.userId, period.key]);
      if (!rowCount) throw bad('This appraisal is not final');
      await log(pool, t.userId, a.username, 'appraisal_reopen', `${period.label}: reopened${b.reason ? ` - ${clean(b.reason, 200)}` : ''}`);
      return H.appraisalGet(a, { user: t.userId, period: period.key });
    },

    async team(a, q) {
      if (!a.is_hr && !a.team_count) throw forbidden('No team to show');
      const period = periodOf(q.period);
      const params = [];
      const where = ['COALESCE(p.is_active, TRUE) = TRUE'];
      if (!a.is_hr || q.scope === 'mine') { params.push(a.id); where.push(`p.manager_user_id = $${params.length}`); }
      const dept = clean(q.department, 100);
      if (dept) { params.push(dept); where.push(`p.department = $${params.length}`); }
      const { rows } = await pool.query(
        `SELECT p.user_id, p.employee_code, p.full_name, p.department, p.designation, u.username, mp.full_name AS manager_name,
                d.date_of_joining::text AS date_of_joining, d.employment_type
           FROM hr_employee_profiles p JOIN users u ON u.id = p.user_id
           LEFT JOIN hr_employee_profiles mp ON mp.user_id = p.manager_user_id
           LEFT JOIN hr_employee_details d ON d.user_id = p.user_id
          WHERE ${where.join(' AND ')} ORDER BY p.department, p.full_name`, params);
      const ids = rows.map((r) => Number(r.user_id));
      const [daily, goals, appr, today] = await Promise.all([
        dailyMany(ids, period.start, period.end), goalsMany(ids, [period.key]), appraisalsMany(ids, period.key),
        dailyMany(ids, core.istToday(), core.istToday())
      ]);
      const list = rows.map((r) => {
        const id = Number(r.user_id);
        const ap = appr.get(id);
        const s = scoreBlock(goals.get(id) || [], daily.get(id), ap);
        return { ...r, user_id: id, daily_pct: s.daily_pct, goals_pct: s.goals_pct, final: s.final, grade: s.grade, grade_label: s.grade_label,
          days_updated: s.days_updated, goal_count: s.goals.count, goal_weight: s.goals.total_weight, goals_entered: s.goals.entered,
          appraisal: ap ? ap.status : 'open', appraisal_label: core.APPRAISAL_LABEL[ap ? ap.status : 'open'],
          today_updated: today.has(id) };
      });
      const scored = list.filter((r) => r.final !== null);
      const depts = {};
      list.forEach((r) => {
        const k = r.department || 'Unassigned';
        depts[k] = depts[k] || { department: k, employees: 0, sum: 0, n: 0 };
        depts[k].employees += 1;
        if (r.final !== null) { depts[k].sum += r.final; depts[k].n += 1; }
      });
      return { ok: true, period: { key: period.key, label: period.label, type: period.type }, rows: list,
        summary: {
          employees: list.length,
          average: scored.length ? round2(scored.reduce((s, r) => s + r.final, 0) / scored.length) : null,
          no_goals: list.filter((r) => !r.goal_count).length,
          updated_today: list.filter((r) => r.today_updated).length,
          appraisal: core.APPRAISAL_STATUSES.reduce((o, s) => ({ ...o, [s]: list.filter((r) => r.appraisal === s).length }), {}),
          grades: ['A+', 'A', 'B', 'C', 'D'].reduce((o, g) => ({ ...o, [g]: list.filter((r) => r.grade === g).length }), {}),
          departments: Object.values(depts).map((d) => ({ department: d.department, employees: d.employees, average: d.n ? round2(d.sum / d.n) : null }))
            .sort((x, y) => (y.average ?? -1) - (x.average ?? -1))
        } };
    },

    async employee(a, userId) {
      const t = await targetOf(a, userId);
      const { rows: [d] } = await pool.query(`SELECT ${DETAIL_COLUMNS.join(', ')}, updated_by, updated_at FROM hr_employee_details WHERE user_id = $1`, [t.userId]);
      const details = dateStrings(d);
      const month = core.parsePeriod(core.currentPeriods().month);
      const [sum, hist, act] = await Promise.all([
        summaryOf(t.userId, month), H.historyRows(t.userId, 12),
        pool.query('SELECT actor, action, detail, created_at FROM hr_activity WHERE employee_user_id = $1 ORDER BY created_at DESC LIMIT 60', [t.userId])
      ]);
      return { ok: true, employee: { ...t.profile, service: core.serviceLength(details && details.date_of_joining) },
        details: t.hr ? details : core.maskDetails(details), month: sum, history: hist, activity: act.rows,
        can: { edit_details: t.hr, lead: t.hr || t.manager } };
    },

    async employees(a) {
      if (!a.is_hr) throw forbidden('Only HR can see the employee master');
      const { rows } = await pool.query(
        `SELECT p.id AS profile_id, p.user_id, p.employee_code, p.full_name, p.department, p.designation, p.manager_user_id,
                p.role_code, p.email, p.phone, p.factory_id, COALESCE(p.is_active, TRUE) AS is_active, u.username,
                mp.full_name AS manager_name, f.name AS factory_name,
                d.date_of_joining::text AS date_of_joining, d.employment_type, d.worker_skill, d.uan, d.esic_ip_no,
                (d.pan IS NOT NULL) AS has_pan, (d.bank_account IS NOT NULL) AS has_bank, d.exit_date::text AS exit_date
           FROM hr_employee_profiles p JOIN users u ON u.id = p.user_id
           LEFT JOIN hr_employee_profiles mp ON mp.user_id = p.manager_user_id
           LEFT JOIN factories f ON f.id = p.factory_id
           LEFT JOIN hr_employee_details d ON d.user_id = p.user_id
          ORDER BY COALESCE(p.is_active, TRUE) DESC, p.full_name`);
      rows.forEach((r) => {
        const missing = [];
        if (!r.date_of_joining) missing.push('Joining date');
        if (!r.uan) missing.push('UAN');
        if (!r.has_pan) missing.push('PAN');
        if (!r.has_bank) missing.push('Bank');
        r.missing = missing;
        r.service = core.serviceLength(r.date_of_joining);
      });
      return { ok: true, rows,
        options: { employment_types: core.EMPLOYMENT_TYPES, worker_skills: core.WORKER_SKILLS, genders: core.GENDERS, blood_groups: core.BLOOD_GROUPS } };
    },

    async detailsSave(a, userId, b) {
      mainOnly();
      const t = await targetOf(a, userId, 'hr');
      let det;
      try { det = core.validateDetails(b || {}); } catch (e) { throw bad(e.message); }
      const keys = Object.keys(det).filter((k) => DETAIL_COLUMNS.includes(k));
      if (!keys.length) throw bad('Nothing to save');
      const cols = ['user_id', ...keys, 'updated_by'];
      const vals = [t.userId, ...keys.map((k) => det[k]), a.username];
      const sets = [...keys.map((k) => `${k} = EXCLUDED.${k}`), 'updated_by = EXCLUDED.updated_by', 'updated_at = NOW()'];
      await inTx(async (db) => {
        await db.query(`INSERT INTO hr_employee_details (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
                        ON CONFLICT (user_id) DO UPDATE SET ${sets.join(', ')}`, vals);
        // Field names only: the activity log never holds the PAN / bank numbers themselves.
        await log(db, t.userId, a.username, 'details', `Updated: ${keys.map((k) => k.replace(/_/g, ' ')).join(', ')}`);
      });
      return H.employee(a, t.userId);
    },

    async history(a, q) {
      const t = await targetOf(a, q.user);
      const [rows, act] = await Promise.all([
        H.historyRows(t.userId, Math.min(24, Math.max(3, Number(q.months) || 12))),
        pool.query('SELECT actor, action, detail, created_at FROM hr_activity WHERE employee_user_id = $1 ORDER BY created_at DESC LIMIT 60', [t.userId])
      ]);
      return { ok: true, employee: brief(t.profile), months: rows, activity: act.rows };
    }
  };

  function brief(p) {
    return p ? { user_id: Number(p.user_id), name: p.full_name, code: p.employee_code, department: p.department,
      designation: p.designation, username: p.username, manager_name: p.manager_name || null } : null;
  }

  function dateStrings(d) {
    if (!d) return null;
    const out = { ...d };
    for (const k of ['date_of_joining', 'date_of_birth', 'confirmation_date', 'exit_date']) {
      if (out[k] instanceof Date) {
        const x = out[k];
        out[k] = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
      }
    }
    return out;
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
    app.get(`${base}/me`, wrap((a, req) => H.me(a, req.query || {})));
    app.get(`${base}/checklist`, wrap((a, req) => H.checklistGet(a, req.query || {})));
    app.post(`${base}/checklist`, wrap((a, req) => H.checklistSave(a, req.body || {})));
    app.get(`${base}/goals`, wrap((a, req) => H.goalsGet(a, req.query || {})));
    app.get(`${base}/goals/previous`, wrap((a, req) => H.goalsPrevious(a, req.query || {})));
    app.post(`${base}/goals/sheet`, wrap((a, req) => H.goalsSheet(a, req.body || {})));
    app.post(`${base}/goals/:id/actual`, wrap((a, req) => H.goalActual(a, req.params.id, req.body || {})));
    app.post(`${base}/goals/:id/review`, wrap((a, req) => H.goalReview(a, req.params.id, req.body || {})));
    app.get(`${base}/appraisal`, wrap((a, req) => H.appraisalGet(a, req.query || {})));
    app.post(`${base}/appraisal/self`, wrap((a, req) => H.appraisalSelf(a, req.body || {})));
    app.post(`${base}/appraisal/manager`, wrap((a, req) => H.appraisalManager(a, req.body || {})));
    app.get(`${base}/team`, wrap((a, req) => H.team(a, req.query || {})));
    app.get(`${base}/employee/:userId`, wrap((a, req) => H.employee(a, req.params.userId)));
    app.get(`${base}/history`, wrap((a, req) => H.history(a, req.query || {})));
  }
  // HR-only, website only (bank / PAN details are not edited from the phone app).
  app.post('/api/hrms/appraisal/final', wrap((a, req) => H.appraisalFinal(a, req.body || {})));
  app.post('/api/hrms/appraisal/reopen', wrap((a, req) => H.appraisalReopen(a, req.body || {})));
  app.get('/api/hrms/employees', wrap((a) => H.employees(a)));
  app.post('/api/hrms/employee/:userId/details', wrap((a, req) => H.detailsSave(a, req.params.userId, req.body || {})));

  // Shared with hrmsExtras.js (feedback notifications) so both send as "JMS HR".
  return { notify };
}

module.exports = { registerHrmsRoutes, ensureSchema };
