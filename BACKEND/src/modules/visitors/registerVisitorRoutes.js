'use strict';

/**
 * Visitor management (PUBLIC/visit.html, visitor_gate.html, visitors.html; the JMS Chat
 * app screen comes in phase 2 and uses the /api/chat/visitors paths already here).
 *
 * Public, no login (listed in app/sessionPolicy.js):
 *   GET  /api/visit/gate/:code      the gate's factory, departments, rules (?d= daily code)
 *   GET  /api/visit/hosts           search the person to meet (?g=gate&q=3+ letters)
 *   POST /api/visit/lookup          today's booking for a mobile number at this gate
 *   POST /api/visit/submit          a walk-in request, or the visitor's details for a booking
 *   GET  /api/visit/status/:token   the visitor's own status and pass
 *
 * Staff (verified session), the same handlers on /api/visitors/... (web) and
 * /api/chat/visitors/... (JMS Chat app): book, lists, approve / reject / cancel, the
 * gate board, scan + check-in / check-out, settings.
 *
 * Factory LOCAL (copy kept by sync, for internet outages): the staff routes work there too,
 * plus POST /api/visitors/gate/walkin for the guard to register a walk-in. Settings, gates,
 * people, approvers and the blocklist are changed on MAIN only. The public visitor form
 * (/api/visit/...) is MAIN only: visitors' phones reach MAIN over the internet.
 */

const core = require('./visitorCore');
const notify = require('./visitorNotify');
const { sendServerError } = require('../../app/httpErrors');

const { clean, cleanText, lower } = core;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

// ---------------- simple in-memory rate limits for the public form ----------------
const buckets = new Map(); // key -> [timestamps]
function rateOk(key, max, windowMs) {
  const now = Date.now();
  const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) { buckets.set(key, list); return false; }
  list.push(now);
  buckets.set(key, list);
  if (buckets.size > 20000) buckets.clear();
  return true;
}
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 60);
const HOUR = 3600 * 1000;

