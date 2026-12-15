'use strict';

// Passkey (WebAuthn) sign-in: src/modules/passkeys. The cryptographic checks are
// @simplewebauthn/server's job and are mocked here; these tests cover the flows around
// them (challenges, session cookie, counter, lockout, own-passkeys-only, superadmin).

jest.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: jest.fn(),
  verifyRegistrationResponse: jest.fn(),
  generateAuthenticationOptions: jest.fn(),
  verifyAuthenticationResponse: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const webauthn = require('@simplewebauthn/server');

const HOST = 'jms.example.com';
const ORIGIN = `https://${HOST}`;
const ENV = { WEBAUTHN_RP_ID: HOST, WEBAUTHN_ORIGINS: ORIGIN };
const PASSWORD = 'correct horse battery';

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

// ---------------------------------------------------------------- fake database

function makeDb() {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  const db = {
    users: [
      {
        id: 1,
        username: 'alice',
        password: hash,
        line: 'L1',
        role_code: 'operator',
        permissions: {},
        global_access: false,
        is_active: true,
        logout_all_after: null,
      },
      {
        id: 2,
        username: 'bob',
        password: hash,
        line: 'L2',
        role_code: 'operator',
        permissions: {},
        global_access: false,
        is_active: true,
        logout_all_after: null,
      },
      {
        id: 3,
        username: 'root',
        password: hash,
        line: null,
        role_code: 'superadmin',
        permissions: {},
        global_access: true,
        is_active: true,
        logout_all_after: null,
      },
      {
        id: 4,
        username: 'gone',
        password: hash,
        line: null,
        role_code: 'operator',
        permissions: {},
        global_access: false,
        is_active: false,
        logout_all_after: null,
      },
    ],
    passkeys: [],
    challenges: [],
    activity: [],
    nextPasskeyId: 100,
  };
  const user = (id) => db.users.find((u) => u.id === Number(id));
  const activeUser = (id) => {
    const u = user(id);
    return u && u.is_active !== false ? u : null;
  };
  const rows = (r) => ({ rows: r, rowCount: r.length });
  const now = () => Date.now();

  const pool = {
    db,
    query: jest.fn(async (sql, params = []) => {
      const text = String(sql).replace(/\s+/g, ' ').trim();

      // auth.js session lookup
      if (text.includes('FROM users WHERE username = $1')) {
        const u = db.users.find((x) => x.username === params[0]);
        return rows(u ? [{ ...u }] : []);
      }
      // register options: password check
      if (text.startsWith('SELECT id, username, password FROM users')) {
        const u = activeUser(params[0]);
        return rows(u ? [{ id: u.id, username: u.username, password: u.password }] : []);
      }

      // challenges
      if (text.startsWith('DELETE FROM webauthn_challenges WHERE expires_at < NOW()')) {
        db.challenges = db.challenges.filter((c) => c.expires_at >= now());
        return rows([]);
      }
      if (text.startsWith('INSERT INTO webauthn_challenges')) {
        const [challenge, purpose, user_id, user_handle, username, seconds] = params;
        db.challenges.push({
          challenge,
          purpose,
          user_id,
          user_handle,
          username,
          expires_at: now() + Number(seconds) * 1000,
        });
        return rows([]);
      }
      if (text.startsWith('DELETE FROM webauthn_challenges WHERE challenge = $1')) {
        const i = db.challenges.findIndex(
          (c) => c.challenge === params[0] && c.purpose === params[1] && c.expires_at > now()
        );
        if (i < 0) return rows([]);
        const [c] = db.challenges.splice(i, 1);
        return rows([c]);
      }

      // passkeys
      if (
        text.startsWith('SELECT p.credential_id, p.transports FROM user_passkeys p JOIN users u')
      ) {
        const u = db.users.find(
          (x) =>
            x.username.toLowerCase() === String(params[0]).toLowerCase() && x.is_active !== false
        );
        return rows(
          u
            ? db.passkeys
                .filter((p) => p.user_id === u.id)
                .map((p) => ({ credential_id: p.credential_id, transports: p.transports }))
            : []
        );
      }
      if (text.startsWith('SELECT p.id AS passkey_id')) {
        const p = db.passkeys.find((x) => x.credential_id === params[0]);
        const u = p && activeUser(p.user_id);
        if (!p || !u) return rows([]);
        return rows([
          {
            passkey_id: p.id,
            credential_id: p.credential_id,
            public_key: p.public_key,
            counter: String(p.counter),
            transports: p.transports,
            user_handle: p.user_handle,
            id: u.id,
            username: u.username,
            line: u.line,
            role_code: u.role_code,
            permissions: u.permissions,
            global_access: u.global_access,
          },
        ]);
      }
      if (text.startsWith('UPDATE user_passkeys SET counter = $2')) {
        const p = db.passkeys.find((x) => x.id === params[0]);
        if (p) {
          p.counter = params[1];
          p.last_used_at = new Date();
          if (params[2] !== null) p.backed_up = params[2];
        }
        return rows([]);
      }
      if (
        text.startsWith(
          'SELECT credential_id, transports, user_handle FROM user_passkeys WHERE user_id = $1'
        )
      ) {
        return rows(
          db.passkeys
            .filter((p) => p.user_id === params[0])
            .map((p) => ({
              credential_id: p.credential_id,
              transports: p.transports,
              user_handle: p.user_handle,
            }))
        );
      }
      if (text.startsWith('INSERT INTO user_passkeys')) {
        const [
          user_id,
          username,
          credential_id,
          public_key,
          counter,
          transports,
          user_handle,
          device_type,
          backed_up,
          aaguid,
          name,
        ] = params;
        if (db.passkeys.some((p) => p.credential_id === credential_id)) {
          const err = new Error('duplicate key');
          err.code = '23505';
          throw err;
        }
        const row = {
          id: db.nextPasskeyId++,
          user_id,
          username,
          credential_id,
          public_key,
          counter,
          transports,
          user_handle,
          device_type,
          backed_up,
          aaguid,
          name,
          created_at: new Date(),
          last_used_at: null,
        };
        db.passkeys.push(row);
        return rows([row]);
      }
      if (
        text.startsWith(
          'SELECT id, name, created_at, last_used_at, device_type, backed_up, transports FROM user_passkeys WHERE user_id = $1'
        )
      ) {
        return rows(db.passkeys.filter((p) => p.user_id === params[0]));
      }
      if (text.startsWith('UPDATE user_passkeys SET name = $3')) {
        const p = db.passkeys.find((x) => x.id === params[0] && x.user_id === params[1]);
        if (!p) return rows([]);
        p.name = params[2];
        return rows([p]);
      }
      if (text.startsWith('DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2')) {
        const p = db.passkeys.find((x) => x.id === params[0] && x.user_id === params[1]);
        if (!p) return rows([]);
        db.passkeys = db.passkeys.filter((x) => x !== p);
        return rows([p]);
      }
      if (text.startsWith('SELECT id, username, name, created_at')) {
        return rows(
          db.passkeys.filter((p) => p.username.toLowerCase() === String(params[0]).toLowerCase())
        );
      }
      if (text.startsWith('DELETE FROM user_passkeys WHERE LOWER(username) = LOWER($1)')) {
        const gone = db.passkeys.filter(
          (p) => p.username.toLowerCase() === String(params[0]).toLowerCase()
        );
        db.passkeys = db.passkeys.filter((p) => !gone.includes(p));
        return rows(gone);
      }
      if (text.startsWith('DELETE FROM user_passkeys WHERE id = $1 RETURNING')) {
        const p = db.passkeys.find((x) => x.id === params[0]);
        if (!p) return rows([]);
        db.passkeys = db.passkeys.filter((x) => x !== p);
        return rows([p]);
      }

      if (text.startsWith('INSERT INTO user_activity_log')) {
        db.activity.push(params);
        return rows([]);
      }
      throw new Error(`unexpected SQL in test: ${text}`);
    }),
  };
  return pool;
}

