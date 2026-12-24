'use strict';

/**
 * HRMS Phase 7: expense claims and company assets. Rules live in ./expenseCore.js.
 * MAIN only, not synced (a LOCAL refuses writes).
 *
 * Claims: an employee claims from JMS Chat (or the web), with a bill photo / PDF per line.
 *   The reporting manager approves first, then HR. HR picks how it is paid: with the next open payroll month
 *   (a 'reimbursement' row in hr_payroll_adjustments: added to take-home pay, not wages) or separately
 *   (cash / bank, then HR marks it paid). A payroll month marked paid marks its claims paid.
 * Assets: company items issued to employees. Returnable items must come back (exit clearance cannot be ticked
 *   while anything is still out); consumables (uniform, safety gear) are issued by quantity from stock.
 *   A lost or damaged item can be recovered from salary (a payroll deduction).
 *
 * Tables
 *   hr_expense_settings   key -> JSON (limits, km rates, band limits, max age, manager step)
 *   hr_expense_claims     one claim: draft -> submitted -> manager_ok -> approved -> paid (rejected / withdrawn)
 *   hr_expense_lines      the expenses in a claim (claimed and approved amount)
 *   hr_expense_files      bill photos / PDFs (private: owner, their approvers and HR)
 *   hr_expense_history    who did what to a claim
 *   hr_assets             asset register (AST-0001), stock count for consumables
 *   hr_asset_issues       who was given what, when it came back, in what condition, recovery
 *
 * Routes (self, on /api/hrms and /api/chat/hr)
 *   GET  expenses/my, GET expenses/claim/:id, POST expenses/receipt, GET expenses/receipt/:id
 *   POST expenses/claim (save draft), expenses/claim/:id/submit | withdraw | delete
 *   GET  expenses/approvals, POST expenses/claim/:id/decide { action: approve | reject, cuts, note, pay_via }
 *   GET  assets/my, POST assets/issues/:id/ack
 * HR only (/api/hrms)
 *   GET  expenses/setup, POST expenses/settings, GET expenses/list, POST expenses/claim/:id/pay | undo, GET expenses/export
 *   GET  assets, POST assets, POST assets/:id/issue, POST assets/:id/status, POST assets/issues/:id/return,
 *   GET  assets/held?user=, GET assets/export
 */

const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');
const x = require('./expenseCore');

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const todayIst = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const asDay = (v) => (v ? new Date(new Date(v).getTime() + 330 * 60000).toISOString().slice(0, 10) : null);
const money = (v) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`;
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
};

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

async function ensureExpenseSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_expense_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS hr_expense_claims (
      id SERIAL PRIMARY KEY,
      claim_no TEXT UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      total NUMERIC(12,2) NOT NULL DEFAULT 0,
      approved_total NUMERIC(12,2),
      manager_user_id INTEGER,
      warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
      submitted_at TIMESTAMPTZ,
      manager_by TEXT, manager_at TIMESTAMPTZ, manager_note TEXT,
      hr_by TEXT, hr_at TIMESTAMPTZ, hr_note TEXT,
      rejected_by TEXT, rejected_at TIMESTAMPTZ, reject_reason TEXT,
      pay_via TEXT, pay_month TEXT, adjustment_id INTEGER,
      paid_on DATE, paid_ref TEXT, paid_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_expense_claims_user_idx ON hr_expense_claims (user_id, status);
    CREATE INDEX IF NOT EXISTS hr_expense_claims_status_idx ON hr_expense_claims (status);
    CREATE TABLE IF NOT EXISTS hr_expense_files (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_expense_lines (
      id SERIAL PRIMARY KEY,
      claim_id INTEGER NOT NULL REFERENCES hr_expense_claims(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      day DATE NOT NULL,
      category TEXT NOT NULL,
      description TEXT,
      from_place TEXT, to_place TEXT,
      km NUMERIC(8,1), vehicle TEXT,
      amount NUMERIC(12,2) NOT NULL,
      approved NUMERIC(12,2),
      file_id INTEGER REFERENCES hr_expense_files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS hr_expense_lines_claim_idx ON hr_expense_lines (claim_id);
    CREATE TABLE IF NOT EXISTS hr_expense_history (
      id SERIAL PRIMARY KEY,
      claim_id INTEGER NOT NULL REFERENCES hr_expense_claims(id) ON DELETE CASCADE,
      actor TEXT, action TEXT NOT NULL, note TEXT,
      at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_assets (
      id SERIAL PRIMARY KEY,
      asset_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      returnable BOOLEAN NOT NULL DEFAULT TRUE,
      serial_no TEXT, make_model TEXT,
      purchase_date DATE, cost NUMERIC(12,2), life_years NUMERIC(4,1),
      factory_id INTEGER,
      status TEXT NOT NULL DEFAULT 'in_store',
      stock INTEGER NOT NULL DEFAULT 1,
      note TEXT,
      created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_asset_issues (
      id SERIAL PRIMARY KEY,
      asset_id INTEGER NOT NULL REFERENCES hr_assets(id),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      qty INTEGER NOT NULL DEFAULT 1,
      returnable BOOLEAN NOT NULL DEFAULT TRUE,
      issued_on DATE NOT NULL, due_back DATE,
      issued_by TEXT, note TEXT,
      ack_at TIMESTAMPTZ,
      returned_on DATE, return_condition TEXT, received_by TEXT, return_note TEXT,
      recovery NUMERIC(12,2), recovery_adj_id INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hr_asset_issues_user_idx ON hr_asset_issues (user_id);
    CREATE INDEX IF NOT EXISTS hr_asset_issues_asset_idx ON hr_asset_issues (asset_id);
  `);
}

