'use strict';

/**
 * HRMS Phase 5: phone punch (geofence + selfie) and biometric devices. No database here
 * (unit-tested in tests/hrmsPunchCore.test.js).
 *
 *  Phone punch  The JMS Chat app sends GPS (lat, lng, accuracy) and a selfie. The punch counts
 *               when the phone is inside a work location's circle. GPS accuracy is allowed for
 *               up to `accuracy_grace_m`, so a phone 20 m outside with 30 m accuracy still counts.
 *  Devices      eSSL / ZKTeco "ADMS" push (the device calls /iclock/cdata over HTTP) and a plain
 *               JSON push for other brands or middleware. Device time is factory time (IST).
 *               The device PIN is matched to a mapped PIN first, then to the employee code
 *               (leading zeros ignored).
 */

const num = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const IST_MS = 330 * 60000;

const DEFAULT_PUNCH_SETTINGS = {
  mobile_enabled: true,
  mobile_scope: 'all',         // 'all' employees, or only 'selected' ones
  selfie_required: true,
  max_accuracy_m: 100,         // a fix worse than this is refused (ask to step outside / wait)
  accuracy_grace_m: 50,        // how much of the GPS error may count in the employee's favour
  outside_rule: 'refuse',      // 'refuse' or 'flag' (accept, mark for HR review)
  min_gap_min: 2               // a second punch within this many minutes is ignored
};

/** Great-circle distance in metres. */
function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}

const validLat = (v) => num(v) !== null && Math.abs(Number(v)) <= 90;
const validLng = (v) => num(v) !== null && Math.abs(Number(v)) <= 180;

/**
 * Decide a phone punch.
 *  fix = { lat, lng, accuracy, mocked }, locations = [{ id, name, lat, lng, radius_m }]
 * Returns { ok, inside, location, distance_m, reason }.
 *   ok=false means refuse. inside=false with ok=true means "flag for HR".
 */
function checkFix(fix, locations, settings = {}) {
  const st = { ...DEFAULT_PUNCH_SETTINGS, ...settings };
  if (!fix || !validLat(fix.lat) || !validLng(fix.lng)) return { ok: false, inside: false, reason: 'Location not received. Turn on location (GPS) and try again.' };
  if (fix.mocked === true) return { ok: false, inside: false, reason: 'A fake-location app is on. Turn it off to punch.' };
  const acc = Math.max(0, num(fix.accuracy, 9999));
  if (acc > num(st.max_accuracy_m, 100)) return { ok: false, inside: false, reason: `GPS is not accurate enough (±${Math.round(acc)} m). Step into the open and wait a few seconds.` };
  const active = (locations || []).filter((l) => validLat(l.lat) && validLng(l.lng) && num(l.radius_m) > 0);
  if (!active.length) return { ok: false, inside: false, reason: 'No work location is set up yet. Ask HR.' };
  let best = null;
  for (const l of active) {
    const d = distanceM(Number(fix.lat), Number(fix.lng), Number(l.lat), Number(l.lng));
    const slack = d - Math.min(acc, num(st.accuracy_grace_m, 50)) - Number(l.radius_m);
    if (!best || slack < best.slack) best = { l, d, slack };
  }
  const inside = best.slack <= 0;
  const out = { inside, location: { id: best.l.id, name: best.l.name }, distance_m: best.d, accuracy_m: Math.round(acc) };
  if (inside) return { ok: true, ...out, reason: null };
  const away = Math.round(best.d - Number(best.l.radius_m));
  const reason = `You are about ${away >= 1000 ? `${(away / 1000).toFixed(1)} km` : `${away} m`} outside ${best.l.name}.`;
  if (st.outside_rule === 'flag') return { ok: true, ...out, reason };
  return { ok: false, ...out, reason };
}

/** Selfie from a data URL: JPEG / PNG / WebP, at most maxBytes. */
function parseSelfie(dataUrl, maxBytes = 400 * 1024) {
  const m = String(dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > maxBytes) return null;
  const type = m[1].toLowerCase();
  const sig = buf.subarray(0, 4).toString('hex');
  const okSig = (type === 'image/jpeg' && sig.startsWith('ffd8')) || (type === 'image/png' && sig === '89504e47') || (type === 'image/webp' && buf.subarray(0, 4).toString() === 'RIFF');
  return okSig ? { type, buf } : null;
}

/** "YYYY-MM-DD HH:MM[:SS]" factory time -> epoch ms. */
function istToMs(s) {
  const m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || (se || 0) > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, se || 0) - IST_MS;
}

/** ADMS ATTLOG body: "PIN\tYYYY-MM-DD HH:MM:SS\tstatus\tverify\t..." one per line. */
function parseAttlog(text) {
  const punches = [];
  let bad = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const cols = raw.split('\t');
    const pin = String(cols[0] || '').trim();
    const ms = istToMs(cols[1]);
    if (!pin || ms === null) { bad += 1; continue; }
    punches.push({ pin, ms, status: cols[2] !== undefined ? String(cols[2]).trim() : null, verify: cols[3] !== undefined ? String(cols[3]).trim() : null });
  }
  return { punches, bad };
}

/** Reply to the ADMS handshake (GET /iclock/cdata?SN=..&options=all). */
function admsOptions(sn, stamp = 'None') {
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${stamp}`,
    'OPERLOGStamp=9999',
    'ATTPHOTOStamp=None',
    'ErrorDelay=60',
    'Delay=30',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog',
    'TimeZone=5.5',
    'Realtime=1',
    'Encrypt=None'
  ].join('\n') + '\n';
}

/** Normalise a device PIN for matching against employee codes. */
function normPin(p) {
  const s = String(p == null ? '' : p).trim().toLowerCase();
  return /^\d+$/.test(s) ? String(Number(s)) : s;
}

/** Device serial: letters, digits, dash, underscore; 3 to 40 chars. */
function validSerial(sn) {
  return /^[A-Za-z0-9_-]{3,40}$/.test(String(sn || ''));
}

/**
 * Plain JSON push: { punches: [{ pin, time: 'YYYY-MM-DD HH:MM:SS' } | { pin, ts: epochMs }] }.
 * Returns { punches: [{ pin, ms }], bad }.
 */
function parseJsonPunches(body, max = 5000) {
  const list = Array.isArray(body && body.punches) ? body.punches.slice(0, max) : [];
  const punches = [];
  let bad = 0;
  for (const p of list) {
    const pin = String((p && (p.pin ?? p.code)) ?? '').trim().slice(0, 40);
    const ms = p && p.ts !== undefined ? num(p.ts) : istToMs(p && p.time);
    if (!pin || ms === null || !Number.isFinite(ms)) { bad += 1; continue; }
    punches.push({ pin, ms: Math.round(ms) });
  }
  return { punches, bad };
}

/** A punch time we accept: not more than 10 minutes ahead, not older than maxDays. */
function plausibleTime(ms, nowMs, maxDays = 62) {
  return ms <= nowMs + 10 * 60000 && ms >= nowMs - maxDays * 86400000;
}

module.exports = {
  DEFAULT_PUNCH_SETTINGS, distanceM, checkFix, parseSelfie, istToMs, parseAttlog, admsOptions, normPin, validSerial, parseJsonPunches, plausibleTime
};