function addPasskey(pool, userId, overrides = {}) {
  const u = pool.db.users.find((x) => x.id === userId);
  const row = {
    id: pool.db.nextPasskeyId++,
    user_id: userId,
    username: u.username,
    credential_id: `cred-${userId}-${pool.db.passkeys.length}`,
    public_key: Buffer.from([1, 2, 3, 4]),
    counter: 5,
    transports: ['internal'],
    user_handle: b64url(`handle-${userId}`),
    device_type: 'multiDevice',
    backed_up: true,
    aaguid: null,
    name: 'Phone',
    created_at: new Date(),
    last_used_at: null,
    ...overrides,
  };
  pool.db.passkeys.push(row);
  return row;
}

// ---------------------------------------------------------------- app

function loadModules() {
  jest.resetModules();
  jest.doMock('@simplewebauthn/server', () => webauthn);
  const auth = require('../src/app/auth');
  const guards = require('../src/app/routeGuards');
  const lockout = require('../src/app/loginLockout');
  const config = require('../src/modules/passkeys/passkeyConfig');
  const { registerPasskeyRoutes } = require('../src/modules/passkeys/registerPasskeyRoutes');
  auth.__test.resetForTests();
  lockout._resetForTests();
  config.__test.reset();
  return { auth, guards, registerPasskeyRoutes };
}

