'use strict';

// Two-factor login (TOTP authenticator apps) for staff accounts.
//
// Flow:
//   1. POST /api/login checks the password as before. When the user has 2FA turned on
//      it does NOT issue the jms_session cookie: it sets a 5-minute signed "pending"
//      cookie (jms_2fa_pending, also returned as twofa_token for native clients) and
//      answers { ok:false, twofa_required:true }. Old clients show the message and
//      stay logged out, so nothing half-logs-in.
//   2. POST /api/login/2fa takes the 6-digit code (or a one-time recovery code) and
//      then finishes the login exactly like step 1 used to (session cookie, factories).
//      Wrong codes count towards the same lockout as wrong passwords (loginLockout.js).
//
// Enrollment (a logged-in user, /api/account/2fa/*): setup returns a new secret and its
// otpauth:// URI (the page draws the QR code), confirm checks the first code, turns 2FA
// on and returns 10 recovery codes once. disable needs the password and a code. A
// superadmin can reset another user's 2FA (POST /api/admin/2fa/reset).
//
// Enforcement: TWOFA_REQUIRED_ROLES (comma-separated role codes, e.g.
// "admin,superadmin,hr,hr_manager"). Empty by default = 2FA is optional (opt-in). A user
// of a listed role without 2FA gets an enrollment-only session (auth.js) after login.
//
// MAIN only: the TOTP columns are not sent to LOCAL servers by sync (sync.service.js),
// so LOCAL factory servers never ask for a code (like the login geofence).
// Emergency switch: TWOFA_DISABLED=1 skips the code step and enforcement everywhere.
//
// Secrets are stored encrypted (AES-256-GCM) with a key derived from TWOFA_SECRET_KEY,
// or else from the session base secret (JWT_SECRET). If JWT_SECRET is ever rotated, set
// TWOFA_SECRET_KEY to the OLD value first, or enrolled users must use a recovery code
// or be reset by a superadmin.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const totp = require('./totp');
const auth = require('./auth');
const lockout = require('./loginLockout');

const PENDING_COOKIE = 'jms_2fa_pending';
const PENDING_TYPE = 'twofa_pending';
const PENDING_TTL_MS = 5 * 60 * 1000;
const PENDING_COOKIE_PATH = '/api/login';
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_HASH_ROUNDS = 10;
const SECRET_FORMAT = 'v1';

function truthy(v) {
  return ['1', 'true', 'on', 'yes'].includes(String(v || '').toLowerCase());
}

function isLocalServer(env = process.env) {
  return String(env.SERVER_TYPE || '').toUpperCase() === 'LOCAL';
}

/** Is two-factor login in force on this server at all? */
function twofaActive(env = process.env) {
  return !isLocalServer(env) && !truthy(env.TWOFA_DISABLED);
}

function requiredRoles(env = process.env) {
  return String(env.TWOFA_REQUIRED_ROLES || '')
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
}

function roleRequiresTwofa(role, env = process.env) {
  return requiredRoles(env).includes(String(role || '').toLowerCase());
}

/** After a correct password: must this user enroll before getting a normal session? */
function enrollmentRequired(user, env = process.env) {
  return twofaActive(env) && user?.totp_enabled !== true && roleRequiresTwofa(user?.role_code, env);
}

function issuerName(env = process.env) {
  return String(env.TWOFA_ISSUER || 'JMS OCEAN').slice(0, 60);
}

// ---- Secret storage -------------------------------------------------------------

async function encryptionKey(pool) {
  if (process.env.TWOFA_SECRET_KEY) {
    return crypto
      .createHmac('sha256', process.env.TWOFA_SECRET_KEY)
      .update('jms-totp-secret-v1')
      .digest();
  }
  return auth.deriveKey(pool, 'jms-totp-secret-v1');
}

// The user id is bound in as associated data, so a ciphertext copied onto another
// user's row does not decrypt.
async function encryptSecret(pool, userId, secret) {
  const key = await encryptionKey(pool);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`user:${userId}`));
  const ct = Buffer.concat([cipher.update(secret), cipher.final()]);
  return `${SECRET_FORMAT}.${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url')}`;
}

