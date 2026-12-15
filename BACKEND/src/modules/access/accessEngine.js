'use strict';

// Access engine: one answer to "may this person do X?" for the whole server.
//
// Order (first one that says yes/no wins):
//   1. Superadmin            -> always yes
//   2. the person's own tick -> users.permissions.__rights[key]   (true / false)
//   3. their role template   -> roles.permissions.__rights[key]   (true / false)
//   4. Admin                 -> yes (unless the right says admin: false)
//   5. default roles         -> rightsRegistry.js (the old hard-coded lists)
//
// Checks are synchronous, so the old role checks can be swapped in place. The users'
// own ticks and the role templates are kept in memory and refreshed every 60 seconds
// and right after User Management saves (on this worker; other PM2 workers catch up
// within a minute).

const { RIGHTS, RIGHT_GROUPS, FIXED_ACTIONS } = require('./rightsRegistry');

const RIGHTS_BY_KEY = new Map(RIGHTS.map((r) => [r.key, r]));
const REFRESH_MS = 60 * 1000;

const state = {
  pool: null,
  users: new Map(), // lower(username) -> { role_code, permissions }
  roles: new Map(), // lower(code) -> { code, label, permissions, is_active }
  loadedAt: 0,
  timer: null,
  loading: null
};

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const plain = (v) => lower(v).replace(/[^a-z0-9]/g, '');

function asObject(v) {
  if (!v) return {};
  if (typeof v === 'object') return v;
  try { const o = JSON.parse(v); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; }
}

function roleCodeOf(user) {
  return lower(user && (user.role_code != null ? user.role_code : user.role));
}

function isSuperadminUser(user) {
  if (!user) return false;
  return roleCodeOf(user) === 'superadmin' || lower(user.username) === 'superadmin';
}

function isAdminUser(user) {
  return roleCodeOf(user) === 'admin';
}

function userPermissions(user) {
  if (!user) return {};
  if (user.permissions && typeof user.permissions === 'object') return user.permissions;
  if (typeof user.permissions === 'string') return asObject(user.permissions);
  const cached = state.users.get(lower(user.username));
  return cached ? cached.permissions : {};
}

function roleTemplate(code) {
  const r = state.roles.get(lower(code));
  return r ? r.permissions : {};
}

function roleLabel(code, user) {
  if (user && user.role_label) return String(user.role_label);
  const r = state.roles.get(lower(code));
  return r ? r.label : '';
}

function tickOf(perms, key) {
  const map = perms && perms.__rights;
  if (map && typeof map === 'object' && typeof map[key] === 'boolean') return map[key];
  return undefined;
}

function defaultAllows(def, user) {
  const code = roleCodeOf(user);
  const p = plain(code);
  if (!p) return false;
  if (code === 'admin') return def.admin !== false;
  if ((def.roles || []).includes(p)) return true;
  if (def.rolePattern && new RegExp(def.rolePattern).test(p)) return true;
  if (def.matchLabel || def.labelContains) {
    const label = roleLabel(code, user);
    if (def.matchLabel && (def.roles || []).includes(plain(label))) return true;
    if (def.matchLabel && def.rolePattern && plain(label) && new RegExp(def.rolePattern).test(plain(label))) return true;
    if (def.labelContains && lower(label).includes(def.labelContains)) return true;
  }
  return false;
}

/** Explain where the answer comes from: { allowed, source: superadmin|user|role|admin|default|none } */
function explainRight(user, key) {
  if (!user) return { allowed: false, source: 'none' };
  if (isSuperadminUser(user)) return { allowed: true, source: 'superadmin' };
  const own = tickOf(userPermissions(user), key);
  if (own !== undefined) return { allowed: own, source: 'user' };
  const tpl = tickOf(roleTemplate(roleCodeOf(user)), key);
  if (tpl !== undefined) return { allowed: tpl, source: 'role' };
  const def = RIGHTS_BY_KEY.get(key);
  if (!def) return { allowed: false, source: 'none' };
  if (isAdminUser(user)) return { allowed: def.admin !== false, source: 'admin' };
  return { allowed: defaultAllows(def, user), source: 'default' };
}

/** May this user do `key`? user = { username, role_code | role, permissions? } */
function hasRight(user, key) {
  return explainRight(user, key).allowed;
}

/** Every right for a user: { key: true|false } */
function effectiveRights(user) {
  const out = {};
  for (const r of RIGHTS) out[r.key] = hasRight(user, r.key);
  return out;
}

// Pages and apps: a person's own tick, else their role template's tick, else undefined
// (the browser then uses the older App Access rules).
function mergedMap(user, field) {
  const own = asObject(userPermissions(user)[field]);
  const tpl = asObject(roleTemplate(roleCodeOf(user))[field]);
  return { ...tpl, ...own };
}

function effectivePages(user) {
  if (isSuperadminUser(user)) return {};
  const out = {};
  for (const [k, v] of Object.entries(mergedMap(user, '__pages'))) {
    if (typeof v === 'boolean') out[lower(k)] = v;
  }
  return out;
}

/** The role template's app ticks, used when the person has none of their own. */
function roleApps(user) {
  const tpl = asObject(roleTemplate(roleCodeOf(user)).__apps);
  return Object.keys(tpl).length ? tpl : null;
}

// ---- caches ----

async function refresh() {
  if (!state.pool) return;
  if (state.loading) return state.loading;
  state.loading = (async () => {
    try {
      const [users, roles] = await Promise.all([
        state.pool.query('SELECT username, role_code, permissions FROM users'),
        state.pool.query('SELECT code, label, permissions, is_active FROM roles')
      ]);
      const u = new Map();
      for (const row of users.rows) u.set(lower(row.username), { role_code: row.role_code, permissions: asObject(row.permissions) });
      const r = new Map();
      for (const row of roles.rows) {
        r.set(lower(row.code), { code: row.code, label: row.label, permissions: asObject(row.permissions), is_active: row.is_active !== false });
      }
      state.users = u;
      state.roles = r;
      state.loadedAt = Date.now();
    } catch (err) {
      console.warn('[access] cache refresh failed:', err.message);
    } finally {
      state.loading = null;
    }
  })();
  return state.loading;
}

async function init(pool) {
  state.pool = pool;
  await refresh();
  if (!state.timer) {
    state.timer = setInterval(() => { refresh(); }, REFRESH_MS);
    if (state.timer.unref) state.timer.unref();
  }
}

/** Ask for a fresh copy now (after a user or role is saved). */
function invalidate() {
  return refresh();
}

function listRoles() {
  return [...state.roles.values()];
}

module.exports = {
  RIGHTS,
  RIGHT_GROUPS,
  FIXED_ACTIONS,
  hasRight,
  explainRight,
  effectiveRights,
  effectivePages,
  roleApps,
  isSuperadminUser,
  init,
  invalidate,
  listRoles,
  __test: {
    state,
    plain,
    setCache({ users = [], roles = [] } = {}) {
      state.users = new Map(users.map((x) => [lower(x.username), { role_code: x.role_code, permissions: asObject(x.permissions) }]));
      state.roles = new Map(roles.map((x) => [lower(x.code), { code: x.code, label: x.label || x.code, permissions: asObject(x.permissions), is_active: x.is_active !== false }]));
    }
  }
};