function buildApp(pool, { env = ENV } = {}) {
  const { auth, guards, registerPasskeyRoutes } = loadModules();
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api', auth.createAuthMiddleware(pool));
  app.use(guards.routeGuardMiddleware);
  const completeLogin = jest.fn(async (user, req, res, options) => {
    await auth.issueSession(pool, req, res, user);
    res.json({ ok: true, data: user, factories: [], method: options.method });
    return true;
  });
  // Test-only sign-in helper. Rate-limited like the real login routes (generously,
  // so tests never hit it) to keep the pattern consistent.
  const { rateLimit } = require('express-rate-limit');
  const testLoginLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10000 });
  app.post('/test/login-as/:id', testLoginLimiter, async (req, res) => {
    await auth.issueSession(
      pool,
      req,
      res,
      pool.db.users.find((u) => u.id === Number(req.params.id))
    );
    res.json({ ok: true });
  });
  registerPasskeyRoutes(app, pool, { env, completeLogin });
  return { app, completeLogin };
}

// HTTPS request on the configured host (as Traefik would forward it).
function secure(agentCall) {
  return agentCall.set('Host', HOST).set('X-Forwarded-Proto', 'https');
}

async function cookieFor(app, userId) {
  const res = await secure(request(app).post(`/test/login-as/${userId}`));
  return (res.headers['set-cookie'] || []).find((c) => c.startsWith('jms_session=')).split(';')[0];
}

function assertion(credentialId, challenge, extra = {}) {
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64url(JSON.stringify({ type: 'webauthn.get', challenge, origin: ORIGIN })),
      authenticatorData: 'AAAA',
      signature: 'BBBB',
      ...extra,
    },
  };
}

function attestation(credentialId, challenge) {
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64url(
        JSON.stringify({ type: 'webauthn.create', challenge, origin: ORIGIN })
      ),
      attestationObject: 'CCCC',
      transports: ['internal', 'hybrid', 'bogus'],
    },
  };
}

let challengeSeq = 0;
const originalSecret = process.env.JWT_SECRET;

beforeEach(() => {
  process.env.JWT_SECRET = 'passkey-test-secret';
  jest.clearAllMocks();
  webauthn.generateAuthenticationOptions.mockImplementation(async (o) => ({
    challenge: `login-chal-${++challengeSeq}`,
    rpId: o.rpID,
    allowCredentials: o.allowCredentials,
    userVerification: o.userVerification,
    timeout: o.timeout,
  }));
  webauthn.generateRegistrationOptions.mockImplementation(async (o) => ({
    challenge: `reg-chal-${++challengeSeq}`,
    rp: { id: o.rpID, name: o.rpName },
    user: { id: b64url(o.userID), name: o.userName, displayName: o.userDisplayName },
    excludeCredentials: o.excludeCredentials,
    authenticatorSelection: o.authenticatorSelection,
  }));
  webauthn.verifyAuthenticationResponse.mockResolvedValue({
    verified: true,
    authenticationInfo: { newCounter: 9, credentialBackedUp: true },
  });
  webauthn.verifyRegistrationResponse.mockImplementation(async ({ response }) => ({
    verified: true,
    registrationInfo: {
      credential: {
        id: response.id,
        publicKey: new Uint8Array([9, 8, 7]),
        counter: 0,
        transports: undefined,
      },
      credentialDeviceType: 'multiDevice',
      credentialBackedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
    },
  }));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  console.warn.mockRestore();
});

afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

// ---------------------------------------------------------------- tests

