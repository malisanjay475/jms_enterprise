'use strict';

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// Users the fake DB knows about.
const USERS = {
  alice: { id: 1, username: 'alice', role_code: 'operator', permissions: {}, global_access: false, is_active: true, logout_all_after: null },
  admin1: { id: 2, username: 'admin1', role_code: 'admin', permissions: {}, global_access: false, is_active: true, logout_all_after: null },
  root: { id: 3, username: 'root', role_code: 'superadmin', permissions: {}, global_access: false, is_active: true, logout_all_after: null },
  hr: { id: 4, username: 'hr', role_code: 'hr_manager', permissions: { __apps: { users: true } }, global_access: false, is_active: true, logout_all_after: null },
  wiper: { id: 5, username: 'wiper', role_code: 'planner', permissions: { critical_ops: { data_wipe: true } }, global_access: false, is_active: true, logout_all_after: null },
  gone: { id: 6, username: 'gone', role_code: 'admin', permissions: {}, global_access: false, is_active: false, logout_all_after: null }
};

function makePool() {
  const serverConfig = {};
  return {
    serverConfig,
    query: jest.fn(async (sql, params = []) => {
      const text = String(sql);
      if (text.includes('FROM users')) {
        const u = USERS[params[0]];
        return { rows: u ? [{ ...u }] : [], rowCount: u ? 1 : 0 };
      }
      if (text.includes("INSERT INTO server_config") && text.includes('AUTH_SESSION_SECRET')) {
        if (!serverConfig.AUTH_SESSION_SECRET) serverConfig.AUTH_SESSION_SECRET = params[0];
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("key = 'AUTH_SESSION_SECRET'")) {
        return { rows: serverConfig.AUTH_SESSION_SECRET ? [{ value: serverConfig.AUTH_SESSION_SECRET }] : [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    })
  };
}

function loadModules() {
  jest.resetModules();
  const auth = require('../src/app/auth');
  const guards = require('../src/app/routeGuards');
  auth.__test.resetForTests();
  return { auth, guards };
}

// App mirroring registerRoutes: auth middleware on /api, then the route guards, then
// probe handlers that echo what they saw.
function buildApp(pool, { auth, guards }) {
  const app = express();
  app.use(express.json());
  app.use('/api', auth.createAuthMiddleware(pool));
  app.use(guards.routeGuardMiddleware);
  app.post('/api/login-as/:user', async (req, res) => {
    await auth.issueSession(pool, req, res, USERS[req.params.user]);
    res.json({ ok: true });
  });
  app.post('/api/chat-login-as/:user', async (req, res) => {
    const token = await auth.issueChatSession(pool, req, res, USERS[req.params.user]);
    res.json({ ok: true, token });
  });
  app.all(/^\/api\/.*/, (req, res) => res.json({ ok: true, who: req.headers['x-user-name'] || null, auth: req.auth }));
  return app;
}

async function sessionCookieFor(app, user) {
  const res = await request(app).post(`/api/login-as/${user}`);
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('jms_session='));
  return cookie.split(';')[0];
}

const originalSecret = process.env.JWT_SECRET;
beforeEach(() => { process.env.JWT_SECRET = 'unit-test-secret'; });
afterAll(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe('session cookie', () => {
  it('is HttpOnly, SameSite=Lax, and Secure only behind HTTPS', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);

    const plain = await request(app).post('/api/login-as/alice');
    const cookie = plain.headers['set-cookie'].find((c) => c.startsWith('jms_session='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Secure/i);

    const https = await request(app).post('/api/login-as/alice').set('X-Forwarded-Proto', 'https');
    expect(https.headers['set-cookie'].find((c) => c.startsWith('jms_session='))).toMatch(/Secure/i);
  });

  it('replaces a spoofed X-User-Name with the verified user', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const cookie = await sessionCookieFor(app, 'alice');

    const res = await request(app).get('/api/whoami').set('Cookie', cookie).set('X-User-Name', 'root');

    expect(res.body.who).toBe('alice');
    expect(res.body.auth).toMatchObject({ username: 'alice', role: 'operator' });
  });

  it('accepts the same token as a Bearer header (native clients)', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const token = (await sessionCookieFor(app, 'admin1')).split('=')[1];

    const res = await request(app).get('/api/whoami').set('Authorization', `Bearer ${token}`);

    expect(res.body.auth).toMatchObject({ username: 'admin1', role: 'admin' });
  });

  it('without a session keeps the legacy header (soft rollout) but sets no req.auth', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);

    const res = await request(app).get('/api/whoami').set('X-User-Name', 'alice');

    expect(res.body.who).toBe('alice');
    expect(res.body.auth).toBeNull();
  });

  it('ignores the old "dummy-token-for-now" placeholder', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const res = await request(app).get('/api/whoami').set('Authorization', 'Bearer dummy-token-for-now');
    expect(res.body.auth).toBeNull();
  });

  it('rejects a tampered token and tells the browser to drop it', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const cookie = await sessionCookieFor(app, 'alice');
    const forged = jwt.sign({ typ: 'session', sub: 'root', sat: Date.now() }, 'wrong-key');

    const res = await request(app).get('/api/whoami').set('Cookie', `jms_session=${forged}`);

    expect(res.body.auth).toBeNull();
    expect((res.headers['set-cookie'] || []).some((c) => /^jms_session=;/.test(c))).toBe(true);
    expect(cookie).toBeTruthy();
  });

  it('does not accept a vendor-portal JWT signed with the same JWT_SECRET', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const vendorToken = jwt.sign({ id: 9, vendorId: 9, role: 'vendor', sub: 'root', typ: 'session' }, 'unit-test-secret');

    const res = await request(app).get('/api/whoami').set('Authorization', `Bearer ${vendorToken}`);

    expect(res.body.auth).toBeNull();
  });

  it('rejects the session of a deactivated user', async () => {
    const mods = loadModules();
    const pool = makePool();
    const app = buildApp(pool, mods);
    const token = await mods.auth.signSession(pool, USERS.gone);

    const res = await request(app).get('/api/whoami').set('Cookie', `jms_session=${token}`);

    expect(res.body.auth).toBeNull();
  });

  it('revokes sessions issued before "log out other devices", keeps newer ones', async () => {
    const mods = loadModules();
    const pool = makePool();
    const app = buildApp(pool, mods);
    const cutoff = Date.now();
    USERS.alice.logout_all_after = new Date(cutoff).toISOString();
    try {
      const oldToken = await mods.auth.signSession(pool, USERS.alice, cutoff - 5000);
      const newToken = await mods.auth.signSession(pool, USERS.alice, cutoff + 1);

      const oldRes = await request(app).get('/api/whoami').set('Cookie', `jms_session=${oldToken}`);
      const newRes = await request(app).get('/api/whoami').set('Cookie', `jms_session=${newToken}`);

      expect(oldRes.body.auth).toBeNull();
      expect(newRes.body.auth).toMatchObject({ username: 'alice' });
    } finally {
      USERS.alice.logout_all_after = null;
    }
  });

  it('without JWT_SECRET creates one random key in server_config instead of a built-in default', async () => {
    delete process.env.JWT_SECRET;
    const mods = loadModules();
    const pool = makePool();
    const app = buildApp(pool, mods);

    const cookie = await sessionCookieFor(app, 'alice');
    const res = await request(app).get('/api/whoami').set('Cookie', cookie);

    expect(pool.serverConfig.AUTH_SESSION_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.auth).toMatchObject({ username: 'alice' });
  });
});

