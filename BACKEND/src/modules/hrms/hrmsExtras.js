'use strict';

/**
 * HRMS Phase 1 extras: org chart, employee documents, continuous feedback,
 * potential rating (for the 9-box) and bell-curve maths.
 *
 * Kept apart from registerHrmsRoutes.js (goals / appraisal) on purpose: no shared tables,
 * same access rules (self / reporting manager / HR = admin, superadmin, hr_manager).
 *
 * Tables (MAIN only, not synced to factory LOCAL servers; a LOCAL refuses writes):
 *   hr_employee_documents  one file per row (PDF / JPEG / PNG, max 4 MB) in a BYTEA column,
 *                          so it lives with the backup of the main DB. Type (Aadhaar, PAN,
 *                          offer letter, ...), who uploaded it, HR "verified" mark.
 *                          The employee sees and uploads their own; manager sees nothing
 *                          here (personal papers); HR sees and verifies all.
 *   hr_feedback            continuous feedback: praise (anyone -> any employee, public to
 *                          the employee), suggestion / concern / one-on-one note (manager or
 *                          HR only; "private" ones are hidden from the employee).
 *   hr_talent_review       potential 1-3 per employee per period, set by manager / HR. With
 *                          the KRA score it places the employee in the 9-box.
 *
 * Routes, on both /api/hrms (website) and /api/chat/hr (JMS Chat app):
 *   GET  org                            everyone: active employees with manager links
 *   GET  documents?user=                self / HR
 *   POST documents                      self / HR   { user, doc_type, title, file_name, data (data URL) }
 *   GET  documents/:id/file             self / HR   the file itself
 *   POST documents/:id/verify           HR          { verified: true|false }
 *   POST documents/:id/delete           self (unverified only) / HR
 *   GET  feedback?user=                 self / manager / HR (private notes hidden from self)
 *   POST feedback                       { user, kind, text, private }
 *   GET  potential?period=              manager (team) / HR (all)
 *   POST potential                      manager / HR { user, period, potential, note }
 */

const { sendServerError } = require('../../app/httpErrors');

const HR_ROLES = new Set(['admin', 'superadmin', 'hr_manager']);
const DOC_TYPES = ['aadhaar', 'pan', 'photo', 'bank_proof', 'address_proof', 'education', 'experience', 'offer_letter',
  'appointment_letter', 'relieving_letter', 'medical', 'police_verification', 'nomination', 'other'];
const DOC_LABEL = {
  aadhaar: 'Aadhaar card', pan: 'PAN card', photo: 'Photo', bank_proof: 'Bank passbook / cheque', address_proof: 'Address proof',
  education: 'Education certificate', experience: 'Experience letter', offer_letter: 'Offer letter',
  appointment_letter: 'Appointment letter', relieving_letter: 'Relieving letter', medical: 'Medical / fitness certificate',
  police_verification: 'Police verification', nomination: 'Nomination form (PF / gratuity)', other: 'Other'
};
const MAX_DOC_BYTES = 4 * 1024 * 1024;
const FEEDBACK_KINDS = ['praise', 'suggestion', 'concern', 'one_on_one'];
const FEEDBACK_LABEL = { praise: 'Praise', suggestion: 'Suggestion', concern: 'Concern', one_on_one: 'One-on-one note' };
/* Expected share of each grade in a healthy bell curve (forced-distribution guide). */
const BELL_EXPECTED = { 'A+': 10, A: 20, B: 40, C: 20, D: 10 };
const POTENTIAL_LABEL = { 1: 'Low', 2: 'Medium', 3: 'High' };
/* 9-box names: [potential][performance], 1 = low ... 3 = high. */
const NINE_BOX = {
  3: { 1: 'Enigma', 2: 'Growth employee', 3: 'Future leader' },
  2: { 1: 'Dilemma', 2: 'Core employee', 3: 'High impact performer' },
  1: { 1: 'Under-performer', 2: 'Effective employee', 3: 'Trusted professional' }
};

const isLocal = () => String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const cleanText = (v, max = 2000) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};

/* ---------------- pure helpers (tested) ---------------- */

/**
 * Decode a data URL and check the bytes really are a PDF / JPEG / PNG.
 * Returns { mime, buffer } or throws Error(message).
 */
function decodeDocument(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) throw new Error('Attach the file (PDF, JPG or PNG)');
  const buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) throw new Error('The file is empty');
  if (buffer.length > MAX_DOC_BYTES) throw new Error('File is too large (keep it under 4 MB)');
  let mime = null;
  if (buffer.slice(0, 5).toString('latin1') === '%PDF-') mime = 'application/pdf';
  else if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) mime = 'image/jpeg';
  else if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = 'image/png';
  if (!mime) throw new Error('Only PDF, JPG or PNG files can be uploaded');
  return { mime, buffer };
}