describe('availability', () => {
  it('is enabled on the configured HTTPS host', async () => {
    const { app } = buildApp(makeDb());
    const res = await secure(request(app).get('/api/passkey-login/status'));
    expect(res.body).toEqual({ ok: true, enabled: true, reason: null });
  });

  it('hides itself on a plain-HTTP LAN IP (LOCAL factory server)', async () => {
    const { app } = buildApp(makeDb(), { env: {} });
    const res = await request(app)
      .get('/api/passkey-login/status')
      .set('Host', '192.168.1.20:3000');
    expect(res.body.enabled).toBe(false);
    expect(res.body.reason).toBe('ip-host');
    const opts = await request(app)
      .post('/api/passkey-login/options')
      .set('Host', '192.168.1.20:3000')
      .send({});
    expect(opts.status).toBe(404);
    expect(opts.body.code).toBe('PASSKEYS_UNAVAILABLE');
  });

  it('is off over plain HTTP on a hostname, and when PASSKEYS_ENABLED=0', async () => {
    const { app } = buildApp(makeDb());
    expect(
      (await request(app).get('/api/passkey-login/status').set('Host', HOST)).body.reason
    ).toBe('insecure');
    const off = buildApp(makeDb(), { env: { ...ENV, PASSKEYS_ENABLED: '0' } }).app;
    expect((await secure(request(off).get('/api/passkey-login/status'))).body.reason).toBe(
      'disabled'
    );
  });

  it('derives the RP ID from the request host when WEBAUTHN_RP_ID is unset (with a warning)', async () => {
    const pool = makeDb();
    const { app } = buildApp(pool, { env: {} });
    const res = await secure(request(app).post('/api/passkey-login/options').send({}));
    expect(res.status).toBe(200);
    expect(webauthn.generateAuthenticationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ rpID: HOST })
    );
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('WEBAUTHN_RP_ID is not set'));
  });

  it('refuses a host that is not the configured RP ID', async () => {
    const { app } = buildApp(makeDb());
    const res = await request(app)
      .get('/api/passkey-login/status')
      .set('Host', 'evil.example.net')
      .set('X-Forwarded-Proto', 'https');
    expect(res.body.reason).toBe('host-mismatch');
  });
});

