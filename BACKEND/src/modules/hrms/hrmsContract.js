'use strict';

/**
 * HRMS Phase 6: contract labour. Contractors, their workers (gate pass, photo), the daily muster,
 * monthly wages, the contractor's bill and the CLRA registers. Rules live in ./contractCore.js.
 * Website only, HR only. MAIN only, not synced (a LOCAL refuses writes).
 *
 * Tables
 *   hr_contract_settings     key -> JSON (service charge, GST, TDS, weekly off paid, wage due day, pass validity)
 *   hr_contractors           firm, owner, PAN / GSTIN, PF / ESIC codes, CLRA licence (no, valid to, max workers), contract period
 *   hr_contract_workers      worker register (Form XIII): code CW-0001, skill, daily wage, PF / ESIC, bank, photo, gate pass, device PIN
 *   hr_contract_muster       one row per worker per day (Form XVI): P / H / PH / WO / L / A + OT hours; source manual / device
 *   hr_contract_punches      raw biometric punches of contract workers (from the phase 5 machines)
 *   hr_contract_wage_runs    one per contractor per month: draft (inputs) -> locked (lines + bill frozen) -> paid
 *   hr_contract_wage_lines   frozen wage lines (Form XVII / XIX)
 */

const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');
const cc = require('./contractCore');
const pc = require('./punchCore');

const UNLOCK_ROLES = new Set(['admin', 'superadmin']);
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const todayIst = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const dayIst = (ms) => new Date(Number(ms) + 330 * 60000).toISOString().slice(0, 10);
const hhmmIst = (ms) => new Date(Number(ms) + 330 * 60000).toISOString().slice(11, 16);
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
};
const maskAc = (v) => (v ? `XXXX${String(v).slice(-4)}` : null);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);
const notFound = (m) => new HttpError(404, m);

function runtime() {
  try { return require('../chat/chatSync').runtime(); } catch { /* tests */ }
  return { serverType: process.env.SERVER_TYPE || 'STANDALONE' };
}
const isLocal = () => String(runtime().serverType || '').toUpperCase() === 'LOCAL';