function registerHrmsExpenseRoutes(app, pool, { notify, payroll, exit } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = Promise.resolve()
        .then(() => (isLocal() ? null : ensureExpenseSchema(pool)))
        .catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-expense] schema (will retry on first use):', err.message));
  const tell = (users, text) => { if (notify) notify(users.filter(Boolean), text); };

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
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
    return { id: Number(u.id), username: u.username, name: u.full_name || u.username, role, is_hr: accessEngine.hasRight(u, 'hr.manage') };
  }
  const requireHr = (a) => { if (!a.is_hr) throw forbidden('Only HR can do this'); };

  async function settings() {
    const { rows } = await pool.query('SELECT key, value FROM hr_expense_settings');
    const s = JSON.parse(JSON.stringify(x.DEFAULT_EXPENSE_SETTINGS));
    for (const r of rows) s[r.key] = r.value;
    return s;
  }

  async function empOf(userId) {
    const { rows: [e] } = await pool.query(
      `SELECT u.id AS user_id, u.username, u.role_code, p.full_name, p.employee_code, p.department, p.designation, p.manager_user_id,
              COALESCE(p.is_active, TRUE) AS is_active, d.grade_band, mu.username AS manager_username
         FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id LEFT JOIN hr_employee_details d ON d.user_id = u.id
         LEFT JOIN users mu ON mu.id = p.manager_user_id WHERE u.id = $1`, [Number(userId)]);
    if (!e) throw notFound('Employee not found');
    return { ...e, user_id: Number(e.user_id), manager_user_id: e.manager_user_id ? Number(e.manager_user_id) : null, name: e.full_name || e.username };
  }

  async function hrUsernames() {
    const { rows } = await pool.query(`SELECT username FROM users WHERE LOWER(role_code) = 'hr_manager' AND COALESCE(is_active, TRUE) = TRUE`).catch(() => ({ rows: [] }));
    return rows.map((r) => r.username);
  }

  async function history(claimId, a, action, note = null, db = pool) {
    await db.query('INSERT INTO hr_expense_history (claim_id, actor, action, note) VALUES ($1,$2,$3,$4)', [claimId, a ? a.username : null, action, note]);
  }

  /** Payroll months marked paid also mark their reimbursed claims paid. */
  async function syncPaid() {
    await pool.query(
      `UPDATE hr_expense_claims c SET status = 'paid', paid_on = r.paid_on, paid_by = 'payroll', paid_ref = 'Salary ' || r.month, updated_at = NOW()
         FROM hr_payroll_runs r WHERE c.status = 'approved' AND c.pay_via = 'payroll' AND r.month = c.pay_month AND r.status = 'paid'`
    ).catch(() => {});
  }

  async function runStatuses() {
    const { rows } = await pool.query('SELECT month, status FROM hr_payroll_runs').catch(() => ({ rows: [] }));
    return Object.fromEntries(rows.map((r) => [r.month, r.status]));
  }

  /* ---------------- claims ---------------- */

  const claimRow = (c) => ({
    id: Number(c.id), claim_no: c.claim_no, user_id: Number(c.user_id), title: c.title, status: c.status, status_label: x.STATUS[c.status] || c.status,
    total: num(c.total, 0), approved_total: num(c.approved_total), warnings: c.warnings || [], submitted_at: c.submitted_at,
    manager_user_id: c.manager_user_id ? Number(c.manager_user_id) : null, manager_by: c.manager_by, manager_at: c.manager_at, manager_note: c.manager_note,
    hr_by: c.hr_by, hr_at: c.hr_at, hr_note: c.hr_note, rejected_by: c.rejected_by, reject_reason: c.reject_reason,
    pay_via: c.pay_via, pay_month: c.pay_month, paid_on: asDay(c.paid_on), paid_ref: c.paid_ref, created_at: c.created_at,
    lines_count: c.lines_count !== undefined ? Number(c.lines_count) : undefined,
    employee: c.full_name !== undefined ? { name: c.full_name || c.username, employee_code: c.employee_code, department: c.department } : undefined
  });

  async function claimOf(id) {
    const { rows: [c] } = await pool.query('SELECT * FROM hr_expense_claims WHERE id = $1', [Number(id)]);
    if (!c) throw notFound('Claim not found');
    return c;
  }
  const canSee = (c, a) => a.is_hr || Number(c.user_id) === a.id || Number(c.manager_user_id) === a.id;

  async function claimDetail(a, id) {
    await syncPaid();
    const c = await claimOf(id);
    if (!canSee(c, a)) throw forbidden('You cannot see this claim');
    const [{ rows: lines }, { rows: hist }, emp, st] = await Promise.all([
      pool.query(`SELECT l.*, f.mime FROM hr_expense_lines l LEFT JOIN hr_expense_files f ON f.id = l.file_id WHERE l.claim_id = $1 ORDER BY l.line_no`, [c.id]),
      pool.query('SELECT actor, action, note, at FROM hr_expense_history WHERE claim_id = $1 ORDER BY at, id', [c.id]),
      empOf(c.user_id), settings()
    ]);
    const act = x.canAct({ ...c, user_id: Number(c.user_id) }, a);
    return {
      ok: true, claim: claimRow(c),
      lines: lines.map((l) => ({ id: Number(l.id), line_no: l.line_no, date: asDay(l.day), category: l.category, category_label: (x.CATEGORIES[l.category] || {}).label || l.category,
        description: l.description, from_place: l.from_place, to_place: l.to_place, km: num(l.km), vehicle: l.vehicle, amount: num(l.amount, 0), approved: num(l.approved),
        file_id: l.file_id ? Number(l.file_id) : null, file_type: l.mime || null })),
      history: hist,
      employee: { user_id: emp.user_id, name: emp.name, employee_code: emp.employee_code, department: emp.department, designation: emp.designation, grade_band: emp.grade_band },
      can_act: act, mine: Number(c.user_id) === a.id,
      policy: Object.keys(x.CATEGORIES).map((k) => x.policyFor(k, st, emp.grade_band))
    };
  }

  async function myClaims(a) {
    await syncPaid();
    const [st, emp, { rows }, { rows: [wait] }] = await Promise.all([
      settings(), empOf(a.id),
      pool.query(`SELECT c.*, (SELECT COUNT(*) FROM hr_expense_lines l WHERE l.claim_id = c.id) AS lines_count FROM hr_expense_claims c
        WHERE c.user_id = $1 ORDER BY c.created_at DESC LIMIT 100`, [a.id]),
      pool.query(`SELECT COUNT(*)::int AS n FROM hr_expense_claims WHERE user_id <> $1 AND
        ((status = 'submitted' AND (manager_user_id = $1 OR $2)) OR (status = 'manager_ok' AND $2))`, [a.id, a.is_hr])
    ]);
    const claims = rows.map(claimRow);
    const sum = (f) => claims.filter(f).reduce((t, c) => t + (c.approved_total ?? c.total), 0);
    return {
      ok: true, claims, to_approve: wait.n, is_hr: a.is_hr,
      totals: { pending: sum((c) => ['submitted', 'manager_ok'].includes(c.status)), to_be_paid: sum((c) => c.status === 'approved'), paid: sum((c) => c.status === 'paid') },
      categories: Object.keys(x.CATEGORIES).map((k) => x.policyFor(k, st, emp.grade_band)),
      km_rate: st.km_rate, max_age_days: st.max_age_days, max_claim: st.max_claim
    };
  }

  async function receiptUpload(a, b) {
    mainOnly();
    const f = x.parseReceipt(b.data);
    if (!f) throw bad('Attach a photo (JPG / PNG) or a PDF under 2 MB');
    const { rows: [r] } = await pool.query('INSERT INTO hr_expense_files (user_id, mime, size, data) VALUES ($1,$2,$3,$4) RETURNING id', [a.id, f.type, f.buf.length, f.buf]);
    return { ok: true, file_id: Number(r.id), type: f.type };
  }

  async function receipt(a, id, res) {
    const { rows: [f] } = await pool.query('SELECT id, user_id, mime, data FROM hr_expense_files WHERE id = $1', [Number(id)]);
    if (!f) throw notFound('Bill not found');
    if (!(a.is_hr || Number(f.user_id) === a.id)) {
      const { rows: [c] } = await pool.query(
        `SELECT 1 FROM hr_expense_lines l JOIN hr_expense_claims c ON c.id = l.claim_id WHERE l.file_id = $1 AND c.manager_user_id = $2 LIMIT 1`, [f.id, a.id]);
      if (!c) throw forbidden('You cannot see this bill');
    }
    res.set('Content-Type', f.mime);
    res.set('Cache-Control', 'private, max-age=3600');
    res.set('X-Content-Type-Options', 'nosniff');
    if (f.mime === 'application/pdf') res.set('Content-Disposition', `inline; filename="bill-${f.id}.pdf"`);
    res.send(f.data);
  }

  async function earlierLines(userId, exceptClaim) {
    const { rows } = await pool.query(
      `SELECT l.day, l.category, l.amount, c.claim_no FROM hr_expense_lines l JOIN hr_expense_claims c ON c.id = l.claim_id
        WHERE c.user_id = $1 AND c.id <> $2 AND c.status NOT IN ('draft','rejected','withdrawn') AND l.day > CURRENT_DATE - 120`, [userId, Number(exceptClaim) || 0]);
    return rows.map((r) => ({ date: asDay(r.day), category: r.category, amount: num(r.amount, 0), claim_no: r.claim_no }));
  }

  function linesIn(b) {
    if (!Array.isArray(b.lines)) throw bad('Add at least one expense');
    if (b.lines.length > 40) throw bad('At most 40 expenses in one claim');
    return b.lines.map((l) => ({
      date: clean(l.date, 10), category: clean(l.category, 30), description: clean(l.description, 300), from_place: clean(l.from_place, 100), to_place: clean(l.to_place, 100),
      km: num(l.km), vehicle: clean(l.vehicle, 20), amount: num(l.amount), file_id: num(l.file_id)
    }));
  }

  /** Save a draft (new or existing). Lines are replaced. Returns the claim and its checks. */
  async function claimSave(a, b) {
    mainOnly();
    const lines = linesIn(b);
    if (num(b.id)) {
      const c = await claimOf(b.id);
      if (Number(c.user_id) !== a.id) throw forbidden('This is not your claim');
      if (c.status !== 'draft') throw bad('Only a draft can be changed. Withdraw it first.');
    }
    const fileIds = lines.map((l) => l.file_id).filter(Boolean);
    if (fileIds.length) {
      const { rows } = await pool.query('SELECT id FROM hr_expense_files WHERE id = ANY($1::int[]) AND user_id = $2', [fileIds, a.id]);
      if (rows.length !== new Set(fileIds).size) throw bad('A bill could not be found; attach it again');
    }
    const st = await settings();
    const emp = await empOf(a.id);
    const chk = x.checkClaim(lines.map((l) => ({ ...l, has_bill: !!l.file_id })), { settings: st, band: emp.grade_band, today: todayIst(), earlier: await earlierLines(a.id, b.id) });
    const client = await pool.connect();
    let id = num(b.id);
    try {
      await client.query('BEGIN');
      if (id) {
        const { rows: [c] } = await client.query('SELECT * FROM hr_expense_claims WHERE id = $1 FOR UPDATE', [id]);
        if (!c) throw notFound('Claim not found');
        if (Number(c.user_id) !== a.id) throw forbidden('This is not your claim');
        if (c.status !== 'draft') throw bad('Only a draft can be changed. Withdraw it first.');
        await client.query('UPDATE hr_expense_claims SET title = $2, total = $3, warnings = $4::jsonb, updated_at = NOW() WHERE id = $1',
          [id, clean(b.title, 120), chk.total, JSON.stringify(chk.warnings)]);
        await client.query('DELETE FROM hr_expense_lines WHERE claim_id = $1', [id]);
      } else {
        const { rows: [c] } = await client.query(
          `INSERT INTO hr_expense_claims (user_id, title, total, warnings) VALUES ($1,$2,$3,$4::jsonb) RETURNING id`, [a.id, clean(b.title, 120), chk.total, JSON.stringify(chk.warnings)]);
        id = Number(c.id);
        await client.query('UPDATE hr_expense_claims SET claim_no = $2 WHERE id = $1', [id, `EXP-${String(id).padStart(5, '0')}`]);
        await history(id, a, 'created', null, client);
      }
      let n = 0;
      for (const l of chk.lines) {
        if (!x.validDay(l.date) || !x.CATEGORIES[l.category]) continue;
        n += 1;
        await client.query(
          `INSERT INTO hr_expense_lines (claim_id, line_no, day, category, description, from_place, to_place, km, vehicle, amount, file_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [id, n, l.date, l.category, l.description, l.from_place, l.to_place, l.km, l.vehicle, Math.max(0, num(l.amount, 0)), l.file_id || null]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    return { ok: true, id, total: chk.total, errors: chk.errors, warnings: chk.warnings };
  }

  async function claimSubmit(a, id) {
    mainOnly();
    const c = await claimOf(id);
    if (Number(c.user_id) !== a.id) throw forbidden('This is not your claim');
    if (c.status !== 'draft') throw bad('This claim is already sent');
    const { rows: lines } = await pool.query('SELECT * FROM hr_expense_lines WHERE claim_id = $1 ORDER BY line_no', [c.id]);
    const st = await settings();
    const emp = await empOf(a.id);
    const chk = x.checkClaim(lines.map((l) => ({ date: asDay(l.day), category: l.category, description: l.description, amount: num(l.amount), km: num(l.km), vehicle: l.vehicle, has_bill: !!l.file_id })),
      { settings: st, band: emp.grade_band, today: todayIst(), earlier: await earlierLines(a.id, c.id) });
    if (chk.errors.length) throw bad(chk.errors.slice(0, 4).join('. '));
    const status = x.firstStep({ managerId: emp.manager_user_id, claimantId: a.id }, st);
    await pool.query(`UPDATE hr_expense_claims SET status = $2, manager_user_id = $3, total = $4, warnings = $5::jsonb, submitted_at = NOW(),
      rejected_by = NULL, rejected_at = NULL, reject_reason = NULL, manager_by = NULL, manager_at = NULL, manager_note = NULL, updated_at = NOW() WHERE id = $1`,
    [c.id, status, status === 'submitted' ? emp.manager_user_id : null, chk.total, JSON.stringify(chk.warnings)]);
    await history(c.id, a, 'submitted', `${money(chk.total)}, ${lines.length} expense(s)`);
    const text = `🧾 ${emp.name} has sent expense claim ${c.claim_no} for ${money(chk.total)}. Open My HR > Expenses in JMS Chat to approve.`;
    if (status === 'submitted') tell([emp.manager_username], text);
    else tell((await hrUsernames()).filter((u) => lower(u) !== lower(a.username)), text);
    return { ok: true, status };
  }

  async function claimWithdraw(a, id) {
    mainOnly();
    const c = await claimOf(id);
    if (Number(c.user_id) !== a.id) throw forbidden('This is not your claim');
    if (!['submitted', 'manager_ok', 'rejected'].includes(c.status)) throw bad(c.status === 'draft' ? 'This is still a draft' : 'An approved claim cannot be taken back; ask HR');
    await pool.query(`UPDATE hr_expense_claims SET status = 'draft', manager_user_id = NULL, updated_at = NOW() WHERE id = $1`, [c.id]);
    await history(c.id, a, 'withdrawn', 'Back to draft');
    return { ok: true };
  }

  async function claimDelete(a, id) {
    mainOnly();
    const c = await claimOf(id);
    if (Number(c.user_id) !== a.id) throw forbidden('This is not your claim');
    if (c.status !== 'draft') throw bad('Only a draft can be deleted');
    const { rows: files } = await pool.query('SELECT file_id FROM hr_expense_lines WHERE claim_id = $1 AND file_id IS NOT NULL', [c.id]);
    await pool.query('DELETE FROM hr_expense_claims WHERE id = $1', [c.id]);
    if (files.length) await pool.query('DELETE FROM hr_expense_files WHERE id = ANY($1::int[]) AND id NOT IN (SELECT file_id FROM hr_expense_lines WHERE file_id IS NOT NULL)', [files.map((f) => f.file_id)]);
    return { ok: true };
  }

  async function approvals(a) {
    await syncPaid();
    const { rows } = await pool.query(
      `SELECT c.*, p.full_name, u.username, p.employee_code, p.department, (SELECT COUNT(*) FROM hr_expense_lines l WHERE l.claim_id = c.id) AS lines_count
         FROM hr_expense_claims c JOIN users u ON u.id = c.user_id LEFT JOIN hr_employee_profiles p ON p.user_id = c.user_id
        WHERE c.user_id <> $1 AND ((c.status = 'submitted' AND (c.manager_user_id = $1 OR $2)) OR (c.status = 'manager_ok' AND $2))
        ORDER BY c.submitted_at`, [a.id, a.is_hr]);
    return { ok: true, claims: rows.map(claimRow), is_hr: a.is_hr };
  }

  /** Manager / HR decision. HR approval books the payment. */
  async function decide(a, id, b) {
    mainOnly();
    const action = b.action === 'reject' ? 'reject' : 'approve';
    const note = clean(b.note, 300);
    const client = await pool.connect();
    let c;
    let outcome;
    try {
      await client.query('BEGIN');
      ({ rows: [c] } = await client.query('SELECT * FROM hr_expense_claims WHERE id = $1 FOR UPDATE', [Number(id)]));
      if (!c) throw notFound('Claim not found');
      const role = x.canAct({ ...c, user_id: Number(c.user_id), manager_user_id: c.manager_user_id ? Number(c.manager_user_id) : null }, a);
      if (!role) throw forbidden(Number(c.user_id) === a.id ? 'You cannot approve your own claim' : 'This claim is not waiting for you');
      if (action === 'reject') {
        if (!note) throw bad('Say why it is rejected');
        await client.query(`UPDATE hr_expense_claims SET status = 'rejected', rejected_by = $2, rejected_at = NOW(), reject_reason = $3, updated_at = NOW() WHERE id = $1`, [c.id, a.username, note]);
        await history(c.id, a, 'rejected', note, client);
        outcome = 'rejected';
      } else {
        const { rows: lines } = await client.query('SELECT id, amount, approved FROM hr_expense_lines WHERE claim_id = $1 ORDER BY line_no', [c.id]);
        let cut;
        try { cut = x.applyCuts(lines.map((l) => ({ id: Number(l.id), amount: num(l.amount, 0), approved: num(l.approved) })), b.cuts || {}); } catch (e) { throw bad(e.message); }
        for (const l of cut) await client.query('UPDATE hr_expense_lines SET approved = $2 WHERE id = $1', [l.id, l.approved]);
        const approvedTotal = cut.reduce((t, l) => t + l.approved, 0);
        const cutNote = approvedTotal < num(c.total, 0) ? ` (cut from ${money(c.total)} to ${money(approvedTotal)})` : '';
        if (role === 'manager') {
          await client.query(`UPDATE hr_expense_claims SET status = 'manager_ok', approved_total = $2, manager_by = $3, manager_at = NOW(), manager_note = $4, updated_at = NOW() WHERE id = $1`,
            [c.id, approvedTotal, a.username, note]);
          await history(c.id, a, 'manager approved', `${note || ''}${cutNote}`.trim() || null, client);
          outcome = 'manager_ok';
        } else {
          if (!(approvedTotal > 0)) throw bad('Nothing left to pay; reject it instead');
          const via = b.pay_via === 'separate' ? 'separate' : 'payroll';
          let payMonth = null;
          let adjId = null;
          if (via === 'payroll') {
            payMonth = x.payMonth(todayIst(), await runStatuses());
            const { rows: [adj] } = await client.query(
              `INSERT INTO hr_payroll_adjustments (month, user_id, kind, label, amount, esic, pf, note, created_by) VALUES ($1,$2,'reimbursement',$3,$4,FALSE,FALSE,$5,$6) RETURNING id`,
              [payMonth, c.user_id, `Expense claim ${c.claim_no}`, approvedTotal, `Approved expense claim ${c.claim_no}`, a.username]);
            adjId = Number(adj.id);
          }
          await client.query(`UPDATE hr_expense_claims SET status = 'approved', approved_total = $2, hr_by = $3, hr_at = NOW(), hr_note = $4, pay_via = $5, pay_month = $6,
            adjustment_id = $7, manager_by = COALESCE(manager_by, CASE WHEN status = 'submitted' THEN $3 END), updated_at = NOW() WHERE id = $1`,
          [c.id, approvedTotal, a.username, note, via, payMonth, adjId]);
          await history(c.id, a, 'approved', `${via === 'payroll' ? `To be paid with salary for ${payMonth}` : 'To be paid separately'}${cutNote}${note ? `. ${note}` : ''}`, client);
          outcome = 'approved';
          c.pay_month = payMonth;
          c.approved_total = approvedTotal;
          c.pay_via = via;
        }
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    const emp = await empOf(c.user_id);
    if (outcome === 'rejected') tell([emp.username], `❌ Your expense claim ${c.claim_no} was not approved by ${a.name}: ${note}`);
    if (outcome === 'manager_ok') tell(await hrUsernames(), `🧾 ${emp.name}'s expense claim ${c.claim_no} is approved by ${a.name} and waits for HR.`);
    if (outcome === 'approved') {
      tell([emp.username], `✅ Your expense claim ${c.claim_no} is approved: ${money(c.approved_total)}. ${c.pay_via === 'payroll' ? `It will be paid with your salary for ${c.pay_month}.` : 'HR will pay it separately.'}`);
    }
    return { ok: true, status: outcome };
  }

  async function claimPay(a, id, b) {
    requireHr(a); mainOnly();
    const c = await claimOf(id);
    if (c.status !== 'approved') throw bad('Only an approved claim can be marked paid');
    if (c.pay_via === 'payroll') throw bad('This claim is paid with the salary. It is marked paid when that payroll month is paid.');
    const on = clean(b.paid_on, 10) || todayIst();
    if (!x.validDay(on)) throw bad('Give the payment date');
    await pool.query(`UPDATE hr_expense_claims SET status = 'paid', paid_on = $2, paid_ref = $3, paid_by = $4, updated_at = NOW() WHERE id = $1`, [c.id, on, clean(b.ref, 80), a.username]);
    await history(c.id, a, 'paid', `${on}${b.ref ? `, ${clean(b.ref, 80)}` : ''}`);
    const emp = await empOf(c.user_id);
    tell([emp.username], `💸 Your expense claim ${c.claim_no} of ${money(c.approved_total)} is paid (${on}).`);
    return { ok: true };
  }

  /** HR takes an approval back (wrong amount, wrong person): only while its payroll month is still open. */
  async function claimUndo(a, id, b) {
    requireHr(a); mainOnly();
    const c = await claimOf(id);
    if (c.status !== 'approved') throw bad('Only an approved, unpaid claim can be taken back');
    if (c.pay_via === 'payroll') {
      const run = payroll && payroll.runOf ? await payroll.runOf(c.pay_month) : null;
      if (run && run.status !== 'draft') throw bad(`Payroll for ${c.pay_month} is ${run.status}. Unlock it first.`);
      if (c.adjustment_id) await pool.query('DELETE FROM hr_payroll_adjustments WHERE id = $1', [c.adjustment_id]);
    }
    await pool.query(`UPDATE hr_expense_claims SET status = 'manager_ok', hr_by = NULL, hr_at = NULL, pay_via = NULL, pay_month = NULL, adjustment_id = NULL, updated_at = NOW() WHERE id = $1`, [c.id]);
    await history(c.id, a, 'approval taken back', clean(b.note, 300));
    return { ok: true };
  }

  async function claimList(a, q) {
    requireHr(a);
    await syncPaid();
    const where = [];
    const args = [];
    if (q.status && x.STATUS[q.status]) { args.push(q.status); where.push(`c.status = $${args.length}`); } else where.push(`c.status <> 'draft'`);
    if (/^\d{4}-\d{2}$/.test(String(q.month || ''))) { args.push(q.month); where.push(`to_char(COALESCE(c.submitted_at, c.created_at) + interval '330 minutes', 'YYYY-MM') = $${args.length}`); }
    if (num(q.user)) { args.push(num(q.user)); where.push(`c.user_id = $${args.length}`); }
    const { rows } = await pool.query(
      `SELECT c.*, p.full_name, u.username, p.employee_code, p.department, (SELECT COUNT(*) FROM hr_expense_lines l WHERE l.claim_id = c.id) AS lines_count
         FROM hr_expense_claims c JOIN users u ON u.id = c.user_id LEFT JOIN hr_employee_profiles p ON p.user_id = c.user_id
        WHERE ${where.join(' AND ')} ORDER BY COALESCE(c.submitted_at, c.created_at) DESC LIMIT 500`, args);
    return { ok: true, claims: rows.map(claimRow) };
  }

  async function setup(a) {
    requireHr(a);
    await syncPaid();
    const [st, { rows: counts }, { rows: bands }, { rows: employees }, { rows: factories }, { rows: [assets] }] = await Promise.all([
      settings(),
      pool.query(`SELECT status, COUNT(*)::int AS n, COALESCE(SUM(COALESCE(approved_total, total)),0)::float AS amount FROM hr_expense_claims GROUP BY status`),
      pool.query(`SELECT DISTINCT grade_band FROM hr_employee_details WHERE grade_band IS NOT NULL AND grade_band <> '' ORDER BY 1`).catch(() => ({ rows: [] })),
      pool.query(`SELECT u.id AS user_id, COALESCE(p.full_name, u.username) AS name, p.employee_code, p.department FROM users u JOIN hr_employee_profiles p ON p.user_id = u.id
        WHERE COALESCE(p.is_active, TRUE) = TRUE ORDER BY 2`),
      pool.query('SELECT id, name FROM factories ORDER BY id').catch(() => ({ rows: [] })),
      pool.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'issued')::int AS issued, COUNT(*) FILTER (WHERE status = 'in_store')::int AS in_store,
        COUNT(*) FILTER (WHERE status = 'repair')::int AS repair,
        (SELECT COUNT(*)::int FROM hr_asset_issues i WHERE i.returnable AND i.returned_on IS NULL AND i.due_back < CURRENT_DATE) AS overdue FROM hr_assets`)
    ]);
    return {
      ok: true, settings: st, categories: x.CATEGORIES, statuses: x.STATUS, asset_categories: x.ASSET_CATEGORIES, conditions: x.CONDITIONS,
      counts: Object.fromEntries(counts.map((c) => [c.status, { n: c.n, amount: c.amount }])), bands: bands.map((b) => b.grade_band),
      employees: employees.map((e) => ({ ...e, user_id: Number(e.user_id) })), factories, assets, today: todayIst()
    };
  }

  async function settingsSave(a, b) {
    requireHr(a); mainOnly();
    const out = {};
    const limits = {};
    const billAbove = {};
    for (const k of Object.keys(x.CATEGORIES)) {
      if (b.limits && num(b.limits[k]) !== null) { if (num(b.limits[k]) < 0) throw bad('A limit is below zero'); limits[k] = Math.round(num(b.limits[k])); }
      if (b.bill_above && k in b.bill_above) billAbove[k] = b.bill_above[k] === null || b.bill_above[k] === '' ? null : Math.max(0, Math.round(num(b.bill_above[k], 0)));
    }
    out.limits = limits;
    out.bill_above = billAbove;
    const kr = b.km_rate || {};
    out.km_rate = { two_wheeler: Math.max(0, num(kr.two_wheeler, 4)), four_wheeler: Math.max(0, num(kr.four_wheeler, 10)) };
    const bl = {};
    for (const [band, lim] of Object.entries(b.band_limits || {})) {
      const name = clean(band, 50);
      if (!name || !lim || typeof lim !== 'object') continue;
      const m = {};
      for (const [k, v] of Object.entries(lim)) if (x.CATEGORIES[k] && num(v) !== null && num(v) >= 0) m[k] = Math.round(num(v));
      if (Object.keys(m).length) bl[name] = m;
    }
    out.band_limits = bl;
    out.max_age_days = Math.min(365, Math.max(1, Math.round(num(b.max_age_days, 60))));
    out.max_claim = Math.max(100, Math.round(num(b.max_claim, 50000)));
    out.manager_step = b.manager_step !== false;
    for (const [k, v] of Object.entries(out)) {
      await pool.query(`INSERT INTO hr_expense_settings (key, value, updated_by) VALUES ($1,$2::jsonb,$3)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [k, JSON.stringify(v), a.username]);
    }
    return { ok: true, settings: await settings() };
  }

  async function claimExport(a, q) {
    requireHr(a);
    const month = /^\d{4}-\d{2}$/.test(String(q.month || '')) ? q.month : todayIst().slice(0, 7);
    const { rows } = await pool.query(
      `SELECT c.claim_no, c.status, c.pay_via, c.pay_month, c.paid_on, p.employee_code, COALESCE(p.full_name, u.username) AS name, p.department,
              l.day, l.category, l.description, l.from_place, l.to_place, l.km, l.amount, l.approved, l.file_id
         FROM hr_expense_claims c JOIN hr_expense_lines l ON l.claim_id = c.id JOIN users u ON u.id = c.user_id LEFT JOIN hr_employee_profiles p ON p.user_id = c.user_id
        WHERE c.status <> 'draft' AND to_char(COALESCE(c.submitted_at, c.created_at) + interval '330 minutes', 'YYYY-MM') = $1
        ORDER BY c.claim_no, l.line_no`, [month]);
    const out = [['Claim', 'Status', 'Code', 'Employee', 'Department', 'Date', 'Type', 'What for', 'From', 'To', 'Km', 'Claimed', 'Approved', 'Bill', 'Paid how', 'Paid on'].map(csvCell).join(',')];
    for (const r of rows) {
      out.push([r.claim_no, x.STATUS[r.status], r.employee_code, r.name, r.department, asDay(r.day), (x.CATEGORIES[r.category] || {}).label, r.description, r.from_place, r.to_place,
        num(r.km), num(r.amount), num(r.approved), r.file_id ? 'Yes' : 'No', r.pay_via === 'payroll' ? `Salary ${r.pay_month}` : (r.pay_via || ''), asDay(r.paid_on)].map(csvCell).join(','));
    }
    return { name: `expense_claims_${month}.csv`, body: `﻿${out.join('\r\n')}\r\n` };
  }

  /* ---------------- assets ---------------- */

  const assetRow = (r) => ({
    id: Number(r.id), asset_code: r.asset_code, name: r.name, category: r.category, category_label: (x.ASSET_CATEGORIES[r.category] || {}).label || r.category,
    returnable: r.returnable, serial_no: r.serial_no, make_model: r.make_model, purchase_date: asDay(r.purchase_date), cost: num(r.cost), life_years: num(r.life_years),
    factory_id: r.factory_id ? Number(r.factory_id) : null, status: r.status, stock: Number(r.stock), note: r.note,
    holder: r.holder_id ? { user_id: Number(r.holder_id), name: r.holder_name, issue_id: Number(r.issue_id), issued_on: asDay(r.issued_on), due_back: asDay(r.due_back), ack: !!r.ack_at } : null,
    issued_count: r.issued_count !== undefined ? Number(r.issued_count) : undefined
  });
  const issueRow = (r) => ({
    id: Number(r.id), asset_id: Number(r.asset_id), asset_code: r.asset_code, name: r.name, category: r.category, category_label: (x.ASSET_CATEGORIES[r.category] || {}).label || r.category,
    serial_no: r.serial_no, qty: Number(r.qty), returnable: r.returnable, issued_on: asDay(r.issued_on), due_back: asDay(r.due_back), issued_by: r.issued_by, note: r.note,
    ack_at: r.ack_at, returned_on: asDay(r.returned_on), return_condition: r.return_condition, received_by: r.received_by, return_note: r.return_note, recovery: num(r.recovery),
    user_id: Number(r.user_id), employee: r.emp_name || undefined, employee_code: r.employee_code || undefined
  });

  async function assetList(a, q) {
    requireHr(a);
    const { rows } = await pool.query(
      `SELECT a.*, i.id AS issue_id, i.user_id AS holder_id, i.issued_on, i.due_back, i.ack_at, COALESCE(p.full_name, u.username) AS holder_name,
              (SELECT COUNT(*) FROM hr_asset_issues k WHERE k.asset_id = a.id AND NOT k.returnable) AS issued_count
         FROM hr_assets a
         LEFT JOIN hr_asset_issues i ON i.asset_id = a.id AND i.returnable AND i.returned_on IS NULL
         LEFT JOIN users u ON u.id = i.user_id LEFT JOIN hr_employee_profiles p ON p.user_id = i.user_id
        ORDER BY a.asset_code`);
    let list = rows.map(assetRow);
    if (q.status) list = list.filter((r) => r.status === q.status);
    return { ok: true, assets: list };
  }

  async function assetById(id, db = pool) {
    const { rows: [r] } = await db.query('SELECT * FROM hr_assets WHERE id = $1', [Number(id)]);
    if (!r) throw notFound('Asset not found');
    return r;
  }

  async function assetSave(a, b) {
    requireHr(a); mainOnly();
    const name = clean(b.name, 120);
    if (!name) throw bad('Give the item name');
    const cat = x.ASSET_CATEGORIES[b.category] ? b.category : null;
    if (!cat) throw bad('Pick a category');
    const returnable = b.returnable === undefined ? x.ASSET_CATEGORIES[cat].returnable : !!b.returnable;
    const pd = clean(b.purchase_date, 10);
    if (pd && !x.validDay(pd)) throw bad('Purchase date is not valid');
    const cost = num(b.cost);
    if (cost !== null && cost < 0) throw bad('Cost is below zero');
    const life = num(b.life_years, 3);
    const stock = returnable ? 1 : Math.max(0, Math.round(num(b.stock, 0)));
    const vals = [name, cat, returnable, clean(b.serial_no, 80), clean(b.make_model, 120), pd || null, cost, life, num(b.factory_id), stock, clean(b.note, 300)];
    if (num(b.id)) {
      const cur = await assetById(b.id);
      if (cur.returnable !== returnable) {
        const { rows: [used] } = await pool.query('SELECT 1 FROM hr_asset_issues WHERE asset_id = $1 LIMIT 1', [cur.id]);
        if (used) throw bad('This item has been issued before; returnable / consumable cannot change');
      }
      if (cur.status === 'issued' && !returnable) throw bad('Take the item back first');
      await pool.query(`UPDATE hr_assets SET name=$2, category=$3, returnable=$4, serial_no=$5, make_model=$6, purchase_date=$7, cost=$8, life_years=$9, factory_id=$10, stock=$11, note=$12, updated_at=NOW()
        WHERE id=$1`, [cur.id, ...vals]);
      return { ok: true, id: Number(cur.id) };
    }
    const { rows: codes } = await pool.query('SELECT asset_code FROM hr_assets');
    const code = clean(b.asset_code, 30) || x.nextCode(codes.map((c) => c.asset_code), 'AST-');
    if (codes.some((c) => lower(c.asset_code) === lower(code))) throw bad(`Code ${code} is already used`);
    const { rows: [r] } = await pool.query(
      `INSERT INTO hr_assets (asset_code, name, category, returnable, serial_no, make_model, purchase_date, cost, life_years, factory_id, stock, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [code, ...vals, a.username]);
    return { ok: true, id: Number(r.id), asset_code: code };
  }

  async function assetIssue(a, id, b) {
    requireHr(a); mainOnly();
    const userId = num(b.user_id);
    if (!userId) throw bad('Pick the employee');
    const emp = await empOf(userId);
    if (!emp.is_active) throw bad('This employee is not active');
    const on = clean(b.issued_on, 10) || todayIst();
    if (!x.validDay(on)) throw bad('Issue date is not valid');
    const due = clean(b.due_back, 10);
    if (due && (!x.validDay(due) || due < on)) throw bad('Return date is not valid');
    const client = await pool.connect();
    let r;
    try {
      await client.query('BEGIN');
      const ast = (await client.query('SELECT * FROM hr_assets WHERE id = $1 FOR UPDATE', [Number(id)])).rows[0];
      if (!ast) throw notFound('Asset not found');
      let qty = 1;
      if (ast.returnable) {
        if (ast.status !== 'in_store') throw bad(ast.status === 'issued' ? 'This item is already with someone; take it back first' : `This item is ${ast.status.replace('_', ' ')}`);
        await client.query(`UPDATE hr_assets SET status = 'issued', updated_at = NOW() WHERE id = $1`, [ast.id]);
      } else {
        qty = Math.round(num(b.qty, 1));
        if (!(qty > 0)) throw bad('Give the quantity');
        if (qty > Number(ast.stock)) throw bad(`Only ${ast.stock} in stock`);
        await client.query('UPDATE hr_assets SET stock = stock - $2, updated_at = NOW() WHERE id = $1', [ast.id, qty]);
      }
      ({ rows: [r] } = await client.query(
        `INSERT INTO hr_asset_issues (asset_id, user_id, qty, returnable, issued_on, due_back, issued_by, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [ast.id, userId, qty, ast.returnable, on, ast.returnable ? (due || null) : null, a.username, clean(b.note, 300)]));
      await client.query('COMMIT');
      tell([emp.username], `📦 ${ast.name}${qty > 1 ? ` x${qty}` : ''} (${ast.asset_code}) is issued to you${ast.returnable ? '. Return it to HR when asked or when you leave' : ''}. Open My HR > Assets in JMS Chat to confirm you got it.`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    return { ok: true, issue_id: Number(r.id) };
  }

  async function assetReturn(a, issueId, b) {
    requireHr(a); mainOnly();
    const cond = x.CONDITIONS[b.condition] ? b.condition : null;
    if (!cond) throw bad('Pick the condition');
    const on = clean(b.returned_on, 10) || todayIst();
    if (!x.validDay(on)) throw bad('Return date is not valid');
    const recover = num(b.recover);
    if (recover !== null && recover < 0) throw bad('Recovery is below zero');
    const client = await pool.connect();
    let i;
    let ast;
    try {
      await client.query('BEGIN');
      i = (await client.query('SELECT * FROM hr_asset_issues WHERE id = $1 FOR UPDATE', [Number(issueId)])).rows[0];
      if (!i) throw notFound('Issue not found');
      if (!i.returnable) throw bad('Uniform and safety gear are not taken back');
      if (i.returned_on) throw bad('Already returned');
      if (on < asDay(i.issued_on)) throw bad('Return date is before the issue date');
      ast = await assetById(i.asset_id, client);
      let adjId = null;
      if (recover > 0) {
        if (!['damaged', 'lost'].includes(cond)) throw bad('Recovery is only for a damaged or lost item');
        const month = x.payMonth(todayIst(), await runStatuses());
        const { rows: [adj] } = await client.query(
          `INSERT INTO hr_payroll_adjustments (month, user_id, kind, label, amount, esic, pf, note, created_by) VALUES ($1,$2,'deduction',$3,$4,FALSE,FALSE,$5,$6) RETURNING id`,
          [month, i.user_id, `Recovery: ${ast.name} ${cond}`, Math.round(recover), `${ast.asset_code} ${cond}`, a.username]);
        adjId = Number(adj.id);
      }
      await client.query(`UPDATE hr_asset_issues SET returned_on = $2, return_condition = $3, received_by = $4, return_note = $5, recovery = $6, recovery_adj_id = $7 WHERE id = $1`,
        [i.id, on, cond, a.username, clean(b.note, 300), recover > 0 ? Math.round(recover) : null, adjId]);
      const next = cond === 'lost' ? 'lost' : cond === 'damaged' ? 'repair' : 'in_store';
      await client.query('UPDATE hr_assets SET status = $2, updated_at = NOW() WHERE id = $1', [ast.id, next]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    if (recover > 0) {
      const emp = await empOf(i.user_id);
      tell([emp.username], `${ast.name} (${ast.asset_code}) was returned ${cond}. ${money(recover)} will be recovered from your salary.`);
    }
    return { ok: true };
  }

  async function assetStatus(a, id, b) {
    requireHr(a); mainOnly();
    const ast = await assetById(id);
    const to = ['in_store', 'repair', 'scrapped', 'lost'].includes(b.status) ? b.status : null;
    if (!to) throw bad('Pick the status');
    if (ast.status === 'issued') throw bad('This item is with an employee; take it back first');
    await pool.query('UPDATE hr_assets SET status = $2, note = COALESCE($3, note), updated_at = NOW() WHERE id = $1', [ast.id, to, clean(b.note, 300)]);
    return { ok: true };
  }

  async function issuesOf(userId, { open = false } = {}) {
    const { rows } = await pool.query(
      `SELECT i.*, a.asset_code, a.name, a.category, a.serial_no FROM hr_asset_issues i JOIN hr_assets a ON a.id = i.asset_id
        WHERE i.user_id = $1 ${open ? 'AND i.returnable AND i.returned_on IS NULL' : ''} ORDER BY i.returned_on NULLS FIRST, i.issued_on DESC`, [Number(userId)]);
    return rows.map(issueRow);
  }
  /** What a person still holds (used by exit clearance). */
  const held = async (userId) => (await issuesOf(userId, { open: true }));

  async function assetHeld(a, q) {
    requireHr(a);
    if (!num(q.user)) {
      const { rows } = await pool.query(
        `SELECT i.*, a.asset_code, a.name, a.category, a.serial_no, COALESCE(p.full_name, u.username) AS emp_name, p.employee_code
           FROM hr_asset_issues i JOIN hr_assets a ON a.id = i.asset_id JOIN users u ON u.id = i.user_id LEFT JOIN hr_employee_profiles p ON p.user_id = i.user_id
          ORDER BY i.returned_on NULLS FIRST, i.issued_on DESC LIMIT 1000`);
      return { ok: true, issues: rows.map(issueRow) };
    }
    return { ok: true, issues: await issuesOf(q.user) };
  }

  async function myAssets(a) {
    return { ok: true, issues: await issuesOf(a.id) };
  }

  async function ack(a, id) {
    mainOnly();
    const { rows: [i] } = await pool.query('SELECT * FROM hr_asset_issues WHERE id = $1', [Number(id)]);
    if (!i || Number(i.user_id) !== a.id) throw notFound('Not found');
    if (!i.ack_at) await pool.query('UPDATE hr_asset_issues SET ack_at = NOW() WHERE id = $1', [i.id]);
    return { ok: true };
  }

  async function assetExport(a) {
    requireHr(a);
    const { assets } = await assetList(a, {});
    const out = [['Code', 'Item', 'Category', 'Returnable', 'Serial no', 'Make / model', 'Bought', 'Cost', 'Status', 'Stock', 'With', 'Since', 'Due back'].map(csvCell).join(',')];
    for (const r of assets) {
      out.push([r.asset_code, r.name, r.category_label, r.returnable ? 'Yes' : 'No', r.serial_no, r.make_model, r.purchase_date, r.cost, r.status, r.returnable ? '' : r.stock,
        r.holder ? r.holder.name : '', r.holder ? r.holder.issued_on : '', r.holder ? r.holder.due_back : ''].map(csvCell).join(','));
    }
    return { name: `asset_register_${todayIst()}.csv`, body: `﻿${out.join('\r\n')}\r\n` };
  }

  if (exit && exit.setAssetsCheck) exit.setAssetsCheck(held);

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
  const file = (fn) => wrap(async (a, req, res) => {
    const r = await fn(a, req.query || {});
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${r.name}"`);
    res.send(r.body);
  });

  for (const base of ['/api/hrms', '/api/chat/hr']) {
    app.get(`${base}/expenses/my`, wrap((a) => myClaims(a)));
    app.get(`${base}/expenses/approvals`, wrap((a) => approvals(a)));
    app.get(`${base}/expenses/claim/:id`, wrap((a, req) => claimDetail(a, req.params.id)));
    app.post(`${base}/expenses/claim`, wrap((a, req) => claimSave(a, req.body || {})));
    app.post(`${base}/expenses/claim/:id/submit`, wrap((a, req) => claimSubmit(a, req.params.id)));
    app.post(`${base}/expenses/claim/:id/withdraw`, wrap((a, req) => claimWithdraw(a, req.params.id)));
    app.post(`${base}/expenses/claim/:id/delete`, wrap((a, req) => claimDelete(a, req.params.id)));
    app.post(`${base}/expenses/claim/:id/decide`, wrap((a, req) => decide(a, req.params.id, req.body || {})));
    app.post(`${base}/expenses/receipt`, wrap((a, req) => receiptUpload(a, req.body || {})));
    app.get(`${base}/expenses/receipt/:id`, wrap((a, req, res) => receipt(a, req.params.id, res)));
    app.get(`${base}/assets/my`, wrap((a) => myAssets(a)));
    app.post(`${base}/assets/issues/:id/ack`, wrap((a, req) => ack(a, req.params.id)));
  }
  const W = '/api/hrms';
  app.get(`${W}/expenses/setup`, wrap((a) => setup(a)));
  app.post(`${W}/expenses/settings`, wrap((a, req) => settingsSave(a, req.body || {})));
  app.get(`${W}/expenses/list`, wrap((a, req) => claimList(a, req.query || {})));
  app.post(`${W}/expenses/claim/:id/pay`, wrap((a, req) => claimPay(a, req.params.id, req.body || {})));
  app.post(`${W}/expenses/claim/:id/undo`, wrap((a, req) => claimUndo(a, req.params.id, req.body || {})));
  app.get(`${W}/expenses/export`, file((a, q) => claimExport(a, q)));
  app.get(`${W}/assets`, wrap((a, req) => assetList(a, req.query || {})));
  app.post(`${W}/assets`, wrap((a, req) => assetSave(a, req.body || {})));
  app.post(`${W}/assets/:id/issue`, wrap((a, req) => assetIssue(a, req.params.id, req.body || {})));
  app.post(`${W}/assets/:id/status`, wrap((a, req) => assetStatus(a, req.params.id, req.body || {})));
  app.post(`${W}/assets/issues/:id/return`, wrap((a, req) => assetReturn(a, req.params.id, req.body || {})));
  app.get(`${W}/assets/held`, wrap((a, req) => assetHeld(a, req.query || {})));
  app.get(`${W}/assets/export`, file((a) => assetExport(a)));

  return { ready, held };
}

module.exports = { registerHrmsExpenseRoutes, ensureExpenseSchema };