function safeFileName(name, mime) {
  const ext = mime === 'application/pdf' ? '.pdf' : mime === 'image/png' ? '.png' : '.jpg';
  const base = String(name || 'document').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^A-Za-z0-9 _.-]+/g, '_').trim().slice(0, 80) || 'document';
  return base + ext;
}

/** 1 = low (< 65 %), 2 = medium (65-84.99), 3 = high (>= 85). null when no score. */
function performanceBand(score) {
  if (score === null || score === undefined || score === '') return null;
  const s = Number(score);
  if (!Number.isFinite(s)) return null;
  if (s >= 85) return 3;
  if (s >= 65) return 2;
  return 1;
}

function nineBoxCell(score, potential) {
  const perf = performanceBand(score);
  const pot = [1, 2, 3].includes(Number(potential)) ? Number(potential) : null;
  if (!perf || !pot) return null;
  return { performance: perf, potential: pot, box: (3 - pot) * 3 + perf, label: NINE_BOX[pot][perf] };
}

/**
 * Bell curve: actual share of each grade vs the expected shape.
 * `grades` = { 'A+': n, A: n, B: n, C: n, D: n } (counts). Ignores '-' (no data).
 */
function bellCurve(grades) {
  const keys = Object.keys(BELL_EXPECTED);
  const counts = keys.map((k) => Math.max(0, Number((grades || {})[k]) || 0));
  const total = counts.reduce((s, n) => s + n, 0);
  return {
    total,
    rows: keys.map((k, i) => {
      const actualPct = total ? Math.round((counts[i] / total) * 1000) / 10 : 0;
      const expectedCount = Math.round((BELL_EXPECTED[k] / 100) * total * 10) / 10;
      return { grade: k, count: counts[i], actual_pct: actualPct, expected_pct: BELL_EXPECTED[k], expected_count: expectedCount,
        gap: Math.round((counts[i] - expectedCount) * 10) / 10 };
    })
  };
}

/* ---------------- schema ---------------- */