async function ensureContractSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_contract_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS hr_contractors (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      owner_name TEXT, phone TEXT, email TEXT, address TEXT,
      pan TEXT, gstin TEXT, pf_code TEXT, esic_code TEXT,
      licence_no TEXT, licence_valid_to DATE, licence_max_workers INTEGER,
      work_nature TEXT, work_location TEXT, contract_from DATE, contract_to DATE,
      service_pct NUMERIC, tds_pct NUMERIC,
      factory_id INTEGER,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_contract_workers (
      id SERIAL PRIMARY KEY,
      contractor_id INTEGER NOT NULL REFERENCES hr_contractors(id),
      worker_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      father_name TEXT, gender TEXT, dob DATE, phone TEXT, address TEXT, aadhaar_last4 TEXT,
      skill TEXT NOT NULL DEFAULT 'unskilled',
      designation TEXT, department TEXT,
      daily_wage NUMERIC NOT NULL,
      pf BOOLEAN NOT NULL DEFAULT TRUE, esic BOOLEAN NOT NULL DEFAULT TRUE,
      uan TEXT, esic_no TEXT,
      bank_name TEXT, bank_ac TEXT, ifsc TEXT,
      join_date DATE NOT NULL,
      leave_date DATE, leave_reason TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      block_reason TEXT,
      pass_valid_to DATE,
      pin TEXT,
      photo BYTEA, photo_type TEXT,
      created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_contract_workers_c ON hr_contract_workers (contractor_id, status);
    CREATE TABLE IF NOT EXISTS hr_contract_muster (
      worker_id INTEGER NOT NULL REFERENCES hr_contract_workers(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      status TEXT NOT NULL,
      ot_hours NUMERIC NOT NULL DEFAULT 0,
      in_time TEXT, out_time TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      entered_by TEXT, entered_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (worker_id, day)
    );
    CREATE TABLE IF NOT EXISTS hr_contract_punches (
      worker_id INTEGER NOT NULL REFERENCES hr_contract_workers(id) ON DELETE CASCADE,
      punch_at TIMESTAMPTZ NOT NULL,
      device_id INTEGER,
      PRIMARY KEY (worker_id, punch_at)
    );
    CREATE TABLE IF NOT EXISTS hr_contract_wage_runs (
      id SERIAL PRIMARY KEY,
      contractor_id INTEGER NOT NULL REFERENCES hr_contractors(id),
      month TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      inputs JSONB NOT NULL DEFAULT '{}'::jsonb,
      bill JSONB,
      bill_no TEXT,
      locked_by TEXT, locked_at TIMESTAMPTZ,
      wages_paid_on DATE, payment_ref TEXT,
      pf_challan_ref TEXT, pf_challan_amount NUMERIC,
      esic_challan_ref TEXT, esic_challan_amount NUMERIC,
      bill_paid_on DATE, bill_paid_ref TEXT,
      paid_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (contractor_id, month)
    );
    CREATE TABLE IF NOT EXISTS hr_contract_wage_lines (
      run_id INTEGER NOT NULL REFERENCES hr_contract_wage_runs(id) ON DELETE CASCADE,
      worker_id INTEGER NOT NULL REFERENCES hr_contract_workers(id),
      line JSONB NOT NULL,
      PRIMARY KEY (run_id, worker_id)
    );
  `);
}

function registerHrmsContractRoutes(app, pool, { payroll, punch } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = Promise.resolve()
        .then(() => (isLocal() ? null : ensureContractSchema(pool)))
        .catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-contract] schema (will retry on first use):', err.message));

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query('SELECT id, username, role_code FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    const role = lower(u.role_code);
    if (!accessEngine.hasRight(u, 'hr.manage')) throw forbidden('Contract labour is for HR only');
    return { id: Number(u.id), username: u.username, role, can_unlock: UNLOCK_ROLES.has(role) };
  }

  async function settings() {
    const { rows } = await pool.query('SELECT key, value FROM hr_contract_settings');
    const s = { ...cc.DEFAULT_CONTRACT_SETTINGS };
    for (const r of rows) s[r.key] = r.value;
    return s;
  }
  const payrollSettings = async () => (payroll && payroll.settings ? payroll.settings() : {});

  const contractorRow = (r) => ({ ...r, id: Number(r.id), licence_valid_to: r.licence_valid_to ? dayIst(new Date(r.licence_valid_to).getTime()) : null,
    contract_from: r.contract_from ? dayIst(new Date(r.contract_from).getTime()) : null, contract_to: r.contract_to ? dayIst(new Date(r.contract_to).getTime()) : null,
    service_pct: num(r.service_pct), tds_pct: num(r.tds_pct), licence_max_workers: num(r.licence_max_workers) });
  const asDay = (v) => (v ? dayIst(new Date(v).getTime()) : null);
  const workerRow = (r, full = false) => {
    const o = { id: Number(r.id), contractor_id: Number(r.contractor_id), contractor: r.contractor || null, worker_code: r.worker_code, full_name: r.full_name,
      father_name: r.father_name, gender: r.gender, dob: asDay(r.dob), phone: r.phone, skill: r.skill, designation: r.designation, department: r.department,
      daily_wage: Number(r.daily_wage), pf: r.pf, esic: r.esic, uan: r.uan, esic_no: r.esic_no, join_date: asDay(r.join_date), leave_date: asDay(r.leave_date),
      leave_reason: r.leave_reason, status: r.status, block_reason: r.block_reason, pass_valid_to: asDay(r.pass_valid_to), pin: r.pin, has_photo: !!r.has_photo,
      aadhaar_last4: r.aadhaar_last4, bank_ac_masked: maskAc(r.bank_ac), bank_name: r.bank_name, ifsc: r.ifsc };
    if (full) { o.address = r.address; o.bank_ac = r.bank_ac; }
    return o;
  };

  /* ---------------- setup ---------------- */

  async function setup(a) {
    const today = todayIst();
    const [st, { rows: cons }, { rows: counts }, { rows: [onsite] }, { rows: factories }] = await Promise.all([
      settings(),
      pool.query('SELECT * FROM hr_contractors ORDER BY is_active DESC, name'),
      pool.query(`SELECT contractor_id, COUNT(*) FILTER (WHERE status = 'active')::int AS active, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'active' AND pass_valid_to < $1::date)::int AS pass_expired FROM hr_contract_workers GROUP BY contractor_id`, [today]),
      pool.query(`SELECT COUNT(*) FILTER (WHERE m.status IN ('P','H'))::int AS n FROM hr_contract_muster m WHERE m.day = $1::date`, [today]),
      pool.query('SELECT id, name FROM factories ORDER BY id').catch(() => ({ rows: [] }))
    ]);
    const byC = new Map(counts.map((c) => [Number(c.contractor_id), c]));
    const contractors = cons.map((r) => {
      const c = contractorRow(r);
      const n = byC.get(c.id) || { active: 0, total: 0, pass_expired: 0 };
      return { ...c, workers_active: n.active, workers_total: n.total, passes_expired: n.pass_expired,
        checks: c.is_active ? cc.contractorChecks(c, { today, activeWorkers: n.active }) : [] };
    });
    const active = contractors.filter((c) => c.is_active);
    return { ok: true, settings: st, skills: cc.SKILLS, muster_codes: cc.MUSTER, contractors, factories, can_unlock: a.can_unlock, today,
      kpi: { contractors: active.length, workers: active.reduce((t, c) => t + c.workers_active, 0), on_site_today: onsite.n,
        alerts: active.reduce((t, c) => t + c.checks.length, 0), passes_expired: active.reduce((t, c) => t + c.passes_expired, 0) } };
  }

  async function settingsSave(a, b) {
    mainOnly();
    const next = {};
    const ranges = { service_pct: [0, 50], gst_pct: [0, 28], tds_pct: [0, 10], wage_due_day: [1, 10], pass_valid_days: [7, 1095], min_age: [14, 21] };
    for (const [k, [lo, hi]] of Object.entries(ranges)) {
      if (b[k] === undefined || b[k] === '') continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw bad(`${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}`);
      next[k] = v;
    }
    if (b.gst_on !== undefined) { if (!['charge', 'total'].includes(b.gst_on)) throw bad('Pick what GST is charged on'); next.gst_on = b.gst_on; }
    if (b.weekly_off_paid !== undefined) next.weekly_off_paid = b.weekly_off_paid === true;
    for (const [k, v] of Object.entries(next)) {
      await pool.query(`INSERT INTO hr_contract_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [k, JSON.stringify(v), a.username]);
    }
    return setup(a);
  }

  /* ---------------- contractors ---------------- */

  async function contractorSave(a, b) {
    mainOnly();
    const name = clean(b.name, 120);
    if (!name) throw bad('Give the contractor firm name');
    const pan = b.pan ? String(b.pan).trim().toUpperCase() : null;
    if (pan && !cc.validPan(pan)) throw bad('PAN is not right (e.g. ABCDE1234F)');
    const gstin = b.gstin ? String(b.gstin).trim().toUpperCase() : null;
    if (gstin && !cc.validGstin(gstin)) throw bad('GSTIN is not right (15 characters, e.g. 24ABCDE1234F1Z5)');
    for (const k of ['licence_valid_to', 'contract_from', 'contract_to']) if (b[k] && !cc.validDay(b[k])) throw bad('A date is not right');
    if (b.contract_from && b.contract_to && b.contract_to < b.contract_from) throw bad('Contract ends before it starts');
    const pct = (v, hi) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > hi) throw bad('A percentage is not right'); return n; };
    const vals = [name, clean(b.owner_name, 80), clean(b.phone, 20), clean(b.email, 120), clean(b.address, 400), pan, gstin, clean(b.pf_code, 40), clean(b.esic_code, 40),
      clean(b.licence_no, 60), b.licence_valid_to || null, num(b.licence_max_workers), clean(b.work_nature, 200), clean(b.work_location, 120), b.contract_from || null, b.contract_to || null,
      pct(b.service_pct, 50), pct(b.tds_pct, 10), num(b.factory_id)];
    if (b.id) {
      const { rowCount } = await pool.query(`UPDATE hr_contractors SET name=$2, owner_name=$3, phone=$4, email=$5, address=$6, pan=$7, gstin=$8, pf_code=$9, esic_code=$10,
        licence_no=$11, licence_valid_to=$12, licence_max_workers=$13, work_nature=$14, work_location=$15, contract_from=$16, contract_to=$17, service_pct=$18, tds_pct=$19,
        factory_id=$20, is_active=TRUE, updated_at=NOW() WHERE id=$1`, [Number(b.id), ...vals]);
      if (!rowCount) throw notFound('Contractor not found');
    } else {
      await pool.query(`INSERT INTO hr_contractors (name, owner_name, phone, email, address, pan, gstin, pf_code, esic_code, licence_no, licence_valid_to, licence_max_workers,
        work_nature, work_location, contract_from, contract_to, service_pct, tds_pct, factory_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [...vals, a.username]);
    }
    return setup(a);
  }

  async function contractorClose(a, id) {
    mainOnly();
    const { rows: [n] } = await pool.query(`SELECT COUNT(*)::int AS n FROM hr_contract_workers WHERE contractor_id = $1 AND status = 'active'`, [Number(id)]);
    if (n.n) throw bad(`${n.n} worker${n.n > 1 ? 's are' : ' is'} still active. Mark them left first.`);
    await pool.query('UPDATE hr_contractors SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [Number(id)]);
    return setup(a);
  }

  /* ---------------- workers ---------------- */

  async function workers(q) {
    const where = [];
    const vals = [];
    if (q.contractor) { vals.push(Number(q.contractor)); where.push(`w.contractor_id = $${vals.length}`); }
    if (q.status && q.status !== 'all') { vals.push(String(q.status)); where.push(`w.status = $${vals.length}`); }
    if (q.q) { vals.push(`%${String(q.q).toLowerCase().slice(0, 60)}%`); where.push(`(LOWER(w.full_name) LIKE $${vals.length} OR LOWER(w.worker_code) LIKE $${vals.length} OR LOWER(COALESCE(w.phone,'')) LIKE $${vals.length})`); }
    const { rows } = await pool.query(`SELECT w.*, (w.photo IS NOT NULL) AS has_photo, c.name AS contractor FROM hr_contract_workers w JOIN hr_contractors c ON c.id = w.contractor_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY w.status = 'active' DESC, c.name, w.full_name LIMIT 3000`, vals);
    return { ok: true, today: todayIst(), rows: rows.map((r) => workerRow(r)) };
  }

  async function worker(id) {
    const { rows: [r] } = await pool.query(`SELECT w.*, (w.photo IS NOT NULL) AS has_photo, c.name AS contractor FROM hr_contract_workers w JOIN hr_contractors c ON c.id = w.contractor_id WHERE w.id = $1`, [Number(id)]);
    if (!r) throw notFound('Worker not found');
    return { ok: true, worker: workerRow(r, true) };
  }

  async function workerSave(a, b) {
    mainOnly();
    const st = await settings();
    const today = todayIst();
    const name = clean(b.full_name, 100);
    if (!name) throw bad('Give the worker\'s name');
    const { rows: [con] } = await pool.query('SELECT id, is_active FROM hr_contractors WHERE id = $1', [Number(b.contractor_id)]);
    if (!con || !con.is_active) throw bad('Pick an active contractor');
    const wage = num(b.daily_wage);
    if (!(wage > 0) || wage > 20000) throw bad('Give the daily wage');
    const skill = cc.SKILLS[b.skill] ? b.skill : null;
    if (!skill) throw bad('Pick the skill');
    if (!cc.validDay(b.dob)) throw bad('Give the date of birth (needed for the age check)');
    const age = cc.ageOn(b.dob, today);
    if (age < num(st.min_age, 18)) throw bad(`The worker is ${age}. Workers under ${st.min_age} cannot be engaged.`);
    if (age > 80) throw bad('Date of birth is not right');
    const join = b.join_date || today;
    if (!cc.validDay(join)) throw bad('Joining date is not right');
    if (!['M', 'F', 'O'].includes(b.gender)) throw bad('Pick the gender');
    const ifsc = b.ifsc ? String(b.ifsc).trim().toUpperCase() : null;
    if (ifsc && !cc.validIfsc(ifsc)) throw bad('IFSC is not right (e.g. SBIN0001234)');
    const keepBank = b.id && (b.bank_ac === undefined || String(b.bank_ac || '').startsWith('XXXX'));
    const bankAc = !keepBank && b.bank_ac ? String(b.bank_ac).replace(/\s+/g, '') : null;
    if (bankAc && !/^\d{6,20}$/.test(bankAc)) throw bad('Bank account number is not right');
    const uan = b.uan ? String(b.uan).replace(/\D/g, '') : null;
    if (uan && uan.length !== 12) throw bad('UAN has 12 digits');
    const esicNo = b.esic_no ? String(b.esic_no).replace(/\D/g, '') : null;
    if (esicNo && esicNo.length !== 10) throw bad('ESIC number has 10 digits');
    let photo = null;
    if (b.photo) { photo = pc.parseSelfie(b.photo, 500 * 1024); if (!photo) throw bad('Photo must be a JPEG / PNG under 500 KB'); }
    const pin = b.pin ? String(b.pin).trim().slice(0, 40) : null;
    const vals = [Number(b.contractor_id), name, clean(b.father_name, 100), b.gender, b.dob, clean(b.phone, 20), clean(b.address, 400),
      b.aadhaar ? cc.cleanAadhaarLast4(b.aadhaar) : (b.aadhaar_last4 ? cc.cleanAadhaarLast4(b.aadhaar_last4) : null), skill, clean(b.designation, 80), clean(b.department, 80),
      wage, b.pf !== false, b.esic !== false, uan, esicNo, clean(b.bank_name, 80), bankAc, ifsc, join, pin];
    try {
      if (b.id) {
        const { rows: [w] } = await pool.query('SELECT id, bank_ac, aadhaar_last4 FROM hr_contract_workers WHERE id = $1', [Number(b.id)]);
        if (!w) throw notFound('Worker not found');
        // An unchanged masked account number from the form keeps the stored one; so does a blank Aadhaar.
        if (keepBank) vals[17] = w.bank_ac;
        if (vals[7] === null && !b.aadhaar && !b.aadhaar_last4) vals[7] = w.aadhaar_last4;
        await pool.query(`UPDATE hr_contract_workers SET contractor_id=$2, full_name=$3, father_name=$4, gender=$5, dob=$6, phone=$7, address=$8, aadhaar_last4=$9, skill=$10,
          designation=$11, department=$12, daily_wage=$13, pf=$14, esic=$15, uan=$16, esic_no=$17, bank_name=$18, bank_ac=$19, ifsc=$20, join_date=$21, pin=$22, updated_at=NOW()
          ${photo ? ', photo=$23, photo_type=$24' : ''} WHERE id=$1`, [Number(b.id), ...vals, ...(photo ? [photo.buf, photo.type] : [])]);
        return worker(b.id);
      }
      const { rows: codes } = await pool.query('SELECT worker_code FROM hr_contract_workers');
      const code = cc.nextWorkerCode(codes.map((r) => r.worker_code));
      const pass = new Date(Date.parse(`${join}T00:00:00Z`) + num(st.pass_valid_days, 365) * 86400000).toISOString().slice(0, 10);
      const { rows: [w] } = await pool.query(`INSERT INTO hr_contract_workers (contractor_id, full_name, father_name, gender, dob, phone, address, aadhaar_last4, skill, designation, department,
        daily_wage, pf, esic, uan, esic_no, bank_name, bank_ac, ifsc, join_date, pin, worker_code, pass_valid_to, photo, photo_type, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING id`,
      [...vals, code, pass, photo ? photo.buf : null, photo ? photo.type : null, a.username]);
      return worker(w.id);
    } catch (err) {
      if (err.code === '23505') throw bad('That worker code is taken. Try again.');
      throw err;
    }
  }

  async function workerStatus(a, id, b) {
    mainOnly();
    const status = ['active', 'left', 'blocked'].includes(b.status) ? b.status : null;
    if (!status) throw bad('Pick active, left or blocked');
    const { rows: [w] } = await pool.query('SELECT id, join_date FROM hr_contract_workers WHERE id = $1', [Number(id)]);
    if (!w) throw notFound('Worker not found');
    if (status === 'left') {
      const d = b.date || todayIst();
      if (!cc.validDay(d) || d < asDay(w.join_date)) throw bad('Leaving date is not right');
      await pool.query(`UPDATE hr_contract_workers SET status='left', leave_date=$2, leave_reason=$3, updated_at=NOW() WHERE id=$1`, [w.id, d, clean(b.reason, 200)]);
    } else if (status === 'blocked') {
      if (!clean(b.reason)) throw bad('Say why the worker is blocked (e.g. safety)');
      await pool.query(`UPDATE hr_contract_workers SET status='blocked', block_reason=$2, updated_at=NOW() WHERE id=$1`, [w.id, clean(b.reason, 200)]);
    } else {
      await pool.query(`UPDATE hr_contract_workers SET status='active', leave_date=NULL, leave_reason=NULL, block_reason=NULL, updated_at=NOW() WHERE id=$1`, [w.id]);
    }
    return worker(id);
  }

  async function passRenew(a, id) {
    mainOnly();
    const st = await settings();
    const to = new Date(Date.parse(`${todayIst()}T00:00:00Z`) + num(st.pass_valid_days, 365) * 86400000).toISOString().slice(0, 10);
    const { rowCount } = await pool.query(`UPDATE hr_contract_workers SET pass_valid_to=$2, updated_at=NOW() WHERE id=$1 AND status='active'`, [Number(id), to]);
    if (!rowCount) throw bad('Only an active worker gets a gate pass');
    return worker(id);
  }

  async function photo(id, res) {
    const { rows: [w] } = await pool.query('SELECT photo, photo_type FROM hr_contract_workers WHERE id = $1', [Number(id)]);
    if (!w || !w.photo) throw notFound('No photo');
    res.set('Content-Type', w.photo_type || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=600');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(w.photo);
  }

  /* ---------------- muster ---------------- */

  async function runOf(contractorId, month) {
    const { rows: [r] } = await pool.query('SELECT * FROM hr_contract_wage_runs WHERE contractor_id = $1 AND month = $2', [Number(contractorId), month]);
    return r || null;
  }
  const lockedErr = (r) => { if (r && r.status !== 'draft') throw bad(`Wages for this month are ${r.status}. Unlock them first to change the muster.`); };

  /** Workers on the roll in a month (joined before its end, not left before its start). */
  async function rollFor(contractorId, month) {
    const from = `${month}-01`;
    const to = `${month}-${String(cc.daysInMonth(month)).padStart(2, '0')}`;
    const { rows } = await pool.query(`SELECT w.*, FALSE AS has_photo FROM hr_contract_workers w WHERE w.contractor_id = $1 AND w.join_date <= $3::date
      AND (w.leave_date IS NULL OR w.leave_date >= $2::date) ORDER BY w.full_name`, [Number(contractorId), from, to]);
    return { from, to, workers: rows };
  }

  async function muster(q) {
    if (!cc.validMonth(q.month)) throw bad('Pick a month');
    const { from, to, workers: ws } = await rollFor(q.contractor, q.month);
    const { rows } = await pool.query(`SELECT worker_id, day, status, ot_hours, in_time, out_time, source FROM hr_contract_muster WHERE worker_id = ANY($1::int[]) AND day BETWEEN $2::date AND $3::date`,
      [ws.map((w) => w.id), from, to]);
    const st = await settings();
    const days = {};
    for (const r of rows) {
      const k = Number(r.worker_id);
      (days[k] = days[k] || {})[asDay(r.day)] = { status: r.status, ot_hours: Number(r.ot_hours), in: r.in_time, out: r.out_time, source: r.source };
    }
    const run = await runOf(q.contractor, q.month);
    return { ok: true, month: q.month, days_in_month: cc.daysInMonth(q.month), run_status: run ? run.status : null,
      workers: ws.map((w) => ({ ...workerRow(w), days: days[w.id] || {}, summary: cc.musterSummary(days[w.id] || {}, st) })) };
  }

  async function musterSave(a, b) {
    mainOnly();
    if (!cc.validMonth(b.month)) throw bad('Pick a month');
    lockedErr(await runOf(b.contractor, b.month));
    const { workers: ws } = await rollFor(b.contractor, b.month);
    const roll = new Map(ws.map((w) => [Number(w.id), w]));
    const cells = (Array.isArray(b.cells) ? b.cells : []).slice(0, 5000);
    if (!cells.length) throw bad('Nothing to save');
    const today = todayIst();
    let saved = 0;
    for (const c of cells) {
      const w = roll.get(Number(c.worker_id));
      if (!w) throw bad('A worker is not on this contractor\'s roll for the month');
      if (!cc.validDay(c.day) || c.day.slice(0, 7) !== b.month) throw bad('A day is outside the month');
      if (c.day > today) throw bad('Muster cannot be filled for a future day');
      if (c.day < asDay(w.join_date) || (w.leave_date && c.day > asDay(w.leave_date))) throw bad(`${w.full_name} was not on the roll on ${c.day}`);
      if (!c.status) { await pool.query('DELETE FROM hr_contract_muster WHERE worker_id = $1 AND day = $2', [w.id, c.day]); saved += 1; continue; }
      if (!cc.MUSTER[c.status]) throw bad('Unknown muster mark');
      const ot = Math.max(0, num(c.ot_hours, 0));
      if (ot > 12) throw bad('Overtime above 12 hours in a day is not allowed');
      if (ot > 0 && !['P', 'H'].includes(c.status)) throw bad('Overtime needs the worker present');
      await pool.query(`INSERT INTO hr_contract_muster (worker_id, day, status, ot_hours, source, entered_by) VALUES ($1, $2, $3, $4, 'manual', $5)
        ON CONFLICT (worker_id, day) DO UPDATE SET status = EXCLUDED.status, ot_hours = EXCLUDED.ot_hours, source = 'manual', entered_by = EXCLUDED.entered_by, entered_at = NOW()`,
      [w.id, c.day, c.status, ot, a.username]);
      saved += 1;
    }
    return { ...(await muster({ contractor: b.contractor, month: b.month })), saved };
  }

  /** Mark every worker on the roll for one day (blank cells only unless overwrite). */
  async function musterFill(a, b) {
    mainOnly();
    if (!cc.validDay(b.day)) throw bad('Pick a day');
    if (!cc.MUSTER[b.status]) throw bad('Pick the mark');
    const month = b.day.slice(0, 7);
    lockedErr(await runOf(b.contractor, month));
    if (b.day > todayIst()) throw bad('Muster cannot be filled for a future day');
    const { rowCount } = await pool.query(`INSERT INTO hr_contract_muster (worker_id, day, status, source, entered_by)
      SELECT w.id, $2::date, $3, 'manual', $4 FROM hr_contract_workers w WHERE w.contractor_id = $1 AND w.join_date <= $2::date AND (w.leave_date IS NULL OR w.leave_date >= $2::date)
        AND w.status <> 'blocked'
      ON CONFLICT (worker_id, day) DO ${b.overwrite ? "UPDATE SET status = EXCLUDED.status, ot_hours = 0, source = 'manual', entered_by = EXCLUDED.entered_by, entered_at = NOW()" : 'NOTHING'}`,
    [Number(b.contractor), b.day, b.status, a.username]);
    return { ...(await muster({ contractor: b.contractor, month })), saved: rowCount };
  }

  /* ---------------- biometric (phase 5 machines) ---------------- */

  async function devicePunches(device, punches) {
    await ready();
    const { rows } = await pool.query(`SELECT id, worker_code, pin, contractor_id, join_date, leave_date FROM hr_contract_workers WHERE status = 'active'`);
    const map = new Map();
    for (const w of rows) { map.set(pc.normPin(w.worker_code), w); if (w.pin) map.set(pc.normPin(w.pin), w); }
    const mine = [];
    const rest = [];
    for (const p of punches) { const w = map.get(pc.normPin(p.pin)); if (w) mine.push({ w, ms: p.ms }); else rest.push(p); }
    if (!mine.length) return { handled: 0, rest };
    const { rows: ins } = await pool.query(`INSERT INTO hr_contract_punches (worker_id, punch_at, device_id)
      SELECT w, to_timestamp(ms / 1000.0), $3 FROM UNNEST($1::int[], $2::bigint[]) AS x(w, ms) ON CONFLICT DO NOTHING RETURNING worker_id`,
    [mine.map((m) => m.w.id), mine.map((m) => m.ms), device.id]);
    // Rebuild the muster for each worker-day touched, unless HR marked it by hand or wages are locked.
    const touched = new Map();
    for (const m of mine) touched.set(`${m.w.id}|${dayIst(m.ms)}`, { w: m.w, day: dayIst(m.ms) });
    for (const { w, day } of touched.values()) {
      const run = await runOf(w.contractor_id, day.slice(0, 7));
      if (run && run.status !== 'draft') continue;
      const { rows: ps } = await pool.query(`SELECT (EXTRACT(EPOCH FROM punch_at) * 1000)::bigint AS ms FROM hr_contract_punches WHERE worker_id = $1
        AND punch_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AND punch_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`, [w.id, day]);
      const m = cc.musterFromPunches(ps.map((p) => Number(p.ms)));
      if (!m) continue;
      await pool.query(`INSERT INTO hr_contract_muster (worker_id, day, status, in_time, out_time, source, entered_by) VALUES ($1, $2, $3, $4, $5, 'device', $6)
        ON CONFLICT (worker_id, day) DO UPDATE SET status = EXCLUDED.status, in_time = EXCLUDED.in_time, out_time = EXCLUDED.out_time, entered_by = EXCLUDED.entered_by, entered_at = NOW()
        WHERE hr_contract_muster.source = 'device'`, [w.id, day, m.status, hhmmIst(m.first), m.last > m.first ? hhmmIst(m.last) : null, `device:${device.name}`.slice(0, 60)]);
    }
    return { handled: ins.length, rest };
  }
  if (punch && punch.setContractHook) punch.setContractHook(devicePunches);

  /* ---------------- wages and bill ---------------- */

  async function contractorById(id) {
    const { rows: [c] } = await pool.query('SELECT * FROM hr_contractors WHERE id = $1', [Number(id)]);
    if (!c) throw notFound('Contractor not found');
    return contractorRow(c);
  }

  async function compute(contractorId, month, inputs) {
    const [st, pay, con, m] = await Promise.all([settings(), payrollSettings(), contractorById(contractorId), muster({ contractor: contractorId, month })]);
    const ded = (inputs && inputs.deductions) || {};
    const alw = (inputs && inputs.allowances) || {};
    const lines = m.workers.map((w) => ({
      worker_id: w.id, worker_code: w.worker_code, full_name: w.full_name, father_name: w.father_name, designation: w.designation, skill: w.skill, uan: w.uan, esic_no: w.esic_no,
      bank_ac_masked: w.bank_ac_masked, ifsc: w.ifsc, summary: w.summary,
      ...cc.wageLine({ worker: w, summary: w.summary, payroll: pay, settings: st, month, deduction: num(ded[w.id], 0), allowance: num(alw[w.id], 0) })
    })).filter((l) => l.paid_days > 0 || l.ot_hours > 0 || l.allowance > 0);
    const b = cc.bill(lines, { service_pct: con.service_pct ?? st.service_pct, gst_pct: st.gst_pct, gst_on: st.gst_on, tds_pct: con.tds_pct ?? st.tds_pct });
    return { contractor: con, lines, bill: b, due_on: cc.wageDueDate(month, lines.length, st) };
  }

  async function wages(q) {
    if (!cc.validMonth(q.month)) throw bad('Pick a month');
    const run = await runOf(q.contractor, q.month);
    if (run && run.status !== 'draft') {
      const con = await contractorById(q.contractor);
      const { rows } = await pool.query('SELECT line FROM hr_contract_wage_lines WHERE run_id = $1', [run.id]);
      const lines = rows.map((r) => r.line).sort((x, y) => String(x.full_name).localeCompare(String(y.full_name)));
      return { ok: true, month: q.month, contractor: con, run: runView(run), lines, bill: run.bill, due_on: cc.wageDueDate(q.month, lines.length, await settings()) };
    }
    const c = await compute(q.contractor, q.month, run ? run.inputs : {});
    return { ok: true, month: q.month, ...c, run: run ? runView(run) : { status: 'draft', inputs: {} } };
  }
  const runView = (r) => ({ id: Number(r.id), status: r.status, inputs: r.inputs || {}, bill_no: r.bill_no, locked_by: r.locked_by, locked_at: r.locked_at,
    wages_paid_on: asDay(r.wages_paid_on), payment_ref: r.payment_ref, pf_challan_ref: r.pf_challan_ref, pf_challan_amount: num(r.pf_challan_amount),
    esic_challan_ref: r.esic_challan_ref, esic_challan_amount: num(r.esic_challan_amount), bill_paid_on: asDay(r.bill_paid_on), bill_paid_ref: r.bill_paid_ref, paid_by: r.paid_by });

  async function wageInputs(a, b) {
    mainOnly();
    if (!cc.validMonth(b.month)) throw bad('Pick a month');
    await contractorById(b.contractor);
    lockedErr(await runOf(b.contractor, b.month));
    const pick = (o) => { const out = {}; for (const [k, v] of Object.entries(o || {})) { const n = num(v, 0); if (n < 0 || n > 1000000) throw bad('An amount is not right'); if (n) out[Number(k)] = Math.round(n); } return out; };
    const inputs = { deductions: pick(b.deductions), allowances: pick(b.allowances) };
    await pool.query(`INSERT INTO hr_contract_wage_runs (contractor_id, month, inputs) VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (contractor_id, month) DO UPDATE SET inputs = EXCLUDED.inputs, updated_at = NOW()`, [Number(b.contractor), b.month, JSON.stringify(inputs)]);
    return wages({ contractor: b.contractor, month: b.month });
  }

  async function wageLock(a, b) {
    mainOnly();
    if (!cc.validMonth(b.month)) throw bad('Pick a month');
    if (b.month > todayIst().slice(0, 7)) throw bad('This month has not started');
    const run = await runOf(b.contractor, b.month);
    lockedErr(run);
    const c = await compute(b.contractor, b.month, run ? run.inputs : {});
    if (!c.lines.length) throw bad('No muster for this month. Fill the muster first.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [r] } = await client.query(`INSERT INTO hr_contract_wage_runs (contractor_id, month, inputs) VALUES ($1, $2, '{}'::jsonb)
        ON CONFLICT (contractor_id, month) DO UPDATE SET updated_at = NOW() RETURNING id`, [Number(b.contractor), b.month]);
      const billNo = `CLB/${b.month.replace('-', '')}/${String(b.contractor).padStart(3, '0')}`;
      await client.query(`UPDATE hr_contract_wage_runs SET status='locked', bill=$2::jsonb, bill_no=$3, locked_by=$4, locked_at=NOW(), updated_at=NOW() WHERE id=$1`,
        [r.id, JSON.stringify(c.bill), billNo, a.username]);
      await client.query('DELETE FROM hr_contract_wage_lines WHERE run_id = $1', [r.id]);
      await client.query(`INSERT INTO hr_contract_wage_lines (run_id, worker_id, line) SELECT $1, w, l FROM UNNEST($2::int[], $3::jsonb[]) AS x(w, l)`,
        [r.id, c.lines.map((l) => l.worker_id), c.lines.map((l) => JSON.stringify(l))]);
      await client.query('COMMIT');
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
    return wages({ contractor: b.contractor, month: b.month });
  }

  async function wageUnlock(a, b) {
    mainOnly();
    if (!a.can_unlock) throw forbidden('Only admin can unlock wages');
    const run = await runOf(b.contractor, b.month);
    if (!run || run.status !== 'locked') throw bad('Only locked (not paid) wages can be unlocked');
    await pool.query(`UPDATE hr_contract_wage_runs SET status='draft', bill=NULL, locked_by=NULL, locked_at=NULL, updated_at=NOW() WHERE id=$1`, [run.id]);
    await pool.query('DELETE FROM hr_contract_wage_lines WHERE run_id = $1', [run.id]);
    return wages({ contractor: b.contractor, month: b.month });
  }

  async function wagePaid(a, b) {
    mainOnly();
    const run = await runOf(b.contractor, b.month);
    if (!run || run.status === 'draft') throw bad('Lock the wages first');
    if (!cc.validDay(b.wages_paid_on)) throw bad('Give the date the contractor paid the workers');
    if (b.wages_paid_on > todayIst()) throw bad('Paid date is in the future');
    if (b.bill_paid_on && !cc.validDay(b.bill_paid_on)) throw bad('Bill paid date is not right');
    const amt = (v) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.round(Number(v) || 0)));
    await pool.query(`UPDATE hr_contract_wage_runs SET status='paid', wages_paid_on=$2, payment_ref=$3, pf_challan_ref=$4, pf_challan_amount=$5, esic_challan_ref=$6, esic_challan_amount=$7,
      bill_paid_on=$8, bill_paid_ref=$9, paid_by=$10, updated_at=NOW() WHERE id=$1`,
    [run.id, b.wages_paid_on, clean(b.payment_ref, 80), clean(b.pf_challan_ref, 60), amt(b.pf_challan_amount), clean(b.esic_challan_ref, 60), amt(b.esic_challan_amount),
      b.bill_paid_on || null, clean(b.bill_paid_ref, 80), a.username]);
    return wages({ contractor: b.contractor, month: b.month });
  }

  /** Every active contractor's wage status for a month, with the compliance flags HR must chase. */
  async function overview(q) {
    const month = cc.validMonth(q.month) ? q.month : todayIst().slice(0, 7);
    const st = await settings();
    const today = todayIst();
    const { rows: cons } = await pool.query('SELECT * FROM hr_contractors WHERE is_active ORDER BY name');
    const { rows: runs } = await pool.query('SELECT * FROM hr_contract_wage_runs WHERE month = $1', [month]);
    const { rows: md } = await pool.query(`SELECT w.contractor_id, COUNT(DISTINCT w.id)::int AS workers, SUM(CASE m.status WHEN 'P' THEN 1 WHEN 'H' THEN 0.5 WHEN 'PH' THEN 1 ELSE 0 END)::float AS man_days
      FROM hr_contract_muster m JOIN hr_contract_workers w ON w.id = m.worker_id WHERE to_char(m.day, 'YYYY-MM') = $1 GROUP BY w.contractor_id`, [month]);
    const byRun = new Map(runs.map((r) => [Number(r.contractor_id), r]));
    const byMd = new Map(md.map((r) => [Number(r.contractor_id), r]));
    const rows = cons.map((c) => {
      const r = byRun.get(Number(c.id));
      const m = byMd.get(Number(c.id)) || { workers: 0, man_days: 0 };
      const due = cc.wageDueDate(month, m.workers, st);
      const flags = [];
      const status = r ? r.status : 'draft';
      if (status !== 'paid' && today > due && m.workers) flags.push(`Wages were due by ${due}`);
      if (r && r.status === 'paid') {
        if (asDay(r.wages_paid_on) > due) flags.push(`Wages paid late (${asDay(r.wages_paid_on)})`);
        if (r.bill && r.bill.pf_total > 0 && !r.pf_challan_ref) flags.push('No PF challan');
        if (r.bill && r.bill.esic_total > 0 && !r.esic_challan_ref) flags.push('No ESIC challan');
        if (r.bill && r.pf_challan_amount !== null && Number(r.pf_challan_amount) + 1 < r.bill.pf_total) flags.push('PF challan less than due');
        if (r.bill && r.esic_challan_amount !== null && Number(r.esic_challan_amount) + 1 < r.bill.esic_total) flags.push('ESIC challan less than due');
      }
      return { contractor_id: Number(c.id), name: c.name, workers: m.workers, man_days: m.man_days, status, due_on: due, bill_no: r ? r.bill_no : null,
        invoice: r && r.bill ? r.bill.invoice : null, payable: r && r.bill ? r.bill.payable : null, flags };
    });
    return { ok: true, month, rows };
  }

  /* ---------------- registers (CSV) ---------------- */

  async function register(q) {
    const kind = String(q.kind || '');
    const out = [];
    const push = (...r) => out.push(r.map(csvCell).join(','));
    let name;
    if (kind === 'contractors') {
      name = 'form_xii_register_of_contractors.csv';
      push('Form XII - Register of contractors');
      push('Sl', 'Name and address of contractor', 'Nature of work', 'Location of work', 'Contract from', 'Contract to', 'Max workers', 'Licence no', 'Licence valid to', 'PF code', 'ESIC code');
      const { rows } = await pool.query('SELECT * FROM hr_contractors ORDER BY id');
      rows.map(contractorRow).forEach((c, i) => push(i + 1, [c.name, c.address].filter(Boolean).join(', '), c.work_nature, c.work_location, c.contract_from, c.contract_to,
        c.licence_max_workers, c.licence_no, c.licence_valid_to, c.pf_code, c.esic_code));
    } else if (kind === 'workmen') {
      const con = await contractorById(q.contractor);
      name = `form_xiii_workmen_${con.id}.csv`;
      push(`Form XIII - Register of workmen employed by contractor: ${con.name}`);
      push('Sl', 'Code', 'Name', 'Age and sex', 'Father\'s name', 'Designation / nature of work', 'Address', 'Date of joining', 'Date of leaving', 'Reason', 'UAN', 'ESIC no');
      const { rows } = await pool.query('SELECT * FROM hr_contract_workers WHERE contractor_id = $1 ORDER BY join_date, id', [con.id]);
      rows.forEach((w, i) => push(i + 1, w.worker_code, w.full_name, `${cc.ageOn(asDay(w.dob), todayIst()) ?? ''} ${w.gender || ''}`, w.father_name,
        w.designation || cc.SKILLS[w.skill], w.address, asDay(w.join_date), asDay(w.leave_date), w.leave_reason, w.uan, w.esic_no));
    } else if (kind === 'muster') {
      const m = await muster(q);
      const con = await contractorById(q.contractor);
      name = `form_xvi_muster_${con.id}_${q.month}.csv`;
      push(`Form XVI - Muster roll: ${con.name}, ${q.month}`);
      const days = Array.from({ length: m.days_in_month }, (_, i) => `${q.month}-${String(i + 1).padStart(2, '0')}`);
      push('Sl', 'Code', 'Name', 'Father\'s name', 'Sex', ...days.map((d) => Number(d.slice(8))), 'Paid days', 'OT hours');
      m.workers.forEach((w, i) => push(i + 1, w.worker_code, w.full_name, w.father_name, w.gender, ...days.map((d) => (w.days[d] ? w.days[d].status : '')), w.summary.paid_days, w.summary.ot_hours));
    } else if (kind === 'wages') {
      const w = await wages(q);
      name = `form_xvii_wages_${w.contractor.id}_${q.month}.csv`;
      push(`Form XVII - Register of wages: ${w.contractor.name}, ${q.month}${w.run && w.run.status === 'draft' ? ' (DRAFT, not locked)' : ''}`);
      push('Sl', 'Code', 'Name', 'Designation', 'Days paid', 'Daily rate', 'Basic', 'OT hours', 'OT pay', 'Other', 'Gross', 'PF', 'ESIC', 'PT', 'Advance / fine', 'Total deductions', 'Net paid', 'Bank a/c');
      w.lines.forEach((l, i) => push(i + 1, l.worker_code, l.full_name, l.designation || cc.SKILLS[l.skill], l.paid_days, l.rate, l.basic, l.ot_hours, l.ot, l.allowance, l.gross,
        l.pf.ee, l.esic.ee, l.pt, l.deduction, l.total_deductions, l.net, l.bank_ac_masked));
      const b = w.bill;
      push('', '', 'TOTAL', '', b.man_days, '', '', b.ot_hours, '', '', b.wages, b.pf_ee, b.esic_ee, b.pt, '', '', b.net_wages, '');
    } else throw bad('Pick a register');
    return { name, body: `﻿${out.join('\r\n')}\r\n` };
  }

  /* ---------------- routes ---------------- */

  const wrap = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      const out = await fn(a, req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  };
  const W = '/api/hrms/contract';
  app.get(`${W}/setup`, wrap((a) => setup(a)));
  app.post(`${W}/settings`, wrap((a, req) => settingsSave(a, req.body || {})));
  app.post(`${W}/contractors`, wrap((a, req) => contractorSave(a, req.body || {})));
  app.post(`${W}/contractors/:id/close`, wrap((a, req) => contractorClose(a, req.params.id)));
  app.get(`${W}/workers`, wrap((a, req) => workers(req.query || {})));
  app.get(`${W}/workers/:id`, wrap((a, req) => worker(req.params.id)));
  app.post(`${W}/workers`, wrap((a, req) => workerSave(a, req.body || {})));
  app.post(`${W}/workers/:id/status`, wrap((a, req) => workerStatus(a, req.params.id, req.body || {})));
  app.post(`${W}/workers/:id/pass`, wrap((a, req) => passRenew(a, req.params.id)));
  app.get(`${W}/workers/:id/photo`, wrap((a, req, res) => photo(req.params.id, res)));
  app.get(`${W}/muster`, wrap((a, req) => muster(req.query || {})));
  app.post(`${W}/muster`, wrap((a, req) => musterSave(a, req.body || {})));
  app.post(`${W}/muster/fill`, wrap((a, req) => musterFill(a, req.body || {})));
  app.get(`${W}/wages`, wrap((a, req) => wages(req.query || {})));
  app.post(`${W}/wages/inputs`, wrap((a, req) => wageInputs(a, req.body || {})));
  app.post(`${W}/wages/lock`, wrap((a, req) => wageLock(a, req.body || {})));
  app.post(`${W}/wages/unlock`, wrap((a, req) => wageUnlock(a, req.body || {})));
  app.post(`${W}/wages/paid`, wrap((a, req) => wagePaid(a, req.body || {})));
  app.get(`${W}/overview`, wrap((a, req) => overview(req.query || {})));
  app.get(`${W}/register`, wrap(async (a, req, res) => {
    const r = await register(req.query || {});
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${r.name}"`);
    res.send(r.body);
  }));

  return { ready, devicePunches };
}

module.exports = { registerHrmsContractRoutes, ensureContractSchema };