function registerVisitorRoutes(app, pool) {
  const ready = () => core.ensureSchema(pool);
  ready().catch((err) => console.warn('[visitors] schema:', err.message));
  notify.start(pool);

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

  const addEvent = (db, visitId, kind, by, { from = null, to = null, note = null } = {}) => db.query(
    'INSERT INTO vm_visit_events (visit_id, kind, from_value, to_value, note, by_user) VALUES ($1, $2, $3, $4, $5, $6)',
    [visitId, kind, from, to, note || null, by]
  );

  async function factoryNames() {
    const { rows } = await pool.query('SELECT id, name FROM factories ORDER BY id').catch(() => ({ rows: [] }));
    const m = {};
    rows.forEach((r) => { m[r.id] = r.name; });
    return m;
  }

  async function names(usernames) {
    const list = [...new Set(usernames.filter(Boolean).map(String))];
    const out = {};
    if (!list.length) return out;
    try {
      const m = await require('../chat/chatProfiles').lookup(pool, list);
      list.forEach((u) => { const p = m.get(u.toLowerCase()); if (p && p.display_name) out[u] = p.display_name; });
    } catch (_) { /* chat profiles not present */ }
    return out;
  }

  async function isBlocked(db, mobile) {
    const { rows: [b] } = await db.query('SELECT reason FROM vm_blocklist WHERE mobile = $1 AND active', [mobile]);
    return b || null;
  }

  async function gateByCode(code) {
    const c = clean(code, 40);
    if (!c) return null;
    const { rows: [g] } = await pool.query('SELECT * FROM vm_gates WHERE LOWER(code) = LOWER($1) AND active', [c]);
    return g || null;
  }

  const LIST_COLS = `v.id, v.visit_no, v.factory_id, v.gate_id, v.kind, v.source, v.status, v.visitor_name, v.mobile, v.company,
    v.coming_from, v.purpose, v.host_username, v.host_name, v.department, v.people_count, v.vehicle_no, v.items, v.id_type,
    v.id_last4, v.has_photo, v.details_done, v.at_gate, to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date, v.time_from, v.time_to,
    v.note, v.created_by, v.decided_by, v.decided_at, v.decided_note, v.checkin_at, v.checkin_by, v.checkout_at, v.checkout_by,
    v.escalated_at, v.blocked, v.created_at, v.updated_at, v.sync_id, v.pass_nos`;

  /** Physical pass numbers held now by visitors inside a factory: [{ no, visit_no, visitor_name, visit_id }] */
  async function passesInUse(db, factoryId) {
    const { rows } = await db.query(
      "SELECT id, visit_no, visitor_name, pass_nos FROM vm_visits WHERE factory_id = $1 AND status = 'inside' AND pass_nos <> ''", [factoryId]
    );
    const out = [];
    rows.forEach((r) => (core.parsePasses(r.pass_nos) || []).forEach((no) => out.push({ no, visit_no: r.visit_no, visitor_name: r.visitor_name, visit_id: r.id })));
    return out.sort((x, y) => x.no - y.no);
  }

  async function settingsMap(factoryIds) {
    const m = {};
    for (const f of [...new Set(factoryIds.filter((x) => x != null).map(Number))]) m[f] = await core.settingsOf(pool, f);
    return m;
  }

  async function decorate(a, rows, { withToken = false } = {}) {
    const fac = await factoryNames();
    const passBase = await core.mainUrl(pool); // on a LOCAL the visitor's pass link must point at MAIN
    const set = await settingsMap(rows.map((r) => r.factory_id));
    const { rows: gates } = await pool.query('SELECT id, name FROM vm_gates');
    const gm = {};
    gates.forEach((g) => { gm[g.id] = g.name; });
    const blockedMobiles = [...new Set(rows.filter((r) => r.blocked && r.mobile).map((r) => r.mobile))];
    const reasons = {};
    if (blockedMobiles.length) {
      const { rows: bl } = await pool.query('SELECT mobile, reason FROM vm_blocklist WHERE active AND mobile = ANY($1)', [blockedMobiles]);
      bl.forEach((b) => { reasons[b.mobile] = b.reason || ''; });
    }
    return rows.map((r) => {
      const can = core.allowed(a, r, set[r.factory_id] || {});
      const out = {
        ...r,
        status_label: core.STATUS_LABEL[r.status] || r.status,
        factory_name: fac[r.factory_id] || `Factory ${r.factory_id}`,
        gate_name: r.gate_id ? (gm[r.gate_id] || '') : '',
        overstay: core.overstay(r),
        passes: core.parsePasses(r.pass_nos) || [],
        can
      };
      if (r.blocked) out.block_reason = reasons[r.mobile] != null ? reasons[r.mobile] : '';
      delete out.pass_token;
      delete out.sync_id;
      if (withToken && can.share && r.pass_token) out.pass_path = `${passBase}/visit.html?p=${r.pass_token}`;
      return out;
    });
  }

  async function findVisit(db, ref, { lock = false } = {}) {
    let r = String(ref || '').trim();
    const byId = /^\d+$/.test(r);
    if (!byId) r = core.visitNoFrom(r) || r;
    const { rows: [v] } = await db.query(
      `SELECT * FROM vm_visits WHERE ${byId ? 'id = $1' : 'UPPER(visit_no) = UPPER($1)'} ${lock ? 'FOR UPDATE' : ''}`, [byId ? Number(r) : r]
    );
    if (!v) throw new HttpError(404, 'Visit not found');
    return v;
  }

  // ======================= public =======================
  const pub = (fn) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (core.isLocal()) throw bad('Visitor registration works on the main JMS server only. Please ask the security guard.');
      await ready();
      res.json(await fn(req));
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      console.error('[visitors] public:', err);
      res.status(500).json({ ok: false, error: 'Something went wrong. Please try again or ask the security guard.' });
    }
  };

  async function gateInfo(g, dcode) {
    const secret = await core.getSecret(pool);
    const fac = await factoryNames();
    const s = await core.settingsOf(pool, g.factory_id);
    return {
      gate: { code: g.code, name: g.name },
      factory_name: fac[g.factory_id] || 'Factory',
      departments: await core.departmentsOf(pool, g.factory_id),
      purposes: core.PURPOSES,
      id_types: core.ID_TYPES,
      rules: s.rules,
      photo_required: s.photo_required,
      id_required: s.id_required,
      at_gate: core.dailyCodeOk(secret, g.code, dcode)
    };
  }

  app.get('/api/visit/gate/:code', pub(async (req) => {
    const g = await gateByCode(req.params.code);
    if (!g) throw new HttpError(404, 'This QR code is not active. Please ask the security guard.');
    return { ok: true, ...(await gateInfo(g, req.query.d)) };
  }));

  app.get('/api/visit/hosts', pub(async (req) => {
    if (!rateOk(`h|${clientIp(req)}`, 300, HOUR)) throw new HttpError(429, 'Too many searches. Please wait a little.');
    const g = await gateByCode(req.query.g);
    if (!g) throw new HttpError(404, 'This QR code is not active.');
    const q = clean(req.query.q, 40).replace(/[%_\\]/g, '');
    if (q.length < 3) return { ok: true, hosts: [] };
    const like = `%${q}%`;
    const factorySql = `(u.factory_id = $1 OR u.factory_id IS NULL OR EXISTS (
        SELECT 1 FROM user_factories uf WHERE uf.user_id = u.id AND uf.factory_id = $1))`;
    let rows;
    try {
      ({ rows } = await pool.query(
        `SELECT u.username, COALESCE(NULLIF(p.display_name, ''), u.username) AS name, COALESCE(p.department, '') AS department
           FROM users u LEFT JOIN chat_profiles p ON p.username_lower = LOWER(u.username)
          WHERE COALESCE(u.is_active, TRUE) AND ${factorySql}
            AND (u.username ILIKE $2 OR p.display_name ILIKE $2)
          ORDER BY 2 LIMIT 6`, [g.factory_id, like]
      ));
    } catch (_) {
      ({ rows } = await pool.query(
        `SELECT u.username, u.username AS name, '' AS department FROM users u
          WHERE COALESCE(u.is_active, TRUE) AND u.username ILIKE $2 AND (u.factory_id = $1 OR u.factory_id IS NULL)
          ORDER BY 1 LIMIT 6`, [g.factory_id, like]
      ));
    }
    const secret = await core.getSecret(pool);
    return { ok: true, hosts: rows.map((r) => ({ key: core.hostKey(secret, r.username), name: r.name, department: r.department })) };
  }));

  app.post('/api/visit/lookup', pub(async (req) => {
    if (!rateOk(`l|${clientIp(req)}`, 60, HOUR)) throw new HttpError(429, 'Too many tries. Please ask the security guard.');
    const g = await gateByCode((req.body || {}).g);
    if (!g) throw new HttpError(404, 'This QR code is not active.');
    const mobile = core.normalizeMobile((req.body || {}).mobile);
    if (!mobile) throw bad('Enter a valid 10-digit mobile number.');
    const { rows: [v] } = await pool.query(
      `SELECT * FROM vm_visits WHERE factory_id = $1 AND mobile = $2 AND visit_date = $3::date
          AND status IN ('booked', 'pending', 'approved', 'inside')
        ORDER BY (kind = 'booked') DESC, created_at DESC LIMIT 1`, [g.factory_id, mobile, core.istToday()]
    );
    if (!v) return { ok: true, found: false };
    return {
      ok: true, found: true, token: v.pass_token, kind: v.kind, status: v.status,
      visitor_name: v.visitor_name, company: v.company, host_name: v.host_name, details_done: v.details_done
    };
  }));

  function readDetails(b, s, { needName }) {
    const d = {
      visitor_name: clean(b.visitor_name, 80),
      company: clean(b.company, 100),
      coming_from: clean(b.coming_from, 100),
      people_count: Math.min(Math.max(parseInt(b.people_count, 10) || 1, 1), 50),
      vehicle_no: clean(b.vehicle_no, 20).toUpperCase(),
      items: clean(b.items, 200),
      id_type: core.ID_TYPES.includes(b.id_type) ? b.id_type : '',
      id_last4: String(b.id_last4 || '').replace(/\D/g, '').slice(-4)
    };
    if (needName && d.visitor_name.length < 2) throw bad('Enter your full name.');
    if (d.id_last4 && d.id_last4.length !== 4) throw bad('Enter the last 4 digits of your ID.');
    if (s.id_required && (!d.id_type || d.id_last4.length !== 4)) throw bad('Choose your ID and enter its last 4 digits.');
    const photo = core.cleanPhoto(b.photo);
    if (photo && photo.error) throw bad(photo.error);
    if (s.photo_required && !photo) throw bad('Please take your photo.');
    if (!b.agree) throw bad('Please accept the gate rules.');
    return { d, photo };
  }

  app.post('/api/visit/submit', pub(async (req) => {
    const b = req.body || {};
    const ip = clientIp(req);
    if (!rateOk(`s|${ip}`, 30, HOUR)) throw new HttpError(429, 'Too many requests from this network. Please ask the security guard.');
    const secret = await core.getSecret(pool);
    const g = b.g ? await gateByCode(b.g) : null;
    if (b.g && !g) throw new HttpError(404, 'This QR code is not active.');
    const atGate = !!(g && core.dailyCodeOk(secret, g.code, b.d));
    const token = core.TOKEN_RE.test(String(b.token || '')) ? String(b.token) : '';

    // A booked visitor completes their details (from the shared link, or matched at the gate).
    if (token) {
      const out = await inTx(async (db) => {
        const { rows: [v] } = await db.query('SELECT * FROM vm_visits WHERE pass_token = $1 FOR UPDATE', [token]);
        if (!v) throw new HttpError(404, 'This visit pass was not found.');
        if (g && Number(g.factory_id) !== Number(v.factory_id)) throw bad('This booking is for another factory.');
        if (!['booked', 'approved'].includes(v.status)) throw bad(`This visit is ${core.STATUS_LABEL[v.status] || v.status}.`);
        if (v.kind !== 'booked') throw bad('These details were already sent.');
        if (core.dayStr(v.visit_date) < core.istToday()) throw bad('This booking is for an earlier day.');
        const s = await core.settingsOf(db, v.factory_id);
        const { d, photo } = readDetails(b, s, { needName: false });
        await db.query(
          `UPDATE vm_visits SET visitor_name = COALESCE(NULLIF($2, ''), visitor_name), company = COALESCE(NULLIF($3, ''), company),
                  coming_from = $4, people_count = $5, vehicle_no = $6, items = $7, id_type = $8, id_last4 = $9,
                  has_photo = has_photo OR $10, details_done = TRUE,
                  at_gate = at_gate OR $11, gate_id = COALESCE($12, gate_id), updated_at = NOW()
            WHERE id = $1`,
          [v.id, d.visitor_name, d.company, d.coming_from, d.people_count, d.vehicle_no, d.items, d.id_type, d.id_last4,
            !!photo, atGate, g ? g.id : null]
        );
        await core.savePhoto(db, v, photo);
        await addEvent(db, v.id, 'details', 'visitor', { note: atGate ? 'At the gate' : (g ? 'From the gate poster' : 'From the shared link') });
        return v;
      });
      notify.kick();
      return { ok: true, token: out.pass_token };
    }

    // A walk-in.
    if (!g) throw bad('Scan the QR code at the gate to register.');
    const mobile = core.normalizeMobile(b.mobile);
    if (!mobile) throw bad('Enter a valid 10-digit mobile number.');
    if (!rateOk(`m|${mobile}`, 8, 24 * HOUR)) throw new HttpError(429, 'Too many requests for this mobile number today. Please ask the security guard.');
    const s = await core.settingsOf(pool, g.factory_id);
    const { d, photo } = readDetails(b, s, { needName: true });
    const purpose = core.PURPOSES.includes(b.purpose) ? b.purpose : 'Other';
    const depts = await core.departmentsOf(pool, g.factory_id);
    let department = clean(b.department, 80);
    const dm = depts.find((x) => lower(x) === lower(department));
    if (depts.length && !dm) throw bad('Choose the department you are visiting.');
    department = dm || department;
    let host = null;
    if (b.host_key) {
      const u = core.hostFromKey(secret, b.host_key);
      if (u) {
        const { rows: [hu] } = await pool.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE)', [u]);
        host = hu ? hu.username : null;
      }
    }
    if (!host && !depts.length) throw bad('Choose the person you are meeting.');
    const hostName = host ? ((await names([host]))[host] || host) : clean(b.host_text, 80);

    const out = await inTx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('vm_walkin|' || $1))", [mobile]);
      const { rows: [open] } = await db.query(
        `SELECT pass_token FROM vm_visits WHERE factory_id = $1 AND mobile = $2 AND visit_date = $3::date
            AND status IN ('booked', 'pending', 'approved', 'inside') ORDER BY created_at DESC LIMIT 1`,
        [g.factory_id, mobile, core.istToday()]
      );
      if (open) return { token: open.pass_token, existing: true };
      const blocked = await isBlocked(db, mobile);
      const no = await core.nextVisitNo(db);
      const passToken = core.newPassToken();
      const { rows: [v] } = await db.query(
        `INSERT INTO vm_visits (visit_no, factory_id, gate_id, kind, source, status, visitor_name, mobile, company, coming_from,
                                purpose, host_username, host_name, department, people_count, vehicle_no, items, id_type, id_last4,
                                has_photo, details_done, at_gate, visit_date, time_from, pass_token, created_by, blocked, ip)
         VALUES ($1, $2, $3, 'walkin', $4, 'pending', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, TRUE, $19,
                 $20::date, $21, $22, 'visitor', $23, $24) RETURNING id, sync_id, factory_id`,
        [no, g.factory_id, g.id, atGate ? 'gate' : 'poster', d.visitor_name, mobile, d.company, d.coming_from, purpose, host,
          hostName, department, d.people_count, d.vehicle_no, d.items, d.id_type, d.id_last4, !!photo, atGate,
          core.istToday(), core.istNow(), passToken, !!blocked, ip]
      );
      await core.savePhoto(db, v, photo);
      await addEvent(db, v.id, 'submitted', 'visitor', { note: blocked ? `Blocklist: ${blocked.reason || 'no reason given'}` : null });
      return { token: passToken, existing: false };
    });
    notify.kick();
    return { ok: true, ...out };
  }));

  app.get('/api/visit/status/:token', pub(async (req) => {
    const token = String(req.params.token || '');
    if (!core.TOKEN_RE.test(token)) throw new HttpError(404, 'This visit pass was not found.');
    const { rows: [v] } = await pool.query(
      `SELECT v.*, to_char(v.visit_date, 'YYYY-MM-DD') AS day, g.name AS gate_name FROM vm_visits v
         LEFT JOIN vm_gates g ON g.id = v.gate_id WHERE v.pass_token = $1`, [token]
    );
    if (!v) throw new HttpError(404, 'This visit pass was not found.');
    const fac = await factoryNames();
    const s = await core.settingsOf(pool, v.factory_id);
    return {
      ok: true,
      visit: {
        visit_no: v.visit_no, kind: v.kind, status: v.status, status_label: core.STATUS_LABEL[v.status] || v.status,
        visitor_name: v.visitor_name, mobile_last4: v.mobile.slice(-4), company: v.company, purpose: v.purpose,
        host_name: v.host_name, department: v.department, people_count: v.people_count, vehicle_no: v.vehicle_no,
        factory_name: fac[v.factory_id] || 'Factory', gate_name: v.gate_name || '',
        visit_date: v.day, time_from: v.time_from, time_to: v.time_to, today: v.day === core.istToday(),
        decided_note: v.status === 'rejected' ? (v.decided_note || '') : '',
        checkin_at: v.checkin_at, checkout_at: v.checkout_at,
        photo: v.has_photo ? await core.photoOf(pool, v) : null,
        needs_details: v.kind === 'booked' && !v.details_done && ['booked', 'approved'].includes(v.status)
      },
      form: { rules: s.rules, photo_required: s.photo_required, id_required: s.id_required, id_types: core.ID_TYPES }
    };
  }));

  // ======================= staff =======================
  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const a = await core.loadActor(pool, username);
    if (!a) throw new HttpError(401, 'Please sign in again');
    return a;
  }

  const H = {};

  async function myFactories(a) {
    const fac = await factoryNames();
    const all = Object.keys(fac).map(Number);
    let ids;
    if (a.allFactoriesView) ids = all;
    else {
      ids = new Set();
      a.people.forEach((p) => { if (p.factory_id == null) all.forEach((f) => ids.add(f)); else ids.add(Number(p.factory_id)); });
      a.approverOf.forEach((r) => ids.add(Number(r.factory_id)));
      if (a.factory_id) ids.add(Number(a.factory_id));
      ids = [...ids];
    }
    return ids.filter((f) => fac[f] != null).map((id) => ({ id, name: fac[id] }));
  }

  H.me = async (a, req) => {
    const factories = await myFactories(a);
    const departments = {};
    for (const f of factories) departments[f.id] = await core.departmentsOf(pool, f.id);
    const reqF = parseInt(req.headers['x-factory-id'], 10);
    return {
      ok: true,
      me: {
        username: a.username, superadmin: a.superadmin,
        is_admin: a.anyAdmin, is_security: a.anySecurity, is_booker: a.isBooker, is_approver: a.isApprover,
        sees_all: a.anySeesAll,
        admin_factories: factories.filter((f) => a.isAdmin(f.id)).map((f) => f.id),
        all_factories: factories.filter((f) => a.seesAll(f.id)).map((f) => f.id),
        security_factories: factories.filter((f) => a.isSecurity(f.id)).map((f) => f.id),
        book_factories: factories.filter((f) => a.canBookFor(f.id)).map((f) => f.id)
      },
      factories,
      default_factory: factories.some((f) => f.id === reqF) ? reqF : (factories.some((f) => f.id === Number(a.factory_id)) ? Number(a.factory_id) : (factories[0] || {}).id || null),
      departments,
      purposes: core.PURPOSES,
      id_types: core.ID_TYPES,
      statuses: core.STATUSES.map((s) => ({ code: s, label: core.STATUS_LABEL[s] })),
      today: core.istToday(),
      server: core.isLocal() ? 'LOCAL' : 'MAIN',
      main_url: await core.mainUrl(pool),
      sync: await core.syncState(pool)
    };
  };

  H.list = async (a, q) => {
    const view = ['mine', 'approvals', 'register', 'all'].includes(q.view) ? q.view : 'mine';
    const where = [];
    const args = [];
    const arg = (v) => { args.push(v); return `$${args.length}`; };
    const from = core.DAY_RE.test(q.from || '') ? q.from : null;
    const to = core.DAY_RE.test(q.to || '') ? q.to : null;
    if (view === 'mine') {
      where.push(`(LOWER(v.host_username) = LOWER(${arg(a.username)}) OR LOWER(v.created_by) = LOWER($1))`);
      where.push(`v.visit_date >= ${arg(from || new Date(Date.now() - 30 * 86400000 + 330 * 60000).toISOString().slice(0, 10))}::date`);
      if (to) where.push(`v.visit_date <= ${arg(to)}::date`);
    } else if (view === 'approvals') {
      where.push("v.status IN ('booked', 'pending')");
    } else if (view === 'all') {
      if (!a.anySeesAll) throw forbidden('Only Super Admin, Admin, CFO and visitor admins can see all visitors');
      if (q.page != null) {
        if (q.history !== '1' && q.from && q.to && q.to < q.from) throw bad('The end date is before the start date');
        const ids = (await myFactories(a)).filter(f => a.seesAll(f.id)).map(f => f.id);
        const result = await require('./visitorDirectory').directory(pool, q, ids, LIST_COLS);
        const rows = await decorate(a, result.rows.filter(v => a.seesAll(v.factory_id)), { withToken: true });
        return { ok: true, view, ...result, rows, names: await names(rows.flatMap(v => [v.host_username, v.created_by, v.decided_by])) };
      }
      const t = core.istToday();
      const f0 = from || new Date(Date.now() - 29 * 86400000 + 330 * 60000).toISOString().slice(0, 10);
      const t0 = to || t;
      if (t0 < f0) throw bad('The end date is before the start date');
      where.push(`v.visit_date BETWEEN ${arg(f0)}::date AND ${arg(t0)}::date`);
      // a viewer of some factories only: keep to them in SQL, before LIMIT 1000
      if (!a.allFactoriesView) {
        const ids = (await myFactories(a)).filter((f) => a.seesAll(f.id)).map((f) => f.id);
        where.push(`v.factory_id = ANY(${arg(ids)}::int[])`);
      }
    } else {
      if (!a.anySecurity && !a.isApprover) throw forbidden('Only security, approvers and visitor admins can see the register');
      where.push(`v.visit_date BETWEEN ${arg(from || core.istToday())}::date AND ${arg(to || from || core.istToday())}::date`);
    }
    const fid = parseInt(q.factory, 10);
    if (Number.isFinite(fid)) where.push(`v.factory_id = ${arg(fid)}`);
    if (core.STATUSES.includes(q.status)) where.push(`v.status = ${arg(q.status)}`);
    const s = clean(q.q, 80);
    if (s) {
      const p = arg(`%${s.replace(/[%_\\]/g, '')}%`);
      where.push(`(v.visit_no ILIKE ${p} OR v.visitor_name ILIKE ${p} OR v.mobile ILIKE ${p} OR v.company ILIKE ${p}
                   OR v.host_name ILIKE ${p} OR COALESCE(v.host_username, '') ILIKE ${p} OR v.department ILIKE ${p} OR v.vehicle_no ILIKE ${p})`);
    }
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS}, v.pass_token FROM vm_visits v WHERE ${where.join(' AND ')}
        ORDER BY v.visit_date DESC, v.created_at DESC LIMIT 1000`, args
    );
    const set = await settingsMap(rows.map((r) => r.factory_id));
    let keep = rows.filter((r) => core.canSee(a, r) || core.canDecide(a, r, set[r.factory_id] || {}));
    if (view === 'approvals') keep = keep.filter((r) => core.canDecide(a, r, set[r.factory_id] || {}));
    if (view === 'all') keep = keep.filter((r) => a.seesAll(r.factory_id));
    const out = await decorate(a, keep, { withToken: true });
    return { ok: true, view, rows: out, names: await names(out.flatMap((r) => [r.host_username, r.created_by, r.decided_by])) };
  };

  H.detail = async (a, ref) => {
    const v = await findVisit(pool, ref);
    const s = await core.settingsOf(pool, v.factory_id);
    if (!core.canSee(a, v) && !core.canDecide(a, v, s)) throw forbidden('This visit is not yours');
    const { rows: [row] } = await pool.query(`SELECT ${LIST_COLS}, v.pass_token FROM vm_visits v WHERE v.id = $1`, [v.id]);
    const [visit] = await decorate(a, [row], { withToken: true });
    const { rows: events } = await pool.query(
      'SELECT kind, from_value, to_value, note, by_user, created_at FROM vm_visit_events WHERE visit_id = $1 ORDER BY created_at, id', [v.id]
    );
    const visits = await pool.query(
      `SELECT COUNT(*)::int AS n, MAX(visit_date) FILTER (WHERE id <> $2) AS last FROM vm_visits WHERE mobile = $1 AND status IN ('inside', 'left')`,
      [v.mobile, v.id]
    );
    return {
      ok: true, visit, events,
      past_visits: visits.rows[0].n,
      names: await names([v.host_username, v.created_by, v.decided_by, ...events.map((e) => e.by_user)])
    };
  };

  /* The photo as a data URL (pages call it with their API helper, which carries the session). */
  H.photo = async (a, ref) => {
    const v = await findVisit(pool, ref);
    const s = await core.settingsOf(pool, v.factory_id);
    if (!core.canSee(a, v) && !core.canDecide(a, v, s)) throw forbidden('This visit is not yours');
    return { ok: true, photo: v.has_photo ? await core.photoOf(pool, v) : null };
  };

  H.book = async (a, b, source) => {
    const fid = parseInt(b.factory_id, 10);
    if (!Number.isFinite(fid)) throw bad('Choose the factory');
    if (!a.canBookFor(fid)) throw forbidden('You are not allowed to book visits for this factory. Ask a visitor admin to add you as a booker.');
    const visitor = clean(b.visitor_name, 80);
    if (visitor.length < 2) throw bad("Enter the visitor's name");
    const mobile = core.normalizeMobile(b.mobile);
    if (!mobile) throw bad('Enter a valid 10-digit mobile number for the visitor');
    const depts = await core.departmentsOf(pool, fid);
    const department = depts.find((x) => lower(x) === lower(b.department));
    if (!depts.length) throw bad('No departments are set up for this factory yet. A visitor admin adds them under Settings → Approvers.');
    if (!department) throw bad('Choose the department');
    const day = core.DAY_RE.test(b.visit_date || '') ? b.visit_date : '';
    if (!day) throw bad('Choose the visit date');
    const today = core.istToday();
    const maxDay = core.istToday(Date.now() + 90 * 86400000);
    if (day < today) throw bad('The visit date has passed');
    if (day > maxDay) throw bad('Book at most 90 days ahead');
    const tf = core.TIME_RE.test(b.time_from || '') ? b.time_from : '';
    const tt = core.TIME_RE.test(b.time_to || '') ? b.time_to : '';
    if (tf && tt && tt <= tf) throw bad('The end time must be after the start time');
    let host = a.username;
    if (b.host_username && lower(b.host_username) !== lower(a.username)) {
      const { rows: [u] } = await pool.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE)', [String(b.host_username)]);
      if (!u) throw bad('The host was not found');
      host = u.username;
    }
    const hostName = (await names([host]))[host] || host;
    // a mobile on the blocklist is never approved at once: someone approves it with a note
    const onBlocklist = !!(await isBlocked(pool, mobile));
    const auto = !onBlocklist && (a.isAdmin(fid) || a.approves(fid, department));
    const v = await inTx(async (db) => {
      const blocked = onBlocklist;
      const no = await core.nextVisitNo(db);
      const { rows: [row] } = await db.query(
        `INSERT INTO vm_visits (visit_no, factory_id, kind, source, status, visitor_name, mobile, company, coming_from, purpose,
                                host_username, host_name, department, people_count, vehicle_no, visit_date, time_from, time_to, note,
                                pass_token, created_by, decided_by, decided_at, blocked)
         VALUES ($1, $2, 'booked', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::date, $16, $17, $18, $19, $20, $21, $22, $23)
         RETURNING *`,
        [no, fid, source, auto ? 'approved' : 'booked', visitor, mobile, clean(b.company, 100), clean(b.coming_from, 100),
          core.PURPOSES.includes(b.purpose) ? b.purpose : 'Meeting', host, hostName, department,
          Math.min(Math.max(parseInt(b.people_count, 10) || 1, 1), 50), clean(b.vehicle_no, 20).toUpperCase(), day, tf, tt,
          cleanText(b.note, 500), core.newPassToken(), a.username, auto ? a.username : null, auto ? new Date() : null, !!blocked]
      );
      await addEvent(db, row.id, auto ? 'auto_approved' : 'booked', a.username, {
        note: auto ? 'Booked by an approver of this department' : (blocked ? 'Mobile is on the blocklist' : null)
      });
      return row;
    });
    notify.kick();
    let warning = null;
    if (v.blocked) {
      const { rows: [bl] } = await pool.query('SELECT reason FROM vm_blocklist WHERE active AND mobile = $1', [v.mobile]);
      warning = `This mobile is on the visitor blocklist${bl && bl.reason ? `: ${bl.reason}` : ''}. The visit was not approved at once: an approver must approve it with a note, and security will see a warning at the gate.`;
    }
    return { ok: true, warning, visit: { id: v.id, visit_no: v.visit_no, status: v.status, pass_path: `${await core.mainUrl(pool)}/visit.html?p=${v.pass_token}` } };
  };

  H.action = async (a, ref, b) => {
    const action = String(b.action || '');
    const note = cleanText(b.note, 500);
    const out = await inTx(async (db) => {
      const v = await findVisit(db, ref, { lock: true });
      const s = await core.settingsOf(db, v.factory_id);
      const can = core.allowed(a, v, s);
      const set = {};
      let ev = null;
      switch (action) {
        case 'approve':
          if (!can.approve) throw forbidden('You cannot approve this visit');
          if (can.note_required && !note) {
            throw bad(v.blocked ? 'This mobile is on the visitor blocklist. Write why you allow this visitor.'
              : 'Write how the host confirmed (e.g. "confirmed by phone")');
          }
          Object.assign(set, { status: 'approved', decided_by: a.username, decided_at: new Date(), decided_note: note || null });
          ev = ['approved', { from: v.status, to: 'approved', note }];
          break;
        case 'reject':
          if (!can.reject) throw forbidden('You cannot reject this visit');
          Object.assign(set, { status: 'rejected', decided_by: a.username, decided_at: new Date(), decided_note: note || null });
          ev = ['rejected', { from: v.status, to: 'rejected', note }];
          break;
        case 'cancel':
          if (!can.cancel) throw forbidden('You cannot cancel this visit');
          set.status = 'cancelled';
          ev = ['cancelled', { from: v.status, to: 'cancelled', note }];
          break;
        case 'checkin': {
          if (!can.checkin) {
            if (v.status !== 'approved') throw bad(`Cannot check in: the visit is ${core.STATUS_LABEL[v.status] || v.status}`);
            if (core.dayStr(v.visit_date) !== core.istToday()) throw bad('This pass is not for today');
            throw forbidden('Only security can check visitors in');
          }
          // how many really came, and one numbered visitor pass for each of them
          const head = b.people == null || b.people === '' ? Number(v.people_count) || 1 : parseInt(b.people, 10);
          if (!Number.isInteger(head) || head < 1 || head > 50) throw bad('Write how many people came in (1 to 50)');
          let passes = [];
          if (s.pass_count > 0) {
            await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`vm_passes_${v.factory_id}`]);
            passes = core.parsePasses(b.passes);
            const problem = core.passProblem(passes, head, s.pass_count, (await passesInUse(db, v.factory_id)).map((x) => x.no));
            if (problem) throw bad(problem);
          }
          const photo = core.cleanPhoto(b.photo);
          if (photo && photo.error) throw bad(photo.error);
          if (photo) { await core.savePhoto(db, v, photo); set.has_photo = true; }
          Object.assign(set, { status: 'inside', checkin_at: new Date(), checkin_by: a.username, people_count: head, pass_nos: passes.join(',') });
          const said = [
            passes.length ? `Pass ${passes.join(', ')}` : '',
            head !== (Number(v.people_count) || 1) ? `${head} people came (booked for ${Number(v.people_count) || 1})` : '',
            note || ''
          ].filter(Boolean).join(' · ');
          ev = ['checked_in', { from: v.status, to: 'inside', note: said || null }];
          break;
        }
        case 'checkout': {
          if (!can.checkout) throw bad('This visitor is not inside');
          Object.assign(set, { status: 'left', checkout_at: new Date(), checkout_by: a.username });
          const back = core.parsePasses(v.pass_nos) || [];
          const said = [back.length ? `Pass ${back.join(', ')} returned` : '', note || ''].filter(Boolean).join(' · ');
          ev = ['checked_out', { from: v.status, to: 'left', note: said || null }];
          break;
        }
        default:
          throw bad('Unknown action');
      }
      const keys = Object.keys(set);
      const { rows: [nv] } = await db.query(
        `UPDATE vm_visits SET ${[...keys.map((k, i) => `${k} = $${i + 2}`), 'updated_at = NOW()'].join(', ')} WHERE id = $1 RETURNING id, visit_no, status`,
        [v.id, ...keys.map((k) => set[k])]
      );
      await addEvent(db, v.id, ev[0], a.username, ev[1]);
      return nv;
    });
    notify.kick();
    return { ok: true, visit: out };
  };

  /** For the check-in dialog: how many passes, which are with visitors inside, how many people booked. */
  H.passes = async (a, ref) => {
    const v = await findVisit(pool, ref);
    if (!a.isSecurity(v.factory_id)) throw forbidden('Only security can give visitor passes');
    const s = await core.settingsOf(pool, v.factory_id);
    return { ok: true, total: s.pass_count, used: await passesInUse(pool, v.factory_id), people: Number(v.people_count) || 1, visit_no: v.visit_no };
  };

  // ---------------- gate ----------------
  async function gateFactory(a, q) {
    const fid = parseInt(q.factory, 10);
    const list = (await myFactories(a)).filter((f) => a.isSecurity(f.id));
    if (!list.length) throw forbidden('Only security and visitor admins can open the gate screen');
    const f = list.find((x) => x.id === fid) || list[0];
    return { f, list };
  }

  H.board = async (a, q) => {
    const { f, list } = await gateFactory(a, q);
    const today = core.istToday();
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS} FROM vm_visits v
        WHERE v.factory_id = $1 AND (v.visit_date = $2::date OR v.status = 'inside')
        ORDER BY CASE v.status WHEN 'pending' THEN 0 WHEN 'booked' THEN 1 WHEN 'inside' THEN 2 WHEN 'approved' THEN 3 ELSE 4 END,
                 v.created_at DESC LIMIT 500`, [f.id, today]
    );
    const secret = await core.getSecret(pool);
    const { rows: gates } = await pool.query('SELECT id, name, code FROM vm_gates WHERE factory_id = $1 AND active ORDER BY id', [f.id]);
    const out = await decorate(a, rows);
    const local = core.isLocal();
    const used = await passesInUse(pool, f.id);
    const st = await core.settingsOf(pool, f.id);
    return {
      ok: true, factory: f, factories: list, today,
      passes: { total: st.pass_count, used },
      server: local ? 'LOCAL' : 'MAIN',
      sync: await core.syncState(pool),
      settings: await core.settingsOf(pool, f.id),
      // the daily "at the gate" QR only works on MAIN (visitors' phones cannot reach a factory server)
      gates: gates.map((g) => ({ ...g, poster_path: `/visit.html?g=${encodeURIComponent(g.code)}`, today_path: local ? null : `/visit.html?g=${encodeURIComponent(g.code)}&d=${core.dailyCode(secret, g.code)}` })),
      rows: out,
      names: await names(out.flatMap((r) => [r.host_username, r.created_by]))
    };
  };

  H.scan = async (a, b) => {
    const text = String(b.text || '').trim();
    if (!text) throw bad('Scan the pass or type the visit number / mobile');
    const token = core.tokenFromScan(text);
    const mobile = core.normalizeMobile(text);
    let rows;
    if (token) ({ rows } = await pool.query(`SELECT ${LIST_COLS} FROM vm_visits v WHERE v.pass_token = $1`, [token]));
    else if (core.visitNoFrom(text)) ({ rows } = await pool.query(`SELECT ${LIST_COLS} FROM vm_visits v WHERE UPPER(v.visit_no) = $1`, [core.visitNoFrom(text)]));
    else if (mobile) ({ rows } = await pool.query(`SELECT ${LIST_COLS} FROM vm_visits v WHERE v.mobile = $1 AND (v.visit_date = $2::date OR v.status = 'inside') ORDER BY v.created_at DESC LIMIT 5`, [mobile, core.istToday()]));
    else throw bad('Not a visitor pass, visit number or mobile number');
    rows = rows.filter((r) => a.isSecurity(r.factory_id));
    if (!rows.length) throw new HttpError(404, 'No visit found for this pass at your gate');
    return { ok: true, rows: await decorate(a, rows) };
  };

  /*
   * The guard registers a walk-in at the gate: a visitor without a smartphone, or any visitor
   * while the internet is down and the gate screen runs on the factory server. It waits for
   * the host / department like a walk-in from the QR form.
   */
  H.gateWalkin = async (a, b) => {
    const { f } = await gateFactory(a, { factory: b.factory_id });
    const mobile = core.normalizeMobile(b.mobile);
    if (!mobile) throw bad('Enter a valid 10-digit mobile number');
    const visitor = clean(b.visitor_name, 80);
    if (visitor.length < 2) throw bad("Enter the visitor's name");
    const s = await core.settingsOf(pool, f.id);
    const idType = core.ID_TYPES.includes(b.id_type) ? b.id_type : '';
    const idLast4 = String(b.id_last4 || '').replace(/\D/g, '').slice(-4);
    if (idLast4 && idLast4.length !== 4) throw bad('Enter the last 4 digits of the ID');
    if (s.id_required && (!idType || idLast4.length !== 4)) throw bad('Choose the ID and enter its last 4 digits');
    const photo = core.cleanPhoto(b.photo);
    if (photo && photo.error) throw bad(photo.error);
    const depts = await core.departmentsOf(pool, f.id);
    const department = depts.find((x) => lower(x) === lower(b.department)) || '';
    if (depts.length && !department) throw bad('Choose the department');
    let host = null;
    if (b.host_username) {
      const { rows: [u] } = await pool.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE)', [String(b.host_username)]);
      if (!u) throw bad('The person to meet was not found. Pick them from the list, or leave it empty to send it to the department.');
      host = u.username;
    }
    if (!host && !depts.length) throw bad('Choose the person the visitor is meeting');
    const hostName = host ? ((await names([host]))[host] || host) : '';
    const purpose = core.PURPOSES.includes(b.purpose) ? b.purpose : 'Other';
    const out = await inTx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('vm_walkin|' || $1))", [mobile]);
      const { rows: [open] } = await db.query(
        `SELECT id, visit_no FROM vm_visits WHERE factory_id = $1 AND mobile = $2 AND visit_date = $3::date
            AND status IN ('booked', 'pending', 'approved', 'inside') ORDER BY created_at DESC LIMIT 1`,
        [f.id, mobile, core.istToday()]
      );
      if (open) return { id: open.id, visit_no: open.visit_no, existing: true };
      const blocked = await isBlocked(db, mobile);
      const no = await core.nextVisitNo(db);
      const { rows: [v] } = await db.query(
        `INSERT INTO vm_visits (visit_no, factory_id, kind, source, status, visitor_name, mobile, company, coming_from, purpose,
                                host_username, host_name, department, people_count, vehicle_no, items, id_type, id_last4,
                                has_photo, details_done, at_gate, visit_date, time_from, pass_token, created_by, blocked)
         VALUES ($1, $2, 'walkin', 'guard', 'pending', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, TRUE, TRUE,
                 $17::date, $18, $19, $20, $21) RETURNING id, visit_no, sync_id, factory_id`,
        [no, f.id, visitor, mobile, clean(b.company, 100), clean(b.coming_from, 100), purpose, host, hostName, department,
          Math.min(Math.max(parseInt(b.people_count, 10) || 1, 1), 50), clean(b.vehicle_no, 20).toUpperCase(), clean(b.items, 200),
          idType, idLast4, !!photo, core.istToday(), core.istNow(), core.newPassToken(), a.username, !!blocked]
      );
      await core.savePhoto(db, v, photo);
      await addEvent(db, v.id, 'submitted', a.username, {
        note: [`Registered at the gate by ${a.username}${core.isLocal() ? ' (factory server)' : ''}`,
          blocked ? `Blocklist: ${blocked.reason || 'no reason given'}` : ''].filter(Boolean).join('. ')
      });
      return { id: v.id, visit_no: v.visit_no, existing: false, blocked: !!blocked };
    });
    notify.kick();
    return { ok: true, visit: out };
  };

  H.users = async (a, q) => {
    if (!a.isBooker && !a.anyAdmin && !a.anySecurity) throw forbidden('Only bookers and security can search staff');
    const s = clean(q.q, 60).replace(/[%_\\]/g, '');
    // no search text = everyone active (the pickers list all staff); a search = the best 50
    const { rows } = await pool.query(
      `SELECT username, role_code FROM users WHERE COALESCE(is_active, TRUE) AND ($1 = '' OR username ILIKE $2)
        ORDER BY LOWER(username) LIMIT ${s ? 50 : 3000}`, [s, `%${s}%`]
    );
    let extra = [];
    if (s) {
      extra = (await pool.query(
        `SELECT u.username, u.role_code FROM chat_profiles p JOIN users u ON LOWER(u.username) = p.username_lower
          WHERE p.display_name ILIKE $1 AND COALESCE(u.is_active, TRUE) LIMIT 30`, [`%${s}%`]
      ).catch(() => ({ rows: [] }))).rows;
    }
    const all = [...rows, ...extra.filter((e) => !rows.some((r) => lower(r.username) === lower(e.username)))];
    return { ok: true, users: all, names: await names(all.map((r) => r.username)) };
  };

  // ---------------- settings (visitor admins) ----------------
  function needAdmin(a, f) {
    if (!Number.isFinite(f)) throw bad('Choose the factory');
    if (!a.isAdmin(f)) throw forbidden('Only visitor admins can change this');
  }
  // settings, gates, people, approvers and the blocklist live on MAIN and reach the factories by sync
  function mainOnly() {
    if (core.isLocal()) throw bad('This is the factory server. Change visitor settings on the main JMS server; they reach this server by sync.');
  }

  H.settings = async (a, q) => {
    const f = parseInt(q.factory, 10);
    needAdmin(a, f);
    const secret = await core.getSecret(pool);
    const [s, gates, people, approvers, block] = await Promise.all([
      core.settingsOf(pool, f),
      pool.query('SELECT id, name, code, active FROM vm_gates WHERE factory_id = $1 ORDER BY active DESC, id', [f]),
      pool.query('SELECT id, username, kind, factory_id FROM vm_people WHERE active AND (factory_id = $1 OR factory_id IS NULL) ORDER BY kind, LOWER(username)', [f]),
      pool.query('SELECT id, department, username, level FROM vm_approvers WHERE active AND factory_id = $1 ORDER BY LOWER(department), (level = \'main\') DESC, LOWER(username)', [f]),
      pool.query('SELECT id, mobile, reason, added_by, created_at FROM vm_blocklist WHERE active ORDER BY created_at DESC LIMIT 500')
    ]);
    const all = [...people.rows.map((r) => r.username), ...approvers.rows.map((r) => r.username)];
    return {
      ok: true, settings: s,
      gates: gates.rows.map((g) => ({ ...g, poster_path: `/visit.html?g=${encodeURIComponent(g.code)}`, today_path: core.isLocal() ? null : `/visit.html?g=${encodeURIComponent(g.code)}&d=${core.dailyCode(secret, g.code)}` })),
      people: people.rows, approvers: approvers.rows, blocklist: block.rows,
      editable: !core.isLocal(),
      names: await names(all)
    };
  };

  H.saveSettings = async (a, b) => {
    mainOnly();
    const f = parseInt(b.factory_id, 10);
    needAdmin(a, f);
    const localUrl = core.cleanLocalUrl(b.local_url);
    if (localUrl === null) throw bad('Write the factory server address like http://192.168.1.173:3001');
    const passCount = b.pass_count == null || b.pass_count === '' ? 20 : parseInt(b.pass_count, 10);
    if (!Number.isInteger(passCount) || passCount < 0 || passCount > 200) throw bad('Visitor passes: write how many numbered passes the gate has (0 to 200, 0 = do not use passes)');
    await pool.query(
      `INSERT INTO vm_settings (factory_id, photo_required, id_required, security_can_approve, escalate_min, rules, updated_by, print_badge, local_url, pass_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (factory_id) DO UPDATE SET photo_required = EXCLUDED.photo_required, id_required = EXCLUDED.id_required,
         security_can_approve = EXCLUDED.security_can_approve, escalate_min = EXCLUDED.escalate_min, rules = EXCLUDED.rules,
         print_badge = EXCLUDED.print_badge, local_url = EXCLUDED.local_url, pass_count = EXCLUDED.pass_count,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [f, b.photo_required !== false, !!b.id_required, !!b.security_can_approve,
        Math.min(Math.max(parseInt(b.escalate_min, 10) || 10, 2), 240), cleanText(b.rules, 1500) || core.DEFAULT_RULES, a.username,
        !!b.print_badge, localUrl, passCount]
    );
    return { ok: true };
  };

  H.saveGate = async (a, b) => {
    mainOnly();
    const f = parseInt(b.factory_id, 10);
    needAdmin(a, f);
    const name = clean(b.name, 60);
    if (name.length < 2) throw bad('Name the gate (e.g. Main Gate)');
    if (b.id) {
      const { rowCount } = await pool.query('UPDATE vm_gates SET name = $3, updated_at = NOW() WHERE id = $1 AND factory_id = $2', [b.id, f, name]);
      if (!rowCount) throw new HttpError(404, 'Gate not found');
      return { ok: true };
    }
    // a short random code: the poster link cannot be guessed from the factory or gate name
    const code = require('crypto').randomBytes(5).toString('hex');
    await pool.query('INSERT INTO vm_gates (factory_id, name, code, created_by) VALUES ($1, $2, $3, $4)', [f, name, code, a.username]);
    return { ok: true };
  };

  H.gateActive = async (a, id, b) => {
    mainOnly();
    const { rows: [g] } = await pool.query('SELECT factory_id FROM vm_gates WHERE id = $1', [id]);
    if (!g) throw new HttpError(404, 'Gate not found');
    needAdmin(a, g.factory_id);
    if (b.new_code) {
      await pool.query('UPDATE vm_gates SET code = $2, updated_at = NOW() WHERE id = $1', [id, require('crypto').randomBytes(5).toString('hex')]);
    } else {
      await pool.query('UPDATE vm_gates SET active = $2, updated_at = NOW() WHERE id = $1', [id, !!b.active]);
    }
    return { ok: true };
  };

  async function realUser(username) {
    const { rows: [u] } = await pool.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1) AND COALESCE(is_active, TRUE)', [String(username || '')]);
    if (!u) throw bad('User not found');
    return u.username;
  }

  H.savePerson = async (a, b) => {
    mainOnly();
    const f = parseInt(b.factory_id, 10);
    needAdmin(a, f);
    if (!['booker', 'security', 'admin', 'viewer'].includes(b.kind)) throw bad('Choose booker, security, admin or all visitors (view only)');
    const all = b.all_factories === true;
    if (all && !a.superadmin && a.role !== 'admin') throw forbidden('Only JMS admins can add someone for every factory');
    const username = await realUser(b.username);
    await pool.query(
      `INSERT INTO vm_people (username, kind, factory_id, active, added_by) VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT ((LOWER(username)), kind, (COALESCE(factory_id, 0))) DO UPDATE SET active = TRUE, added_by = EXCLUDED.added_by, updated_at = NOW()`,
      [username, b.kind, all ? null : f, a.username]
    );
    return { ok: true };
  };

  H.removePerson = async (a, id) => {
    mainOnly();
    const { rows: [p] } = await pool.query('SELECT * FROM vm_people WHERE id = $1', [id]);
    if (!p) throw new HttpError(404, 'Not found');
    if (p.factory_id == null) { if (!a.superadmin && a.role !== 'admin') throw forbidden('Only JMS admins can remove this'); }
    else needAdmin(a, p.factory_id);
    if (p.kind === 'admin' && lower(p.username) === lower(a.username) && !a.superadmin && a.role !== 'admin') throw bad('You cannot remove yourself');
    await pool.query('UPDATE vm_people SET active = FALSE, updated_at = NOW() WHERE id = $1', [id]);
    return { ok: true };
  };

  H.saveApprover = async (a, b) => {
    mainOnly();
    const f = parseInt(b.factory_id, 10);
    needAdmin(a, f);
    const department = clean(b.department, 60);
    if (department.length < 2) throw bad('Write the department name');
    const username = await realUser(b.username);
    const { rows: [same] } = await pool.query(
      'SELECT department FROM vm_approvers WHERE factory_id = $1 AND LOWER(department) = LOWER($2) AND active LIMIT 1', [f, department]
    );
    await pool.query(
      `INSERT INTO vm_approvers (factory_id, department, username, level, active, added_by) VALUES ($1, $2, $3, $4, TRUE, $5)
       ON CONFLICT (factory_id, (LOWER(department)), (LOWER(username))) DO UPDATE SET level = EXCLUDED.level, active = TRUE,
         added_by = EXCLUDED.added_by, updated_at = NOW()`,
      [f, same ? same.department : department, username, b.level === 'backup' ? 'backup' : 'main', a.username]
    );
    return { ok: true };
  };

  H.removeApprover = async (a, id) => {
    mainOnly();
    const { rows: [r] } = await pool.query('SELECT factory_id FROM vm_approvers WHERE id = $1', [id]);
    if (!r) throw new HttpError(404, 'Not found');
    needAdmin(a, r.factory_id);
    await pool.query('UPDATE vm_approvers SET active = FALSE, updated_at = NOW() WHERE id = $1', [id]);
    return { ok: true };
  };

  H.saveBlock = async (a, b) => {
    mainOnly();
    if (!a.anyAdmin) throw forbidden('Only visitor admins can change the blocklist');
    const mobile = core.normalizeMobile(b.mobile);
    if (!mobile) throw bad('Enter a valid 10-digit mobile number');
    await pool.query(
      `INSERT INTO vm_blocklist (mobile, reason, active, added_by) VALUES ($1, $2, TRUE, $3)
       ON CONFLICT (mobile) DO UPDATE SET reason = EXCLUDED.reason, active = TRUE, added_by = EXCLUDED.added_by, created_at = NOW(), updated_at = NOW()`,
      [mobile, clean(b.reason, 200), a.username]
    );
    return { ok: true };
  };

  H.removeBlock = async (a, id) => {
    mainOnly();
    if (!a.anyAdmin) throw forbidden('Only visitor admins can change the blocklist');
    await pool.query('UPDATE vm_blocklist SET active = FALSE, updated_at = NOW() WHERE id = $1', [id]);
    return { ok: true };
  };

  // ---------------- reports (visitor admins) ----------------
  H.reports = async (a, q) => {
    const f = parseInt(q.factory, 10);
    if (!Number.isFinite(f)) throw bad('Choose the factory');
    if (!a.seesAll(f)) throw forbidden('Only Super Admin, Admin, CFO and visitor admins can see visitor reports');
    const today = core.istToday();
    const from = core.DAY_RE.test(q.from || '') ? q.from : today.slice(0, 8) + '01';
    const to = core.DAY_RE.test(q.to || '') ? q.to : today;
    if (to < from) throw bad('The end date is before the start date');
    if ((new Date(to) - new Date(from)) / 86400000 > 366) throw bad('Choose at most one year');
    const { rows } = await pool.query(
      `SELECT v.visit_no, v.kind, v.status, v.visitor_name, v.company, v.department, v.host_username, v.host_name,
              v.people_count, to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date, v.time_to, v.created_at, v.decided_at,
              v.checkin_at, v.checkout_at, v.escalated_at
         FROM vm_visits v WHERE v.factory_id = $1 AND v.visit_date BETWEEN $2::date AND $3::date
        ORDER BY v.visit_date, v.created_at LIMIT 50000`, [f, from, to]
    );
    const fac = await factoryNames();
    return { ok: true, factory: { id: f, name: fac[f] || `Factory ${f}` }, from, to, ...core.buildReport(rows) };
  };

  /* Dashboard: today, this month, the last 30 days and the last 12 months (all visitors). */
  H.stats = async (a, q) => {
    if (!a.anySeesAll) throw forbidden('Only Super Admin, Admin, CFO and visitor admins can see the visitor dashboard');
    const mine = (await myFactories(a)).filter((f) => a.seesAll(f.id));
    const want = parseInt(q.factory, 10);
    const ids = Number.isFinite(want) ? mine.filter((f) => f.id === want).map((f) => f.id) : mine.map((f) => f.id);
    if (!ids.length) throw forbidden('You cannot see visitors of this factory');
    const today = core.istToday();
    const [y, m] = today.split('-').map(Number);
    const start = new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 10);
    const { rows } = await pool.query(
      `SELECT v.factory_id, v.status, v.kind, v.people_count, to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date, v.checkin_at, v.checkout_at
         FROM vm_visits v
        WHERE v.factory_id = ANY($1::int[]) AND (v.visit_date >= $2::date OR v.status = 'inside' OR v.checkin_at >= $2::date)
        LIMIT 200000`, [ids, start]
    );
    const byFactory = new Map(mine.filter(f => ids.includes(f.id)).map(f =>
      [f.id, { name: f.name, today: { came: 0, inside: 0, waiting: 0 } }]));
    for (const visit of rows) {
      const counts = byFactory.get(visit.factory_id).today;
      if (visit.status === 'inside') counts.inside++;
      if (visit.checkin_at && core.istToday(new Date(visit.checkin_at).getTime()) === today) counts.came++;
      if (core.WAITING.includes(visit.status) && visit.visit_date >= today) counts.waiting++;
    }
    const comparison = [...byFactory.values()];
    return { ok: true, comparison, factories: mine, factory: Number.isFinite(want) ? want : null, ...core.buildStats(rows, today) };
  };

  // ---------------- routes ----------------
  const wrap = (fn) => async (req, res) => {
    try {
      if (req.params && req.params.id != null && !/^\d{1,9}$/.test(req.params.id)) throw new HttpError(404, 'Not found');
      const a = await actorOf(req);
      res.json(await fn(a, req));
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  };
  for (const base of ['/api/visitors', '/api/chat/visitors']) {
    const source = base === '/api/visitors' ? 'web' : 'app';
    app.get(`${base}/me`, wrap((a, req) => H.me(a, req)));
    app.get(`${base}/visits`, wrap((a, req) => H.list(a, req.query || {})));
    app.post(`${base}/visits`, wrap((a, req) => H.book(a, req.body || {}, source)));
    app.get(`${base}/visits/:ref`, wrap((a, req) => H.detail(a, req.params.ref)));
    app.get(`${base}/visits/:ref/photo`, wrap((a, req) => H.photo(a, req.params.ref)));
    app.post(`${base}/visits/:ref/action`, wrap((a, req) => H.action(a, req.params.ref, req.body || {})));
    app.get(`${base}/visits/:ref/passes`, wrap((a, req) => H.passes(a, req.params.ref)));
    app.get(`${base}/users`, wrap((a, req) => H.users(a, req.query || {})));
    app.get(`${base}/stats`, wrap((a, req) => H.stats(a, req.query || {})));
  }
  app.get('/api/visitors/gate/board', wrap((a, req) => H.board(a, req.query || {})));
  app.post('/api/visitors/gate/scan', wrap((a, req) => H.scan(a, req.body || {})));
  app.post('/api/visitors/gate/walkin', wrap((a, req) => H.gateWalkin(a, req.body || {})));
  app.get('/api/visitors/reports', wrap((a, req) => H.reports(a, req.query || {})));
  app.get('/api/visitors/settings', wrap((a, req) => H.settings(a, req.query || {})));
  app.post('/api/visitors/settings', wrap((a, req) => H.saveSettings(a, req.body || {})));
  app.post('/api/visitors/gates', wrap((a, req) => H.saveGate(a, req.body || {})));
  app.post('/api/visitors/gates/:id', wrap((a, req) => H.gateActive(a, parseInt(req.params.id, 10), req.body || {})));
  app.post('/api/visitors/people', wrap((a, req) => H.savePerson(a, req.body || {})));
  app.post('/api/visitors/people/:id/remove', wrap((a, req) => H.removePerson(a, parseInt(req.params.id, 10))));
  app.post('/api/visitors/approvers', wrap((a, req) => H.saveApprover(a, req.body || {})));
  app.post('/api/visitors/approvers/:id/remove', wrap((a, req) => H.removeApprover(a, parseInt(req.params.id, 10))));
  app.post('/api/visitors/blocklist', wrap((a, req) => H.saveBlock(a, req.body || {})));
  app.post('/api/visitors/blocklist/:id/remove', wrap((a, req) => H.removeBlock(a, parseInt(req.params.id, 10))));
}

module.exports = { registerVisitorRoutes };