async function decryptSecret(pool, userId, stored) {
  const [format, data] = String(stored || '').split('.');
  if (format !== SECRET_FORMAT || !data) throw new Error('unknown 2FA secret format');
  const raw = Buffer.from(data, 'base64url');
  const key = await encryptionKey(pool);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`user:${userId}`));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

// ---- Code checks ----------------------------------------------------------------

/**
 * Checks a TOTP code and records its time step, so the same code can't be used twice.
 * Returns true when accepted.
 */
async function checkTotp(pool, user, code) {
  if (!user.totp_secret) return false;
  let secret;
  try {
    secret = await decryptSecret(pool, user.id, user.totp_secret);
  } catch (err) {
    console.warn(`[2FA] secret for "${user.username}" could not be read:`, err.message);
    return false;
  }
  const step = totp.verify(secret, code, { afterStep: user.totp_last_step ?? null });
  if (step === null) return false;
  // Guarded update: a parallel request with the same code loses.
  const r = await pool.query(
    `UPDATE users SET totp_last_step = $2
      WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`,
    [user.id, step]
  );
  return (r.rowCount || 0) === 1;
}

async function checkRecoveryCode(pool, user, code) {
  const clean = totp.normalizeRecoveryCode(code);
  if (clean.length !== 10) return false;
  const { rows } = await pool.query(
    `SELECT id, code_hash FROM user_totp_recovery_codes WHERE user_id = $1 AND used_at IS NULL`,
    [user.id]
  );
  for (const row of rows) {
    if (await bcrypt.compare(clean, row.code_hash)) {
      const r = await pool.query(
        `UPDATE user_totp_recovery_codes SET used_at = NOW() WHERE id = $1 AND used_at IS NULL`,
        [row.id]
      );
      return (r.rowCount || 0) === 1;
    }
  }
  return false;
}

/** A 6-digit value is an authenticator code; anything else is tried as a recovery code. */
async function checkSecondFactor(pool, user, { code, recoveryCode } = {}) {
  const value = String(recoveryCode || code || '').trim();
  if (!value) return { ok: false };
  if (!recoveryCode && /^\d{6}$/.test(value.replace(/\s+/g, ''))) {
    return { ok: await checkTotp(pool, user, value), method: 'totp' };
  }
  return { ok: await checkRecoveryCode(pool, user, value), method: 'recovery' };
}

