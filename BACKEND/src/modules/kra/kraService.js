'use strict';

const accessEngine = require('../access/accessEngine');
const C = require('./kraCore');
const { autoValue, SOURCES } = require('./kraAuto');
const { IT_TEAM_TEMPLATES } = require('./kraSeeds');
const notify = require('./kraNotify');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m || 'You do not have access to this');
const notFound = (m) => new HttpError(404, m || 'Not found');

const ITEM_COLS = `id, section, sno, item_type, category, key_area, responsibility, measurement, frequency, target_value,
  target_op, target_num, target_unit, input_type, auto_source, scoring, needs_proof, behaviour_key, marks,
  display_order, is_daily_activity`;
const MAX_FILE_BYTES = 3 * 1024 * 1024;
const FILE_TYPES = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/plain': 'txt', 'text/csv': 'csv'
};

function createKraService(pool) {
  const q = async (text, params) => (await pool.query(text, params)).rows;
  const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;

  // ------------------------------------------------------------ people + rights
  async function loadActor(username) {
    if (!username) return null;
    const u = await one(
      `SELECT u.id, u.username, u.role_code, COALESCE(u.is_active, TRUE) AS active,
              p.full_name, p.employee_code, p.designation, p.department
         FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id
        WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]);
    if (!u || !u.active) return null;
    const has = (k) => accessEngine.hasRight({ username: u.username, role_code: u.role_code }, k);
    u.rights = {
      manage: has('kra.manage'),
      view_all: has('kra.view_all'),
      review_all: has('kra.review_all'),
      approve_all: has('kra.approve_all')
    };
    return u;
  }

  const nameOf = (r, prefix = '') => r[`${prefix}full_name`] || r[`${prefix}username`] || '';

  async function people() {
    return q(`SELECT u.id, u.username, COALESCE(p.full_name, u.username) AS full_name, p.employee_code, p.designation, p.department
                FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id
               WHERE COALESCE(u.is_active, TRUE)
               ORDER BY COALESCE(p.full_name, u.username)`);
  }

  // ------------------------------------------------------------ assignments
  const ASG_SELECT = `
    SELECT a.id, a.template_id, a.employee_user_id, a.start_date::text AS start_date, a.end_date::text AS end_date,
           a.reviewer_user_id, a.approver_user_id, a.reminder_time, a.lock_after_days, a.is_active, a.template_version,
           a.assigned_by, a.created_at,
           t.code AS template_code, t.name AS template_name, t.role_title,
           eu.username, COALESCE(ep.full_name, eu.username) AS full_name, ep.employee_code, ep.designation, ep.department,
           ru.username AS reviewer_username, COALESCE(rp.full_name, ru.username) AS reviewer_name,
           au.username AS approver_username, COALESCE(ap.full_name, au.username) AS approver_name
      FROM hr_kra_assignments a
      LEFT JOIN hr_kra_templates t ON t.id = a.template_id
      JOIN users eu ON eu.id = a.employee_user_id
      LEFT JOIN hr_employee_profiles ep ON ep.user_id = a.employee_user_id
      LEFT JOIN users ru ON ru.id = a.reviewer_user_id
      LEFT JOIN hr_employee_profiles rp ON rp.user_id = a.reviewer_user_id
      LEFT JOIN users au ON au.id = a.approver_user_id
      LEFT JOIN hr_employee_profiles ap ON ap.user_id = a.approver_user_id`;

  async function assignmentById(id) {
    return one(`${ASG_SELECT} WHERE a.id = $1 AND a.kra_online`, [Number(id)]);
  }

  async function assignmentFor(userId, day) {
    return one(`${ASG_SELECT}
       WHERE a.kra_online AND COALESCE(a.is_active, TRUE) AND a.employee_user_id = $1
         AND a.start_date <= $2::date AND (a.end_date IS NULL OR a.end_date >= $2::date)
       ORDER BY a.start_date DESC, a.id DESC LIMIT 1`, [Number(userId), day]);
  }

  /** Assignment that overlaps a month (latest start first). */
  async function assignmentForMonth(userId, month) {
    const s = `${month}-01`;
    return one(`${ASG_SELECT}
       WHERE a.kra_online AND COALESCE(a.is_active, TRUE) AND a.employee_user_id = $1
         AND a.start_date <= $3::date AND (a.end_date IS NULL OR a.end_date >= $2::date)
       ORDER BY a.start_date DESC, a.id DESC LIMIT 1`, [Number(userId), s, C.monthEnd(s)]);
  }

  async function itemsOf(assignmentId) {
    return q(`SELECT ${ITEM_COLS} FROM hr_kra_assignment_items WHERE assignment_id = $1 ORDER BY display_order, id`, [assignmentId]);
  }

  const isSelf = (a, asg) => Number(a.id) === Number(asg.employee_user_id);
  const isReviewer = (a, asg) => Number(asg.reviewer_user_id) === Number(a.id);
  const isApprover = (a, asg) => Number(asg.approver_user_id) === Number(a.id);
  const canView = (a, asg) => isSelf(a, asg) || isReviewer(a, asg) || isApprover(a, asg)
    || a.rights.view_all || a.rights.review_all || a.rights.approve_all;
  const canReview = (a, asg) => !isSelf(a, asg) && (isReviewer(a, asg) || a.rights.review_all);
  const canApprove = (a, asg) => !isSelf(a, asg) && (isApprover(a, asg) || a.rights.approve_all);

  async function monthResult(assignmentId, month) {
    return one(`SELECT id, state, total_marks, section_marks, fill_rate_pct, reviewed_by, reviewed_at, review_note,
                       approved_by, approved_at, approver_note
                  FROM hr_kra_month_results WHERE assignment_id = $1 AND month = $2::date`, [assignmentId, C.monthStart(month)]);
  }
  /** A month the reviewer closed (reviewed) or approved is frozen until it is reopened. */
  async function monthLocked(assignmentId, month) {
    const r = await monthResult(assignmentId, month);
    return !!(r && (r.state === 'approved' || r.state === 'reviewed'));
  }

  /** Late fills the reviewer allowed: Map "type|start" -> open_until. */
  async function unlocksOf(assignmentId) {
    const rows = await q(`SELECT period_type, period_start::text AS period_start, open_until::text AS open_until, granted_by, reason
                           FROM hr_kra_unlocks WHERE assignment_id = $1`, [assignmentId]);
    const map = new Map(rows.map((r) => [`${r.period_type}|${r.period_start}`, r]));
    return map;
  }
  const statusCtx = (asg, unlocks, period) => {
    const u = unlocks.get(`${period.type}|${period.start}`);
    return { today: C.todayIst(), lockDays: asg.lock_after_days, assignedOn: C.istDay(asg.created_at), unlockUntil: u ? u.open_until : null };
  };

  async function event(e) {
    await pool.query(
      `INSERT INTO hr_kra_events (employee_user_id, entry_id, assignment_id, month, kind, from_value, to_value, note, by_user)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.employee_user_id || null, e.entry_id || null, e.assignment_id || null, e.month || null, e.kind,
        e.from_value == null ? null : String(e.from_value), e.to_value == null ? null : String(e.to_value), e.note || null, e.by_user]
    ).catch((err) => console.warn('[kra] event:', err.message));
  }

  // ------------------------------------------------------------ entries
  async function entriesFor(assignmentId, from, to) {
    return q(`SELECT e.id, e.assignment_item_id, e.entry_date::text AS entry_date, e.period_type, e.status, e.actual_num,
                     e.auto_value, e.auto_detail, e.marks_suggested, e.marks_awarded, e.self_note, e.entry_state,
                     e.submitted_at, e.reviewed_by, e.reviewed_at, e.review_note, e.remarks,
                     (SELECT COUNT(*) FROM hr_kra_entry_files f WHERE f.entry_id = e.id)::int AS file_count
                FROM hr_kra_daily_entries e
               WHERE e.assignment_id = $1 AND e.entry_date BETWEEN $2::date AND $3::date`, [assignmentId, from, to]);
  }

  async function filesFor(entryIds) {
    if (!entryIds.length) return [];
    return q(`SELECT id, entry_id, file_name, mime, size_bytes, uploaded_by, created_at
                FROM hr_kra_entry_files WHERE entry_id = ANY($1::int[]) ORDER BY id`, [entryIds]);
  }

  async function liveAuto(asg, item, period) {
    const ctx = {
      userId: asg.employee_user_id,
      username: asg.username,
      monthTotal: async (assignmentId, month) => {
        const other = await assignmentById(assignmentId);
        if (!other) return null;
        const m = await computeMonth(other, month, { skipAuto: true });
        return { total: m.total, possible: m.possible };
      }
    };
    return autoValue(pool, item.auto_source, ctx, period.start, C.minDay(period.end, C.todayIst()));
  }

  function editableBy(a, asg, item, period, entry, locked, unlocks) {
    if (!isSelf(a, asg)) return false;
    if (['manager', 'behaviour', 'auto'].includes(item.input_type)) return false;
    if (locked) return false;
    if (entry && !['draft', 'returned'].includes(entry.entry_state)) return false;
    const today = C.todayIst();
    if (period.start > today) return false;
    if (today <= C.addDays(period.end, Number(asg.lock_after_days) || 0)) return true;
    // A returned entry gets its own correction window from the day it was returned (at least 2 days).
    if (entry && entry.entry_state === 'returned' && entry.reviewed_at
      && today <= C.addDays(C.istDay(entry.reviewed_at), Math.max(2, Number(asg.lock_after_days) || 0))) return true;
    const u = unlocks && unlocks.get(`${period.type}|${period.start}`);
    return !!(u && u.open_until >= today);
  }

  /** From when a period may be submitted: the day itself, Saturday of the week, last 3 days of the month. */
  function submitOpensOn(period) {
    if (period.type === 'week') return C.addDays(period.start, 5);
    if (period.type === 'month') return C.addDays(period.end, -2);
    return period.start;
  }

  /** Everything the person fills for one date: today's daily rows, this week's, this month's. */
  async function dayView(a, asg, day) {
    const items = await itemsOf(asg.id);
    const from = C.minDay(C.mondayOf(day), C.monthStart(day));
    const to = C.maxDay(C.monthEnd(day), C.addDays(C.mondayOf(day), 6));
    const entries = await entriesFor(asg.id, from, to);
    const byKey = new Map(entries.map((e) => [`${e.assignment_item_id}|${e.entry_date}`, e]));
    const files = await filesFor(entries.map((e) => e.id));
    const today = C.todayIst();
    const lockCache = new Map();
    const lockedFor = async (month) => {
      if (!lockCache.has(month)) lockCache.set(month, await monthLocked(asg.id, month));
      return lockCache.get(month);
    };
    const ratings = await q(`SELECT behaviour_key, stars, note, rated_by FROM hr_kra_behaviour_ratings
                              WHERE employee_user_id = $1 AND rating_date = $2::date`, [asg.employee_user_id, day]);
    const unlocks = await unlocksOf(asg.id);
    const rows = [];
    for (const item of items) {
      if (item.input_type === 'behaviour') {
        const r = ratings.find((x) => x.behaviour_key === item.behaviour_key);
        rows.push({ item: shapeItem(item), period: C.periodOf('daily', day), behaviour: r || null, editable: false });
        continue;
      }
      const freq = C.FREQUENCIES.includes(item.frequency) ? item.frequency : 'daily';
      const period = C.periodOf(freq, day);
      const entry = byKey.get(`${item.id}|${period.start}`) || null;
      const locked = await lockedFor(period.month);
      let auto = null;
      if (item.input_type === 'auto' && (!entry || !['approved'].includes(entry.entry_state)) && period.start <= today) {
        auto = await liveAuto(asg, item, period);
      }
      rows.push({
        item: shapeItem(item),
        period: { ...period, submit_from: submitOpensOn(period) },
        entry: entry ? { ...entry, files: files.filter((f) => f.entry_id === entry.id) } : null,
        auto,
        suggested: entry ? C.suggestedMarks(item, entry) : null,
        editable: editableBy(a, asg, item, period, entry, locked, unlocks),
        late_until: (() => { const u = unlocks.get(`${period.type}|${period.start}`); return u && u.open_until >= today ? u.open_until : null; })(),
        locked
      });
    }
    const log = await one(`SELECT work_done, state, submitted_at FROM hr_kra_day_logs WHERE employee_user_id = $1 AND log_date = $2::date`,
      [asg.employee_user_id, day]);
    const month = await computeMonth(asg, day.slice(0, 7), { skipAuto: true });
    return {
      date: day, today, sunday: C.dow(day) === 0,
      assignment: shapeAsg(asg),
      rows,
      day_log: log || { work_done: '', state: 'draft' },
      can_edit: isSelf(a, asg),
      can_review: canReview(a, asg),
      month: { total: month.total, possible: month.possible, fill_rate: month.fill_rate, pending: month.pending_reviews, state: month.result?.state || 'open' }
    };
  }

  const shapeItem = (i) => ({ ...i, marks: Number(i.marks) || 0, target_num: C.num(i.target_num), target_text: C.targetText(i) });
  const shapeAsg = (asg) => ({
    id: asg.id, template_code: asg.template_code, template_name: asg.template_name, role_title: asg.role_title,
    employee_user_id: asg.employee_user_id, username: asg.username, full_name: asg.full_name,
    employee_code: asg.employee_code, designation: asg.designation, department: asg.department,
    start_date: asg.start_date, end_date: asg.end_date,
    reviewer_user_id: asg.reviewer_user_id, reviewer_name: asg.reviewer_name, reviewer_username: asg.reviewer_username,
    approver_user_id: asg.approver_user_id, approver_name: asg.approver_name, approver_username: asg.approver_username,
    reminder_time: asg.reminder_time, lock_after_days: asg.lock_after_days
  });

  async function resolveTarget(a, userId, day) {
    const uid = userId ? Number(userId) : a.id;
    const asg = await assignmentFor(uid, day);
    if (!asg) {
      if (uid === Number(a.id)) return null;
      throw notFound('No KRA is assigned to this person for this date');
    }
    if (!canView(a, asg)) throw forbidden();
    return asg;
  }

  async function my(a, query) {
    const day = C.isDay(query.date) ? query.date : C.todayIst();
    const asg = await resolveTarget(a, query.user_id, day);
    if (!asg) return { date: day, today: C.todayIst(), assignment: null, rows: [] };
    return dayView(a, asg, day);
  }

  function cleanValue(item, raw) {
    if (item.input_type === 'check') return null;
    const v = C.num(raw);
    if (raw !== null && raw !== undefined && raw !== '' && v === null) throw bad(`${item.key_area}: enter a number`);
    if (v !== null && v < 0) throw bad(`${item.key_area}: cannot be below 0`);
    if (v !== null && item.input_type === 'percent' && v > 100) throw bad(`${item.key_area}: a percentage cannot be above 100`);
    return v;
  }

  async function upsertEntry(db, asg, item, period, fields, by) {
    const status = item.input_type === 'check'
      ? (['completed', 'partial', 'not_done'].includes(fields.status) ? fields.status : 'not_done')
      : (fields.actual_num !== null || fields.auto_value !== null ? 'completed' : 'not_done');
    const { rows: [row] } = await db.query(
      `INSERT INTO hr_kra_daily_entries
         (assignment_id, assignment_item_id, employee_user_id, entry_date, period_type, status, actual_num, auto_value, auto_detail,
          self_note, remarks, entry_state, updated_by, updated_at)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$10,'draft',$11,NOW())
       ON CONFLICT (employee_user_id, assignment_item_id, entry_date) DO UPDATE
         SET status = EXCLUDED.status, actual_num = EXCLUDED.actual_num, auto_value = EXCLUDED.auto_value,
             auto_detail = EXCLUDED.auto_detail, self_note = EXCLUDED.self_note, remarks = EXCLUDED.remarks,
             updated_by = EXCLUDED.updated_by, updated_at = NOW()
         WHERE hr_kra_daily_entries.entry_state IN ('draft','returned')
       RETURNING id, entry_state`,
      [asg.id, item.id, asg.employee_user_id, period.start, period.type, status, fields.actual_num,
        fields.auto_value ?? null, fields.auto_detail ? JSON.stringify(fields.auto_detail) : null,
        fields.self_note || null, by]
    );
    return row || null;
  }

  async function saveDraft(a, body) {
    const day = C.isDay(body.date) ? body.date : C.todayIst();
    const asg = await assignmentFor(a.id, day);
    if (!asg) throw bad('No KRA is assigned to you for this date');
    const items = await itemsOf(asg.id);
    const byId = new Map(items.map((i) => [Number(i.id), i]));
    const view = await dayView(a, asg, day);
    const editable = new Map(view.rows.filter((r) => r.editable).map((r) => [Number(r.item.id), r]));
    const list = Array.isArray(body.entries) ? body.entries : [];
    for (const e of list) {
      const item = byId.get(Number(e.item_id));
      if (!item) throw bad('Unknown KRA row');
      const row = editable.get(Number(item.id));
      if (!row) continue; // locked / submitted rows are skipped quietly
      const actual = cleanValue(item, e.actual_num);
      const note = String(e.self_note || '').trim().slice(0, 2000);
      await upsertEntry(pool, asg, item, row.period, { actual_num: actual, status: e.status, self_note: note }, a.username);
    }
    if (body.work_done !== undefined) {
      const work = String(body.work_done || '').trim().slice(0, 4000);
      await pool.query(
        `INSERT INTO hr_kra_day_logs (employee_user_id, log_date, work_done, state, updated_at)
         VALUES ($1, $2::date, $3, 'draft', NOW())
         ON CONFLICT (employee_user_id, log_date) DO UPDATE SET work_done = EXCLUDED.work_done, updated_at = NOW()
         WHERE hr_kra_day_logs.state = 'draft'`,
        [a.id, day, work]
      );
    }
    return dayView(a, asg, day);
  }

  async function submit(a, body) {
    const day = C.isDay(body.date) ? body.date : C.todayIst();
    if (day > C.todayIst()) throw bad('You cannot submit a future date');
    await saveDraft(a, body);
    const asg = await assignmentFor(a.id, day);
    const view = await dayView(a, asg, day);
    const missing = [];
    const toSubmit = [];
    const notOpen = new Map(); // weekly / monthly rows that open later: "type|date" -> count
    for (const r of view.rows) {
      const it = r.item;
      if (it.input_type === 'behaviour') continue;
      const state = r.entry ? r.entry.entry_state : 'none';
      if (!['none', 'draft', 'returned'].includes(state)) continue;
      if (r.locked) continue;
      if (day < r.period.submit_from) { // weekly / monthly rows open later
        if (r.editable) { const k = `${r.period.type}|${r.period.submit_from}`; notOpen.set(k, (notOpen.get(k) || 0) + 1); }
        continue;
      }
      if (it.input_type === 'auto' || it.input_type === 'manager') { toSubmit.push(r); continue; }
      if (!r.editable) continue;
      const e = r.entry;
      if (it.input_type === 'check') { if (!e) { missing.push(it.key_area); continue; } }
      else if (it.input_type === 'file') { if (!e || !e.file_count) { missing.push(`${it.key_area} (attach the file)`); continue; } }
      else if (!e || C.num(e.actual_num) === null) { missing.push(it.key_area); continue; }
      if (it.needs_proof && (!e || !e.file_count)) { missing.push(`${it.key_area} (attach proof)`); continue; }
      toSubmit.push(r);
    }
    const work = String(body.work_done ?? view.day_log.work_done ?? '').trim();
    if (!view.sunday && view.day_log.state !== 'submitted' && !work) missing.push('What I did today');
    if (missing.length) throw bad(`Fill these first: ${missing.join(', ')}`);

    const client = await pool.connect();
    let count = 0;
    try {
      await client.query('BEGIN');
      for (const r of toSubmit) {
        const it = r.item;
        let entry = r.entry;
        if (it.input_type === 'auto' || it.input_type === 'manager' || !entry) {
          const auto = it.input_type === 'auto' ? (r.auto || { value: null, detail: null }) : { value: null, detail: null };
          entry = await upsertEntry(client, asg, it, r.period,
            { actual_num: null, auto_value: auto.value, auto_detail: auto.detail, self_note: entry ? entry.self_note : '' }, a.username);
          if (!entry) continue;
        }
        const fresh = (await client.query(
          `SELECT e.*, (SELECT COUNT(*) FROM hr_kra_entry_files f WHERE f.entry_id = e.id)::int AS file_count
             FROM hr_kra_daily_entries e WHERE e.id = $1`, [entry.id])).rows[0];
        const sug = C.suggestedMarks(it, fresh);
        await client.query(
          `UPDATE hr_kra_daily_entries SET entry_state = 'submitted', submitted_at = NOW(), marks_suggested = $2::numeric,
                  score = COALESCE($2::numeric, 0), updated_at = NOW()
            WHERE id = $1 AND entry_state IN ('draft','returned')`, [entry.id, sug]);
        count += 1;
      }
      if (!view.sunday) {
        await client.query(
          `INSERT INTO hr_kra_day_logs (employee_user_id, log_date, work_done, state, submitted_at, updated_at)
           VALUES ($1, $2::date, $3, 'submitted', NOW(), NOW())
           ON CONFLICT (employee_user_id, log_date) DO UPDATE
             SET work_done = CASE WHEN EXCLUDED.work_done <> '' THEN EXCLUDED.work_done ELSE hr_kra_day_logs.work_done END,
                 state = 'submitted', submitted_at = COALESCE(hr_kra_day_logs.submitted_at, NOW()), updated_at = NOW()`,
          [a.id, day, work]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await event({ employee_user_id: a.id, assignment_id: asg.id, kind: 'submit', to_value: day, note: `${count} rows`, by_user: a.username });
    const out = await dayView(a, asg, day);
    out.submitted = count;
    out.not_open = [...notOpen].map(([k, rows]) => { const [type, from] = k.split('|'); return { type, submit_from: from, rows }; });
    return out;
  }

  // ------------------------------------------------------------ files
  async function entryWithAsg(entryId) {
    const e = await one(`SELECT e.id, e.assignment_id, e.assignment_item_id, e.entry_date::text AS entry_date, e.entry_state, e.employee_user_id
                           FROM hr_kra_daily_entries e WHERE e.id = $1`, [Number(entryId)]);
    if (!e) throw notFound('Entry not found');
    const asg = await assignmentById(e.assignment_id);
    if (!asg) throw notFound('Entry not found');
    return { e, asg };
  }

  async function addFile(a, body) {
    const day = C.isDay(body.date) ? body.date : C.todayIst();
    const asg = await assignmentFor(a.id, day);
    if (!asg) throw bad('No KRA is assigned to you for this date');
    const view = await dayView(a, asg, day);
    const row = view.rows.find((r) => Number(r.item.id) === Number(body.item_id));
    if (!row || !row.editable) throw bad('This row cannot be changed now');
    const m = String(body.data || '').match(/^data:([\w/.+-]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!m || !FILE_TYPES[m[1]]) throw bad('Attach a PDF, image, Excel, Word, CSV or text file');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) throw bad('The file is empty');
    if (buf.length > MAX_FILE_BYTES) throw bad('The file is too large (max 3 MB)');
    const name = String(body.name || `proof.${FILE_TYPES[m[1]]}`).replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120);
    let entry = row.entry;
    if (!entry) {
      entry = await upsertEntry(pool, asg, row.item, row.period, { actual_num: null, status: 'not_done', self_note: '' }, a.username);
    }
    const count = (await one('SELECT COUNT(*)::int AS n FROM hr_kra_entry_files WHERE entry_id = $1', [entry.id])).n;
    if (count >= 5) throw bad('Up to 5 files per row');
    await pool.query(
      `INSERT INTO hr_kra_entry_files (entry_id, file_name, mime, size_bytes, content, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6)`, [entry.id, name, m[1], buf.length, buf, a.username]);
    return dayView(a, asg, day);
  }

  async function removeFile(a, fileId) {
    const f = await one('SELECT id, entry_id FROM hr_kra_entry_files WHERE id = $1', [Number(fileId)]);
    if (!f) throw notFound('File not found');
    const { e, asg } = await entryWithAsg(f.entry_id);
    if (!isSelf(a, asg) || !['draft', 'returned'].includes(e.entry_state)) throw forbidden('This file cannot be removed now');
    const it = await one('SELECT frequency FROM hr_kra_assignment_items WHERE id = $1', [e.assignment_item_id]);
    if (await monthLocked(asg.id, C.periodOf(it ? it.frequency : 'daily', e.entry_date).month)) throw bad('This month is already closed');
    await pool.query('DELETE FROM hr_kra_entry_files WHERE id = $1', [f.id]);
    return { ok: true };
  }

  async function getFile(a, fileId) {
    const f = await one('SELECT id, entry_id, file_name, mime, content FROM hr_kra_entry_files WHERE id = $1', [Number(fileId)]);
    if (!f) throw notFound('File not found');
    const { asg } = await entryWithAsg(f.entry_id);
    if (!canView(a, asg)) throw forbidden();
    return f;
  }

  // ------------------------------------------------------------ month
  /**
   * The month sheet: per row the marks so far, the per-day marks for the check list,
   * section totals, total, possible-so-far and fill rate.
   */
  async function computeMonth(asg, month, opts = {}) {
    const mS = `${month}-01`;
    const mE = C.monthEnd(mS);
    const today = C.todayIst();
    const cutoff = C.minDay(today, mE);
    const items = await itemsOf(asg.id);
    const entries = mS <= today ? await entriesFor(asg.id, C.addDays(mS, -6), mE) : [];
    const byKey = new Map(entries.map((e) => [`${e.assignment_item_id}|${e.entry_date}`, e]));
    const ratings = await q(`SELECT rating_date::text AS d, behaviour_key, stars FROM hr_kra_behaviour_ratings
                              WHERE employee_user_id = $1 AND rating_date BETWEEN $2::date AND $3::date`,
    [asg.employee_user_id, mS, mE]);
    const result = await monthResult(asg.id, month);
    const unlocks = await unlocksOf(asg.id);
    const freqType = { daily: 'day', weekly: 'week', monthly: 'month' };
    let expectedAll = 0;
    let filledAll = 0;
    let pending = 0;
    const rows = [];
    for (const item of items) {
      const marks = Number(item.marks) || 0;
      const days = {};
      if (item.input_type === 'behaviour') {
        const exp = C.periodsInMonth('daily', month, asg.start_date, asg.end_date, cutoff, true);
        const mine = ratings.filter((r) => r.behaviour_key === item.behaviour_key && r.d <= cutoff);
        for (const r of mine) days[r.d] = { text: `${r.stars}★`, state: 'ok' };
        const avg = mine.length ? mine.reduce((s, r) => s + r.stars, 0) / mine.length : null;
        rows.push({
          item: shapeItem(item), days,
          marks_got: avg === null ? 0 : C.round2(marks * avg / 5),
          possible: exp.length ? marks : 0, expected: exp.length, done: mine.length, pending: 0,
          note: avg === null ? 'Not rated yet' : `Average ${C.round2(avg)}★ over ${mine.length} days`
        });
        continue;
      }
      const freq = C.FREQUENCIES.includes(item.frequency) ? item.frequency : 'daily';
      const periods = C.periodsInMonth(freq, month, asg.start_date, asg.end_date, cutoff, true);
      let counted = 0;
      let sumFactor = 0;
      let done = 0;
      let rowPending = 0;
      const notes = [];
      const lateDays = [];
      const ptype = freqType[freq];
      for (const p of periods) {
        const e = byKey.get(`${item.id}|${p.start}`);
        const live = e && ['submitted', 'approved', 'locked'].includes(e.entry_state);
        const col = C.maxDay(p.start, mS);
        const per = { type: ptype, start: p.start, end: p.end, open: p.open };
        if (live) {
          done += 1;
          if (unlocks.has(`${ptype}|${p.start}`) && e.submitted_at
            && C.istDay(e.submitted_at) > C.addDays(p.end, Number(asg.lock_after_days) || 0)) lateDays.push(p.start);
          const m = C.entryMarks(item, e);
          if (m === null || (item.input_type === 'manager' && e.entry_state === 'submitted')) {
            rowPending += 1;
            days[col] = { text: '…', state: 'pending' };
            continue;
          }
          if (e.entry_state === 'submitted') rowPending += 1;
          counted += 1;
          sumFactor += marks ? m / marks : 0;
          days[col] = { text: cellText(item, e, m), state: e.entry_state === 'submitted' ? 'waiting' : 'ok' };
          if (e.review_note) notes.push(e.review_note);
        } else {
          const st = C.periodStatus(per, statusCtx(asg, unlocks, per));
          if (st === 'missed') {
            counted += 1; // missed: 0 marks
            days[col] = { text: '✗', state: 'missed', pt: ptype, ps: p.start };
          } else if (st === 'before') {
            days[col] = { text: '–', state: 'na' };
          } else if (st === 'due') {
            const u = unlocks.get(`${ptype}|${p.start}`);
            days[col] = { text: '·', state: 'due', late: u && u.open_until >= C.todayIst() ? u.open_until : null };
          } else if (e) {
            days[col] = { text: '·', state: 'draft' };
          }
        }
        // Fill rate: periods that are missed or filled (not ones still open, due or before the KRA was given).
        if (live) { expectedAll += 1; filledAll += 1; } else if (days[col] && days[col].state === 'missed') expectedAll += 1;
      }
      if (lateDays.length) notes.push(`Late fill: ${lateDays.map((d) => d.slice(8) + '/' + d.slice(5, 7)).join(', ')}`);
      pending += rowPending;
      rows.push({
        item: shapeItem(item), days,
        marks_got: counted ? C.round2(marks * sumFactor / counted) : 0,
        possible: counted ? marks : 0,
        expected: periods.length, done, pending: rowPending,
        note: [...new Set(notes)].join(' | ')
      });
    }
    const sections = {};
    let total = 0;
    let possible = 0;
    for (const r of rows) {
      const s = r.item.section || '-';
      sections[s] = sections[s] || { got: 0, possible: 0, marks: 0 };
      sections[s].got = C.round2(sections[s].got + r.marks_got);
      sections[s].possible = C.round2(sections[s].possible + r.possible);
      sections[s].marks = C.round2(sections[s].marks + r.item.marks);
      total += r.marks_got;
      possible += r.possible;
    }
    void opts;
    return {
      assignment: shapeAsg(asg),
      month, month_start: mS, month_end: mE, cutoff, final: mE < today,
      rows, sections,
      total: C.round2(total), possible: C.round2(possible),
      total_marks: C.round2(rows.reduce((s, r) => s + r.item.marks, 0)),
      fill_rate: expectedAll ? C.round2((filledAll / expectedAll) * 100) : null,
      pending_reviews: pending,
      result
    };
  }

  function cellText(item, e, m) {
    switch (item.input_type) {
      case 'check': return e.status === 'completed' ? '✓' : e.status === 'partial' ? '~' : '✗';
      case 'file': return e.file_count ? '✓' : '✗';
      case 'manager': return String(C.round2(m));
      case 'auto': return C.num(e.auto_value) === null ? '-' : String(C.round2(e.auto_value));
      default: return C.num(e.actual_num) === null ? '-' : String(C.round2(e.actual_num));
    }
  }

  async function monthSheet(a, query) {
    const month = C.isMonth(query.month) ? query.month : C.todayIst().slice(0, 7);
    let asg;
    if (query.assignment_id) {
      asg = await assignmentById(query.assignment_id);
      if (!asg) throw notFound('Assignment not found');
    } else {
      asg = await assignmentForMonth(query.user_id ? Number(query.user_id) : a.id, month);
      if (!asg) throw notFound('No KRA is assigned for this month');
    }
    if (!canView(a, asg)) throw forbidden();
    const m = await computeMonth(asg, month);
    m.can_review = canReview(a, asg);
    m.can_approve = canApprove(a, asg);
    return m;
  }

  // ------------------------------------------------------------ review
  async function reviewQueue(a) {
    const where = a.rights.review_all ? 'TRUE' : 'a.reviewer_user_id = $1';
    const rows = await q(`
      SELECT e.id, e.entry_date::text AS entry_date, e.period_type, e.status, e.actual_num, e.auto_value, e.auto_detail,
             e.self_note, e.entry_state, e.submitted_at, e.marks_suggested,
             (SELECT COUNT(*) FROM hr_kra_entry_files f WHERE f.entry_id = e.id)::int AS file_count,
             a.id AS assignment_id, a.employee_user_id, eu.username, COALESCE(ep.full_name, eu.username) AS full_name,
             ai.id AS item_id, ai.section, ai.sno, ai.key_area, ai.measurement, ai.frequency, ai.input_type, ai.target_op,
             ai.target_num, ai.target_unit, ai.target_value, ai.marks, ai.scoring, ai.auto_source
        FROM hr_kra_daily_entries e
        JOIN hr_kra_assignments a ON a.id = e.assignment_id AND a.kra_online
        JOIN hr_kra_assignment_items ai ON ai.id = e.assignment_item_id
        JOIN users eu ON eu.id = a.employee_user_id
        LEFT JOIN hr_employee_profiles ep ON ep.user_id = a.employee_user_id
       WHERE e.entry_state = 'submitted' AND a.employee_user_id <> $1 AND ${where}
       ORDER BY COALESCE(ep.full_name, eu.username), e.entry_date, ai.display_order, ai.id`, [a.id]);
    const files = await filesFor(rows.map((r) => r.id));
    const people = [...new Set(rows.map((r) => r.employee_user_id))];
    const logs = people.length ? await q(`
      SELECT employee_user_id, log_date::text AS log_date, work_done FROM hr_kra_day_logs
       WHERE employee_user_id = ANY($1::int[]) AND state = 'submitted' AND log_date >= CURRENT_DATE - 14
       ORDER BY log_date DESC`, [people]) : [];
    return {
      rows: rows.map((r) => ({
        ...r, marks: Number(r.marks) || 0, target_text: C.targetText(r),
        files: files.filter((f) => f.entry_id === r.id)
      })),
      day_logs: logs
    };
  }

  async function reviewEntries(a, body) {
    const list = Array.isArray(body.items) ? body.items : [];
    if (!list.length) throw bad('Nothing to review');
    const returned = new Map();
    const approved = new Map();
    for (const x of list) {
      const { e, asg } = await entryWithAsg(x.id);
      if (!canReview(a, asg)) throw forbidden(`You are not the reviewer for ${asg.full_name}`);
      const item = (await q(`SELECT ${ITEM_COLS} FROM hr_kra_assignment_items WHERE id = $1`, [e.assignment_item_id]))[0];
      const period = C.periodOf(item.frequency, e.entry_date);
      if (await monthLocked(asg.id, period.month)) throw bad(`${asg.full_name}: ${period.month.slice(0, 7)} is already closed. Reopen it first.`);
      if (!['submitted', 'approved'].includes(e.entry_state)) throw bad(`${item.key_area}: not submitted yet`);
      const note = String(x.note || '').trim().slice(0, 1000);
      if (x.action === 'return') {
        if (!note) throw bad(`${item.key_area}: say why it is returned`);
        await pool.query(`UPDATE hr_kra_daily_entries SET entry_state = 'returned', review_note = $2, reviewed_by = $3, reviewed_at = NOW(),
                            marks_awarded = NULL, updated_at = NOW() WHERE id = $1`, [e.id, note, a.username]);
        await event({ employee_user_id: asg.employee_user_id, entry_id: e.id, assignment_id: asg.id, kind: 'return', note, by_user: a.username });
        returned.set(asg.username, (returned.get(asg.username) || []).concat(`${item.key_area} (${e.entry_date}): ${note}`));
        continue;
      }
      const full = (await q(`SELECT e.*, (SELECT COUNT(*) FROM hr_kra_entry_files f WHERE f.entry_id = e.id)::int AS file_count
                               FROM hr_kra_daily_entries e WHERE e.id = $1`, [e.id]))[0];
      const sug = C.suggestedMarks(item, full);
      const given = C.num(x.marks);
      const marks = given === null ? sug : given;
      if (marks === null) throw bad(`${item.key_area}: give marks (0 to ${Number(item.marks)})`);
      if (marks < 0 || marks > Number(item.marks) + 1e-9) throw bad(`${item.key_area}: marks must be 0 to ${Number(item.marks)}`);
      if (sug !== null && Math.abs(marks - sug) > 0.005 && !note) throw bad(`${item.key_area}: add a note when you change the marks`);
      await pool.query(`UPDATE hr_kra_daily_entries SET entry_state = 'approved', marks_awarded = $2::numeric, score = $2::numeric, marks_suggested = $3::numeric,
                          review_note = $4, reviewed_by = $5, reviewed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [e.id, C.round2(marks), sug, note || null, a.username]);
      await event({ employee_user_id: asg.employee_user_id, entry_id: e.id, assignment_id: asg.id, kind: 'approve',
        from_value: sug, to_value: C.round2(marks), note, by_user: a.username });
      approved.set(asg.username, (approved.get(asg.username) || 0) + 1);
    }
    for (const [u, lines] of returned) {
      await notify.send(pool, [u], 'KRA returned', `↩ ${a.full_name || a.username} returned ${lines.length} KRA ${lines.length === 1 ? 'entry' : 'entries'}:\n${lines.join('\n')}\nCorrect and submit again.`);
    }
    return { ok: true, approved: [...approved.values()].reduce((s, n) => s + n, 0), returned: [...returned.values()].reduce((s, l) => s + l.length, 0) };
  }

  async function behaviourGet(a, query) {
    const day = C.isDay(query.date) ? query.date : C.todayIst();
    const asg = await resolveTarget(a, query.user_id, day);
    if (!asg) throw notFound('No KRA assigned');
    const rows = await q(`SELECT behaviour_key, stars, note, rated_by FROM hr_kra_behaviour_ratings
                           WHERE employee_user_id = $1 AND rating_date = $2::date`, [asg.employee_user_id, day]);
    return { date: day, assignment: shapeAsg(asg), ratings: rows, can_rate: canReview(a, asg), behaviours: C.BEHAVIOURS };
  }

  async function behaviourSave(a, body) {
    const day = C.isDay(body.date) ? body.date : C.todayIst();
    if (day > C.todayIst()) throw bad('You cannot rate a future day');
    if (C.dow(day) === 0) throw bad('Sunday is the weekly off');
    const asg = await assignmentFor(Number(body.user_id), day);
    if (!asg) throw notFound('No KRA assigned on this date');
    if (!canReview(a, asg)) throw forbidden('Only the reviewer can rate');
    if (await monthLocked(asg.id, day)) throw bad('This month is already closed. Reopen it first.');
    const ratings = body.ratings && typeof body.ratings === 'object' ? body.ratings : {};
    for (const b of C.BEHAVIOURS) {
      if (!(b.key in ratings)) continue;
      const s = C.num(ratings[b.key]);
      if (s === null || s === 0) {
        await pool.query('DELETE FROM hr_kra_behaviour_ratings WHERE employee_user_id = $1 AND rating_date = $2::date AND behaviour_key = $3',
          [asg.employee_user_id, day, b.key]);
        continue;
      }
      if (!Number.isInteger(s) || s < 1 || s > 5) throw bad('Stars must be 1 to 5');
      await pool.query(
        `INSERT INTO hr_kra_behaviour_ratings (employee_user_id, rating_date, behaviour_key, stars, rated_by)
         VALUES ($1,$2::date,$3,$4,$5)
         ON CONFLICT (employee_user_id, rating_date, behaviour_key) DO UPDATE SET stars = EXCLUDED.stars, rated_by = EXCLUDED.rated_by, updated_at = NOW()`,
        [asg.employee_user_id, day, b.key, s, a.username]);
    }
    return behaviourGet(a, { date: day, user_id: asg.employee_user_id });
  }

  /** Reviewer lets the person fill a locked day / week / month late (all rows of that period). */
  async function allowLateFill(a, body) {
    const asg = await assignmentById(body.assignment_id);
    if (!asg) throw notFound('Assignment not found');
    if (!(canReview(a, asg) || (a.rights.manage && !isSelf(a, asg)))) throw forbidden('Only the reviewer can allow a late fill');
    const type = ['day', 'week', 'month'].includes(body.period_type) ? body.period_type : null;
    if (!type || !C.isDay(body.period_start)) throw bad('Pick the day, week or month');
    const per = C.periodOf({ day: 'daily', week: 'weekly', month: 'monthly' }[type], body.period_start);
    if (per.start !== body.period_start) throw bad('That is not the start of the period');
    const today = C.todayIst();
    if (per.end >= today) throw bad('This period is not over yet; it can be filled normally');
    if (per.end < asg.start_date || (asg.end_date && per.start > asg.end_date)) throw bad('This period is outside the KRA dates');
    if (await monthLocked(asg.id, per.month)) throw bad('That month is already closed. Reopen it first.');
    const reason = String(body.reason || '').trim().slice(0, 500);
    if (!reason) throw bad('Say why the late fill is allowed (leave, server down, …)');
    const days = Math.max(1, Math.min(7, parseInt(body.days, 10) || 2));
    const until = C.addDays(today, days);
    await pool.query(
      `INSERT INTO hr_kra_unlocks (assignment_id, period_type, period_start, open_until, reason, granted_by)
       VALUES ($1,$2,$3::date,$4::date,$5,$6)
       ON CONFLICT (assignment_id, period_type, period_start) DO UPDATE
         SET open_until = EXCLUDED.open_until, reason = EXCLUDED.reason, granted_by = EXCLUDED.granted_by, created_at = NOW()`,
      [asg.id, type, per.start, until, reason, a.username]);
    await event({ employee_user_id: asg.employee_user_id, assignment_id: asg.id, month: per.month, kind: 'late_fill',
      to_value: `${type} ${per.start} until ${until}`, note: reason, by_user: a.username });
    const what = type === 'day' ? per.start : type === 'week' ? `the week of ${per.start}` : per.start.slice(0, 7);
    await notify.send(pool, [asg.username], 'KRA late fill allowed',
      `🔓 ${a.full_name || a.username} allowed you to fill your KRA for ${what} until ${until}. Reason: ${reason}`,
      `/kra.html#my?date=${type === 'week' ? C.addDays(per.start, 5) : type === 'month' ? per.end : per.start}`);
    return { ok: true, period_type: type, period_start: per.start, open_until: until };
  }

  async function monthAction(a, body, action) {
    const month = C.isMonth(body.month) ? body.month : null;
    if (!month) throw bad('Pick a month');
    const asg = await assignmentById(body.assignment_id);
    if (!asg) throw notFound('Assignment not found');
    const note = String(body.note || '').trim().slice(0, 1000);
    const m = await computeMonth(asg, month);
    const cur = m.result;
    if (action === 'review') {
      if (!canReview(a, asg)) throw forbidden('Only the reviewer can close the month');
      if (cur && cur.state === 'approved') throw bad('Already approved');
      if (!m.final) throw bad('The month is not over yet');
      if (m.pending_reviews) throw bad(`${m.pending_reviews} entries are still waiting for your review`);
      await pool.query(
        `INSERT INTO hr_kra_month_results (assignment_id, employee_user_id, month, section_marks, total_marks, fill_rate_pct, state, reviewed_by, reviewed_at, review_note, updated_at)
         VALUES ($1,$2,$3::date,$4,$5,$6,'reviewed',$7,NOW(),$8,NOW())
         ON CONFLICT (assignment_id, month) DO UPDATE SET section_marks = EXCLUDED.section_marks, total_marks = EXCLUDED.total_marks,
           fill_rate_pct = EXCLUDED.fill_rate_pct, state = 'reviewed', reviewed_by = EXCLUDED.reviewed_by, reviewed_at = NOW(),
           review_note = EXCLUDED.review_note, updated_at = NOW()`,
        [asg.id, asg.employee_user_id, `${month}-01`, JSON.stringify(m.sections), m.total, m.fill_rate, a.username, note || null]);
      await event({ employee_user_id: asg.employee_user_id, assignment_id: asg.id, month: `${month}-01`, kind: 'month_review', to_value: m.total, note, by_user: a.username });
      if (asg.approver_username) {
        await notify.send(pool, [asg.approver_username], 'KRA month to approve',
          `📋 ${asg.full_name}'s KRA for ${month} is reviewed: ${m.total} / ${m.total_marks}. Please approve it.`,
          `/kra.html#month?user=${asg.employee_user_id}&month=${month}`);
      }
    } else if (action === 'approve') {
      if (!canApprove(a, asg)) throw forbidden('Only the approver can approve the month');
      if (!cur || cur.state !== 'reviewed') throw bad('The reviewer has to close the month first');
      if (m.pending_reviews) throw bad(`${m.pending_reviews} entries are still waiting for review. Reopen the month.`);
      // Approve what the sheet shows now (the reviewed month is frozen, so this equals the reviewed totals).
      await pool.query(`UPDATE hr_kra_month_results SET state = 'approved', approved_by = $2, approved_at = NOW(), approver_note = $3,
                                section_marks = $4, total_marks = $5, fill_rate_pct = $6, updated_at = NOW()
                         WHERE id = $1`, [cur.id, a.username, note || null, JSON.stringify(m.sections), m.total, m.fill_rate]);
      await event({ employee_user_id: asg.employee_user_id, assignment_id: asg.id, month: `${month}-01`, kind: 'month_approve', to_value: m.total, note, by_user: a.username });
      await notify.send(pool, [asg.username], 'KRA month approved',
        `✅ Your KRA for ${month} is approved: ${m.total} / ${m.total_marks}.`, `/kra.html#month?month=${month}`);
    } else if (action === 'reopen') {
      if (!(canApprove(a, asg) || (canReview(a, asg) && cur && cur.state === 'reviewed'))) throw forbidden();
      if (!cur || cur.state === 'open') throw bad('The month is already open');
      if (!note) throw bad('Say why the month is reopened');
      await pool.query(`UPDATE hr_kra_month_results SET state = 'open', approved_by = NULL, approved_at = NULL, updated_at = NOW() WHERE id = $1`, [cur.id]);
      await event({ employee_user_id: asg.employee_user_id, assignment_id: asg.id, month: `${month}-01`, kind: 'month_reopen', from_value: cur.state, note, by_user: a.username });
    }
    return monthSheet(a, { assignment_id: asg.id, month });
  }

  // ------------------------------------------------------------ team
  async function team(a, query) {
    const month = C.isMonth(query.month) ? query.month : C.todayIst().slice(0, 7);
    const mS = `${month}-01`;
    const mE = C.monthEnd(mS);
    const params = [mS, mE];
    let scope = 'TRUE';
    if (!(a.rights.view_all || a.rights.review_all || a.rights.approve_all)) {
      params.push(a.id);
      scope = `(a.reviewer_user_id = $3 OR a.approver_user_id = $3)`;
    }
    const asgs = await q(`${ASG_SELECT}
      WHERE a.kra_online AND COALESCE(a.is_active, TRUE) AND a.start_date <= $2::date AND (a.end_date IS NULL OR a.end_date >= $1::date)
        AND ${scope}
      ORDER BY COALESCE(ep.full_name, eu.username)`, params);
    const today = C.todayIst();
    const members = [];
    for (const asg of asgs) {
      const m = await computeMonth(asg, month);
      const logs = await q(`SELECT log_date::text AS d, state FROM hr_kra_day_logs WHERE employee_user_id = $1 AND log_date BETWEEN $2::date AND $3::date`,
        [asg.employee_user_id, mS, mE]);
      const waitingDays = new Set((await q(`SELECT DISTINCT e.entry_date::text AS d FROM hr_kra_daily_entries e
          WHERE e.assignment_id = $1 AND e.entry_state = 'submitted' AND e.entry_date BETWEEN $2::date AND $3::date`, [asg.id, mS, mE])).map((r) => r.d));
      const logMap = new Map(logs.map((l) => [l.d, l.state]));
      const unlocks = await unlocksOf(asg.id);
      const cal = {};
      let missed = 0;
      for (let d = mS; d <= mE; d = C.addDays(d, 1)) {
        let s;
        if (d < asg.start_date || (asg.end_date && d > asg.end_date)) s = 'na';
        else if (C.dow(d) === 0) s = 'off';
        else if (d > today) s = 'future';
        else if (logMap.get(d) === 'submitted') s = waitingDays.has(d) ? 'waiting' : 'filled';
        else if (d === today) s = 'today';
        else {
          const per = { type: 'day', start: d, end: d, open: false };
          const st = C.periodStatus(per, statusCtx(asg, unlocks, per));
          if (st === 'before') s = 'na';
          else if (st === 'due') s = 'due';
          else { s = 'missed'; missed += 1; }
        }
        cal[d] = s;
      }
      members.push({
        assignment: shapeAsg(asg),
        total: m.total, possible: m.possible, total_marks: m.total_marks,
        pct: m.possible ? C.round2((m.total / m.possible) * 100) : null,
        fill_rate: m.fill_rate, pending: m.pending_reviews, missed_days: missed,
        state: m.result?.state || 'open', calendar: cal,
        can_review: canReview(a, asg), can_approve: canApprove(a, asg)
      });
    }
    const scored = members.filter((x) => x.pct !== null);
    const fills = members.filter((x) => x.fill_rate !== null);
    return {
      month, members,
      summary: {
        people: members.length,
        avg_pct: scored.length ? C.round2(scored.reduce((s, x) => s + x.pct, 0) / scored.length) : null,
        pending: members.reduce((s, x) => s + x.pending, 0),
        months_to_approve: members.filter((x) => x.state === 'reviewed' && x.can_approve).length,
        fill_rate: fills.length ? C.round2(fills.reduce((s, x) => s + x.fill_rate, 0) / fills.length) : null,
        missed_days: members.reduce((s, x) => s + x.missed_days, 0)
      }
    };
  }

  // ------------------------------------------------------------ templates
  function cleanItems(items) {
    if (!Array.isArray(items) || !items.length) throw bad('Add at least one KRA row');
    return items.map((it, i) => {
      const keyArea = String(it.key_area || '').trim();
      if (!keyArea) throw bad(`Row ${i + 1}: KRA name is required`);
      const inputType = C.INPUT_TYPES.includes(it.input_type) ? it.input_type : 'check';
      let frequency = C.FREQUENCIES.includes(String(it.frequency || '').toLowerCase()) ? String(it.frequency).toLowerCase() : 'daily';
      const marks = C.num(it.marks);
      if (marks === null || marks <= 0) throw bad(`Row ${i + 1} (${keyArea}): marks must be more than 0`);
      const targetNum = C.num(it.target_num);
      const op = C.TARGET_OPS.includes(it.target_op) ? it.target_op : (targetNum === null ? null : '>=');
      if (['count', 'percent', 'auto'].includes(inputType) && targetNum === null) throw bad(`Row ${i + 1} (${keyArea}): a number target is needed`);
      const auto = inputType === 'auto' ? String(it.auto_source || '') : null;
      if (inputType === 'auto' && !SOURCES[auto]) throw bad(`Row ${i + 1} (${keyArea}): pick where the AUTO value comes from`);
      const behaviour = inputType === 'behaviour' ? String(it.behaviour_key || '') : null;
      if (inputType === 'behaviour') {
        if (!C.BEHAVIOURS.some((b) => b.key === behaviour)) throw bad(`Row ${i + 1} (${keyArea}): pick the behaviour`);
        frequency = 'daily';
      }
      return {
        section: String(it.section || 'A').trim().slice(0, 4) || 'A',
        sno: String(it.sno || i + 1).trim().slice(0, 12),
        item_type: inputType === 'behaviour' ? 'daily_activity' : 'kra',
        category: String(it.category || '').trim() || null,
        key_area: keyArea.slice(0, 200),
        responsibility: String(it.responsibility || keyArea).trim().slice(0, 400),
        measurement: String(it.measurement || '').trim().slice(0, 400) || null,
        frequency,
        target_value: String(it.target_value || '').trim().slice(0, 120) || null,
        target_op: op,
        target_num: targetNum,
        target_unit: String(it.target_unit || '').trim().slice(0, 30) || null,
        input_type: inputType,
        auto_source: auto,
        scoring: C.SCORINGS.includes(it.scoring) ? it.scoring : 'linear',
        needs_proof: !!it.needs_proof,
        behaviour_key: behaviour,
        marks: C.round2(marks),
        display_order: i + 1,
        is_daily_activity: inputType === 'behaviour' || !!it.is_daily_activity
      };
    });
  }

  const TPL_ITEM_FIELDS = ['section', 'sno', 'item_type', 'category', 'key_area', 'responsibility', 'measurement', 'frequency',
    'target_value', 'target_op', 'target_num', 'target_unit', 'input_type', 'auto_source', 'scoring', 'needs_proof',
    'behaviour_key', 'marks', 'display_order', 'is_daily_activity'];

  async function insertItems(db, table, ownerCol, ownerId, items, extra = {}) {
    for (const it of items) {
      const cols = [ownerCol, ...TPL_ITEM_FIELDS, ...Object.keys(extra)];
      const vals = [ownerId, ...TPL_ITEM_FIELDS.map((f) => it[f] ?? null), ...Object.values(extra).map((fn) => fn(it))];
      await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
    }
  }

  const needManage = (a) => { if (!a.rights.manage) throw forbidden('Only KRA managers can do this'); };

  async function templates(a) {
    needManage(a);
    return q(`SELECT t.id, t.code, t.version, t.name, t.role_title, t.department, t.state, t.total_marks, t.updated_at,
                     COUNT(i.id)::int AS rows, COALESCE(SUM(i.marks), 0)::float AS marks_sum,
                     (SELECT COUNT(*) FROM hr_kra_assignments a WHERE a.template_id = t.id AND a.kra_online AND COALESCE(a.is_active, TRUE)
                        AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE))::int AS people
                FROM hr_kra_templates t LEFT JOIN hr_kra_template_items i ON i.template_id = t.id
               WHERE t.code IS NOT NULL
               GROUP BY t.id ORDER BY t.code, t.version DESC`);
  }

  async function templateGet(a, id) {
    needManage(a);
    const t = await one(`SELECT id, code, version, name, role_title, department, description, state, total_marks, parent_template_id
                           FROM hr_kra_templates WHERE id = $1 AND code IS NOT NULL`, [Number(id)]);
    if (!t) throw notFound('Template not found');
    t.items = (await q(`SELECT ${ITEM_COLS} FROM hr_kra_template_items WHERE template_id = $1 ORDER BY display_order, id`, [t.id])).map(shapeItem);
    return t;
  }

  async function templateSave(a, body, id) {
    needManage(a);
    const code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
    const name = String(body.name || '').trim().slice(0, 150);
    if (!id && !code) throw bad('Template code is required (e.g. SE-IT-HEAD)');
    if (!name) throw bad('Template name is required');
    const items = cleanItems(body.items);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let tid = id ? Number(id) : null;
      if (tid) {
        const cur = (await client.query('SELECT state FROM hr_kra_templates WHERE id = $1 AND code IS NOT NULL FOR UPDATE', [tid])).rows[0];
        if (!cur) throw notFound('Template not found');
        if (cur.state !== 'draft') throw bad('Only a draft can be changed. Make a new version.');
        await client.query(`UPDATE hr_kra_templates SET name = $2, role_title = $3, department = $4, description = $5, updated_at = NOW() WHERE id = $1`,
          [tid, name, String(body.role_title || name).trim().slice(0, 150), String(body.department || '').trim() || null, String(body.description || '').trim() || null]);
        await client.query('DELETE FROM hr_kra_template_items WHERE template_id = $1', [tid]);
      } else {
        const exists = (await client.query('SELECT 1 FROM hr_kra_templates WHERE code = $1 LIMIT 1', [code])).rows[0];
        if (exists) throw bad(`Code ${code} is already used. Open it and make a new version.`);
        tid = (await client.query(
          `INSERT INTO hr_kra_templates (name, department, description, frequency, is_active, created_by, code, version, state, total_marks, role_title, updated_at)
           VALUES ($1,$2,$3,'Monthly',TRUE,$4,$5,1,'draft',100,$6,NOW()) RETURNING id`,
          [name, String(body.department || '').trim() || null, String(body.description || '').trim() || null, a.username, code,
            String(body.role_title || name).trim().slice(0, 150)])).rows[0].id;
      }
      await insertItems(client, 'hr_kra_template_items', 'template_id', tid, items);
      await client.query('COMMIT');
      return templateGet(a, tid);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function templateActivate(a, id) {
    const t = await templateGet(a, id);
    if (t.state !== 'draft') throw bad('Only a draft can be made active');
    const sum = C.round2(t.items.reduce((s, i) => s + i.marks, 0));
    if (Math.abs(sum - Number(t.total_marks)) > 0.01) throw bad(`Marks add up to ${sum}. They must add up to ${Number(t.total_marks)}.`);
    cleanItems(t.items);
    await pool.query(`UPDATE hr_kra_templates SET state = 'retired', is_active = FALSE, updated_at = NOW() WHERE code = $1 AND state = 'active' AND id <> $2`, [t.code, t.id]);
    await pool.query(`UPDATE hr_kra_templates SET state = 'active', is_active = TRUE, updated_at = NOW() WHERE id = $1`, [t.id]);
    return templateGet(a, t.id);
  }

  async function templateNewVersion(a, id) {
    const t = await templateGet(a, id);
    const draft = await one(`SELECT id FROM hr_kra_templates WHERE code = $1 AND state = 'draft' LIMIT 1`, [t.code]);
    if (draft) return templateGet(a, draft.id);
    const v = (await one('SELECT MAX(version)::int AS v FROM hr_kra_templates WHERE code = $1', [t.code])).v + 1;
    const nid = (await one(
      `INSERT INTO hr_kra_templates (name, department, description, frequency, is_active, created_by, code, version, state, total_marks, role_title, parent_template_id, updated_at)
       VALUES ($1,$2,$3,'Monthly',FALSE,$4,$5,$6,'draft',$7,$8,$9,NOW()) RETURNING id`,
      [t.name, t.department, t.description, a.username, t.code, v, t.total_marks, t.role_title, t.id])).id;
    await insertItems(pool, 'hr_kra_template_items', 'template_id', nid, t.items);
    return templateGet(a, nid);
  }

  async function templateDelete(a, id) {
    const t = await templateGet(a, id);
    if (t.state !== 'draft') throw bad('Only a draft can be deleted');
    await pool.query('DELETE FROM hr_kra_templates WHERE id = $1', [t.id]);
    return { ok: true };
  }

  async function seedItTemplates(a) {
    needManage(a);
    const made = [];
    for (const s of IT_TEAM_TEMPLATES) {
      const exists = await one('SELECT id FROM hr_kra_templates WHERE code = $1 LIMIT 1', [s.code]);
      if (exists) continue;
      const t = await templateSave(a, { ...s, items: s.items }, null);
      made.push(t.code);
    }
    return { made };
  }

  // ------------------------------------------------------------ assignments
  async function assignments(a) {
    needManage(a);
    return (await q(`${ASG_SELECT} WHERE a.kra_online ORDER BY (a.end_date IS NULL OR a.end_date >= CURRENT_DATE) DESC, COALESCE(ep.full_name, eu.username), a.start_date DESC`))
      .map(shapeAsg);
  }

  async function assign(a, body) {
    needManage(a);
    const userId = Number(body.employee_user_id);
    const t = await one(`SELECT id, code, version, state FROM hr_kra_templates WHERE id = $1 AND code IS NOT NULL`, [Number(body.template_id)]);
    if (!t) throw bad('Pick a template');
    if (t.state !== 'active') throw bad('Make the template active first');
    const emp = await one('SELECT id, username FROM users WHERE id = $1 AND COALESCE(is_active, TRUE)', [userId]);
    if (!emp) throw bad('Pick the employee');
    const reviewer = C.num(body.reviewer_user_id);
    const approver = C.num(body.approver_user_id);
    if (!reviewer) throw bad('Pick the reviewer');
    if (!approver) throw bad('Pick the approver');
    if (reviewer === userId || approver === userId) throw bad('A person cannot review or approve their own KRA');
    const start = C.isDay(body.start_date) ? body.start_date : C.todayIst();
    const end = C.isDay(body.end_date) ? body.end_date : null;
    if (end && end < start) throw bad('End date is before the start date');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.reminder_time || '')) ? body.reminder_time : '18:00';
    const lockDays = Math.max(0, Math.min(31, parseInt(body.lock_after_days, 10) || 3));
    const items = (await q(`SELECT ${ITEM_COLS} FROM hr_kra_template_items WHERE template_id = $1 ORDER BY display_order, id`, [t.id]));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // An earlier KRA of this person ends the day before (history stays).
      await client.query(
        `UPDATE hr_kra_assignments SET end_date = $2::date - 1
          WHERE kra_online AND employee_user_id = $1 AND COALESCE(is_active, TRUE) AND start_date < $2::date
            AND (end_date IS NULL OR end_date >= $2::date)`, [userId, start]);
      await client.query(
        `UPDATE hr_kra_assignments SET is_active = FALSE
          WHERE kra_online AND employee_user_id = $1 AND COALESCE(is_active, TRUE) AND start_date >= $2::date`, [userId, start]);
      const aid = (await client.query(
        `INSERT INTO hr_kra_assignments (template_id, employee_user_id, assignment_mode, start_date, end_date, assigned_by, is_active,
            template_version, reviewer_user_id, approver_user_id, reminder_time, lock_after_days, kra_online)
         VALUES ($1,$2,'individual',$3::date,$4::date,$5,TRUE,$6,$7,$8,$9,$10,TRUE) RETURNING id`,
        [t.id, userId, start, end, a.username, t.version, reviewer, approver, time, lockDays])).rows[0].id;
      const rows = items.map((i) => ({ ...i, template_item_id: i.id }));
      await insertItems(client, 'hr_kra_assignment_items', 'assignment_id', aid, rows, { template_item_id: (i) => i.template_item_id });
      await client.query('COMMIT');
      await event({ employee_user_id: userId, assignment_id: aid, kind: 'assign', to_value: `${t.code} v${t.version}`, by_user: a.username });
      await notify.send(pool, [emp.username], 'KRA assigned',
        `🎯 Your KRA (${t.code} v${t.version}) starts on ${start}. Fill it every day in JMS → KRA → My KRA.`);
      return shapeAsg(await assignmentById(aid));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function endAssignment(a, id, body) {
    needManage(a);
    const asg = await assignmentById(id);
    if (!asg) throw notFound('Assignment not found');
    const end = C.isDay(body.end_date) ? body.end_date : C.todayIst();
    if (end < asg.start_date) {
      await pool.query('UPDATE hr_kra_assignments SET is_active = FALSE WHERE id = $1', [asg.id]);
    } else {
      await pool.query('UPDATE hr_kra_assignments SET end_date = $2::date WHERE id = $1', [asg.id, end]);
    }
    await event({ employee_user_id: asg.employee_user_id, assignment_id: asg.id, kind: 'end', to_value: end, by_user: a.username });
    return { ok: true };
  }

  async function me(a) {
    const today = C.todayIst();
    const asg = await assignmentFor(a.id, today);
    const reviews = await one(`SELECT
        COUNT(*) FILTER (WHERE reviewer_user_id = $1)::int AS reviewer,
        COUNT(*) FILTER (WHERE approver_user_id = $1)::int AS approver
       FROM hr_kra_assignments WHERE kra_online AND COALESCE(is_active, TRUE) AND (end_date IS NULL OR end_date >= CURRENT_DATE - 40)`, [a.id]);
    return {
      user: { id: a.id, username: a.username, full_name: a.full_name || a.username, designation: a.designation },
      rights: a.rights,
      is_reviewer: reviews.reviewer > 0 || a.rights.review_all,
      is_approver: reviews.approver > 0 || a.rights.approve_all,
      assignment: asg ? shapeAsg(asg) : null,
      today,
      behaviours: C.BEHAVIOURS,
      input_types: C.INPUT_TYPES,
      auto_sources: require('./kraAuto').sourceList()
    };
  }

  return {
    HttpError, loadActor, people, me, my, saveDraft, submit, addFile, removeFile, getFile,
    monthSheet, computeMonth, reviewQueue, reviewEntries, behaviourGet, behaviourSave, monthAction, allowLateFill, team,
    templates, templateGet, templateSave, templateActivate, templateNewVersion, templateDelete, seedItTemplates,
    assignments, assign, endAssignment, assignmentById, assignmentFor, itemsOf, nameOf
  };
}

module.exports = { createKraService, HttpError };
