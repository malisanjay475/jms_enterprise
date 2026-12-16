'use strict';

/**
 * KRA online (PUBLIC/kra.html). Builds on the HR Performance KRA tables
 * (hr_kra_templates / _template_items / _assignments / _assignment_items / _daily_entries)
 * and adds what the Joyo KRA Check List needs:
 *
 *  - rows with an input type (count, percent, auto, manager, file, check, behaviour),
 *    a numeric target with a direction (>=, <=, =) and a frequency (daily / weekly / monthly);
 *  - one entry per row per period: hr_kra_daily_entries.entry_date holds the period start
 *    (the day, the Monday of the week, or the 1st of the month), so the existing unique key
 *    (employee_user_id, assignment_item_id, entry_date) still holds;
 *  - employee submits -> reviewer approves (marks) or returns -> approver approves the month;
 *  - proof files, "what I did today", daily behaviour stars, month results, audit trail.
 *
 * Only templates with a `code` (new style) are used here; the old HR Performance page keeps
 * working on its own templates. The new tables are MAIN only (not in the sync list).
 *
 * Periods: a week is Monday..Sunday and belongs to the month its Saturday falls in
 * (Saturday is the weekly submit day). Sunday is the weekly off for daily rows.
 */

const LOCK_KEY = 'kra_online_schema';

