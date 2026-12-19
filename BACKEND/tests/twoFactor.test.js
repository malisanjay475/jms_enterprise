'use strict';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');

const totp = require('../src/app/totp');

// ---------------------------------------------------------------------------
// TOTP math
// ---------------------------------------------------------------------------

describe('totp (RFC 6238 / RFC 4648)', () => {
  // RFC 6238 Appendix B: 8-digit codes; the seed differs per hash algorithm.
  const SEEDS = {
    sha1: Buffer.from('12345678901234567890', 'ascii'),
    sha256: Buffer.from('12345678901234567890123456789012', 'ascii'),
    sha512: Buffer.from(
      '1234567890123456789012345678901234567890123456789012345678901234',
      'ascii'
    ),
  };
  const VECTORS = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];

  it.each(VECTORS)('matches the RFC 6238 test vectors at T=%s', (t, sha1, sha256, sha512) => {
    const timeMs = t * 1000;
    expect(totp.generate(SEEDS.sha1, { timeMs, digits: 8, algorithm: 'sha1' })).toBe(sha1);
    expect(totp.generate(SEEDS.sha256, { timeMs, digits: 8, algorithm: 'sha256' })).toBe(sha256);
    expect(totp.generate(SEEDS.sha512, { timeMs, digits: 8, algorithm: 'sha512' })).toBe(sha512);
  });

  it('matches the RFC 4226 HOTP values (6 digits)', () => {
    const expected = [
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ];
    expected.forEach((code, counter) => expect(totp.hotp(SEEDS.sha1, counter)).toBe(code));
  });

  it('base32 encodes and decodes (RFC 4648 vectors, no padding)', () => {
    const cases = [
      ['', ''],
      ['f', 'MY'],
      ['fo', 'MZXQ'],
      ['foo', 'MZXW6'],
      ['foob', 'MZXW6YQ'],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI'],
    ];
    for (const [plain, enc] of cases) {
      expect(totp.base32Encode(Buffer.from(plain))).toBe(enc);
      expect(totp.base32Decode(enc).toString()).toBe(plain);
    }
    expect(totp.base32Decode('mzxw 6ytb-oi======').toString()).toBe('foobar');
    const secret = totp.generateSecret();
    expect(totp.base32Decode(totp.base32Encode(secret)).equals(secret)).toBe(true);
    expect(() => totp.base32Decode('MZ1')).toThrow();
  });

  it('accepts one step of drift either side, not two, and refuses used steps', () => {
    const secret = totp.generateSecret();
    const now = 1_700_000_000_000;
    const step = totp.timeStep(now);
    const at = (deltaSteps) => totp.generate(secret, { timeMs: now + deltaSteps * 30000 });
    expect(totp.verify(secret, at(0), { timeMs: now })).toBe(step);
    expect(totp.verify(secret, at(-1), { timeMs: now })).toBe(step - 1);
    expect(totp.verify(secret, at(1), { timeMs: now })).toBe(step + 1);
    expect(totp.verify(secret, at(2), { timeMs: now })).toBeNull();
    expect(totp.verify(secret, at(-2), { timeMs: now })).toBeNull();
    expect(totp.verify(secret, at(0), { timeMs: now, afterStep: step })).toBeNull();
    expect(totp.verify(secret, 'abcdef', { timeMs: now })).toBeNull();
    expect(totp.verify(secret, '', { timeMs: now })).toBeNull();
  });

  it('builds an otpauth URI authenticator apps understand', () => {
    const secret = Buffer.from('12345678901234567890');
    const uri = totp.otpauthUri({ secret, account: 'admin 1', issuer: 'JMS OCEAN' });
    expect(uri).toBe(
      'otpauth://totp/JMS%20OCEAN%3Aadmin%201?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&algorithm=SHA1&digits=6&period=30&issuer=JMS+OCEAN'
    );
  });

  it('makes recovery codes that normalise back to 10 characters', () => {
    const code = totp.generateRecoveryCode();
    expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(totp.normalizeRecoveryCode(` ${code.toUpperCase()} `)).toBe(code.replace('-', ''));
  });
});

// ---------------------------------------------------------------------------
// Login flow with a fake database
// ---------------------------------------------------------------------------

const PASSWORD = 'correct horse';
let PASSWORD_HASH;
beforeAll(async () => {
  PASSWORD_HASH = await bcrypt.hash(PASSWORD, 4);
});

