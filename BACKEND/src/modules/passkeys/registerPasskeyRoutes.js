'use strict';

// Passkey (WebAuthn / FIDO2) sign-in: an extra, opt-in way to log in with a phone's
// fingerprint / face, Windows Hello or a security key. Phishing-resistant: the browser
// only uses a passkey on the site it was created for. Password login is unchanged.
//
// Public (sessionPolicy.PUBLIC_API), rate-limited, with the login lockout:
//   GET  /api/passkey-login/status    is passkey sign-in available on this page?
//   POST /api/passkey-login/options   { username? }  -> request options
//   POST /api/passkey-login/verify    { response, requested_app?, geo_* } -> same answer
//                                     and jms_session cookie as POST /api/login
// Logged-in user (routeGuards: session):
//   POST   /api/passkeys/register/options  { password }  (password re-entry required)
//   POST   /api/passkeys/register/verify   { response, name? }
//   GET    /api/passkeys                   own passkeys
//   PATCH  /api/passkeys/:id               { name }   rename own
//   DELETE /api/passkeys/:id               remove own
// Superadmin (routeGuards: superadmin, and checked here):
//   GET    /api/passkeys/admin/users/:username
//   DELETE /api/passkeys/admin/users/:username   remove all of that user's passkeys
//   DELETE /api/passkeys/admin/:id
//
// Challenges are single-use and live 5 minutes in webauthn_challenges (works across
// PM2 workers). Schema: migrations/022_user_passkeys.sql. Not synced to LOCAL servers.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const lockout = require('../../app/loginLockout');
const { isSuperadmin } = require('../../app/auth');
const { sendServerError } = require('../../app/httpErrors');
const { loadWebAuthnLib, passkeyAvailability } = require('./passkeyConfig');

const CHALLENGE_TTL_SECONDS = 5 * 60;
const CEREMONY_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_PASSKEYS_PER_USER = 20;
const NAME_MAX = 60;
const TRANSPORTS = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

const UNAVAILABLE_MESSAGE = 'Passkey sign-in is not available on this server address.';
const LOGIN_FAILED_MESSAGE = 'Passkey sign-in failed. Try again or use your password.';

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function cleanName(value, fallback) {
  const name = String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
  return name || fallback;
}

function cleanTransports(list) {
  return Array.isArray(list) ? [...new Set(list.map(String).filter((t) => TRANSPORTS.has(t)))] : [];
}

function guessDeviceName(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (/iphone|ipad/i.test(ua)) return 'iPhone / iPad';
  if (/android/i.test(ua)) return 'Android phone';
  if (/windows/i.test(ua)) return 'Windows PC';
  if (/macintosh|mac os/i.test(ua)) return 'Mac';
  if (/linux/i.test(ua)) return 'Linux PC';
  return 'Passkey';
}

/** The challenge the browser signed, read from the response's clientDataJSON. */
function challengeFromResponse(response) {
  try {
    const raw = response && response.response && response.response.clientDataJSON;
    if (typeof raw !== 'string' || raw.length > 4096) return null;
    const data = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return typeof data.challenge === 'string' && data.challenge ? data.challenge : null;
  } catch {
    return null;
  }
}

function isCredentialResponse(response) {
  return Boolean(
    response &&
    typeof response === 'object' &&
    typeof response.id === 'string' &&
    response.id.length > 0 &&
    response.id.length <= 1024 &&
    (response.rawId === undefined || response.rawId === response.id) &&
    response.response &&
    typeof response.response === 'object'
  );
}

function publicPasskey(row) {
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    device_type: row.device_type || null,
    backed_up: row.backed_up === true,
    transports: Array.isArray(row.transports) ? row.transports : [],
  };
}