describe('route guards', () => {
  const cases = [
    // [method, path, user-or-null, expected status]
    ['get', '/api/admin/backup', null, 401],
    ['get', '/api/admin/backup', 'alice', 403],
    ['get', '/api/admin/backup', 'admin1', 200],
    ['post', '/api/admin/restore', 'admin1', 403],
    ['post', '/api/admin/restore', 'root', 200],
    ['post', '/api/admin/clear-data', 'alice', 403],
    ['post', '/api/admin/clear-data', 'wiper', 200],
    ['post', '/api/admin/clear-std-actual', 'wiper', 200],
    ['post', '/api/dpr/hourly/clear', 'wiper', 403],
    ['post', '/api/dpr/hourly/clear', 'admin1', 200],
    ['post', '/api/admin/users/create', 'hr', 403],
    ['get', '/api/admin/users', 'admin1', 200],
    ['post', '/api/users/save', null, 401],
    ['post', '/api/users/save', 'alice', 403],
    ['post', '/api/users/save', 'hr', 200],
    ['post', '/api/users/password', 'admin1', 200],
    ['post', '/api/logout-all', null, 401],
    ['post', '/api/logout-all', 'alice', 200],
    ['post', '/api/ai/ask', null, 401],
    ['post', '/api/ai/ask', 'alice', 200],
    ['put', '/api/machine-data/config/12', 'alice', 403],
    ['put', '/api/machine-data/config/12', 'admin1', 200],
    // Not guarded: normal traffic still works without a session during the soft rollout.
    ['get', '/api/dpr/recent', null, 200],
    ['post', '/api/dpr/submit', null, 200],
    ['get', '/api/machine-data/latest', null, 200],
    // Upper-case paths and HEAD used to skip the guard (Express routes both to the handler).
    ['get', '/API/admin/backup', null, 401],
    ['get', '/Api/Admin/Backup', 'alice', 403],
    ['post', '/API/ADMIN/USERS/CREATE', null, 401],
    ['post', '/api/Admin/Restore', 'admin1', 403],
    ['head', '/api/admin/backup', null, 401],
    ['head', '/api/admin/legacy-auth-usage', 'alice', 403],
    // Oct-2026 audit: open reads of users / activity / HR data, DDL on a GET.
    ['get', '/api/users', null, 401],
    ['get', '/api/users', 'alice', 200],
    ['get', '/api/activity/monitor', null, 401],
    ['get', '/api/hr/download-operators', null, 401],
    ['get', '/api/admin/fix-sync-schema', 'alice', 403],
    ['get', '/api/admin/fix-sync-schema', 'admin1', 200],
    // Still open for the no-session DPR tablets.
    ['get', '/api/user/access', null, 200],
    ['post', '/api/activity/heartbeat', null, 200]
  ];

  it.each(cases)('%s %s as %s -> %i', async (method, path, user, expected) => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    let req = request(app)[method](path).set('X-User-Name', 'root'); // spoof attempt on every call
    if (user) req = req.set('Cookie', await sessionCookieFor(app, user));

    const res = await req;

    expect(res.status).toBe(expected);
    if (expected === 401 && method !== 'head') expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  it('the guard list covers every endpoint the audit found open', () => {
    const { guards } = loadModules();
    for (const [method, path] of [
      ['GET', '/api/admin/backup'], ['POST', '/api/admin/restore'], ['POST', '/api/admin/clear-data'],
      ['POST', '/api/admin/clear-std-actual'], ['POST', '/api/dpr/hourly/clear'], ['POST', '/api/admin/users/create'],
      ['POST', '/api/admin/users/password'], ['POST', '/api/users/delete'], ['POST', '/api/logout-all'],
      ['POST', '/api/ai/ask'], ['PUT', '/api/machine-data/config/5'],
      ['GET', '/api/vendor/admin/list'], ['POST', '/api/vendor/admin/save'], ['POST', '/api/vendor/admin/delete'],
      ['POST', '/api/vendor/admin/po/save']
    ]) {
      expect(guards.findGuard(method, path)).not.toBeNull();
    }
  });

  it('createApp turns on case-sensitive routing so /API/... cannot reach a handler', async () => {
    jest.resetModules();
    jest.doMock('../src/app/registerCoreMiddleware', () => () => {});
    jest.doMock('../src/app/registerRoutes', () => (app) => {
      app.get('/api/admin/backup', (_req, res) => res.json({ ok: true }));
      app.use((_req, res) => res.status(404).json({ ok: false }));
      return {};
    });
    try {
      const createApp = require('../src/app/createApp');
      const { app } = createApp({ config: { serverType: 'MAIN' }, pool: makePool() });

      expect((await request(app).get('/api/admin/backup')).status).toBe(200);
      expect((await request(app).get('/API/admin/backup')).status).toBe(404);
    } finally {
      jest.dontMock('../src/app/registerCoreMiddleware');
      jest.dontMock('../src/app/registerRoutes');
    }
  });
});

describe('User Management permission (server side)', () => {
  it('does not default to allowed when no permission is set', () => {
    const { auth } = loadModules();
    expect(auth.canManageUsers({ role: 'operator', permissions: {} })).toBe(false);
    expect(auth.canManageUsers({ role: 'operator', permissions: { users_edit: true } })).toBe(true);
    expect(auth.canManageUsers({ role: 'operator', permissions: { users: { delete: true } } })).toBe(true);
    expect(auth.canManageUsers({ role: 'operator', permissions: { __apps: { users: true } } })).toBe(true);
    expect(auth.canManageUsers({ role: 'admin', permissions: {} })).toBe(true);
  });
});

describe('chat app session (chat-only scope)', () => {
  async function chatLogin(app, user) {
    const res = await request(app).post(`/api/chat-login-as/${user}`);
    const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('jms_chat_session='));
    return { cookie: cookie.split(';')[0], token: res.body.token };
  }

  it('identifies the user on /api/chat/*', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const { cookie } = await chatLogin(app, 'alice');

    const res = await request(app).get('/api/chat/me').set('Cookie', cookie).set('X-User-Name', 'root');

    expect(res.body.who).toBe('alice');
    expect(res.body.auth).toMatchObject({ username: 'alice', scope: 'chat' });
  });

  it('is no session anywhere else, as cookie or Bearer, and the cookie is kept', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const { cookie, token } = await chatLogin(app, 'root');

    for (const path of ['/api/orders', '/api/chat-app/x', '/api/chats', '/api/admin/backup']) {
      const viaCookie = await request(app).get(path).set('Cookie', cookie);
      expect(viaCookie.body.auth || null).toBeNull();
      expect(viaCookie.headers['set-cookie'] || []).toEqual([]);
      const viaBearer = await request(app).get(path).set('Authorization', `Bearer ${token}`);
      expect(viaBearer.body.auth || null).toBeNull();
    }
    // a hard-locked admin route still refuses it
    const backup = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(backup.status).toBe(401);
  });

  it('a staff session still works everywhere', async () => {
    const mods = loadModules();
    const app = buildApp(makePool(), mods);
    const staff = await sessionCookieFor(app, 'alice');
    const res = await request(app).get('/api/orders').set('Cookie', staff);
    expect(res.body.auth).toMatchObject({ username: 'alice', scope: 'full' });
  });
});