describe('passkey login', () => {
  it('gives usernameless options and stores a single-use challenge', async () => {
    const pool = makeDb();
    const { app } = buildApp(pool);
    const res = await secure(request(app).post('/api/passkey-login/options').send({}));
    expect(res.status).toBe(200);
    expect(res.body.options.allowCredentials).toEqual([]);
    expect(res.body.options.userVerification).toBe('required');
    expect(pool.db.challenges).toHaveLength(1);
    expect(pool.db.challenges[0]).toMatchObject({ purpose: 'login', username: null });
  });

  it("lists only that user's passkeys when a username is given", async () => {
    const pool = makeDb();
    const mine = addPasskey(pool, 1);
    addPasskey(pool, 2);
    const { app } = buildApp(pool);
    const res = await secure(
      request(app).post('/api/passkey-login/options').send({ username: 'Alice' })
    );
    expect(res.body.options.allowCredentials).toEqual([
      { id: mine.credential_id, transports: ['internal'] },
    ]);
    expect(pool.db.challenges[0].username).toBe('alice');
  });

  it('verifies, sets the jms_session cookie and updates the counter', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const { app, completeLogin } = buildApp(pool);
    const { body } = await secure(request(app).post('/api/passkey-login/options').send({}));

    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({
          response: assertion(pk.credential_id, body.options.challenge, {
            userHandle: pk.user_handle,
          }),
          requested_app: 'dpr',
        })
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.username).toBe('alice');
    expect((res.headers['set-cookie'] || []).some((c) => c.startsWith('jms_session='))).toBe(true);

    expect(webauthn.verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: body.options.challenge,
        expectedOrigin: [ORIGIN],
        expectedRPID: HOST,
        requireUserVerification: true,
        credential: expect.objectContaining({
          id: pk.credential_id,
          counter: 5,
          transports: ['internal'],
        }),
      })
    );
    expect(completeLogin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, username: 'alice' }),
      expect.anything(),
      expect.anything(),
      { requestedApp: 'dpr', method: 'passkey' }
    );
    expect(pk.counter).toBe(9);
    expect(pk.last_used_at).toBeInstanceOf(Date);
    expect(pool.db.challenges).toHaveLength(0);

    // The new cookie is a real session.
    const cookie = res.headers['set-cookie']
      .find((c) => c.startsWith('jms_session='))
      .split(';')[0];
    const list = await secure(request(app).get('/api/passkeys').set('Cookie', cookie));
    expect(list.status).toBe(200);
  });

  it('answers 401 without a cookie when the signature does not verify', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const { app, completeLogin } = buildApp(pool);
    webauthn.verifyAuthenticationResponse.mockResolvedValueOnce({ verified: false });
    const { body } = await secure(request(app).post('/api/passkey-login/options').send({}));
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(pk.credential_id, body.options.challenge) })
    );
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(completeLogin).not.toHaveBeenCalled();
    expect(pk.counter).toBe(5);
  });

  it('answers 401 when the library rejects (e.g. counter went backwards)', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const { app } = buildApp(pool);
    webauthn.verifyAuthenticationResponse.mockRejectedValueOnce(
      new Error('Response counter value 3 was lower than expected 5')
    );
    const { body } = await secure(request(app).post('/api/passkey-login/options').send({}));
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(pk.credential_id, body.options.challenge) })
    );
    expect(res.status).toBe(401);
  });

  it('answers 401 for an unknown passkey, an inactive user, or a reused challenge', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const inactive = addPasskey(pool, 4);
    const { app } = buildApp(pool);

    let opt = await secure(request(app).post('/api/passkey-login/options').send({}));
    expect(
      (
        await secure(
          request(app)
            .post('/api/passkey-login/verify')
            .send({ response: assertion('nope', opt.body.options.challenge) })
        )
      ).status
    ).toBe(401);

    opt = await secure(request(app).post('/api/passkey-login/options').send({}));
    expect(
      (
        await secure(
          request(app)
            .post('/api/passkey-login/verify')
            .send({ response: assertion(inactive.credential_id, opt.body.options.challenge) })
        )
      ).status
    ).toBe(401);

    opt = await secure(request(app).post('/api/passkey-login/options').send({}));
    const first = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(pk.credential_id, opt.body.options.challenge) })
    );
    expect(first.status).toBe(200);
    const replay = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(pk.credential_id, opt.body.options.challenge) })
    );
    expect(replay.status).toBe(401);
    expect(webauthn.verifyAuthenticationResponse).toHaveBeenCalledTimes(1);
  });

  it('refuses a passkey of another user than the one the options were for', async () => {
    const pool = makeDb();
    const bobs = addPasskey(pool, 2);
    const { app } = buildApp(pool);
    const opt = await secure(
      request(app).post('/api/passkey-login/options').send({ username: 'alice' })
    );
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(bobs.credential_id, opt.body.options.challenge) })
    );
    expect(res.status).toBe(401);
    expect(webauthn.verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('refuses a userHandle that does not belong to the passkey', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const { app } = buildApp(pool);
    const opt = await secure(request(app).post('/api/passkey-login/options').send({}));
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({
          response: assertion(pk.credential_id, opt.body.options.challenge, {
            userHandle: b64url('someone-else'),
          }),
        })
    );
    expect(res.status).toBe(401);
  });

  it('locks the account on this IP after 5 failed passkey sign-ins', async () => {
    const pool = makeDb();
    const pk = addPasskey(pool, 1);
    const { app } = buildApp(pool);
    webauthn.verifyAuthenticationResponse.mockResolvedValue({ verified: false });
    for (let i = 0; i < 5; i++) {
      const opt = await secure(request(app).post('/api/passkey-login/options').send({}));
      const res = await secure(
        request(app)
          .post('/api/passkey-login/verify')
          .send({ response: assertion(pk.credential_id, opt.body.options.challenge) })
      );
      expect(res.status).toBe(401);
    }
    webauthn.verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 10 },
    });
    const opt = await secure(request(app).post('/api/passkey-login/options').send({}));
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: assertion(pk.credential_id, opt.body.options.challenge) })
    );
    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/Too many failed attempts/);
  });

  it('rejects a malformed response with 400', async () => {
    const { app } = buildApp(makeDb());
    const res = await secure(
      request(app)
        .post('/api/passkey-login/verify')
        .send({ response: { id: 'a', rawId: 'b', response: {} } })
    );
    expect(res.status).toBe(400);
  });
});

