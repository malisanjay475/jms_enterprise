'use strict';

/**
 * HRMS Phase 4b: recruitment. Openings (who we need) and candidates moving through
 * applied -> screening -> interview -> offer -> joined (or rejected / withdrawn).
 * A candidate can be linked to an AI Interview Panel record (hr_interviews) and, on joining,
 * to the employee made on People & KRA.
 *
 * Tables (MAIN only, not synced; a LOCAL refuses writes):
 *   hr_openings          title, department, positions, salary band, status open/on_hold/closed
 *   hr_candidates        one per person per opening, current stage, offer details
 *   hr_candidate_events  every stage move with note and who did it
 *
 * Who: HR only (admin / superadmin / hr_manager). Website routes on /api/hrms/recruit.
 */

const { sendServerError } = require('../../app/httpErrors');
const x = require('./exitCore');
const ac = require('./attendanceCore');

const HR_ROLES = new Set(['admin', 'superadmin', 'hr_manager']);
const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const dayStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const SOURCES = ['Walk-in', 'Employee referral', 'Consultant', 'Job portal', 'Newspaper', 'Campus / ITI', 'Social media', 'Other'];
const OPENING_STATUS = ['open', 'on_hold', 'closed'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

async function ensureRecruitSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_openings (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      department TEXT,
      factory_id INTEGER,
      positions INTEGER NOT NULL DEFAULT 1,
      skills TEXT,
      experience TEXT,
      salary_min NUMERIC(12,2),
      salary_max NUMERIC(12,2),
      target_date DATE,
      requested_by TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      note TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_candidates (
      id SERIAL PRIMARY KEY,
      opening_id INTEGER REFERENCES hr_openings(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      city TEXT,
      source TEXT,
      referred_by TEXT,
      experience_years NUMERIC(4,1),
      current_salary NUMERIC(12,2),
      expected_salary NUMERIC(12,2),
      notice_days INTEGER,
      stage TEXT NOT NULL DEFAULT 'applied',
      rating INTEGER,
      notes TEXT,
      interview_at TIMESTAMPTZ,
      interview_id INTEGER,
      offer_salary NUMERIC(12,2),
      offer_doj DATE,
      offer_designation TEXT,
      offered_at TIMESTAMPTZ,
      close_reason TEXT,
      joined_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_candidates_opening ON hr_candidates (opening_id, stage);
    CREATE INDEX IF NOT EXISTS hr_candidates_phone ON hr_candidates (phone);
    CREATE TABLE IF NOT EXISTS hr_candidate_events (
      id BIGSERIAL PRIMARY KEY,
      candidate_id INTEGER NOT NULL REFERENCES hr_candidates(id) ON DELETE CASCADE,
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      note TEXT,
      actor TEXT,
      at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

function registerHrmsRecruitRoutes(app, pool) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) readyPromise = ensureRecruitSchema(pool).catch((err) => { readyPromise = null; throw err; });
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-recruit] schema (will retry on first use):', err.message));

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query('SELECT id, username, role_code FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    if (!HR_ROLES.has(lower(u.role_code))) throw new HttpError(403, 'Only HR can open recruitment');
    return { id: Number(u.id), username: u.username };
  }

  const openingOut = (r) => r && ({ ...r, id: Number(r.id), positions: Number(r.positions), salary_min: num(r.salary_min), salary_max: num(r.salary_max),
    target_date: dayStr(r.target_date), joined: Number(r.joined || 0), active: Number(r.active || 0), total: Number(r.total || 0) });
  const candOut = (r) => r && ({ ...r, id: Number(r.id), opening_id: r.opening_id ? Number(r.opening_id) : null, experience_years: num(r.experience_years),
    current_salary: num(r.current_salary), expected_salary: num(r.expected_salary), offer_salary: num(r.offer_salary), offer_doj: dayStr(r.offer_doj),
    stage_label: x.STAGE_LABEL[r.stage] || r.stage, next: x.STAGE_NEXT[r.stage] || [] });

  async function setup() {
    const { rows: depts } = await pool.query(`SELECT DISTINCT department FROM hr_employee_profiles WHERE department IS NOT NULL AND department <> '' ORDER BY 1`).catch(() => ({ rows: [] }));
    const { rows: ivs } = await pool.query(`SELECT id, candidate_name, applied_role, result, final_score, created_at FROM hr_interviews ORDER BY id DESC LIMIT 200`).catch(() => ({ rows: [] }));
    return { ok: true, stages: x.STAGES.map((s) => ({ key: s, label: x.STAGE_LABEL[s], next: x.STAGE_NEXT[s] })), sources: SOURCES, departments: depts.map((d) => d.department),
      interviews: ivs.map((i) => ({ id: Number(i.id), name: i.candidate_name, role: i.applied_role, result: i.result, score: num(i.final_score) })) };
  }

  /* ---------- openings ---------- */

  async function openings(q) {
    const { rows } = await pool.query(
      `SELECT o.*, COUNT(c.id) AS total, COUNT(c.id) FILTER (WHERE c.stage = 'joined') AS joined,
              COUNT(c.id) FILTER (WHERE c.stage IN ('applied', 'screening', 'interview', 'offer')) AS active
         FROM hr_openings o LEFT JOIN hr_candidates c ON c.opening_id = o.id
        WHERE ($1::text IS NULL OR o.status = $1) GROUP BY o.id
        ORDER BY CASE o.status WHEN 'open' THEN 0 WHEN 'on_hold' THEN 1 ELSE 2 END, o.target_date NULLS LAST, o.id DESC`, [q.status || null]);
    return { ok: true, rows: rows.map(openingOut) };
  }

  async function openingSave(a, b) {
    mainOnly();
    const title = clean(b.title, 120);
    if (!title) throw bad('Write the job title');
    const positions = Math.round(num(b.positions, 1));
    if (!(positions >= 1 && positions <= 500)) throw bad('Positions must be between 1 and 500');
    const smin = num(b.salary_min);
    const smax = num(b.salary_max);
    if ((smin !== null && smin < 0) || (smax !== null && smax < 0)) throw bad('Salary cannot be negative');
    if (smin !== null && smax !== null && smax < smin) throw bad('Maximum salary is below the minimum');
    const target = b.target_date ? String(b.target_date).slice(0, 10) : null;
    if (target && !ac.validDay(target)) throw bad('Pick a valid target date');
    const vals = [title, clean(b.department, 80), num(b.factory_id), positions, clean(b.skills, 500), clean(b.experience, 80), smin, smax, target, clean(b.requested_by, 80), clean(b.note, 500)];
    let row;
    if (b.id) {
      ({ rows: [row] } = await pool.query(
        `UPDATE hr_openings SET title=$2, department=$3, factory_id=$4, positions=$5, skills=$6, experience=$7, salary_min=$8, salary_max=$9, target_date=$10,
           requested_by=$11, note=$12, updated_at=NOW() WHERE id=$1 RETURNING *`, [Number(b.id), ...vals]));
      if (!row) throw new HttpError(404, 'Opening not found');
    } else {
      ({ rows: [row] } = await pool.query(
        `INSERT INTO hr_openings (title, department, factory_id, positions, skills, experience, salary_min, salary_max, target_date, requested_by, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [...vals, a.username]));
    }
    return { ok: true, opening: openingOut(row) };
  }

  async function openingStatus(a, id, b) {
    mainOnly();
    if (!OPENING_STATUS.includes(b.status)) throw bad('Unknown status');
    const { rows: [row] } = await pool.query('UPDATE hr_openings SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [Number(id), b.status]);
    if (!row) throw new HttpError(404, 'Opening not found');
    return { ok: true, opening: openingOut(row) };
  }

  /* ---------- candidates ---------- */

  async function candidates(q) {
    const where = [];
    const p = [];
    if (q.opening) { p.push(Number(q.opening)); where.push(`c.opening_id = $${p.length}`); }
    if (q.stage) { p.push(String(q.stage)); where.push(`c.stage = $${p.length}`); }
    if (q.q) { p.push(`%${String(q.q).slice(0, 60)}%`); where.push(`(c.full_name ILIKE $${p.length} OR c.phone ILIKE $${p.length} OR c.city ILIKE $${p.length})`); }
    const { rows } = await pool.query(
      `SELECT c.*, o.title AS opening_title, o.department AS opening_department, i.final_score AS interview_score, i.result AS interview_result
         FROM hr_candidates c LEFT JOIN hr_openings o ON o.id = c.opening_id LEFT JOIN hr_interviews i ON i.id = c.interview_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.updated_at DESC LIMIT 500`, p).catch(async (err) => {
      if (err.code !== '42P01') throw err; // hr_interviews not made yet
      return pool.query(`SELECT c.*, o.title AS opening_title, o.department AS opening_department FROM hr_candidates c LEFT JOIN hr_openings o ON o.id = c.opening_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.updated_at DESC LIMIT 500`, p);
    });
    const counts = {};
    for (const s of x.STAGES) counts[s] = 0;
    for (const r of rows) counts[r.stage] = (counts[r.stage] || 0) + 1;
    return { ok: true, rows: rows.map(candOut), counts };
  }

  async function candidateOf(id) {
    const { rows: [r] } = await pool.query(
      `SELECT c.*, o.title AS opening_title, o.department AS opening_department FROM hr_candidates c LEFT JOIN hr_openings o ON o.id = c.opening_id WHERE c.id = $1`, [Number(id)]);
    if (!r) throw new HttpError(404, 'Candidate not found');
    return candOut(r);
  }

  async function candidate(id) {
    const c = await candidateOf(id);
    const { rows: ev } = await pool.query('SELECT from_stage, to_stage, note, actor, at FROM hr_candidate_events WHERE candidate_id = $1 ORDER BY at, id', [c.id]);
    const { rows: dup } = c.phone ? await pool.query(
      `SELECT c.id, c.full_name, c.stage, c.created_at, o.title AS opening_title FROM hr_candidates c LEFT JOIN hr_openings o ON o.id = c.opening_id
        WHERE c.phone = $1 AND c.id <> $2 ORDER BY c.id DESC LIMIT 5`, [c.phone, c.id]) : { rows: [] };
    let joined = null;
    if (c.joined_user_id) {
      const { rows: [p] } = await pool.query('SELECT employee_code, full_name FROM hr_employee_profiles WHERE user_id = $1', [c.joined_user_id]);
      joined = p || null;
    }
    return { ok: true, candidate: c, events: ev.map((e) => ({ ...e, from_label: x.STAGE_LABEL[e.from_stage] || null, to_label: x.STAGE_LABEL[e.to_stage] || e.to_stage })),
      earlier: dup.map((d) => ({ ...d, id: Number(d.id), stage_label: x.STAGE_LABEL[d.stage] })), joined_employee: joined };
  }

  async function candidateSave(a, b) {
    mainOnly();
    const name = clean(b.full_name, 120);
    if (!name) throw bad('Write the candidate name');
    const phone = b.phone ? x.cleanPhone(b.phone) : null;
    if (b.phone && !phone) throw bad('Mobile number must be 10 digits starting with 6, 7, 8 or 9');
    const email = clean(b.email, 120);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Email does not look right');
    const openingId = b.opening_id ? Number(b.opening_id) : null;
    if (openingId) {
      const { rows } = await pool.query('SELECT status FROM hr_openings WHERE id = $1', [openingId]);
      if (!rows.length) throw bad('Opening not found');
    }
    const source = SOURCES.includes(b.source) ? b.source : null;
    const rating = num(b.rating) === null ? null : Math.max(1, Math.min(5, Math.round(num(b.rating))));
    let interviewId = num(b.interview_id);
    if (interviewId !== null) {
      const { rows } = await pool.query('SELECT 1 FROM hr_interviews WHERE id = $1', [interviewId]).catch(() => ({ rows: [] }));
      if (!rows.length) interviewId = null;
    }
    const vals = [openingId, name, phone, email, clean(b.city, 60), source, clean(b.referred_by, 80), num(b.experience_years), num(b.current_salary), num(b.expected_salary),
      num(b.notice_days) === null ? null : Math.round(num(b.notice_days)), rating, clean(b.notes, 2000), interviewId];
    let row;
    if (b.id) {
      ({ rows: [row] } = await pool.query(
        `UPDATE hr_candidates SET opening_id=$2, full_name=$3, phone=$4, email=$5, city=$6, source=$7, referred_by=$8, experience_years=$9, current_salary=$10,
           expected_salary=$11, notice_days=$12, rating=$13, notes=$14, interview_id=$15, updated_at=NOW() WHERE id=$1 RETURNING id`, [Number(b.id), ...vals]));
      if (!row) throw new HttpError(404, 'Candidate not found');
    } else {
      if (phone && openingId) {
        const { rows: [d] } = await pool.query(`SELECT id FROM hr_candidates WHERE phone = $1 AND opening_id = $2 AND stage NOT IN ('rejected', 'withdrawn')`, [phone, openingId]);
        if (d) throw bad('This mobile number is already in this opening');
      }
      ({ rows: [row] } = await pool.query(
        `INSERT INTO hr_candidates (opening_id, full_name, phone, email, city, source, referred_by, experience_years, current_salary, expected_salary, notice_days, rating, notes, interview_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [...vals, a.username]));
      await pool.query(`INSERT INTO hr_candidate_events (candidate_id, from_stage, to_stage, note, actor) VALUES ($1, NULL, 'applied', $2, $3)`,
        [row.id, source ? `Source: ${source}` : null, a.username]);
    }
    return candidate(row.id);
  }

  async function move(a, id, b) {
    mainOnly();
    const c = await candidateOf(id);
    const to = String(b.to || '');
    if (!x.canMove(c.stage, to)) throw bad(`Cannot move from ${x.STAGE_LABEL[c.stage]} to ${x.STAGE_LABEL[to] || to}`);
    const set = ['stage = $2', 'updated_at = NOW()'];
    const p = [c.id, to];
    const add = (col, v) => { p.push(v); set.push(`${col} = $${p.length}`); };
    if (to === 'interview' && b.interview_at) {
      const t = new Date(b.interview_at);
      if (Number.isNaN(t.getTime())) throw bad('Pick the interview date and time');
      add('interview_at', t.toISOString());
    }
    if (to === 'offer') {
      const sal = num(b.offer_salary);
      if (!(sal > 0)) throw bad('Write the offered monthly salary');
      const doj = String(b.offer_doj || '').slice(0, 10);
      if (!ac.validDay(doj)) throw bad('Pick the joining date');
      add('offer_salary', sal); add('offer_doj', doj); add('offer_designation', clean(b.offer_designation, 80) || c.opening_title || null);
      set.push('offered_at = NOW()');
    }
    if (to === 'joined') {
      const uid = num(b.user_id);
      if (uid !== null) {
        const { rows } = await pool.query('SELECT 1 FROM hr_employee_profiles WHERE user_id = $1', [uid]);
        if (!rows.length) throw bad('That employee is not on People & KRA');
        const { rows: taken } = await pool.query('SELECT id FROM hr_candidates WHERE joined_user_id = $1 AND id <> $2', [uid, c.id]);
        if (taken.length) throw bad('That employee is already linked to another candidate');
        add('joined_user_id', uid);
      }
    }
    if (to === 'rejected' || to === 'withdrawn') {
      const r = clean(b.reason, 200);
      if (!r) throw bad('Write the reason');
      add('close_reason', r);
    }
    if (to === 'screening' && (c.stage === 'rejected' || c.stage === 'withdrawn')) set.push('close_reason = NULL');
    await pool.query(`UPDATE hr_candidates SET ${set.join(', ')} WHERE id = $1`, p);
    await pool.query('INSERT INTO hr_candidate_events (candidate_id, from_stage, to_stage, note, actor) VALUES ($1, $2, $3, $4, $5)',
      [c.id, c.stage, to, clean(b.note || b.reason, 500), a.username]);
    // When an opening is full, close it.
    if (to === 'joined' && c.opening_id) {
      await pool.query(`UPDATE hr_openings o SET status = 'closed', updated_at = NOW() WHERE o.id = $1 AND o.status = 'open'
        AND o.positions <= (SELECT COUNT(*) FROM hr_candidates WHERE opening_id = o.id AND stage = 'joined')`, [c.opening_id]);
    }
    return candidate(c.id);
  }

  async function linkEmployee(a, id, b) {
    mainOnly();
    const c = await candidateOf(id);
    if (c.stage !== 'joined') throw bad('Move the candidate to Joined first');
    const uid = num(b.user_id);
    if (uid === null) throw bad('Pick the employee');
    const { rows } = await pool.query('SELECT 1 FROM hr_employee_profiles WHERE user_id = $1', [uid]);
    if (!rows.length) throw bad('That employee is not on People & KRA');
    const { rows: taken } = await pool.query('SELECT id FROM hr_candidates WHERE joined_user_id = $1 AND id <> $2', [uid, c.id]);
    if (taken.length) throw bad('That employee is already linked to another candidate');
    await pool.query('UPDATE hr_candidates SET joined_user_id = $2, updated_at = NOW() WHERE id = $1', [c.id, uid]);
    // Fill the joining date on the employee if it is empty.
    if (c.offer_doj) {
      await pool.query(`INSERT INTO hr_employee_details (user_id, date_of_joining, updated_by) VALUES ($1, $2, $3)
        ON CONFLICT (user_id) DO UPDATE SET date_of_joining = COALESCE(hr_employee_details.date_of_joining, EXCLUDED.date_of_joining), updated_at = NOW()`,
      [uid, c.offer_doj, a.username]).catch(() => {});
    }
    return candidate(c.id);
  }

  async function dashboard() {
    const { rows: [k] } = await pool.query(
      `SELECT (SELECT COUNT(*) FROM hr_openings WHERE status = 'open') AS open_openings,
              (SELECT COALESCE(SUM(positions), 0) FROM hr_openings WHERE status = 'open') AS open_positions,
              (SELECT COUNT(*) FROM hr_candidates WHERE stage IN ('applied', 'screening', 'interview', 'offer')) AS in_process,
              (SELECT COUNT(*) FROM hr_candidates WHERE stage = 'interview' AND interview_at::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS interviews_today,
              (SELECT COUNT(*) FROM hr_candidates WHERE stage = 'offer') AS offers_out,
              (SELECT COUNT(*) FROM hr_candidates WHERE stage = 'joined' AND updated_at >= date_trunc('month', NOW())) AS joined_this_month`);
    const { rows: src } = await pool.query(
      `SELECT COALESCE(source, 'Not set') AS source, COUNT(*) AS total, COUNT(*) FILTER (WHERE stage = 'joined') AS joined
         FROM hr_candidates WHERE created_at >= NOW() - INTERVAL '365 days' GROUP BY 1 ORDER BY 2 DESC`);
    const { rows: up } = await pool.query(
      `SELECT c.id, c.full_name, c.phone, c.interview_at, o.title AS opening_title FROM hr_candidates c LEFT JOIN hr_openings o ON o.id = c.opening_id
        WHERE c.stage = 'interview' AND c.interview_at >= NOW() - INTERVAL '2 hours' ORDER BY c.interview_at LIMIT 20`);
    const out = {};
    for (const [key, v] of Object.entries(k)) out[key] = Number(v);
    return { ok: true, kpi: out, sources: src.map((s) => ({ source: s.source, total: Number(s.total), joined: Number(s.joined) })),
      upcoming: up.map((u) => ({ ...u, id: Number(u.id) })) };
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
  const R = '/api/hrms/recruit';
  app.get(`${R}/setup`, wrap(() => setup()));
  app.get(`${R}/dashboard`, wrap(() => dashboard()));
  app.get(`${R}/openings`, wrap((a, req) => openings(req.query || {})));
  app.post(`${R}/opening`, wrap((a, req) => openingSave(a, req.body || {})));
  app.post(`${R}/opening/:id/status`, wrap((a, req) => openingStatus(a, req.params.id, req.body || {})));
  app.get(`${R}/candidates`, wrap((a, req) => candidates(req.query || {})));
  app.post(`${R}/candidate`, wrap((a, req) => candidateSave(a, req.body || {})));
  app.get(`${R}/candidate/:id`, wrap((a, req) => candidate(req.params.id)));
  app.post(`${R}/candidate/:id/move`, wrap((a, req) => move(a, req.params.id, req.body || {})));
  app.post(`${R}/candidate/:id/link`, wrap((a, req) => linkEmployee(a, req.params.id, req.body || {})));

  return { ready };
}

module.exports = { registerHrmsRecruitRoutes, ensureRecruitSchema };