function registerPasskeyRoutes(app, pool, opts = {}) {
  const env = opts.env || process.env;
  const q = (sql, params) => pool.query(sql, params);

  const loginLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    // Per client IP. A whole factory can share one public IP at shift change, so this is
    // generous; per-user brute force is handled by loginLockout.
    max: opts.loginRateLimit || 60,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { ok: false, error: 'Too many passkey sign-in attempts. Please wait a few minutes.' },
  });

  function completeLogin(user, req, res, options) {
    const fn = opts.completeLogin || req.app.locals.completeVerifiedLogin;
    if (typeof fn !== 'function') throw new Error('login completion is not available');
    return fn(user, req, res, options);
  }

  function availableOr404(req, res) {
    const status = passkeyAvailability(req, env);
    if (!status.enabled) {
      res
        .status(404)
        .json({
          ok: false,
          code: 'PASSKEYS_UNAVAILABLE',
          reason: status.reason,
          error: UNAVAILABLE_MESSAGE,
        });
      return null;
    }
    return status.rp;
  }

  async function saveChallenge(
    challenge,
    purpose,
    { userId = null, userHandle = null, username = null } = {}
  ) {
    // Old rows go first, so the table only ever holds the last few minutes.
    await q('DELETE FROM webauthn_challenges WHERE expires_at < NOW()');
    await q(
      `INSERT INTO webauthn_challenges (challenge, purpose, user_id, user_handle, username, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' seconds')::interval)`,
      [challenge, purpose, userId, userHandle, username, String(CHALLENGE_TTL_SECONDS)]
    );
  }

  /** Consume (single use) the challenge this response signed. Null when unknown or expired. */
  async function takeChallenge(response, purpose) {
    const challenge = challengeFromResponse(response);
    if (!challenge) return null;
    const r = await q(
      `DELETE FROM webauthn_challenges
        WHERE challenge = $1 AND purpose = $2 AND expires_at > NOW()
        RETURNING challenge, user_id, user_handle, username`,
      [challenge, purpose]
    );
    return r.rows[0] || null;
  }

  function audit(req, username, action, detail) {
    const ip = String(req.ip || '').slice(0, 100);
    q(
      `INSERT INTO user_activity_log (username, role_code, app_id, action, page, ip_address, user_agent, created_at)
       VALUES ($1, $2, 'web', $3, $4, $5, $6, NOW())`,
      [
        username,
        (req.auth && req.auth.role) || '',
        action,
        String(detail || '').slice(0, 200),
        ip,
        String(req.headers['user-agent'] || '').slice(0, 500),
      ]
    ).catch(() => {});
  }

  // ---------------------------------------------------------------- login (public)

  app.get('/api/passkey-login/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const status = passkeyAvailability(req, env);
    res.json({ ok: true, enabled: status.enabled, reason: status.enabled ? null : status.reason });
  });

  app.post('/api/passkey-login/options', loginLimiter, async (req, res) => {
    const rp = availableOr404(req, res);
    if (!rp) return;
    try {
      const { generateAuthenticationOptions } = loadWebAuthnLib();
      const username = String((req.body && req.body.username) || '')
        .trim()
        .slice(0, 100);
      let allowCredentials = [];
      if (username) {
        // Username fallback (for authenticators without discoverable credentials). A
        // username with no passkeys gets the same usernameless options, so this does not
        // tell anyone which accounts have passkeys.
        const r = await q(
          `SELECT p.credential_id, p.transports
             FROM user_passkeys p
             JOIN users u ON u.id = p.user_id
            WHERE LOWER(u.username) = LOWER($1) AND COALESCE(u.is_active, TRUE) = TRUE`,
          [username]
        );
        allowCredentials = r.rows.map((row) => ({
          id: row.credential_id,
          transports: cleanTransports(row.transports),
        }));
      }
      const options = await generateAuthenticationOptions({
        rpID: rp.rpId,
        allowCredentials,
        userVerification: 'required',
        timeout: CEREMONY_TIMEOUT_MS,
      });
      await saveChallenge(options.challenge, 'login', {
        username: username ? username.toLowerCase() : null,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, options });
    } catch (e) {
      console.error('/api/passkey-login/options', e);
      sendServerError(res, e);
    }
  });

  app.post('/api/passkey-login/verify', loginLimiter, async (req, res) => {
    const rp = availableOr404(req, res);
    if (!rp) return;
    const response = req.body && req.body.response;
    const fail = (status = 401, error = LOGIN_FAILED_MESSAGE) =>
      res.status(status).json({ ok: false, error });
    try {
      if (!isCredentialResponse(response)) return fail(400, 'Invalid passkey response.');

      const challenge = await takeChallenge(response, 'login');
      if (!challenge) return fail(401, 'The passkey request expired. Please try again.');

      const r = await q(
        `SELECT p.id AS passkey_id, p.credential_id, p.public_key, p.counter, p.transports, p.user_handle,
                u.id, u.username, u.line, u.role_code, u.permissions, u.global_access
           FROM user_passkeys p
           JOIN users u ON u.id = p.user_id
          WHERE p.credential_id = $1 AND COALESCE(u.is_active, TRUE) = TRUE
          LIMIT 1`,
        [response.id]
      );
      const row = r.rows[0];
      // Unknown or removed passkey, or the user is inactive. The IP rate limit covers
      // guessing here (there is no username to lock).
      if (!row) return fail();

      // Options asked for one user's passkeys: the passkey must be one of them.
      if (challenge.username && challenge.username !== String(row.username).toLowerCase())
        return fail();
      const userHandle = response.response.userHandle;
      if (userHandle && userHandle !== row.user_handle) return fail();

      const lockMsg = lockout.checkBruteForce(row.username, req.ip);
      if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });

      const { verifyAuthenticationResponse } = loadWebAuthnLib();
      let result;
      try {
        result = await verifyAuthenticationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: rp.origins,
          expectedRPID: rp.rpId,
          credential: {
            id: row.credential_id,
            publicKey: new Uint8Array(row.public_key),
            counter: Number(row.counter) || 0,
            transports: cleanTransports(row.transports),
          },
          requireUserVerification: true,
        });
      } catch (err) {
        // Bad signature, wrong origin / RP ID, counter went backwards (cloned key), ...
        console.warn(`[Passkeys] sign-in rejected for "${row.username}": ${err.message}`);
        result = { verified: false };
      }
      if (!result || !result.verified) {
        lockout.recordLoginFailure(row.username, req.ip);
        return fail();
      }

      const info = result.authenticationInfo || {};
      await q(
        `UPDATE user_passkeys
            SET counter = $2, last_used_at = NOW(), backed_up = COALESCE($3, backed_up)
          WHERE id = $1`,
        [
          row.passkey_id,
          Number(info.newCounter) || 0,
          typeof info.credentialBackedUp === 'boolean' ? info.credentialBackedUp : null,
        ]
      );
      lockout.clearLoginFailures(row.username, req.ip);

      // A passkey is strong authentication on its own: it is something the user has
      // (the device) unlocked with something they are or know (biometric / device PIN,
      // userVerification: 'required'). If TOTP 2FA is added later, do NOT ask for a code
      // after a passkey login; the 2FA step belongs to the password path in /api/login.
      const user = {
        id: row.id,
        username: row.username,
        line: row.line,
        role_code: row.role_code,
        permissions: row.permissions,
        global_access: row.global_access,
      };
      const requestedApp = String((req.body && req.body.requested_app) || '').trim();
      await completeLogin(user, req, res, { requestedApp, method: 'passkey' });
    } catch (e) {
      console.error('/api/passkey-login/verify', e);
      if (!res.headersSent) sendServerError(res, e);
    }
  });

  // ---------------------------------------------------------- own passkeys (session)

  app.post('/api/passkeys/register/options', async (req, res) => {
    if (!req.auth)
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    const rp = availableOr404(req, res);
    if (!rp) return;
    try {
      const password = String((req.body && req.body.password) || '');
      if (!password)
        return res.status(400).json({ ok: false, error: 'Enter your password to add a passkey.' });

      const lockMsg = lockout.checkBruteForce(req.auth.username, req.ip);
      if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });

      const ur = await q(
        `SELECT id, username, password FROM users
          WHERE id = $1 AND COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
        [req.auth.id]
      );
      const user = ur.rows[0];
      const hash = String((user && user.password) || '');
      const valid = hash.startsWith('$2') ? await bcrypt.compare(password, hash) : false;
      if (!valid) {
        lockout.recordLoginFailure(req.auth.username, req.ip);
        return res.status(401).json({ ok: false, error: 'Wrong password.' });
      }
      lockout.clearLoginFailures(req.auth.username, req.ip);

      const existing = await q(
        'SELECT credential_id, transports, user_handle FROM user_passkeys WHERE user_id = $1 ORDER BY id',
        [user.id]
      );
      if (existing.rows.length >= MAX_PASSKEYS_PER_USER) {
        return res
          .status(400)
          .json({
            ok: false,
            error: `You already have ${MAX_PASSKEYS_PER_USER} passkeys. Remove one first.`,
          });
      }
      // One WebAuthn user id per account, so a device replaces (not duplicates) its passkey.
      const userHandle =
        (existing.rows[0] && existing.rows[0].user_handle) || b64url(crypto.randomBytes(32));

      const { generateRegistrationOptions } = loadWebAuthnLib();
      const options = await generateRegistrationOptions({
        rpName: rp.rpName,
        rpID: rp.rpId,
        userName: user.username,
        userDisplayName: user.username,
        userID: new Uint8Array(Buffer.from(userHandle, 'base64url')),
        attestationType: 'none',
        timeout: CEREMONY_TIMEOUT_MS,
        excludeCredentials: existing.rows.map((row) => ({
          id: row.credential_id,
          transports: cleanTransports(row.transports),
        })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      });
      await saveChallenge(options.challenge, 'register', { userId: user.id, userHandle });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, options, suggestedName: guessDeviceName(req) });
    } catch (e) {
      console.error('/api/passkeys/register/options', e);
      sendServerError(res, e);
    }
  });

  app.post('/api/passkeys/register/verify', async (req, res) => {
    if (!req.auth)
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    const rp = availableOr404(req, res);
    if (!rp) return;
    const response = req.body && req.body.response;
    try {
      if (!isCredentialResponse(response))
        return res.status(400).json({ ok: false, error: 'Invalid passkey response.' });
      const challenge = await takeChallenge(response, 'register');
      if (!challenge || Number(challenge.user_id) !== Number(req.auth.id)) {
        return res
          .status(400)
          .json({ ok: false, error: 'The passkey request expired. Please start again.' });
      }

      const { verifyRegistrationResponse } = loadWebAuthnLib();
      let result;
      try {
        result = await verifyRegistrationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: rp.origins,
          expectedRPID: rp.rpId,
          requireUserVerification: true,
        });
      } catch (err) {
        console.warn(`[Passkeys] registration rejected for "${req.auth.username}": ${err.message}`);
        result = { verified: false };
      }
      if (!result || !result.verified || !result.registrationInfo) {
        return res.status(400).json({ ok: false, error: 'The passkey could not be verified.' });
      }

      const info = result.registrationInfo;
      const cred = info.credential;
      const transports = cleanTransports(cred.transports || response.response.transports);
      const name = cleanName(req.body && req.body.name, guessDeviceName(req));
      let inserted;
      try {
        inserted = await q(
          `INSERT INTO user_passkeys
             (user_id, username, credential_id, public_key, counter, transports, user_handle,
              device_type, backed_up, aaguid, name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, name, created_at, last_used_at, device_type, backed_up, transports`,
          [
            req.auth.id,
            req.auth.username,
            cred.id,
            Buffer.from(cred.publicKey),
            Number(cred.counter) || 0,
            transports,
            challenge.user_handle,
            info.credentialDeviceType || null,
            info.credentialBackedUp === true,
            info.aaguid || null,
            name,
          ]
        );
      } catch (err) {
        if (err && err.code === '23505')
          return res.status(409).json({ ok: false, error: 'This passkey is already registered.' });
        throw err;
      }
      audit(req, req.auth.username, 'passkey_added', name);
      res.json({ ok: true, passkey: publicPasskey(inserted.rows[0]) });
    } catch (e) {
      console.error('/api/passkeys/register/verify', e);
      sendServerError(res, e);
    }
  });

  app.get('/api/passkeys', async (req, res) => {
    if (!req.auth)
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    try {
      const r = await q(
        `SELECT id, name, created_at, last_used_at, device_type, backed_up, transports
           FROM user_passkeys WHERE user_id = $1 ORDER BY created_at, id`,
        [req.auth.id]
      );
      const status = passkeyAvailability(req, env);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        enabled: status.enabled,
        reason: status.enabled ? null : status.reason,
        data: r.rows.map(publicPasskey),
      });
    } catch (e) {
      console.error('/api/passkeys', e);
      sendServerError(res, e);
    }
  });

  function parseId(value) {
    const id = Number.parseInt(String(value), 10);
    return Number.isSafeInteger(id) && id > 0 && String(id) === String(value) ? id : null;
  }

  app.patch('/api/passkeys/:id', async (req, res) => {
    if (!req.auth)
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    const id = parseId(req.params.id);
    const name = cleanName(req.body && req.body.name, '');
    if (!id) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
    if (!name) return res.status(400).json({ ok: false, error: 'Enter a name.' });
    try {
      const r = await q(
        `UPDATE user_passkeys SET name = $3 WHERE id = $1 AND user_id = $2
         RETURNING id, name, created_at, last_used_at, device_type, backed_up, transports`,
        [id, req.auth.id, name]
      );
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
      res.json({ ok: true, passkey: publicPasskey(r.rows[0]) });
    } catch (e) {
      console.error('PATCH /api/passkeys/:id', e);
      sendServerError(res, e);
    }
  });

  app.delete('/api/passkeys/:id', async (req, res) => {
    if (!req.auth)
      return res
        .status(401)
        .json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
    try {
      const r = await q('DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2 RETURNING name', [
        id,
        req.auth.id,
      ]);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
      audit(req, req.auth.username, 'passkey_removed', r.rows[0].name);
      res.json({ ok: true });
    } catch (e) {
      console.error('DELETE /api/passkeys/:id', e);
      sendServerError(res, e);
    }
  });

  // ------------------------------------------------------------- superadmin

  function requireSuperadmin(req, res) {
    if (!req.auth) {
      res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', error: 'Please log in again.' });
      return false;
    }
    if (!isSuperadmin(req.auth)) {
      res
        .status(403)
        .json({ ok: false, code: 'FORBIDDEN', error: 'This action needs Superadmin.' });
      return false;
    }
    return true;
  }

  app.get('/api/passkeys/admin/users/:username', async (req, res) => {
    if (!requireSuperadmin(req, res)) return;
    try {
      const r = await q(
        `SELECT id, username, name, created_at, last_used_at, device_type, backed_up, transports
           FROM user_passkeys WHERE LOWER(username) = LOWER($1) ORDER BY created_at, id`,
        [String(req.params.username || '')]
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        data: r.rows.map((row) => ({ ...publicPasskey(row), username: row.username })),
      });
    } catch (e) {
      console.error('/api/passkeys/admin/users', e);
      sendServerError(res, e);
    }
  });

  app.delete('/api/passkeys/admin/users/:username', async (req, res) => {
    if (!requireSuperadmin(req, res)) return;
    try {
      const target = String(req.params.username || '');
      const r = await q(
        'DELETE FROM user_passkeys WHERE LOWER(username) = LOWER($1) RETURNING id',
        [target]
      );
      if (r.rows.length)
        audit(req, req.auth.username, 'passkey_admin_removed', `${target}: all (${r.rows.length})`);
      res.json({ ok: true, removed: r.rows.length });
    } catch (e) {
      console.error('DELETE /api/passkeys/admin/users', e);
      sendServerError(res, e);
    }
  });

  app.delete('/api/passkeys/admin/:id', async (req, res) => {
    if (!requireSuperadmin(req, res)) return;
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
    try {
      const r = await q('DELETE FROM user_passkeys WHERE id = $1 RETURNING username, name', [id]);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Passkey not found.' });
      audit(
        req,
        req.auth.username,
        'passkey_admin_removed',
        `${r.rows[0].username}: ${r.rows[0].name}`
      );
      res.json({ ok: true });
    } catch (e) {
      console.error('DELETE /api/passkeys/admin/:id', e);
      sendServerError(res, e);
    }
  });
}

module.exports = {
  registerPasskeyRoutes,
  __test: { challengeFromResponse, cleanName, cleanTransports },
};