describe('adding a passkey', () => {
  it('needs a login session', async () => {
    const { app } = buildApp(makeDb());
    const res = await secure(
      request(app).post('/api/passkeys/register/options').send({ password: PASSWORD })
    );
    expect(res.status).toBe(401);
  });

  it('needs the current password re-entered', async () => {
    const pool = makeDb();
    const { app } = buildApp(pool);
    const cookie = await cookieFor(app, 1);
    expect(
      (
        await secure(
          request(app).post('/api/passkeys/register/options').set('Cookie', cookie).send({})
        )
      ).status
    ).toBe(400);
    const wrong = await secure(
      request(app)
        .post('/api/passkeys/register/options')
        .set('Cookie', cookie)
        .send({ password: 'wrong' })
    );
    expect(wrong.status).toBe(401);
    expect(pool.db.challenges).toHaveLength(0);
  });

  it('registers a passkey for the logged-in user', async () => {
    const pool = makeDb();
    const existing = addPasskey(pool, 1);
    const { app } = buildApp(pool);
    const cookie = await cookieFor(app, 1);

    const opt = await secure(
      request(app)
        .post('/api/passkeys/register/options')
        .set('Cookie', cookie)
        .send({ password: PASSWORD })
    );
    expect(opt.status).toBe(200);
    expect(webauthn.generateRegistrationOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        rpID: HOST,
        userName: 'alice',
        attestationType: 'none',
        excludeCredentials: [{ id: existing.credential_id, transports: ['internal'] }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      })
    );
    // Same WebAuthn user id as the existing passkey.
    expect(opt.body.options.user.id).toBe(existing.user_handle);

    const res = await secure(
      request(app)
        .post('/api/passkeys/register/verify')
        .set('Cookie', cookie)
        .send({
          response: attestation('new-cred', opt.body.options.challenge),
          name: '  My   phone ',
        })
    );
    expect(res.status).toBe(200);
    expect(res.body.passkey).toMatchObject({
      name: 'My phone',
      backed_up: true,
      transports: ['internal', 'hybrid'],
    });
    expect(webauthn.verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: opt.body.options.challenge,
        expectedOrigin: [ORIGIN],
        expectedRPID: HOST,
        requireUserVerification: true,
      })
    );
    const saved = pool.db.passkeys.find((p) => p.credential_id === 'new-cred');
    expect(saved).toMatchObject({
      user_id: 1,
      username: 'alice',
      counter: 0,
      user_handle: existing.user_handle,
    });
    expect(Buffer.isBuffer(saved.public_key)).toBe(true);
    expect(pool.db.activity.some((a) => a[2] === 'passkey_added')).toBe(true);
  });

  it('will not finish a registration started by another user', async () => {
    const pool = makeDb();
    const { app } = buildApp(pool);
    const alice = await cookieFor(app, 1);
    const bob = await cookieFor(app, 2);
    const opt = await secure(
      request(app)
        .post('/api/passkeys/register/options')
        .set('Cookie', alice)
        .send({ password: PASSWORD })
    );
    const res = await secure(
      request(app)
        .post('/api/passkeys/register/verify')
        .set('Cookie', bob)
        .send({ response: attestation('bob-cred', opt.body.options.challenge) })
    );
    expect(res.status).toBe(400);
    expect(pool.db.passkeys).toHaveLength(0);
  });

  it('does not store a passkey that fails verification', async () => {
    const pool = makeDb();
    const { app } = buildApp(pool);
    const cookie = await cookieFor(app, 1);
    webauthn.verifyRegistrationResponse.mockResolvedValueOnce({ verified: false });
    const opt = await secure(
      request(app)
        .post('/api/passkeys/register/options')
        .set('Cookie', cookie)
        .send({ password: PASSWORD })
    );
    const res = await secure(
      request(app)
        .post('/api/passkeys/register/verify')
        .set('Cookie', cookie)
        .send({ response: attestation('x', opt.body.options.challenge) })
    );
    expect(res.status).toBe(400);
    expect(pool.db.passkeys).toHaveLength(0);
  });
});

