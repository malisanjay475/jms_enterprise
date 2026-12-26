'use strict';

// Time-based one-time passwords (RFC 6238) for two-factor login, built on Node's
// crypto only. Authenticator apps (Google Authenticator, Microsoft Authenticator,
// Authy, ...) use HMAC-SHA1, a 30-second step and 6 digits, which is the default here.
// Secrets are exchanged as base32 text (RFC 4648, no padding) inside an otpauth:// URI.

const crypto = require('crypto');
const { URLSearchParams } = require('url');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DEFAULTS = { step: 30, digits: 6, algorithm: 'sha1' };

function base32Encode(buf) {
  const bytes = Buffer.from(buf);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 text; spaces, dashes and padding are ignored, case does not matter. */
function base32Decode(text) {
  const clean = String(text || '')
    .toUpperCase()
    .replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP value for one counter, as a zero-padded string. */
function hotp(secret, counter, { digits = DEFAULTS.digits, algorithm = DEFAULTS.algorithm } = {}) {
  const msg = Buffer.alloc(8);
  // Counters can pass 2^32 (far future times), so write the high and low words apart.
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter % 0x100000000, 4);
  const mac = crypto.createHmac(algorithm, secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

function timeStep(timeMs = Date.now(), step = DEFAULTS.step) {
  return Math.floor(timeMs / 1000 / step);
}

/** The TOTP code for a moment in time (default: now). */
function generate(secret, { timeMs = Date.now(), ...opts } = {}) {
  const o = { ...DEFAULTS, ...opts };
  return hotp(secret, timeStep(timeMs, o.step), o);
}

function sameCode(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Checks a code against the current step and `window` steps either side (clock drift).
 * Returns the matching time step, or null. A step at or before `afterStep` is refused,
 * so a code that was already used cannot be replayed.
 */
function verify(secret, code, { timeMs = Date.now(), window = 1, afterStep = null, ...opts } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const clean = String(code || '').replace(/\s+/g, '');
  if (!new RegExp(`^\\d{${o.digits}}$`).test(clean)) return null;
  const now = timeStep(timeMs, o.step);
  for (let delta = -window; delta <= window; delta += 1) {
    const counter = now + delta;
    if (counter < 0) continue;
    if (afterStep !== null && afterStep !== undefined && counter <= Number(afterStep)) continue;
    if (sameCode(hotp(secret, counter, o), clean)) return counter;
  }
  return null;
}

function generateSecret(bytes = 20) {
  return crypto.randomBytes(bytes);
}

/** otpauth:// URI that authenticator apps read from a QR code (Key Uri Format). */
function otpauthUri({ secret, account, issuer }) {
  const label = encodeURIComponent(issuer ? `${issuer}:${account}` : account);
  const params = new URLSearchParams({
    secret: base32Encode(secret),
    algorithm: 'SHA1',
    digits: String(DEFAULTS.digits),
    period: String(DEFAULTS.step),
  });
  if (issuer) params.set('issuer', issuer);
  return `otpauth://totp/${label}?${params.toString()}`;
}

// One-time recovery codes: 10 characters, no look-alike letters/digits, shown as xxxxx-xxxxx.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function generateRecoveryCode() {
  let s = '';
  for (let i = 0; i < 10; i += 1)
    s += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

function normalizeRecoveryCode(code) {
  return String(code || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

module.exports = {
  base32Encode,
  base32Decode,
  hotp,
  timeStep,
  generate,
  verify,
  generateSecret,
  otpauthUri,
  generateRecoveryCode,
  normalizeRecoveryCode,
};