async function replaceRecoveryCodes(pool, userId) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => totp.generateRecoveryCode());
  const hashes = await Promise.all(
    codes.map((c) => bcrypt.hash(totp.normalizeRecoveryCode(c), RECOVERY_HASH_ROUNDS))
  );
  await pool.query(`DELETE FROM user_totp_recovery_codes WHERE user_id = $1`, [userId]);
  for (const hash of hashes) {
    await pool.query(`INSERT INTO user_totp_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
      userId,
      hash,
    ]);
  }
  return codes;
}

async function clearTwofa(pool, userId) {
  await pool.query(
    `UPDATE users SET totp_secret = NULL, totp_enabled = FALSE, totp_enabled_at = NULL, totp_last_step = NULL
      WHERE id = $1`,
    [userId]
  );
  await pool.query(`DELETE FROM user_totp_recovery_codes WHERE user_id = $1`, [userId]);
}

// ---- Pending (password OK, code still needed) ------------------------------------

async function pendingKey(pool) {
  return (await auth.deriveKey(pool, 'jms-2fa-pending-v1')).toString('hex');
}

function pendingCookieOptions(req, maxAgeMs) {
  return { ...auth.cookieOptions(req, maxAgeMs), path: PENDING_COOKIE_PATH };
}

/**
 * Called by /api/login after the password (and geofence / app access) checks. When the
 * user has 2FA on, answers with twofa_required and returns true: the caller must stop.
 */
async function startSecondFactor(pool, req, res, user, { requestedApp } = {}) {
  if (!twofaActive() || user?.totp_enabled !== true) return false;
  const payload = { typ: PENDING_TYPE, sub: String(user.username), uid: user.id };
  if (requestedApp) payload.app = String(requestedApp).slice(0, 64);
  const token = jwt.sign(payload, await pendingKey(pool), {
    algorithm: 'HS256',
    expiresIn: Math.floor(PENDING_TTL_MS / 1000),
  });
  res.cookie(PENDING_COOKIE, token, pendingCookieOptions(req, PENDING_TTL_MS));
  res.json({
    ok: false,
    twofa_required: true,
    twofa_token: token,
    error: 'Enter the 6-digit code from your authenticator app.',
  });
  return true;
}

async function readPending(pool, req) {
  const token =
    auth.parseCookies(req.headers.cookie)[PENDING_COOKIE] || String(req.body?.twofa_token || '');
  if (!token) return null;
  try {
    const payload = jwt.verify(token, await pendingKey(pool), { algorithms: ['HS256'] });
    if (payload.typ !== PENDING_TYPE || !payload.sub) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---- HTTP -----------------------------------------------------------------------

/** Mount on /api after the session middleware: refuses an enrollment-only session. */
function enrollOnlyGate(req, res, next) {
  if (!req.twofaEnrollPending) return next();
  return res.status(403).json({
    ok: false,
    code: 'TWOFA_ENROLL_REQUIRED',
    error: 'Set up two-factor login to continue.',
    redirect: '/twofa.html',
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '')
    .split(',')[0]
    .trim();
}

function logEvent(pool, req, user, action, detail) {
  pool
    .query(
      `INSERT INTO user_activity_log (username, role_code, app_id, action, page, device_type, ip_address, user_agent, factory_id, session_id, created_at)
       VALUES ($1,$2,'web',$3,$4,$5,$6,$7,'','',NOW())`,
      [
        user.username,
        user.role_code || '',
        action,
        detail || null,
        /mobile|android|iphone|ipad/i.test(String(req.headers['user-agent'] || ''))
          ? 'mobile'
          : 'desktop',
        clientIp(req),
        String(req.headers['user-agent'] || '').slice(0, 500),
      ]
    )
    .catch(() => {});
}

const LOGIN_USER_COLUMNS = `id, username, line, role_code, permissions, global_access,
  totp_secret, COALESCE(totp_enabled, FALSE) AS totp_enabled, totp_last_step`;

function publicUser(u) {
  const out = { ...u };
  delete out.totp_secret;
  delete out.totp_enabled;
  delete out.totp_last_step;
  delete out.password;
  return out;
}

async function loadAccountUser(pool, id, { withPassword = false } = {}) {
  const r = await pool.query(
    `SELECT ${LOGIN_USER_COLUMNS}, totp_enabled_at${withPassword ? ', password' : ''}
       FROM users WHERE id = $1 AND COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
    [id]
  );
  return r.rows[0] || null;
}

function sendError(res, err, where) {
  console.error(`[2FA] ${where}:`, err);
  res.status(500).json({ ok: false, error: 'Something went wrong. Please try again.' });
}

/**
 * Registers the 2FA routes.
 * `finishLogin(user, req, res, { requestedApp })` completes a login after the second
 * factor (issues the session, returns factories): the legacy /api/login tail.
 */