const INPUT_TYPES = ['count', 'percent', 'auto', 'manager', 'file', 'check', 'behaviour'];
const FREQUENCIES = ['daily', 'weekly', 'monthly'];
const TARGET_OPS = ['>=', '<=', '='];
const SCORINGS = ['linear', 'all_or_nothing'];
const BEHAVIOURS = [
  { key: 'discipline', label: 'Discipline' },
  { key: 'communication', label: 'Communication' },
  { key: 'problem_solving', label: 'Problem Solving' },
  { key: 'ownership', label: 'Ownership' }
];
const CHECK_FACTOR = { completed: 1, partial: 0.5, not_done: 0 };

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------------------------------------------------------------- dates (YYYY-MM-DD, UTC maths)
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fmtDay = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return fmtDay(d); };
const dow = (s) => toDate(s).getUTCDay(); // 0 = Sunday
const todayIst = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
const minuteOfDayIst = (now = new Date()) => { const d = new Date(now.getTime() + 330 * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const monthStart = (s) => `${String(s).slice(0, 7)}-01`;
const monthEnd = (s) => { const d = toDate(monthStart(s)); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return fmtDay(d); };
const isMonth = (s) => /^\d{4}-\d{2}$/.test(String(s || ''));
const mondayOf = (s) => addDays(s, -((dow(s) + 6) % 7));
const minDay = (a, b) => (a <= b ? a : b);
const maxDay = (a, b) => (a >= b ? a : b);

/** Period that contains `day` for a frequency. */
function periodOf(freq, day) {
  if (freq === 'weekly') {
    const start = mondayOf(day);
    const end = addDays(start, 6);
    return { type: 'week', start, end, month: monthStart(addDays(start, 5)) };
  }
  if (freq === 'monthly') return { type: 'month', start: monthStart(day), end: monthEnd(day), month: monthStart(day) };
  return { type: 'day', start: day, end: day, month: monthStart(day) };
}

/**
 * Periods of one frequency that count in a month for an assignment (start..end) and are
 * due by `cutoff` (today). A period whose end has not come yet counts only if `includeOpen`.
 */
function periodsInMonth(freq, month, assignStart, assignEnd, cutoff, includeOpen = false) {
  const mS = monthStart(month);
  const mE = monthEnd(month);
  const aS = assignStart || '1900-01-01';
  const aE = assignEnd || '2999-12-31';
  const out = [];
  if (freq === 'daily') {
    for (let d = maxDay(mS, aS); d <= minDay(mE, aE); d = addDays(d, 1)) {
      if (dow(d) === 0) continue;
      if (d > cutoff) break;
      out.push({ start: d, end: d, open: d === cutoff });
    }
  } else if (freq === 'weekly') {
    // Saturdays in the month
    let sat = addDays(mS, (6 - dow(mS) + 7) % 7);
    for (; sat <= mE; sat = addDays(sat, 7)) {
      const mon = addDays(sat, -5);
      const sun = addDays(sat, 1);
      if (sat < aS || mon > aE) continue;
      if (mon > cutoff) break;
      const open = sat > cutoff;
      if (open && !includeOpen) continue;
      out.push({ start: mon, end: sun, open });
    }
  } else if (mS <= minDay(cutoff, aE) && mE >= aS) {
    const open = mE > cutoff;
    if (!open || includeOpen) out.push({ start: mS, end: mE, open });
  }
  return out;
}

// ---------------------------------------------------------------- scoring
/**
 * Achievement factor 0..1 for one entry, or null when it cannot be worked out yet
 * (manager-marked rows, an auto row with nothing to measure, no value typed).
 */
function factorFor(item, entry) {
  if (!entry) return null;
  const type = item.input_type || 'check';
  if (type === 'check') return CHECK_FACTOR[entry.status] ?? 0;
  if (type === 'manager' || type === 'behaviour') return null;
  if (type === 'file') return entry.file_count > 0 ? 1 : 0;
  const value = type === 'auto' ? num(entry.auto_value) : num(entry.actual_num);
  if (value === null) return null;
  const target = num(item.target_num);
  if (target === null) return value > 0 ? 1 : 0;
  const op = item.target_op || '>=';
  let met;
  let f;
  if (op === '<=') {
    met = value <= target;
    if (met) f = 1;
    else if (target <= 0) f = 0;
    else f = Math.max(0, 1 - (value - target) / target); // 0 at twice the limit
  } else if (op === '=') {
    met = Math.abs(value - target) < 1e-9;
    f = met ? 1 : 0;
  } else {
    met = value >= target;
    f = target <= 0 ? 1 : Math.min(1, Math.max(0, value / target));
  }
  if (item.scoring === 'all_or_nothing') return met ? 1 : 0;
  return Math.round(f * 10000) / 10000;
}

const suggestedMarks = (item, entry) => {
  const f = factorFor(item, entry);
  return f === null ? null : round2(f * (Number(item.marks) || 0));
};

/** The marks an entry stands at: the reviewer's, else the suggestion. */
function entryMarks(item, entry) {
  if (!entry) return null;
  if (num(entry.marks_awarded) !== null && ['approved', 'locked'].includes(entry.entry_state)) return num(entry.marks_awarded);
  const s = suggestedMarks(item, entry);
  return s;
}

function targetText(item) {
  if (item.target_value) return item.target_value;
  const t = num(item.target_num);
  if (t === null) return '';
  const op = item.target_op === '<=' ? '≤' : item.target_op === '=' ? '=' : '≥';
  const unit = item.target_unit === '%' ? '%' : item.target_unit ? ` ${item.target_unit}` : '';
  return `${op} ${t}${unit}`;
}

// ---------------------------------------------------------------- schema
async function ensureSchema(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK_KEY]);
    const { rows: [r] } = await client.query("SELECT to_regclass('public.hr_kra_daily_entries') IS NOT NULL AS ok");
    if (!r.ok) throw new Error('HR KRA tables are not ready yet; try again in a minute');
    await client.query(`
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS code TEXT;
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS parent_template_id INTEGER;
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'active';
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS total_marks NUMERIC(10,2) NOT NULL DEFAULT 100;
      ALTER TABLE hr_kra_templates ADD COLUMN IF NOT EXISTS role_title TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_kra_templates_code_version ON hr_kra_templates (code, version) WHERE code IS NOT NULL;
    `);
    for (const t of ['hr_kra_template_items', 'hr_kra_assignment_items']) {
      await client.query(`
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS section TEXT;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS sno TEXT;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS input_type TEXT NOT NULL DEFAULT 'check';
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS target_op TEXT;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS target_num NUMERIC(14,4);
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS target_unit TEXT;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS auto_source TEXT;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS scoring TEXT NOT NULL DEFAULT 'linear';
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS needs_proof BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS behaviour_key TEXT;
      `);
    }
    await client.query(`
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS template_version INTEGER;
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS reviewer_user_id INTEGER;
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS approver_user_id INTEGER;
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS reminder_time TEXT NOT NULL DEFAULT '18:00';
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS lock_after_days INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE hr_kra_assignments ADD COLUMN IF NOT EXISTS kra_online BOOLEAN NOT NULL DEFAULT FALSE;

      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS period_type TEXT NOT NULL DEFAULT 'day';
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS actual_num NUMERIC(14,4);
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS auto_value NUMERIC(14,4);
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS auto_detail JSONB;
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS marks_suggested NUMERIC(10,2);
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS marks_awarded NUMERIC(10,2);
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS self_note TEXT;
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS entry_state TEXT NOT NULL DEFAULT 'draft';
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
      ALTER TABLE hr_kra_daily_entries ADD COLUMN IF NOT EXISTS review_note TEXT;
      CREATE INDEX IF NOT EXISTS idx_hr_kra_entries_state ON hr_kra_daily_entries (entry_state, submitted_at);

      CREATE TABLE IF NOT EXISTS hr_kra_day_logs (
        id SERIAL PRIMARY KEY,
        employee_user_id INTEGER NOT NULL,
        log_date DATE NOT NULL,
        work_done TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'draft',
        submitted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (employee_user_id, log_date)
      );
      CREATE TABLE IF NOT EXISTS hr_kra_entry_files (
        id SERIAL PRIMARY KEY,
        entry_id INTEGER NOT NULL REFERENCES hr_kra_daily_entries(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content BYTEA NOT NULL,
        uploaded_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_hr_kra_entry_files_entry ON hr_kra_entry_files (entry_id);
      CREATE TABLE IF NOT EXISTS hr_kra_behaviour_ratings (
        id SERIAL PRIMARY KEY,
        employee_user_id INTEGER NOT NULL,
        rating_date DATE NOT NULL,
        behaviour_key TEXT NOT NULL,
        stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
        note TEXT,
        rated_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (employee_user_id, rating_date, behaviour_key)
      );
      CREATE TABLE IF NOT EXISTS hr_kra_month_results (
        id SERIAL PRIMARY KEY,
        assignment_id INTEGER NOT NULL,
        employee_user_id INTEGER NOT NULL,
        month DATE NOT NULL,
        section_marks JSONB,
        total_marks NUMERIC(10,2),
        fill_rate_pct NUMERIC(6,2),
        state TEXT NOT NULL DEFAULT 'open',
        reviewed_by TEXT, reviewed_at TIMESTAMPTZ, review_note TEXT,
        approved_by TEXT, approved_at TIMESTAMPTZ, approver_note TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (assignment_id, month)
      );
      CREATE TABLE IF NOT EXISTS hr_kra_events (
        id SERIAL PRIMARY KEY,
        employee_user_id INTEGER,
        entry_id INTEGER,
        assignment_id INTEGER,
        month DATE,
        kind TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        note TEXT,
        by_user TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_hr_kra_events_emp ON hr_kra_events (employee_user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS hr_kra_unlocks (
        id SERIAL PRIMARY KEY,
        assignment_id INTEGER NOT NULL,
        period_type TEXT NOT NULL,
        period_start DATE NOT NULL,
        open_until DATE NOT NULL,
        reason TEXT,
        granted_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (assignment_id, period_type, period_start)
      );
      CREATE TABLE IF NOT EXISTS hr_kra_reminder_done (
        username TEXT NOT NULL,
        remind_date DATE NOT NULL,
        kind TEXT NOT NULL,
        done_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (username, remind_date, kind)
      );
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Where an unfilled period stands today.
 *  'open'   - the period is still running
 *  'before' - its fill window closed before the KRA was given (never counted)
 *  'due'    - closed, but it can still be filled (inside the lock days or a late fill the reviewer allowed)
 *  'missed' - the fill window is over: 0 marks
 */
function periodStatus(period, { today, lockDays, assignedOn, unlockUntil }) {
  if (period.open) return 'open';
  const windowEnd = addDays(period.end, Number(lockDays) || 0);
  if (unlockUntil && unlockUntil >= today) return 'due';
  if (assignedOn && windowEnd < assignedOn) return 'before';
  if (today <= windowEnd) return 'due';
  return 'missed';
}

/** IST calendar day of a timestamp. */
const istDay = (ts) => (ts ? todayIst(new Date(ts)) : null);

module.exports = {
  periodStatus, istDay,
  INPUT_TYPES, FREQUENCIES, TARGET_OPS, SCORINGS, BEHAVIOURS, CHECK_FACTOR,
  lower, num, round2,
  isDay, isMonth, addDays, dow, todayIst, minuteOfDayIst, monthStart, monthEnd, mondayOf, minDay, maxDay,
  periodOf, periodsInMonth, factorFor, suggestedMarks, entryMarks, targetText,
  ensureSchema
};
