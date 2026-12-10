'use strict';
/* global fetch, AbortSignal */

/**
 * HRMS Phase 5: punching from the phone (JMS Chat, GPS + selfie) and from biometric devices.
 * Punches land in hr_punches (phase 2), so attendance, leave and payroll pick them up unchanged.
 * Rules live in ./punchCore.js.
 *
 * Tables (MAIN, not synced; LOCAL keeps only hr_device_outbox):
 *   hr_punch_settings      key -> JSON (phone on/off, who, selfie, accuracy, outside rule)
 *   hr_work_locations      geofence circles (name, lat, lng, radius)
 *   hr_mobile_punch_users  who may punch from the phone when the scope is "selected"
 *   hr_punch_meta          one row per phone punch: GPS, distance, inside/outside, selfie, HR review
 *   hr_devices             registered biometric devices (ADMS serial or JSON-push token)
 *   hr_device_seen         unknown device serials that tried to connect (so HR can add them)
 *   hr_punch_pins          device PIN -> employee, when the PIN is not the employee code
 *   hr_device_unmatched    device punches whose PIN matched nobody yet (applied once mapped)
 *   hr_device_outbox       LOCAL only: device punches waiting to be relayed to MAIN
 *
 * Routes
 *   Employee (/api/hrms and /api/chat/hr):  GET punch/status, POST punch, GET punch/:id/selfie
 *   HR (/api/hrms only):  GET punch/setup, POST punch/settings, POST punch/locations, POST punch/locations/:id/delete,
 *                         POST punch/users, GET punch/review, POST punch/review/:id,
 *                         POST devices, POST devices/:id/token, POST devices/:id/delete,
 *                         GET devices/unmatched, POST devices/pins, POST devices/pins/delete
 *   Devices (no login):   GET|POST /iclock/cdata, GET /iclock/getrequest, POST /iclock/devicecmd  (eSSL / ZKTeco ADMS)
 *                         POST /api/hrms/device/punches  (x-device-key, JSON)
 *   LOCAL -> MAIN:        POST /api/sync/hrms/device-punches  (x-sync-api-key)
 *
 * Devices on the factory LAN can push over plain HTTP to the LOCAL server; it stores them and relays
 * them to MAIN every 30 seconds. Devices that can reach the internet over HTTPS can push to MAIN.
 */

const crypto = require('crypto');
const express = require('express');
const { sendServerError } = require('../../app/httpErrors');
const pc = require('./punchCore');
const ac = require('./attendanceCore');

const HR_ROLES = new Set(['admin', 'superadmin', 'hr_manager']);
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const num = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hhmmOf = (ms) => ac.hhmm(ac.toLocalMin(ms));
const dayOf = (ms) => ac.dayOfMin(ac.toLocalMin(ms));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m) => new HttpError(403, m);

function runtime() {
  try { return require('../chat/chatSync').runtime(); } catch { /* tests */ }
  return { serverType: process.env.SERVER_TYPE || 'STANDALONE', mainUrl: process.env.MAIN_SERVER_URL || '', apiKey: process.env.SYNC_API_KEY || '',
    keyValid: (k) => Boolean(process.env.SYNC_API_KEY) && k === process.env.SYNC_API_KEY };
}
const isLocal = () => String(runtime().serverType || '').toUpperCase() === 'LOCAL';

async function ensurePunchSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_device_outbox (
      id BIGSERIAL PRIMARY KEY,
      serial TEXT NOT NULL,
      pin TEXT NOT NULL,
      punch_ms BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      tries INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      UNIQUE (serial, pin, punch_ms)
    );
  `);
  if (isLocal()) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS hr_punch_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS hr_work_locations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      radius_m INTEGER NOT NULL DEFAULT 150,
      factory_id INTEGER,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_mobile_punch_users (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      added_by TEXT,
      added_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_punch_meta (
      id BIGSERIAL PRIMARY KEY,
      punch_id BIGINT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      punch_at TIMESTAMPTZ NOT NULL,
      lat DOUBLE PRECISION, lng DOUBLE PRECISION,
      accuracy_m INTEGER, distance_m INTEGER,
      location_id INTEGER, location_name TEXT,
      inside BOOLEAN NOT NULL,
      reason TEXT,
      selfie BYTEA, selfie_type TEXT,
      device_id TEXT, app_version TEXT, ip TEXT,
      review TEXT,
      review_note TEXT,
      reviewed_by TEXT, reviewed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS hr_punch_meta_at ON hr_punch_meta (punch_at);
    CREATE INDEX IF NOT EXISTS hr_punch_meta_user ON hr_punch_meta (user_id, punch_at);
    CREATE TABLE IF NOT EXISTS hr_devices (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      serial TEXT UNIQUE,
      kind TEXT NOT NULL DEFAULT 'adms',
      token_hash TEXT UNIQUE,
      factory_id INTEGER,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      note TEXT,
      last_seen TIMESTAMPTZ, last_ip TEXT, last_via TEXT,
      last_punch_at TIMESTAMPTZ,
      punch_count BIGINT NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_device_seen (
      serial TEXT PRIMARY KEY,
      first_seen TIMESTAMPTZ DEFAULT NOW(),
      last_seen TIMESTAMPTZ DEFAULT NOW(),
      last_ip TEXT,
      via TEXT,
      hits INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS hr_punch_pins (
      pin_norm TEXT PRIMARY KEY,
      pin TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hr_device_unmatched (
      id BIGSERIAL PRIMARY KEY,
      device_id INTEGER REFERENCES hr_devices(id) ON DELETE CASCADE,
      pin TEXT NOT NULL,
      pin_norm TEXT NOT NULL,
      punch_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (device_id, pin_norm, punch_at)
    );
  `);
}