function registerTwoFactorRoutes(app, { pool, finishLogin }) {
  const requireSession = (req, res, next) => {
    if (!req.auth || req.auth.scope === 'chat') {
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    }
    if (!twofaActive()) {
      return res.status(400).json({
        ok: false,
        error: isLocalServer()
          ? 'Two-factor login is managed on the main (online) server.'
          : 'Two-factor login is switched off on this server.',
      });
    }
    return next();
  };

  // Step 2 of login.
  app.post('/api/login/2fa', async (req, res) => {
    try {
      const pending = await readPending(pool, req);
      if (!pending) {
        // 200 like a wrong password on /api/login: the page shows the message itself.
        return res.json({
          ok: false,
          twofa_expired: true,
          error: 'Your sign-in took too long. Please enter your password again.',
        });
      }
      const lockMsg = lockout.checkBruteForce(pending.sub, req.ip);
      if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });

      const r = await pool.query(
        `SELECT ${LOGIN_USER_COLUMNS} FROM users
          WHERE id = $1 AND username = $2 AND COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
        [pending.uid, pending.sub]
      );
      const user = r.rows[0];
      if (!user || user.totp_enabled !== true || !twofaActive()) {
        // 200 like a wrong password on /api/login: the page shows the message itself.
        return res.json({
          ok: false,
          twofa_expired: true,
          error: 'Please enter your password again.',
        });
      }

      const check = await checkSecondFactor(pool, user, {
        code: req.body?.code,
        recoveryCode: req.body?.recovery_code,
      });
      if (!check.ok) {
        lockout.recordLoginFailure(pending.sub, req.ip);
        logEvent(pool, req, user, 'login_2fa_failed', check.method || null);
        return res.json({
          ok: false,
          twofa_required: true,
          error: 'That code is not valid. Try again.',
        });
      }
      lockout.clearLoginFailures(pending.sub, req.ip);
      res.clearCookie(PENDING_COOKIE, pendingCookieOptions(req));
      if (check.method === 'recovery') logEvent(pool, req, user, 'login_2fa_recovery', null);
      return finishLogin(publicUser(user), req, res, {
        requestedApp: pending.app || '',
        twofaMethod: check.method,
      });
    } catch (err) {
      return sendError(res, err, 'login/2fa');
    }
  });

  app.get('/api/account/2fa', requireSession, async (req, res) => {
    try {
      const user = await loadAccountUser(pool, req.auth.id);
      if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
      const left = await pool.query(
        `SELECT COUNT(*)::int AS n FROM user_totp_recovery_codes WHERE user_id = $1 AND used_at IS NULL`,
        [user.id]
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        username: user.username,
        enabled: user.totp_enabled === true,
        enabled_at: user.totp_enabled_at || null,
        recovery_codes_left: user.totp_enabled ? left.rows[0]?.n || 0 : 0,
        required: roleRequiresTwofa(user.role_code),
        enroll_only_session: req.auth.twofaEnrollOnly === true,
      });
    } catch (err) {
      return sendError(res, err, 'status');
    }
  });

  app.post('/api/account/2fa/setup', requireSession, async (req, res) => {
    try {
      const user = await loadAccountUser(pool, req.auth.id);
      if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
      if (user.totp_enabled) {
        return res
          .status(409)
          .json({ ok: false, error: 'Two-factor login is already on. Turn it off first.' });
      }
      const secret = totp.generateSecret();
      await pool.query(
        `UPDATE users SET totp_secret = $2, totp_enabled = FALSE, totp_last_step = NULL WHERE id = $1`,
        [user.id, await encryptSecret(pool, user.id, secret)]
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        secret: totp.base32Encode(secret),
        otpauth_url: totp.otpauthUri({ secret, account: user.username, issuer: issuerName() }),
        issuer: issuerName(),
        account: user.username,
      });
    } catch (err) {
      return sendError(res, err, 'setup');
    }
  });

  app.post('/api/account/2fa/confirm', requireSession, async (req, res) => {
    try {
      const user = await loadAccountUser(pool, req.auth.id);
      if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
      if (user.totp_enabled)
        return res.status(409).json({ ok: false, error: 'Two-factor login is already on.' });
      if (!user.totp_secret)
        return res.status(400).json({ ok: false, error: 'Start the setup first.' });
      const lockMsg = lockout.checkBruteForce(user.username, req.ip);
      if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });
      if (!(await checkTotp(pool, user, req.body?.code))) {
        lockout.recordLoginFailure(user.username, req.ip);
        return res.json({
          ok: false,
          error: 'That code is not valid. Check the time on your phone and try again.',
        });
      }
      lockout.clearLoginFailures(user.username, req.ip);
      await pool.query(
        `UPDATE users SET totp_enabled = TRUE, totp_enabled_at = NOW() WHERE id = $1`,
        [user.id]
      );
      const codes = await replaceRecoveryCodes(pool, user.id);
      // Password (at login) + a code: an enrollment-only session becomes a normal one.
      if (req.auth.twofaEnrollOnly) await auth.issueSession(pool, req, res, user);
      logEvent(pool, req, user, '2fa_enabled', null);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, enabled: true, recovery_codes: codes });
    } catch (err) {
      return sendError(res, err, 'confirm');
    }
  });

  // Needs the password AND a code (or recovery code), so a borrowed session can't do it.
  async function checkPasswordAndCode(req, res, user) {
    const lockMsg = lockout.checkBruteForce(user.username, req.ip);
    if (lockMsg) {
      res.status(429).json({ ok: false, error: lockMsg });
      return false;
    }
    const password = String(req.body?.password || '');
    const passOk =
      password &&
      String(user.password || '').startsWith('$2') &&
      (await bcrypt.compare(password, user.password));
    const codeOk =
      passOk &&
      (
        await checkSecondFactor(pool, user, {
          code: req.body?.code,
          recoveryCode: req.body?.recovery_code,
        })
      ).ok;
    if (!passOk || !codeOk) {
      lockout.recordLoginFailure(user.username, req.ip);
      res.json({ ok: false, error: passOk ? 'That code is not valid.' : 'Wrong password.' });
      return false;
    }
    lockout.clearLoginFailures(user.username, req.ip);
    return true;
  }

  app.post('/api/account/2fa/disable', requireSession, async (req, res) => {
    try {
      const user = await loadAccountUser(pool, req.auth.id, { withPassword: true });
      if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
      if (!user.totp_enabled) return res.json({ ok: true, enabled: false });
      if (!(await checkPasswordAndCode(req, res, user))) return undefined;
      await clearTwofa(pool, user.id);
      logEvent(pool, req, user, '2fa_disabled', null);
      return res.json({ ok: true, enabled: false });
    } catch (err) {
      return sendError(res, err, 'disable');
    }
  });

  app.post('/api/account/2fa/recovery-codes', requireSession, async (req, res) => {
    try {
      const user = await loadAccountUser(pool, req.auth.id, { withPassword: true });
      if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
      if (!user.totp_enabled)
        return res.status(400).json({ ok: false, error: 'Two-factor login is off.' });
      if (!(await checkPasswordAndCode(req, res, user))) return undefined;
      const codes = await replaceRecoveryCodes(pool, user.id);
      logEvent(pool, req, user, '2fa_recovery_codes_renewed', null);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, recovery_codes: codes });
    } catch (err) {
      return sendError(res, err, 'recovery-codes');
    }
  });

  // Superadmin: turn 2FA off for a user who lost their phone and recovery codes.
  // Also hard-locked to superadmin in routeGuards.js.
  app.post('/api/admin/2fa/reset', async (req, res) => {
    try {
      if (!auth.isSuperadmin(req.auth) || req.auth.twofaEnrollOnly) {
        return res
          .status(403)
          .json({ ok: false, code: 'FORBIDDEN', error: 'This action needs Superadmin.' });
      }
      const username = String(req.body?.username || '').trim();
      if (!username) return res.status(400).json({ ok: false, error: 'username is required' });
      const r = await pool.query(
        `SELECT id, username, role_code FROM users WHERE username = $1 LIMIT 1`,
        [username]
      );
      const target = r.rows[0];
      if (!target) return res.status(404).json({ ok: false, error: 'User not found' });
      await clearTwofa(pool, target.id);
      auth.invalidateUserCache(target.username);
      logEvent(pool, req, target, '2fa_reset', `by ${req.auth.username}`);
      return res.json({ ok: true, username: target.username, enabled: false });
    } catch (err) {
      return sendError(res, err, 'admin reset');
    }
  });
}

module.exports = {
  PENDING_COOKIE,
  twofaActive,
  requiredRoles,
  roleRequiresTwofa,
  enrollmentRequired,
  startSecondFactor,
  enrollOnlyGate,
  registerTwoFactorRoutes,
  publicUser,
  encryptSecret,
  decryptSecret,
  checkSecondFactor,
};