describe('managing own passkeys', () => {
  it('lists, renames and deletes only your own passkeys', async () => {
    const pool = makeDb();
    const mine = addPasskey(pool, 1);
    const bobs = addPasskey(pool, 2);
    const { app } = buildApp(pool);
    const cookie = await cookieFor(app, 1);

    const list = await secure(request(app).get('/api/passkeys').set('Cookie', cookie));
    expect(list.body.data.map((p) => p.id)).toEqual([mine.id]);
    expect(list.body.data[0]).not.toHaveProperty('public_key');
    expect(list.body.data[0]).not.toHaveProperty('credential_id');

    expect(
      (
        await secure(
          request(app)
            .patch(`/api/passkeys/${mine.id}`)
            .set('Cookie', cookie)
            .send({ name: 'Work PC' })
        )
      ).body.passkey.name
    ).toBe('Work PC');
    expect(
      (
        await secure(
          request(app)
            .patch(`/api/passkeys/${bobs.id}`)
            .set('Cookie', cookie)
            .send({ name: 'mine now' })
        )
      ).status
    ).toBe(404);
    expect(bobs.name).toBe('Phone');

    expect(
      (await secure(request(app).delete(`/api/passkeys/${bobs.id}`).set('Cookie', cookie))).status
    ).toBe(404);
    expect(pool.db.passkeys).toContain(bobs);
    expect(
      (await secure(request(app).delete(`/api/passkeys/${mine.id}`).set('Cookie', cookie))).status
    ).toBe(200);
    expect(pool.db.passkeys).toEqual([bobs]);
  });

  it('needs a session (route guard)', async () => {
    const { app } = buildApp(makeDb());
    expect((await secure(request(app).get('/api/passkeys'))).status).toBe(401);
    expect((await secure(request(app).delete('/api/passkeys/1'))).status).toBe(401);
  });
});

describe('superadmin', () => {
  it("can list and remove another user's passkeys; others cannot", async () => {
    const pool = makeDb();
    const a1 = addPasskey(pool, 1);
    addPasskey(pool, 1);
    const b1 = addPasskey(pool, 2);
    const { app } = buildApp(pool);
    const root = await cookieFor(app, 3);
    const bob = await cookieFor(app, 2);

    expect(
      (await secure(request(app).get('/api/passkeys/admin/users/alice').set('Cookie', bob))).status
    ).toBe(403);
    expect(
      (await secure(request(app).delete(`/api/passkeys/admin/${a1.id}`).set('Cookie', bob))).status
    ).toBe(403);

    const list = await secure(
      request(app).get('/api/passkeys/admin/users/alice').set('Cookie', root)
    );
    expect(list.body.data).toHaveLength(2);

    expect(
      (await secure(request(app).delete(`/api/passkeys/admin/${a1.id}`).set('Cookie', root))).status
    ).toBe(200);
    const all = await secure(
      request(app).delete('/api/passkeys/admin/users/alice').set('Cookie', root)
    );
    expect(all.body.removed).toBe(1);
    expect(pool.db.passkeys).toEqual([b1]);
  });
});

describe('session policy', () => {
  it('passkey sign-in is public; passkey management is not', () => {
    const { isPublicApi } = require('../src/app/sessionPolicy');
    expect(isPublicApi('/api/passkey-login/status')).toBe(true);
    expect(isPublicApi('/api/passkey-login/options')).toBe(true);
    expect(isPublicApi('/api/passkey-login/verify')).toBe(true);
    expect(isPublicApi('/api/passkeys')).toBe(false);
    expect(isPublicApi('/api/passkeys/register/options')).toBe(false);
    expect(isPublicApi('/api/passkey-login/other')).toBe(false);
  });
});

describe('helpers', () => {
  it('reads the challenge from clientDataJSON', () => {
    const { __test } = require('../src/modules/passkeys/registerPasskeyRoutes');
    expect(__test.challengeFromResponse(assertion('x', 'abc'))).toBe('abc');
    expect(__test.challengeFromResponse({ response: { clientDataJSON: 'not json' } })).toBeNull();
    expect(__test.challengeFromResponse(null)).toBeNull();
    expect(__test.cleanTransports(['usb', 'nope', 'usb'])).toEqual(['usb']);
    expect(__test.cleanName('a\u0000b', 'x')).toBe('a b');
  });
});

describe('sync', () => {
  it('passkey tables are never accepted from a factory server push', async () => {
    jest.resetModules();
    const sync = require('../services/sync.service');
    const pool = { query: jest.fn().mockResolvedValue({ rows: [] }), connect: jest.fn() };
    sync.__test.setRuntimeForTests({
      pool,
      SERVER_TYPE: 'MAIN',
      MAIN_SERVER_URL: '',
      LOCAL_FACTORY_ID: null,
      API_KEY: 'test-key',
    });
    const app = express().use(express.json()).use(sync.router);
    for (const table of ['user_passkeys', 'webauthn_challenges']) {
      const res = await request(app)
        .post('/push')
        .send({ apiKey: 'test-key', factoryId: 2, table, data: [{ id: 1 }] });
      expect(res.status).toBe(400);
    }
    expect(pool.query).not.toHaveBeenCalled();
  });
});