function registerHrmsPunchRoutes(app, pool, { attendance } = {}) {
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = Promise.resolve()
        .then(() => (!isLocal() && attendance && attendance.ready ? attendance.ready() : null))
        .then(() => ensurePunchSchema(pool))
        .catch((err) => { readyPromise = null; throw err; });
    }
    return readyPromise;
  };
  ready().catch((err) => console.warn('[hrms-punch] schema (will retry on first use):', err.message));

  const mainOnly = () => {
    if (isLocal()) throw bad('HR is managed on the main JMS server. Open JMS on the main server to make this change.');
  };

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const { rows: [u] } = await pool.query(
      `SELECT u.id, u.username, u.role_code, p.full_name, p.employee_code, p.factory_id, COALESCE(p.is_active, TRUE) AS active, (p.user_id IS NOT NULL) AS has_profile
         FROM users u LEFT JOIN hr_employee_profiles p ON p.user_id = u.id WHERE LOWER(u.username) = LOWER($1) LIMIT 1`, [username]);
    if (!u) throw new HttpError(401, 'Please sign in again');
    return { id: Number(u.id), username: u.username, name: u.full_name || u.username, role: lower(u.role_code), is_hr: HR_ROLES.has(lower(u.role_code)),
      has_profile: u.has_profile, active: u.active, factory_id: u.factory_id };
  }
  const requireHr = (a) => { if (!a.is_hr) throw forbidden('Only HR can do this'); };

  async function settings() {
    const { rows } = await pool.query('SELECT key, value FROM hr_punch_settings');
    const s = { ...pc.DEFAULT_PUNCH_SETTINGS };
    for (const r of rows) s[r.key] = r.value;
    return s;
  }
  async function locations(activeOnly = true) {
    const { rows } = await pool.query(`SELECT * FROM hr_work_locations ${activeOnly ? 'WHERE is_active' : ''} ORDER BY name`);
    return rows.map((r) => ({ ...r, id: Number(r.id), lat: Number(r.lat), lng: Number(r.lng), radius_m: Number(r.radius_m) }));
  }

  /** Insert punches into hr_punches. rows: [{ user_id, ms, source, note }]. Returns ids by "user|ms". */
  async function insertPunches(rows, actor) {
    const ids = new Map();
    let inserted = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { rows: out } = await pool.query(
        `INSERT INTO hr_punches (user_id, punch_at, source, note, created_by)
         SELECT u, to_timestamp(ms / 1000.0), s, n, $5 FROM UNNEST($1::int[], $2::bigint[], $3::text[], $4::text[]) AS x(u, ms, s, n)
         ON CONFLICT (user_id, punch_at) DO NOTHING RETURNING id, user_id, (EXTRACT(EPOCH FROM punch_at) * 1000)::bigint AS ms`,
        [chunk.map((r) => r.user_id), chunk.map((r) => r.ms), chunk.map((r) => r.source), chunk.map((r) => r.note || null), actor]);
      inserted += out.length;
      for (const r of out) ids.set(`${r.user_id}|${r.ms}`, Number(r.id));
    }
    return { inserted, ids };
  }

  /* ---------------- phone punch ---------------- */

  async function mayPunch(a, st) {
    if (!a.has_profile) return 'You are not on the HR employee list yet. Ask HR.';
    if (!a.active) return 'Your HR record is not active.';
    if (!st.mobile_enabled) return 'Punching from the phone is switched off. Use the biometric machine.';
    if (st.mobile_scope === 'selected') {
      const { rows } = await pool.query('SELECT 1 FROM hr_mobile_punch_users WHERE user_id = $1', [a.id]);
      if (!rows.length) return 'Phone punch is not switched on for you. Use the biometric machine, or ask HR.';
    }
    return null;
  }

  async function todayPunches(userId) {
    const today = ac.todayIst();
    const { rows } = await pool.query(
      `SELECT p.id, p.punch_at, p.source, m.id AS meta_id, m.location_name, m.inside, m.review FROM hr_punches p
         LEFT JOIN hr_punch_meta m ON m.punch_id = p.id
        WHERE p.user_id = $1 AND p.punch_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AND p.punch_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
        ORDER BY p.punch_at`, [userId, today]);
    return rows.map((r) => ({ id: Number(r.id), time: hhmmOf(new Date(r.punch_at).getTime()), at: r.punch_at, source: r.source,
      meta_id: r.meta_id ? Number(r.meta_id) : null, location: r.location_name || null, inside: r.inside, review: r.review }));
  }

  async function status(a) {
    if (isLocal()) throw bad('Open JMS Chat on the main server to punch.');
    const st = await settings();
    const why = await mayPunch(a, st);
    const locs = await locations();
    const today = await todayPunches(a.id);
    return { ok: true, allowed: !why, reason: why, today, next: today.length % 2 === 0 ? 'in' : 'out',
      settings: { selfie_required: !!st.selfie_required, max_accuracy_m: num(st.max_accuracy_m, 100), outside_rule: st.outside_rule },
      locations: locs.map((l) => ({ id: l.id, name: l.name, lat: l.lat, lng: l.lng, radius_m: l.radius_m })) };
  }

  async function punch(a, b, req) {
    if (isLocal()) throw bad('Open JMS Chat on the main server to punch.');
    const st = await settings();
    const why = await mayPunch(a, st);
    if (why) throw bad(why);
    const fix = { lat: num(b.lat), lng: num(b.lng), accuracy: num(b.accuracy), mocked: b.mocked === true };
    const check = pc.checkFix(fix, await locations(), st);
    if (!check.ok) throw bad(check.reason);
    let selfie = null;
    if (b.selfie) {
      selfie = pc.parseSelfie(b.selfie);
      if (!selfie) throw bad('The photo could not be read. Take it again.');
    } else if (st.selfie_required) throw bad('Take a selfie to punch.');
    const now = Date.now();
    const gap = Math.max(0, num(st.min_gap_min, 2)) * 60000;
    const { rows: [last] } = await pool.query('SELECT punch_at FROM hr_punches WHERE user_id = $1 ORDER BY punch_at DESC LIMIT 1', [a.id]);
    if (last && gap && now - new Date(last.punch_at).getTime() < gap) {
      throw bad(`You punched at ${hhmmOf(new Date(last.punch_at).getTime())}. Wait ${Math.ceil(gap / 60000)} minutes between punches.`);
    }
    const ms = Math.floor(now / 1000) * 1000;
    const { ids } = await insertPunches([{ user_id: a.id, ms, source: 'mobile', note: check.location ? check.location.name : null }], a.username);
    const punchId = ids.get(`${a.id}|${ms}`) || null;
    if (!punchId) throw bad('You just punched. Try again in a minute.');
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 60) || null;
    await pool.query(
      `INSERT INTO hr_punch_meta (punch_id, user_id, punch_at, lat, lng, accuracy_m, distance_m, location_id, location_name, inside, reason, selfie, selfie_type, device_id, app_version, ip, review)
       VALUES ($1, $2, to_timestamp($3 / 1000.0), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [punchId, a.id, ms, fix.lat, fix.lng, Math.round(num(fix.accuracy, 0)), check.distance_m, check.location ? check.location.id : null, check.location ? check.location.name : null,
        check.inside, check.reason, selfie ? selfie.buf : null, selfie ? selfie.type : null, clean(b.device_id || (req.auth && req.auth.deviceId), 80), clean(b.app_version, 20), ip,
        check.inside ? null : 'pending']);
    const out = await status(a);
    return { ...out, punched: { time: hhmmOf(ms), location: check.location ? check.location.name : null, inside: check.inside, note: check.inside ? null : check.reason } };
  }

  async function selfie(a, id, res) {
    const { rows: [m] } = await pool.query('SELECT user_id, selfie, selfie_type FROM hr_punch_meta WHERE id = $1', [Number(id)]);
    if (!m || !m.selfie) throw new HttpError(404, 'No photo');
    if (!a.is_hr && Number(m.user_id) !== a.id) throw forbidden('Not your photo');
    res.set('Content-Type', m.selfie_type || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=3600');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(m.selfie);
  }

  /* ---------------- HR setup ---------------- */

  async function setup(a) {
    requireHr(a);
    const [st, locs] = await Promise.all([settings(), locations(false)]);
    const { rows: users } = await pool.query(
      `SELECT p.user_id, p.employee_code, p.full_name, p.department, (m.user_id IS NOT NULL) AS phone_on
         FROM hr_employee_profiles p LEFT JOIN hr_mobile_punch_users m ON m.user_id = p.user_id WHERE COALESCE(p.is_active, TRUE) ORDER BY p.department, p.full_name`);
    const { rows: devices } = await pool.query('SELECT id, name, serial, kind, factory_id, is_active, note, last_seen, last_ip, last_via, last_punch_at, punch_count FROM hr_devices ORDER BY is_active DESC, name');
    const { rows: seen } = await pool.query(`SELECT s.* FROM hr_device_seen s WHERE NOT EXISTS (SELECT 1 FROM hr_devices d WHERE d.serial = s.serial) ORDER BY last_seen DESC LIMIT 20`);
    const { rows: pins } = await pool.query(`SELECT k.pin, k.user_id, p.employee_code, p.full_name FROM hr_punch_pins k LEFT JOIN hr_employee_profiles p ON p.user_id = k.user_id ORDER BY k.pin`);
    const { rows: [um] } = await pool.query('SELECT COUNT(*)::int AS n, COUNT(DISTINCT pin_norm)::int AS pins FROM hr_device_unmatched');
    return { ok: true, settings: st, locations: locs, employees: users.map((u) => ({ ...u, user_id: Number(u.user_id) })),
      devices: devices.map((d) => ({ ...d, id: Number(d.id), punch_count: Number(d.punch_count) })), unknown_devices: seen,
      pins: pins.map((p) => ({ ...p, user_id: Number(p.user_id) })), unmatched: um, server_type: runtime().serverType || 'MAIN' };
  }

  async function settingsSave(a, b) {
    requireHr(a); mainOnly();
    const next = {};
    if (b.mobile_enabled !== undefined) next.mobile_enabled = b.mobile_enabled === true;
    if (b.mobile_scope !== undefined) { if (!['all', 'selected'].includes(b.mobile_scope)) throw bad('Pick who may punch from the phone'); next.mobile_scope = b.mobile_scope; }
    if (b.selfie_required !== undefined) next.selfie_required = b.selfie_required === true;
    if (b.outside_rule !== undefined) { if (!['refuse', 'flag'].includes(b.outside_rule)) throw bad('Pick what happens outside the location'); next.outside_rule = b.outside_rule; }
    const ranges = { max_accuracy_m: [10, 500], accuracy_grace_m: [0, 200], min_gap_min: [0, 60] };
    for (const [k, [lo, hi]] of Object.entries(ranges)) {
      if (b[k] === undefined || b[k] === '') continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw bad(`${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}`);
      next[k] = v;
    }
    for (const [k, v] of Object.entries(next)) {
      await pool.query(`INSERT INTO hr_punch_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [k, JSON.stringify(v), a.username]);
    }
    return setup(a);
  }

  async function locationSave(a, b) {
    requireHr(a); mainOnly();
    const name = clean(b.name, 80);
    if (!name) throw bad('Name the location, e.g. Unit 1 gate');
    const lat = num(b.lat); const lng = num(b.lng);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw bad('Latitude and longitude are not right');
    const radius = Math.round(num(b.radius_m, 150));
    if (radius < 30 || radius > 5000) throw bad('Radius must be between 30 and 5000 metres');
    const vals = [name, lat, lng, radius, num(b.factory_id)];
    if (b.id) {
      const { rowCount } = await pool.query('UPDATE hr_work_locations SET name=$2, lat=$3, lng=$4, radius_m=$5, factory_id=$6, is_active=TRUE, updated_at=NOW() WHERE id=$1', [Number(b.id), ...vals]);
      if (!rowCount) throw new HttpError(404, 'Location not found');
    } else {
      await pool.query('INSERT INTO hr_work_locations (name, lat, lng, radius_m, factory_id, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [...vals, a.username]);
    }
    return setup(a);
  }

  async function locationDelete(a, id) {
    requireHr(a); mainOnly();
    await pool.query('UPDATE hr_work_locations SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [Number(id)]);
    return setup(a);
  }

  async function usersSave(a, b) {
    requireHr(a); mainOnly();
    const ids = (Array.isArray(b.user_ids) ? b.user_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5000);
    if (!ids.length) throw bad('Pick employees');
    if (b.allowed) {
      await pool.query(`INSERT INTO hr_mobile_punch_users (user_id, added_by) SELECT u, $2 FROM UNNEST($1::int[]) u
        WHERE EXISTS (SELECT 1 FROM hr_employee_profiles p WHERE p.user_id = u) ON CONFLICT DO NOTHING`, [ids, a.username]);
    } else {
      await pool.query('DELETE FROM hr_mobile_punch_users WHERE user_id = ANY($1::int[])', [ids]);
    }
    return setup(a);
  }

  async function review(a, q) {
    requireHr(a);
    const day = ac.validDay(q.day) ? q.day : ac.todayIst();
    const only = q.only === 'outside' ? 'AND NOT m.inside' : q.only === 'pending' ? "AND m.review = 'pending'" : '';
    const { rows } = await pool.query(
      `SELECT m.id, m.punch_id, m.user_id, m.punch_at, m.lat, m.lng, m.accuracy_m, m.distance_m, m.location_name, m.inside, m.reason, (m.selfie IS NOT NULL) AS has_selfie,
              m.device_id, m.app_version, m.review, m.review_note, m.reviewed_by, p.full_name, p.employee_code, p.department
         FROM hr_punch_meta m JOIN hr_employee_profiles p ON p.user_id = m.user_id
        WHERE m.punch_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AND m.punch_at < ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' ${only}
        ORDER BY m.punch_at DESC LIMIT 1000`, [day]);
    const { rows: [pend] } = await pool.query(`SELECT COUNT(*)::int AS n FROM hr_punch_meta WHERE review = 'pending'`);
    return { ok: true, day, pending_total: pend.n, rows: rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), punch_id: r.punch_id ? Number(r.punch_id) : null,
      time: hhmmOf(new Date(r.punch_at).getTime()) })) };
  }

  async function reviewDecide(a, id, b) {
    requireHr(a); mainOnly();
    const decision = b.decision === 'rejected' ? 'rejected' : b.decision === 'ok' ? 'ok' : null;
    if (!decision) throw bad('Accept or reject');
    const { rows: [m] } = await pool.query('SELECT * FROM hr_punch_meta WHERE id = $1', [Number(id)]);
    if (!m) throw new HttpError(404, 'Punch not found');
    if (decision === 'rejected' && m.punch_id) await pool.query(`DELETE FROM hr_punches WHERE id = $1 AND source = 'mobile'`, [m.punch_id]);
    if (decision === 'ok' && !m.punch_id) {
      const ms = new Date(m.punch_at).getTime();
      const { ids } = await insertPunches([{ user_id: Number(m.user_id), ms, source: 'mobile', note: m.location_name }], a.username);
      await pool.query('UPDATE hr_punch_meta SET punch_id = $2 WHERE id = $1', [m.id, ids.get(`${m.user_id}|${ms}`) || null]);
    }
    await pool.query(`UPDATE hr_punch_meta SET review = $2, review_note = $3, reviewed_by = $4, reviewed_at = NOW(), punch_id = CASE WHEN $2 = 'rejected' THEN NULL ELSE punch_id END WHERE id = $1`,
      [m.id, decision, clean(b.note, 200), a.username]);
    await pool.query('INSERT INTO hr_activity (employee_user_id, actor, action, detail) VALUES ($1, $2, $3, $4)',
      [m.user_id, a.username, decision === 'ok' ? 'Phone punch accepted' : 'Phone punch rejected', `${dayOf(new Date(m.punch_at).getTime())} ${hhmmOf(new Date(m.punch_at).getTime())}${b.note ? `: ${clean(b.note, 200)}` : ''}`]).catch(() => {});
    return review(a, { day: dayOf(new Date(m.punch_at).getTime()), only: b.only });
  }

  /* ---------------- devices ---------------- */

  async function deviceSave(a, b) {
    requireHr(a); mainOnly();
    const name = clean(b.name, 80);
    if (!name) throw bad('Name the device, e.g. Unit 1 main gate');
    const kind = b.kind === 'api' ? 'api' : 'adms';
    const serial = b.serial ? String(b.serial).trim() : null;
    if (kind === 'adms' && !pc.validSerial(serial)) throw bad('Give the serial number shown on the device (Menu > System info)');
    if (serial && !pc.validSerial(serial)) throw bad('Serial number: letters, digits and dashes only');
    let token = null;
    try {
      if (b.id) {
        const { rowCount } = await pool.query('UPDATE hr_devices SET name=$2, serial=$3, factory_id=$4, note=$5, is_active=TRUE WHERE id=$1', [Number(b.id), name, serial, num(b.factory_id), clean(b.note, 200)]);
        if (!rowCount) throw new HttpError(404, 'Device not found');
      } else {
        if (kind === 'api') token = `jmsdev_${crypto.randomBytes(24).toString('base64url')}`;
        await pool.query('INSERT INTO hr_devices (name, serial, kind, token_hash, factory_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [name, serial, kind, token ? sha(token) : null, num(b.factory_id), clean(b.note, 200), a.username]);
      }
    } catch (err) {
      if (err.code === '23505') throw bad('A device with this serial number is already added');
      throw err;
    }
    if (serial) await pool.query('DELETE FROM hr_device_seen WHERE serial = $1', [serial]);
    return { ...(await setup(a)), token };
  }

  async function deviceToken(a, id) {
    requireHr(a); mainOnly();
    const token = `jmsdev_${crypto.randomBytes(24).toString('base64url')}`;
    const { rowCount } = await pool.query(`UPDATE hr_devices SET token_hash = $2, kind = 'api' WHERE id = $1`, [Number(id), sha(token)]);
    if (!rowCount) throw new HttpError(404, 'Device not found');
    return { ...(await setup(a)), token };
  }

  async function deviceDelete(a, id) {
    requireHr(a); mainOnly();
    await pool.query('UPDATE hr_devices SET is_active = FALSE, token_hash = NULL WHERE id = $1', [Number(id)]);
    return setup(a);
  }

  async function unmatched(a) {
    requireHr(a);
    const { rows } = await pool.query(
      `SELECT u.pin, u.pin_norm, COUNT(*)::int AS punches, MIN(u.punch_at) AS first_at, MAX(u.punch_at) AS last_at, STRING_AGG(DISTINCT d.name, ', ') AS devices
         FROM hr_device_unmatched u LEFT JOIN hr_devices d ON d.id = u.device_id GROUP BY u.pin, u.pin_norm ORDER BY COUNT(*) DESC LIMIT 500`);
    return { ok: true, rows };
  }

  /** Match device PINs to employees: mapped PIN first, then employee code. */
  async function pinMap() {
    const { rows: pins } = await pool.query('SELECT pin_norm, user_id FROM hr_punch_pins');
    const { rows: codes } = await pool.query('SELECT user_id, employee_code FROM hr_employee_profiles');
    const m = new Map();
    for (const c of codes) m.set(pc.normPin(c.employee_code), Number(c.user_id));
    for (const p of pins) m.set(p.pin_norm, Number(p.user_id));
    return m;
  }

  async function pinSave(a, b) {
    requireHr(a); mainOnly();
    const pin = String(b.pin || '').trim().slice(0, 40);
    if (!pin) throw bad('Give the device PIN (user number on the machine)');
    const userId = Number(b.user_id);
    const { rows } = await pool.query('SELECT 1 FROM hr_employee_profiles WHERE user_id = $1', [userId]);
    if (!rows.length) throw bad('Pick the employee');
    const norm = pc.normPin(pin);
    await pool.query(`INSERT INTO hr_punch_pins (pin_norm, pin, user_id, created_by) VALUES ($1, $2, $3, $4)
      ON CONFLICT (pin_norm) DO UPDATE SET pin = EXCLUDED.pin, user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = NOW()`, [norm, pin, userId, a.username]);
    // Apply punches that were waiting for this PIN.
    const { rows: wait } = await pool.query('DELETE FROM hr_device_unmatched u USING hr_devices d WHERE u.pin_norm = $1 AND d.id = u.device_id RETURNING u.punch_at, d.id, d.name', [norm]);
    const { inserted, ids } = await insertPunches(wait.map((w) => ({ user_id: userId, ms: new Date(w.punch_at).getTime(), source: 'device', note: w.name })), a.username);
    const perDevice = new Map();
    for (const w of wait) {
      if (ids.has(`${userId}|${new Date(w.punch_at).getTime()}`)) perDevice.set(Number(w.id), (perDevice.get(Number(w.id)) || 0) + 1);
    }
    for (const [dev, n] of perDevice) await pool.query('UPDATE hr_devices SET punch_count = punch_count + $2 WHERE id = $1', [dev, n]);
    return { ...(await setup(a)), applied: inserted };
  }

  async function pinDelete(a, b) {
    requireHr(a); mainOnly();
    await pool.query('DELETE FROM hr_punch_pins WHERE pin_norm = $1', [pc.normPin(b.pin)]);
    return setup(a);
  }

  /** Store device punches on MAIN. Returns { accepted, inserted, unmatched, skipped }. */
  async function ingest(device, punches, via) {
    const now = Date.now();
    const map = await pinMap();
    const ok = [];
    let um = [];
    let skipped = 0;
    for (const p of punches) {
      if (!pc.plausibleTime(p.ms, now)) { skipped += 1; continue; }
      const uid = map.get(pc.normPin(p.pin));
      if (uid) ok.push({ user_id: uid, ms: p.ms, source: 'device', note: device.name });
      else um.push(p);
    }
    let { inserted } = await insertPunches(ok, `device:${device.name}`.slice(0, 60));
    // Contract workers (phase 6) punch on the same machines; their punches go to the contract muster.
    let contract = 0;
    if (um.length && contractHook) {
      const r = await contractHook(device, um);
      contract = r.handled;
      inserted += r.handled;
      um = r.rest;
    }
    for (let i = 0; i < um.length; i += 500) {
      const c = um.slice(i, i + 500);
      await pool.query(`INSERT INTO hr_device_unmatched (device_id, pin, pin_norm, punch_at)
        SELECT $1, p, n, to_timestamp(ms / 1000.0) FROM UNNEST($2::text[], $3::text[], $4::bigint[]) AS x(p, n, ms) ON CONFLICT DO NOTHING`,
      [device.id, c.map((p) => p.pin), c.map((p) => pc.normPin(p.pin)), c.map((p) => p.ms)]);
    }
    const latest = ok.concat(um).reduce((m, p) => Math.max(m, p.ms), 0);
    await pool.query(`UPDATE hr_devices SET last_seen = NOW(), last_via = $2, punch_count = punch_count + $3,
      last_punch_at = GREATEST(last_punch_at, CASE WHEN $4::bigint > 0 THEN to_timestamp($4 / 1000.0) END) WHERE id = $1`, [device.id, via, inserted, latest]);
    return { accepted: punches.length - skipped, inserted, contract, unmatched: um.length, skipped };
  }

  async function deviceBySerial(serial, ip, via) {
    const { rows: [d] } = await pool.query('SELECT * FROM hr_devices WHERE serial = $1 AND is_active', [serial]);
    if (d) {
      await pool.query('UPDATE hr_devices SET last_seen = NOW(), last_ip = $2, last_via = $3 WHERE id = $1', [d.id, ip, via]);
      return { ...d, id: Number(d.id) };
    }
    await pool.query(`INSERT INTO hr_device_seen (serial, last_ip, via) VALUES ($1, $2, $3)
      ON CONFLICT (serial) DO UPDATE SET last_seen = NOW(), last_ip = EXCLUDED.last_ip, via = EXCLUDED.via, hits = hr_device_seen.hits + 1`, [serial, ip, via]);
    return null;
  }

  /* ---------------- ADMS (eSSL / ZKTeco) ---------------- */

  const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 60) || null;
  const text = (res, status, body) => res.status(status).type('text/plain').send(body);

  async function admsHandshake(req, res) {
    try {
      const sn = String(req.query.SN || req.query.sn || '');
      if (!pc.validSerial(sn)) return text(res, 400, 'Bad SN');
      await ready();
      if (isLocal()) return text(res, 200, pc.admsOptions(sn));
      const d = await deviceBySerial(sn, ipOf(req), 'adms');
      if (!d) return text(res, 401, 'Unknown device. Add it in JMS > HR > Punch & Devices.');
      return text(res, 200, pc.admsOptions(sn));
    } catch (err) { console.warn('[hrms-punch] adms:', err.message); return text(res, 500, 'ERROR'); }
  }

  async function admsData(req, res) {
    try {
      const sn = String(req.query.SN || req.query.sn || '');
      if (!pc.validSerial(sn)) return text(res, 400, 'Bad SN');
      const table = String(req.query.table || '').toUpperCase();
      await ready();
      if (table !== 'ATTLOG') return text(res, 200, 'OK');
      const { punches, bad: badLines } = pc.parseAttlog(typeof req.body === 'string' ? req.body : '');
      if (isLocal()) {
        // Keep them and relay to MAIN.
        for (let i = 0; i < punches.length; i += 500) {
          const c = punches.slice(i, i + 500);
          await pool.query(`INSERT INTO hr_device_outbox (serial, pin, punch_ms) SELECT $1, p, ms FROM UNNEST($2::text[], $3::bigint[]) AS x(p, ms) ON CONFLICT DO NOTHING`,
            [sn, c.map((p) => p.pin), c.map((p) => p.ms)]);
        }
        relaySoon();
        return text(res, 200, `OK: ${punches.length}`);
      }
      const d = await deviceBySerial(sn, ipOf(req), 'adms');
      if (!d) return text(res, 401, 'Unknown device');
      await ingest(d, punches, 'adms');
      if (badLines) console.warn(`[hrms-punch] ${sn}: ${badLines} ATTLOG line(s) not read`);
      return text(res, 200, `OK: ${punches.length}`);
    } catch (err) { console.warn('[hrms-punch] adms:', err.message); return text(res, 500, 'ERROR'); }
  }

  const textBody = express.text({ type: () => true, limit: '2mb' });
  app.get('/iclock/cdata', admsHandshake);
  app.post('/iclock/cdata', textBody, admsData);
  app.get('/iclock/getrequest', (req, res) => text(res, 200, 'OK'));
  app.post('/iclock/devicecmd', textBody, (req, res) => text(res, 200, 'OK'));

  /* ---------------- JSON push (other brands, middleware) ---------------- */

  app.post('/api/hrms/device/punches', async (req, res) => {
    try {
      if (isLocal()) return res.status(400).json({ ok: false, error: 'Send device punches to the main server' });
      const key = String(req.get('x-device-key') || '');
      if (key.length < 20) return res.status(401).json({ ok: false, error: 'Device key missing' });
      await ready();
      const { rows: [d] } = await pool.query('SELECT * FROM hr_devices WHERE token_hash = $1 AND is_active', [sha(key)]);
      if (!d) return res.status(401).json({ ok: false, error: 'Unknown device key' });
      await pool.query('UPDATE hr_devices SET last_seen = NOW(), last_ip = $2, last_via = $3 WHERE id = $1', [d.id, ipOf(req), 'api']);
      const { punches, bad: badRows } = pc.parseJsonPunches(req.body || {});
      const r = await ingest({ ...d, id: Number(d.id) }, punches, 'api');
      return res.json({ ok: true, ...r, bad: badRows });
    } catch (err) { return sendServerError(res, err); }
  });

  /* ---------------- LOCAL -> MAIN relay ---------------- */

  app.post('/api/sync/hrms/device-punches', async (req, res) => {
    try {
      const rt = runtime();
      if (isLocal()) return res.status(404).json({ ok: false, error: 'Not a MAIN server.' });
      if (!rt.keyValid || !rt.keyValid(req.get('x-sync-api-key') || '')) return res.status(403).json({ ok: false, error: 'Invalid Key' });
      await ready();
      const sn = String((req.body && req.body.serial) || '');
      if (!pc.validSerial(sn)) return res.status(400).json({ ok: false, error: 'Bad serial' });
      const d = await deviceBySerial(sn, ipOf(req), 'local');
      if (!d) return res.json({ ok: false, unknown: true, error: 'Unknown device' });
      const { punches } = pc.parseJsonPunches({ punches: (req.body.punches || []).map((p) => ({ pin: p.pin, ts: p.ms })) });
      const r = await ingest(d, punches, 'local');
      return res.json({ ok: true, ...r });
    } catch (err) { return sendServerError(res, err); }
  });

  let contractHook = null;
  let relayTimer = null;
  let relaying = false;
  function relaySoon() { if (!relayTimer) relayTimer = setTimeout(() => { relayTimer = null; relay().catch(() => {}); }, 3000); }
  async function relay() {
    const rt = runtime();
    if (!isLocal() || relaying) return;
    const main = String(rt.mainUrl || '').trim().replace(/\/$/, '');
    if (!main || !rt.apiKey) return;
    relaying = true;
    try {
      await ready();
      const { rows: serials } = await pool.query(`SELECT DISTINCT serial FROM hr_device_outbox WHERE tries < 1000 OR created_at > NOW() - INTERVAL '7 days'`);
      for (const { serial } of serials) {
        const { rows } = await pool.query('SELECT id, pin, punch_ms FROM hr_device_outbox WHERE serial = $1 ORDER BY id LIMIT 2000', [serial]);
        if (!rows.length) continue;
        let reply;
        try {
          const r = await fetch(`${main}/api/sync/hrms/device-punches`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-sync-api-key': rt.apiKey },
            body: JSON.stringify({ serial, punches: rows.map((p) => ({ pin: p.pin, ms: Number(p.punch_ms) })) }), signal: AbortSignal.timeout(20000)
          });
          reply = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
        } catch (e) { reply = { ok: false, error: e.message }; }
        const ids = rows.map((r) => Number(r.id));
        if (reply.ok) await pool.query('DELETE FROM hr_device_outbox WHERE id = ANY($1::bigint[])', [ids]);
        else await pool.query('UPDATE hr_device_outbox SET tries = tries + 1, last_error = $2 WHERE id = ANY($1::bigint[])', [ids, String(reply.error || 'failed').slice(0, 200)]);
      }
    } finally { relaying = false; }
  }
  if (isLocal() && process.env.NODE_ENV !== 'test') {
    const t = setInterval(() => relay().catch((e) => console.warn('[hrms-punch] relay:', e.message)), 30000);
    if (t.unref) t.unref();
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
  for (const base of ['/api/hrms', '/api/chat/hr']) {
    app.get(`${base}/punch/status`, wrap((a) => status(a)));
    app.post(`${base}/punch`, wrap((a, req) => punch(a, req.body || {}, req)));
    app.get(`${base}/punch/:id/selfie`, wrap((a, req, res) => selfie(a, req.params.id, res)));
  }
  const W = '/api/hrms';
  app.get(`${W}/punch/setup`, wrap((a) => setup(a)));
  app.post(`${W}/punch/settings`, wrap((a, req) => settingsSave(a, req.body || {})));
  app.post(`${W}/punch/locations`, wrap((a, req) => locationSave(a, req.body || {})));
  app.post(`${W}/punch/locations/:id/delete`, wrap((a, req) => locationDelete(a, req.params.id)));
  app.post(`${W}/punch/users`, wrap((a, req) => usersSave(a, req.body || {})));
  app.get(`${W}/punch/review`, wrap((a, req) => review(a, req.query || {})));
  app.post(`${W}/punch/review/:id`, wrap((a, req) => reviewDecide(a, req.params.id, req.body || {})));
  app.post(`${W}/devices`, wrap((a, req) => deviceSave(a, req.body || {})));
  app.post(`${W}/devices/:id/token`, wrap((a, req) => deviceToken(a, req.params.id)));
  app.post(`${W}/devices/:id/delete`, wrap((a, req) => deviceDelete(a, req.params.id)));
  app.get(`${W}/devices/unmatched`, wrap((a) => unmatched(a)));
  app.post(`${W}/devices/pins`, wrap((a, req) => pinSave(a, req.body || {})));
  app.post(`${W}/devices/pins/delete`, wrap((a, req) => pinDelete(a, req.body || {})));

  return { ready, relay, setContractHook: (fn) => { contractHook = fn; } };
}

module.exports = { registerHrmsPunchRoutes, ensurePunchSchema };