describe('session lifetime by role', () => {
  const origAdminTtl = process.env.AUTH_ADMIN_SESSION_TTL_HOURS;
  afterEach(() => {
    if (origAdminTtl === undefined) delete process.env.AUTH_ADMIN_SESSION_TTL_HOURS;
    else process.env.AUTH_ADMIN_SESSION_TTL_HOURS = origAdminTtl;
  });

  function tokenLifetimeHours(cookie) {
    const payload = jwt.decode(cookie.split('=')[1]);
    return (payload.exp - payload.iat) / 3600;
  }

  it('admin and superadmin sessions last 12 hours, everyone else 7 days', async () => {
    delete process.env.AUTH_ADMIN_SESSION_TTL_HOURS;
    const mods = loadModules();
    const app = buildApp(makePool(), mods);

    expect(tokenLifetimeHours(await sessionCookieFor(app, 'admin1'))).toBe(12);
    expect(tokenLifetimeHours(await sessionCookieFor(app, 'root'))).toBe(12);
    expect(tokenLifetimeHours(await sessionCookieFor(app, 'alice'))).toBe(7 * 24);
    expect(tokenLifetimeHours(await sessionCookieFor(app, 'hr'))).toBe(7 * 24);

    const res = await request(app).post('/api/login-as/admin1');
    const cookie = res.headers['set-cookie'].find((c) => c.startsWith('jms_session='));
    expect(cookie).toMatch(/Max-Age=43200/);
  });

  it('AUTH_ADMIN_SESSION_TTL_HOURS changes the admin lifetime (rollback: 168)', async () => {
    process.env.AUTH_ADMIN_SESSION_TTL_HOURS = '168';
    const mods = loadModules();
    const app = buildApp(makePool(), mods);

    expect(tokenLifetimeHours(await sessionCookieFor(app, 'admin1'))).toBe(168);
  });

  it('refreshes an admin cookie after 6 hours; a 7-hour-old operator cookie is not refreshed yet', async () => {
    delete process.env.AUTH_ADMIN_SESSION_TTL_HOURS;
    const mods = loadModules();
    const pool = makePool();
    const app = buildApp(pool, mods);
    const key = await mods.auth.__test.getSigningKey(pool);
    const sevenHoursAgo = Date.now() - 7 * 3600 * 1000;
    const oldCookie = (user, uid, ttlHours) =>
      `jms_session=${jwt.sign({ typ: 'session', sub: user, uid, sat: sevenHoursAgo }, key, {
        algorithm: 'HS256',
        expiresIn: ttlHours * 3600
      })}`;

    const admin = await request(app).get('/api/whoami').set('Cookie', oldCookie('admin1', 2, 12));
    expect(admin.body.auth).toMatchObject({ username: 'admin1' });
    expect((admin.headers['set-cookie'] || []).some((c) => c.startsWith('jms_session=') && /Max-Age=43200/.test(c))).toBe(true);

    const op = await request(app).get('/api/whoami').set('Cookie', oldCookie('alice', 1, 168));
    expect(op.body.auth).toMatchObject({ username: 'alice' });
    expect(op.headers['set-cookie']).toBeUndefined();
  });
});