function makeDb() {
  const users = new Map();
  const add = (id, username, role) =>
    users.set(id, {
      id,
      username,
      password: PASSWORD_HASH,
      line: '',
      role_code: role,
      permissions: {},
      global_access: false,
      is_active: true,
      logout_all_after: null,
      totp_secret: null,
      totp_enabled: false,
      totp_enabled_at: null,
      totp_last_step: null,
    });
  add(1, 'alice', 'operator');
  add(2, 'admin1', 'admin');
  add(3, 'root', 'superadmin');
  const codes = [];
  let codeId = 0;
  const byName = (name) => [...users.values()].find((u) => u.username === name);

  const query = jest.fn(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ');
    const one = (u) => ({ rows: u ? [{ ...u }] : [], rowCount: u ? 1 : 0 });
    if (text.includes('INSERT INTO user_activity_log')) return { rows: [], rowCount: 1 };
    if (text.includes('logout_all_after') && text.includes('FROM users'))
      return one(byName(params[0]));
    if (text.startsWith('SELECT') && text.includes('FROM users WHERE id = $1 AND username = $2')) {
      const u = users.get(Number(params[0]));
      return one(u && u.username === params[1] ? u : null);
    }
    if (text.startsWith('SELECT') && text.includes('FROM users WHERE id = $1'))
      return one(users.get(Number(params[0])));
    if (text.startsWith('SELECT') && text.includes('FROM users WHERE username = $1'))
      return one(byName(params[0]));
    if (text.startsWith('UPDATE users SET totp_last_step')) {
      const u = users.get(Number(params[0]));
      if (!u || (u.totp_last_step !== null && u.totp_last_step >= params[1]))
        return { rows: [], rowCount: 0 };
      u.totp_last_step = params[1];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE users SET totp_secret = $2')) {
      Object.assign(users.get(Number(params[0])), {
        totp_secret: params[1],
        totp_enabled: false,
        totp_last_step: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE users SET totp_enabled = TRUE')) {
      Object.assign(users.get(Number(params[0])), {
        totp_enabled: true,
        totp_enabled_at: new Date(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE users SET totp_secret = NULL')) {
      Object.assign(users.get(Number(params[0])), {
        totp_secret: null,
        totp_enabled: false,
        totp_enabled_at: null,
        totp_last_step: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('DELETE FROM user_totp_recovery_codes')) {
      for (let i = codes.length - 1; i >= 0; i -= 1)
        if (codes[i].user_id === params[0]) codes.splice(i, 1);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO user_totp_recovery_codes')) {
      codes.push({ id: ++codeId, user_id: params[0], code_hash: params[1], used_at: null });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('COUNT(*)') && text.includes('user_totp_recovery_codes')) {
      return {
        rows: [{ n: codes.filter((c) => c.user_id === params[0] && !c.used_at).length }],
        rowCount: 1,
      };
    }
    if (text.startsWith('SELECT id, code_hash FROM user_totp_recovery_codes')) {
      const rows = codes
        .filter((c) => c.user_id === params[0] && !c.used_at)
        .map((c) => ({ ...c }));
      return { rows, rowCount: rows.length };
    }
    if (text.startsWith('UPDATE user_totp_recovery_codes SET used_at')) {
      const c = codes.find((x) => x.id === params[0] && !x.used_at);
      if (!c) return { rows: [], rowCount: 0 };
      c.used_at = new Date();
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected SQL in test: ${text}`);
  });
  return { pool: { query }, users, codes, byName };
}

function loadModules() {
  const auth = require('../src/app/auth');
  const guards = require('../src/app/routeGuards');
  const twoFactor = require('../src/app/twoFactor');
  const lockout = require('../src/app/loginLockout');
  auth.__test.resetForTests();
  lockout._resetForTests();
  return { auth, guards, twoFactor, lockout };
}

// Mirrors the legacy /api/login: password → lockout → 2FA step → finishLogin.
function buildApp(db) {
  const { auth, guards, twoFactor, lockout } = loadModules();
  const { pool } = db;
  const app = express();
  // Rate-limited like the real app (registerCoreMiddleware), generously so tests never hit it.
  const { rateLimit } = require('express-rate-limit');
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 10000 }));
  app.use(express.json());
  app.use('/api', auth.createAuthMiddleware(pool));
  app.use('/api', twoFactor.enrollOnlyGate);
  app.use(guards.routeGuardMiddleware);

  async function finishLogin(u, req, res, { enrollOnly = false } = {}) {
    if (enrollOnly) await auth.issueEnrollOnlySession(pool, req, res, u);
    else await auth.issueSession(pool, req, res, u);
    res.json({ ok: true, data: u, ...(enrollOnly ? { twofa_enroll_required: true } : {}) });
  }

  app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    const lockMsg = lockout.checkBruteForce(username, req.ip);
    if (lockMsg) return res.status(429).json({ ok: false, error: lockMsg });
    const u = db.byName(username);
    if (!u || !(await bcrypt.compare(password, u.password))) {
      lockout.recordLoginFailure(username, req.ip);
      return res.json({ ok: false, error: 'Invalid username or password' });
    }
    const user = { ...u };
    if (!(user.totp_enabled && twoFactor.twofaActive()))
      lockout.clearLoginFailures(username, req.ip);
    if (await twoFactor.startSecondFactor(pool, req, res, user, {})) return undefined;
    return finishLogin(twoFactor.publicUser(user), req, res, {
      enrollOnly: twoFactor.enrollmentRequired(user),
    });
  });
  twoFactor.registerTwoFactorRoutes(app, { pool, finishLogin });
  app.all(/^\/api\/.*/, (req, res) => res.json({ ok: true, auth: req.auth }));
  return { app, twoFactor };
}

function cookieNames(res) {
  return (res.headers['set-cookie'] || []).map((c) => c.split('=')[0]);
}

// Turns 2FA on for a user directly; returns the secret.
async function enable(db, twoFactor, id) {
  const secret = totp.generateSecret();
  Object.assign(db.users.get(id), {
    totp_secret: await twoFactor.encryptSecret(db.pool, id, secret),
    totp_enabled: true,
    totp_enabled_at: new Date(),
  });
  return secret;
}

const savedEnv = {};
const ENV_KEYS = [
  'JWT_SECRET',
  'TWOFA_REQUIRED_ROLES',
  'TWOFA_DISABLED',
  'SERVER_TYPE',
  'TWOFA_SECRET_KEY',
];
beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.JWT_SECRET = 'unit-test-secret';
  delete process.env.TWOFA_REQUIRED_ROLES;
  delete process.env.TWOFA_DISABLED;
  delete process.env.SERVER_TYPE;
  delete process.env.TWOFA_SECRET_KEY;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  jest.restoreAllMocks();
});

describe('login without 2FA (default behaviour unchanged)', () => {
  it('issues the session straight away', async () => {
    const db = makeDb();
    const { app } = buildApp(db);
    const agent = request.agent(app);
    const res = await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    expect(res.body.ok).toBe(true);
    expect(res.body.twofa_required).toBeUndefined();
    expect(res.body.data.totp_secret).toBeUndefined();
    expect(cookieNames(res)).toContain('jms_session');
    const who = await agent.get('/api/whoami');
    expect(who.body.auth).toMatchObject({ username: 'admin1' });
  });
});

describe('login with 2FA', () => {
  it('asks for a code instead of issuing a session, then logs in with the right code', async () => {
    const db = makeDb();
    const { app, twoFactor } = buildApp(db);
    const secret = await enable(db, twoFactor, 2);
    const agent = request.agent(app);

    const first = await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    expect(first.body).toMatchObject({ ok: false, twofa_required: true });
    expect(cookieNames(first)).not.toContain('jms_session');
    expect(cookieNames(first)).toContain('jms_2fa_pending');
    expect((await agent.get('/api/whoami')).body.auth).toBeNull();

    const second = await agent.post('/api/login/2fa').send({ code: totp.generate(secret) });
    expect(second.body.ok).toBe(true);
    expect(cookieNames(second)).toContain('jms_session');
    expect((await agent.get('/api/whoami')).body.auth).toMatchObject({ username: 'admin1' });
  });

  it('accepts the pending token in the body for native clients', async () => {
    const db = makeDb();
    const { app, twoFactor } = buildApp(db);
    const secret = await enable(db, twoFactor, 2);
    const first = await request(app)
      .post('/api/login')
      .send({ username: 'admin1', password: PASSWORD });
    const res = await request(app)
      .post('/api/login/2fa')
      .send({ code: totp.generate(secret), twofa_token: first.body.twofa_token });
    expect(res.body.ok).toBe(true);
  });

  it('refuses a wrong code, a replayed code, and no pending step', async () => {
    const db = makeDb();
    const { app, twoFactor } = buildApp(db);
    const secret = await enable(db, twoFactor, 2);

    const noPending = await request(app).post('/api/login/2fa').send({ code: '123456' });
    expect(noPending.body).toMatchObject({ ok: false, twofa_expired: true });

    const agent = request.agent(app);
    await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    const good = totp.generate(secret);
    const wrong = good === '000000' ? '111111' : '000000';
    const bad = await agent.post('/api/login/2fa').send({ code: wrong });
    expect(bad.body).toMatchObject({ ok: false, twofa_required: true });
    expect(cookieNames(bad)).not.toContain('jms_session');

    expect((await agent.post('/api/login/2fa').send({ code: good })).body.ok).toBe(true);

    // Same code again on a new login: already used.
    const agent2 = request.agent(app);
    await agent2.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    const replay = await agent2.post('/api/login/2fa').send({ code: good });
    expect(replay.body.ok).toBe(false);
  });

  it('locks out after repeated wrong codes, even with the right password each time', async () => {
    const db = makeDb();
    const { app, twoFactor } = buildApp(db);
    const secret = await enable(db, twoFactor, 2);
    const agent = request.agent(app);
    const good = totp.generate(secret);
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
      await agent.post('/api/login/2fa').send({ code: wrong });
    }
    const locked = await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    expect(locked.status).toBe(429);
  });

  it('is skipped on LOCAL servers and with TWOFA_DISABLED', async () => {
    for (const env of [{ SERVER_TYPE: 'LOCAL' }, { TWOFA_DISABLED: '1' }]) {
      Object.assign(process.env, env);
      const db = makeDb();
      const { app, twoFactor } = buildApp(db);
      await enable(db, twoFactor, 2);
      const res = await request(app)
        .post('/api/login')
        .send({ username: 'admin1', password: PASSWORD });
      expect(res.body.ok).toBe(true);
      expect(cookieNames(res)).toContain('jms_session');
      for (const k of Object.keys(env)) delete process.env[k];
    }
  });
});

describe('enrollment, recovery codes, disable, reset', () => {
  async function enrollThroughApi(app, username) {
    const agent = request.agent(app);
    await agent.post('/api/login').send({ username, password: PASSWORD });
    const setup = await agent.post('/api/account/2fa/setup');
    expect(setup.body.ok).toBe(true);
    expect(setup.body.otpauth_url).toMatch(/^otpauth:\/\/totp\//);
    const secret = totp.base32Decode(setup.body.secret);
    const confirm = await agent
      .post('/api/account/2fa/confirm')
      .send({ code: totp.generate(secret) });
    expect(confirm.body.ok).toBe(true);
    expect(confirm.body.recovery_codes).toHaveLength(10);
    return { agent, secret, codes: confirm.body.recovery_codes };
  }

  it('enrolls, stores the secret encrypted, and a recovery code works exactly once', async () => {
    const db = makeDb();
    const { app } = buildApp(db);
    const { codes, secret } = await enrollThroughApi(app, 'alice');
    const row = db.users.get(1);
    expect(row.totp_enabled).toBe(true);
    expect(row.totp_secret).toMatch(/^v1\./);
    expect(row.totp_secret).not.toContain(totp.base32Encode(secret));
    expect(db.codes.every((c) => c.code_hash.startsWith('$2'))).toBe(true);

    const a = request.agent(app);
    expect(
      (await a.post('/api/login').send({ username: 'alice', password: PASSWORD })).body
        .twofa_required
    ).toBe(true);
    expect((await a.post('/api/login/2fa').send({ code: codes[0].toUpperCase() })).body.ok).toBe(
      true
    );

    const b = request.agent(app);
    await b.post('/api/login').send({ username: 'alice', password: PASSWORD });
    expect((await b.post('/api/login/2fa').send({ code: codes[0] })).body.ok).toBe(false);
    expect((await b.post('/api/login/2fa').send({ code: codes[1] })).body.ok).toBe(true);

    const status = await b.get('/api/account/2fa');
    expect(status.body).toMatchObject({ enabled: true, recovery_codes_left: 8 });
  });

  it('needs a session for enrollment and refuses setup when already on', async () => {
    const db = makeDb();
    const { app } = buildApp(db);
    expect((await request(app).post('/api/account/2fa/setup')).status).toBe(401);
    const { agent } = await enrollThroughApi(app, 'alice');
    expect((await agent.post('/api/account/2fa/setup')).status).toBe(409);
  });

  it('disable needs the password and a code', async () => {
    const db = makeDb();
    const { app } = buildApp(db);
    const { agent, codes } = await enrollThroughApi(app, 'alice');
    const noPass = await agent
      .post('/api/account/2fa/disable')
      .send({ password: 'nope', code: codes[0] });
    expect(noPass.body.ok).toBe(false);
    const noCode = await agent
      .post('/api/account/2fa/disable')
      .send({ password: PASSWORD, code: '000000' });
    expect(noCode.body.ok).toBe(false);
    const ok = await agent
      .post('/api/account/2fa/disable')
      .send({ password: PASSWORD, code: codes[0] });
    expect(ok.body).toMatchObject({ ok: true, enabled: false });
    expect(db.users.get(1).totp_secret).toBeNull();
    expect(db.codes).toHaveLength(0);
  });

  it('superadmin can reset another user; admin cannot', async () => {
    const db = makeDb();
    const { app, twoFactor } = buildApp(db);
    await enable(db, twoFactor, 1);
    const admin = request.agent(app);
    await admin.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    expect((await admin.post('/api/admin/2fa/reset').send({ username: 'alice' })).status).toBe(403);
    const root = request.agent(app);
    await root.post('/api/login').send({ username: 'root', password: PASSWORD });
    const res = await root.post('/api/admin/2fa/reset').send({ username: 'alice' });
    expect(res.body).toMatchObject({ ok: true, enabled: false });
    expect(db.users.get(1).totp_enabled).toBe(false);
  });

  it('TWOFA_REQUIRED_ROLES gives an enrollment-only session until 2FA is set up', async () => {
    process.env.TWOFA_REQUIRED_ROLES = 'Admin, hr';
    const db = makeDb();
    const { app } = buildApp(db);

    // Other roles are unaffected.
    const op = await request(app)
      .post('/api/login')
      .send({ username: 'alice', password: PASSWORD });
    expect(op.body.twofa_enroll_required).toBeUndefined();

    const agent = request.agent(app);
    const login = await agent.post('/api/login').send({ username: 'admin1', password: PASSWORD });
    expect(login.body).toMatchObject({ ok: true, twofa_enroll_required: true });

    const blocked = await agent.get('/api/whoami');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TWOFA_ENROLL_REQUIRED');
    // Hard-locked admin routes are refused too.
    const backup = await agent.get('/api/admin/backup');
    expect(backup.status).toBe(403);
    expect(backup.body.code).toBe('TWOFA_ENROLL_REQUIRED');

    const status = await agent.get('/api/account/2fa');
    expect(status.body).toMatchObject({
      ok: true,
      enabled: false,
      required: true,
      enroll_only_session: true,
    });

    const setup = await agent.post('/api/account/2fa/setup');
    const secret = totp.base32Decode(setup.body.secret);
    const confirm = await agent
      .post('/api/account/2fa/confirm')
      .send({ code: totp.generate(secret) });
    expect(confirm.body.ok).toBe(true);
    expect(cookieNames(confirm)).toContain('jms_session');

    const who = await agent.get('/api/whoami');
    expect(who.status).toBe(200);
    expect(who.body.auth).toMatchObject({ username: 'admin1', twofaEnrollOnly: false });
  });
});

describe('secret storage', () => {
  it('round-trips and is bound to the user id', async () => {
    const twoFactor = require('../src/app/twoFactor');
    const db = makeDb();
    const secret = totp.generateSecret();
    const stored = await twoFactor.encryptSecret(db.pool, 7, secret);
    expect((await twoFactor.decryptSecret(db.pool, 7, stored)).equals(secret)).toBe(true);
    await expect(twoFactor.decryptSecret(db.pool, 8, stored)).rejects.toThrow();
  });
});

describe('sync never sends TOTP columns to LOCAL servers', () => {
  it('omits them from pulled users rows only', () => {
    const sync = require('../services/sync.service');
    const rows = [
      {
        id: 1,
        username: 'a',
        password: '$2x',
        totp_secret: 'v1.x',
        totp_enabled: true,
        totp_enabled_at: 'x',
        totp_last_step: 5,
      },
    ];
    const out = sync.__test.omitPrivateColumns('users', rows);
    expect(out).toEqual([{ id: 1, username: 'a', password: '$2x' }]);
    expect(rows[0].totp_secret).toBe('v1.x');
    expect(sync.__test.omitPrivateColumns('machines', [{ totp_secret: 1 }])).toEqual([
      { totp_secret: 1 },
    ]);
  });
});