async function ensureExtrasSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_employee_documents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      doc_type TEXT NOT NULL,
      title TEXT,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      content BYTEA NOT NULL,
      uploaded_by TEXT,
      verified_by TEXT,
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_hr_employee_documents_user ON hr_employee_documents(user_id);
    CREATE TABLE IF NOT EXISTS hr_feedback (
      id SERIAL PRIMARY KEY,
      employee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_user TEXT NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      is_private BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_hr_feedback_user ON hr_feedback(employee_user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS hr_talent_review (
      employee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_key TEXT NOT NULL,
      potential SMALLINT NOT NULL,
      note TEXT,
      set_by TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (employee_user_id, period_key)
    );
  `);
}

/* ---------------- routes ---------------- */

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);
const PERIOD_RE = /^\d{4}(-\d{2}|-Q[1-4])?$/;

function registerHrmsExtrasRoutes(app, pool, { notify = () => {} } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) readyPromise = ensureExtrasSchema(pool).catch((err) => { readyPromise = null; throw err; });
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-extras] schema (will retry on first use):', err.message));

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
    return { id: Number(u.id), username: u.username, name: u.full_name || u.username, is_hr: HR_ROLES.has(lower(u.role_code)) };
  }

  async function target(a, raw) {
    const userId = raw ? Number(raw) : a.id;
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Pick an employee');
    const { rows: [p] } = await pool.query(
      `SELECT p.user_id, p.full_name, p.manager_user_id, u.username, mu.username AS manager_username
         FROM hr_employee_profiles p JOIN users u ON u.id = p.user_id LEFT JOIN users mu ON mu.id = p.manager_user_id
        WHERE p.user_id = $1`, [userId]);
    if (!p) throw new HttpError(404, 'No HR profile for this user yet');
    const self = userId === a.id;
    const manager = Number(p.manager_user_id) === a.id;
    return { userId, profile: p, self, manager, hr: a.is_hr };
  }

  /* ---- org chart ---- */
  async function org() {
    const { rows } = await pool.query(
      `SELECT p.user_id, p.full_name AS name, p.designation, p.department, p.manager_user_id, u.username, f.name AS factory_name
         FROM hr_employee_profiles p JOIN users u ON u.id = p.user_id LEFT JOIN factories f ON f.id = p.factory_id
        WHERE COALESCE(p.is_active, TRUE) = TRUE ORDER BY p.department, p.full_name`);
    const ids = new Set(rows.map((r) => Number(r.user_id)));
    const reports = {};
    rows.forEach((r) => { if (r.manager_user_id) reports[r.manager_user_id] = (reports[r.manager_user_id] || 0) + 1; });
    return { ok: true, rows: rows.map((r) => ({ ...r, user_id: Number(r.user_id),
      // A manager who is not an active employee any more: show the person at the top.
      manager_user_id: r.manager_user_id && ids.has(Number(r.manager_user_id)) ? Number(r.manager_user_id) : null,
      reports: reports[r.user_id] || 0 })) };
  }

  /* ---- documents ---- */
  async function docList(a, q) {
    const t = await target(a, q.user);
    if (!t.self && !t.hr) throw forbidden('Documents are seen only by the employee and HR');
    const { rows } = await pool.query(
      `SELECT id, doc_type, title, file_name, mime, size_bytes, uploaded_by, verified_by, verified_at, created_at
         FROM hr_employee_documents WHERE user_id = $1 ORDER BY created_at DESC`, [t.userId]);
    return { ok: true, rows: rows.map((r) => ({ ...r, doc_label: DOC_LABEL[r.doc_type] || r.doc_type })),
      types: DOC_TYPES.map((k) => ({ code: k, label: DOC_LABEL[k] })), can: { upload: t.self || t.hr, verify: t.hr } };
  }

  async function docUpload(a, b) {
    mainOnly();
    const t = await target(a, b.user);
    if (!t.self && !t.hr) throw forbidden('Only the employee or HR can upload documents');
    const docType = DOC_TYPES.includes(b.doc_type) ? b.doc_type : null;
    if (!docType) throw bad('Pick the document type');
    let file;
    try { file = decodeDocument(b.data); } catch (e) { throw bad(e.message); }
    const { rows: [c] } = await pool.query('SELECT COUNT(*)::int AS n FROM hr_employee_documents WHERE user_id = $1', [t.userId]);
    if (c.n >= 60) throw bad('Too many documents for one employee (60). Delete old ones first.');
    const { rows: [d] } = await pool.query(
      `INSERT INTO hr_employee_documents (user_id, doc_type, title, file_name, mime, size_bytes, content, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [t.userId, docType, clean(b.title, 150), safeFileName(b.file_name, file.mime), file.mime, file.buffer.length, file.buffer, a.username]);
    await pool.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [t.userId, a.username, 'document', `Uploaded ${DOC_LABEL[docType]}`]).catch(() => {});
    return { ok: true, id: d.id, ...(await docList(a, { user: t.userId })) };
  }

  async function docRow(a, id) {
    const { rows: [d] } = await pool.query('SELECT * FROM hr_employee_documents WHERE id = $1', [Number(id)]);
    if (!d) throw new HttpError(404, 'Document not found');
    const t = await target(a, d.user_id);
    if (!t.self && !t.hr) throw forbidden('Documents are seen only by the employee and HR');
    return { d, t };
  }

  async function docVerify(a, id, b) {
    mainOnly();
    const { d, t } = await docRow(a, id);
    if (!t.hr) throw forbidden('Only HR can verify documents');
    const ok = b.verified !== false;
    await pool.query('UPDATE hr_employee_documents SET verified_by = $2, verified_at = $3 WHERE id = $1',
      [d.id, ok ? a.username : null, ok ? new Date() : null]);
    return docList(a, { user: t.userId });
  }

  async function docDelete(a, id) {
    mainOnly();
    const { d, t } = await docRow(a, id);
    if (!t.hr && (!t.self || d.verified_at)) throw forbidden(d.verified_at ? 'A verified document can be removed only by HR' : 'Not allowed');
    await pool.query('DELETE FROM hr_employee_documents WHERE id = $1', [d.id]);
    await pool.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [t.userId, a.username, 'document', `Removed ${DOC_LABEL[d.doc_type] || d.doc_type}`]).catch(() => {});
    return docList(a, { user: t.userId });
  }

  /* ---- feedback ---- */
  async function feedbackList(a, q) {
    const t = await target(a, q.user);
    if (!t.self && !t.manager && !t.hr) throw forbidden('You can see feedback only for yourself and your team');
    const hidePrivate = t.self && !t.hr;
    const { rows } = await pool.query(
      `SELECT f.id, f.from_user, COALESCE(p.full_name, f.from_user) AS from_name, f.kind, f.body, f.is_private, f.created_at
         FROM hr_feedback f LEFT JOIN users u ON LOWER(u.username) = LOWER(f.from_user)
         LEFT JOIN hr_employee_profiles p ON p.user_id = u.id
        WHERE f.employee_user_id = $1 ${hidePrivate ? 'AND f.is_private = FALSE' : ''}
        ORDER BY f.created_at DESC LIMIT 100`, [t.userId]);
    return { ok: true, rows: rows.map((r) => ({ ...r, kind_label: FEEDBACK_LABEL[r.kind] || r.kind })),
      can: { give: !t.self || t.hr, coach: t.manager || t.hr } };
  }

  async function feedbackGive(a, b) {
    mainOnly();
    const t = await target(a, b.user);
    if (t.self) throw bad('You cannot give feedback to yourself');
    const kind = FEEDBACK_KINDS.includes(b.kind) ? b.kind : 'praise';
    if (kind !== 'praise' && !t.manager && !t.hr) throw forbidden('Only the reporting manager or HR can give this kind of feedback. Anyone can give praise.');
    const text = cleanText(b.text, 1500);
    if (!text || text.length < 3) throw bad('Write the feedback');
    const priv = kind !== 'praise' && b.private === true;
    await pool.query('INSERT INTO hr_feedback (employee_user_id, from_user, kind, body, is_private) VALUES ($1, $2, $3, $4, $5)',
      [t.userId, a.username, kind, text, priv]);
    if (!priv) {
      const icon = kind === 'praise' ? '👏' : kind === 'concern' ? '⚠️' : '💬';
      notify([t.profile.username], `${icon} ${FEEDBACK_LABEL[kind]} from ${a.name}: ${text.slice(0, 300)}`);
    }
    // A colleague giving praise may not read this person's feedback list.
    if (!t.manager && !t.hr) return { ok: true, sent: true };
    return feedbackList(a, { user: t.userId });
  }

  /* ---- potential (9-box) ---- */
  async function potentialList(a, q) {
    const period = String(q.period || '').toUpperCase();
    if (!PERIOD_RE.test(period)) throw bad('Period must look like 2026-12, 2026-Q4 or 2026');
    const params = [period];
    let where = '';
    if (!a.is_hr) { params.push(a.id); where = 'AND p.manager_user_id = $2'; }
    const { rows } = await pool.query(
      `SELECT r.employee_user_id AS user_id, r.potential, r.note, r.set_by, r.updated_at
         FROM hr_talent_review r JOIN hr_employee_profiles p ON p.user_id = r.employee_user_id
        WHERE r.period_key = $1 ${where}`, params);
    return { ok: true, period, rows: rows.map((r) => ({ ...r, user_id: Number(r.user_id), potential_label: POTENTIAL_LABEL[r.potential] })),
      labels: { potential: POTENTIAL_LABEL, nine_box: NINE_BOX } };
  }

  async function potentialSet(a, b) {
    mainOnly();
    const t = await target(a, b.user);
    if (!t.manager && !t.hr) throw forbidden('Only the reporting manager or HR can rate potential');
    if (t.self && !t.hr) throw forbidden('You cannot rate yourself');
    const period = String(b.period || '').toUpperCase();
    if (!PERIOD_RE.test(period)) throw bad('Period must look like 2026-12, 2026-Q4 or 2026');
    const pot = Number(b.potential);
    if (![1, 2, 3].includes(pot)) throw bad('Potential must be 1 (low), 2 (medium) or 3 (high)');
    await pool.query(
      `INSERT INTO hr_talent_review (employee_user_id, period_key, potential, note, set_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (employee_user_id, period_key) DO UPDATE SET potential = EXCLUDED.potential, note = EXCLUDED.note,
         set_by = EXCLUDED.set_by, updated_at = NOW()`, [t.userId, period, pot, cleanText(b.note, 500), a.username]);
    return potentialList(a, { period });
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
    app.get(`${base}/org`, wrap(() => org()));
    app.get(`${base}/documents`, wrap((a, req) => docList(a, req.query || {})));
    app.post(`${base}/documents`, wrap((a, req) => docUpload(a, req.body || {})));
    app.post(`${base}/documents/:id/delete`, wrap((a, req) => docDelete(a, req.params.id)));
    app.get(`${base}/documents/:id/file`, async (req, res) => {
      try {
        const a = await actorOf(req);
        const { d } = await docRow(a, req.params.id);
        res.setHeader('Content-Type', d.mime);
        res.setHeader('Content-Length', d.size_bytes);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${d.file_name}"`);
        res.end(d.content);
      } catch (err) {
        if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
        sendServerError(res, err);
      }
    });
    app.get(`${base}/feedback`, wrap((a, req) => feedbackList(a, req.query || {})));
    app.post(`${base}/feedback`, wrap((a, req) => feedbackGive(a, req.body || {})));
    app.get(`${base}/potential`, wrap((a, req) => potentialList(a, req.query || {})));
    app.post(`${base}/potential`, wrap((a, req) => potentialSet(a, req.body || {})));
  }
  app.post('/api/hrms/documents/:id/verify', wrap((a, req) => docVerify(a, req.params.id, req.body || {})));
}

module.exports = {
  registerHrmsExtrasRoutes, ensureExtrasSchema,
  decodeDocument, safeFileName, performanceBand, nineBoxCell, bellCurve,
  DOC_TYPES, DOC_LABEL, FEEDBACK_KINDS, BELL_EXPECTED, NINE_BOX, MAX_DOC_BYTES
};
