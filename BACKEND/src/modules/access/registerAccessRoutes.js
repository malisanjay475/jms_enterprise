'use strict';

// User Management "Access Center" APIs.
//   GET  /api/access/me                 every logged-in user: own rights, page ticks, role app ticks
//   GET  /api/access/catalog            user managers: rights, pages (found on disk), roles
//   GET  /api/access/report             user managers: users x rights, with where each answer comes from
//   POST /api/access/roles/save         Admin: create / rename / describe / disable a role, save its template
//   POST /api/access/roles/delete       Admin: delete a role nobody uses
// Route guards (src/app/routeGuards.js) check the session and role before these run.

const fs = require('fs');
const path = require('path');
const access = require('./accessEngine');
const { sendServerError } = require('../../app/httpErrors');

const PUBLIC_DIR = path.join(__dirname, '..', '..', '..', 'PUBLIC');
// Pages that are open by design (sign-in, privacy notice, public visitor form) or not pages.
const OPEN_PAGES = new Set(['login.html', 'privacy.html', 'visit.html']);

let pageCache = null;

function readTitle(file) {
  try {
    const fd = fs.openSync(path.join(PUBLIC_DIR, file), 'r');
    const buf = Buffer.alloc(6000);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = buf.slice(0, n).toString('utf8').match(/<title[^>]*>([^<]*)<\/title>/i);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  } catch (_) {
    return '';
  }
}

/** Every .html page in PUBLIC, found on disk, so new pages appear without code changes. */
function listPages() {
  if (pageCache) return pageCache;
  let files = [];
  try {
    files = fs.readdirSync(PUBLIC_DIR).filter((f) => /\.html$/i.test(f));
  } catch (_) {
    files = [];
  }
  // "JMS OCEAN - Planning Board" / "Order Tracker · JMS OCEAN" -> "Planning Board" / "Order Tracker"
  const shortTitle = (t) => t.replace(/^\s*JMS\s*OCEAN\s*[-–—·|:]\s*/i, '').replace(/\s*[-–—·|:]\s*JMS\s*OCEAN\s*$/i, '').trim() || t;
  pageCache = files
    .map((file) => ({ file: file.toLowerCase(), name: file, title: shortTitle(readTitle(file)), open: OPEN_PAGES.has(file.toLowerCase()) }))
    .sort((a, b) => a.file.localeCompare(b.file));
  return pageCache;
}

const clean = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Keep only the shapes a role template may hold. */
function cleanTemplate(input) {
  const out = {};
  if (!isPlainObject(input)) return out;
  const known = new Set(access.RIGHTS.map((r) => r.key));
  for (const [field, value] of Object.entries(input)) {
    if (!isPlainObject(value)) {
      if (typeof value === 'boolean') out[field] = value;
      continue;
    }
    if (field === '__rights') {
      out.__rights = {};
      for (const [k, v] of Object.entries(value)) if (known.has(k) && typeof v === 'boolean') out.__rights[k] = v;
    } else if (field === '__pages' || field === '__apps') {
      out[field] = {};
      for (const [k, v] of Object.entries(value)) if (typeof v === 'boolean') out[field][clean(k, 120)] = v;
    } else {
      const actions = {};
      for (const [k, v] of Object.entries(value)) if (typeof v === 'boolean') actions[clean(k, 40)] = v;
      out[clean(field, 120)] = actions;
    }
  }
  return out;
}

async function ensureSchema(pool) {
  await pool.query(`ALTER TABLE roles ADD COLUMN IF NOT EXISTS permissions JSONB DEFAULT '{}'::jsonb`);
  await pool.query(`ALTER TABLE roles ADD COLUMN IF NOT EXISTS description TEXT`);
  await pool.query(`ALTER TABLE roles ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE`);
  await pool.query(`ALTER TABLE roles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`);
  // Roles the code already uses but the role list never had.
  await pool.query(`
    INSERT INTO roles (code, label) VALUES
      ('hr_manager', 'HR Manager'),
      ('employee', 'Employee'),
      ('jms_supervisor', 'JMS Supervisor')
    ON CONFLICT (code) DO NOTHING`);
}

function registerAccessRoutes(app, pool, { isMainServer = () => true } = {}) {
  ensureSchema(pool)
    .catch((err) => console.warn('[access] schema:', err.message))
    .finally(() => access.init(pool).catch((err) => console.warn('[access] init:', err.message)));

  app.get('/api/access/me', async (req, res) => {
    try {
      const user = { id: req.auth.id, username: req.auth.username, role_code: req.auth.role, permissions: req.auth.permissions };
      res.json({
        ok: true,
        username: user.username,
        role: user.role_code,
        superadmin: access.isSuperadminUser(user),
        main: isMainServer(),
        rights: access.effectiveRights(user),
        pages: access.effectivePages(user),
        role_apps: access.roleApps(user)
      });
    } catch (e) {
      sendServerError(res, e);
    }
  });

  app.get('/api/access/catalog', async (req, res) => {
    try {
      await access.invalidate();
      const { rows } = await pool.query(`
        SELECT r.code, r.label, r.description, COALESCE(r.is_active, TRUE) AS is_active,
               COALESCE(r.permissions, '{}'::jsonb) AS permissions,
               (SELECT COUNT(*)::int FROM users u WHERE LOWER(u.role_code) = LOWER(r.code)) AS user_count
          FROM roles r
         ORDER BY r.label`);
      res.json({
        ok: true,
        main: isMainServer(),
        groups: access.RIGHT_GROUPS,
        rights: access.RIGHTS.map((r) => ({
          key: r.key, group: r.group, label: r.label, desc: r.desc || '',
          default_roles: r.roles || [], role_pattern: r.rolePattern || null, admin: r.admin !== false
        })),
        fixed_actions: access.FIXED_ACTIONS,
        pages: listPages(),
        // What each role gets with no personal ticks (role template, else the default rule),
        // so the editor can show "role gives: yes / no" and "Reset to role".
        roles: rows.map((r) => {
          const probe = { username: '', role_code: r.code, role_label: r.label, permissions: {} };
          const role_rights = {};
          for (const def of access.RIGHTS) role_rights[def.key] = access.explainRight(probe, def.key).allowed;
          return { ...r, role_rights };
        })
      });
    } catch (e) {
      sendServerError(res, e);
    }
  });

  app.get('/api/access/report', async (req, res) => {
    try {
      await access.invalidate();
      const { rows } = await pool.query(`
        SELECT u.id, u.username, u.role_code, r.label AS role_label, u.permissions,
               COALESCE(u.is_active, TRUE) AS is_active
          FROM users u LEFT JOIN roles r ON LOWER(r.code) = LOWER(u.role_code)
         ORDER BY LOWER(u.username)`);
      const users = rows.map((u) => {
        const rights = {};
        for (const r of access.RIGHTS) {
          const x = access.explainRight(u, r.key);
          rights[r.key] = [x.allowed ? 1 : 0, x.source];
        }
        return { id: u.id, username: u.username, role_code: u.role_code, role_label: u.role_label, is_active: u.is_active, rights };
      });
      res.json({ ok: true, rights: access.RIGHTS.map((r) => ({ key: r.key, label: r.label, group: r.group })), users });
    } catch (e) {
      sendServerError(res, e);
    }
  });

  app.post('/api/access/roles/save', async (req, res) => {
    try {
      if (!isMainServer()) return res.status(409).json({ ok: false, error: 'Roles are changed on the main server; factory servers get them by sync.' });
      const b = req.body || {};
      const label = clean(b.label, 80);
      const code = clean(b.code || label, 60).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (!code || !label) return res.status(400).json({ ok: false, error: 'Role name is required.' });
      if (code === 'superadmin') {
        if (b.permissions || b.is_active === false) return res.status(400).json({ ok: false, error: 'Superadmin always has everything and cannot be changed.' });
      }
      if (b.is_active === false && (code === 'admin' || code === 'superadmin')) {
        return res.status(400).json({ ok: false, error: 'Admin and Superadmin cannot be disabled.' });
      }
      const permissions = code === 'superadmin' ? {} : cleanTemplate(b.permissions);
      await pool.query(`
        INSERT INTO roles (code, label, description, permissions, is_active, created_at, updated_at)
        VALUES ($1, $2, $3, $4::jsonb, $5, NOW(), NOW())
        ON CONFLICT (code) DO UPDATE
           SET label = EXCLUDED.label,
               description = EXCLUDED.description,
               permissions = EXCLUDED.permissions,
               is_active = EXCLUDED.is_active,
               updated_at = NOW()`,
      [code, label, clean(b.description, 400) || null, JSON.stringify(permissions), b.is_active !== false]);
      await access.invalidate();
      res.json({ ok: true, code });
    } catch (e) {
      sendServerError(res, e);
    }
  });

  app.post('/api/access/roles/delete', async (req, res) => {
    try {
      if (!isMainServer()) return res.status(409).json({ ok: false, error: 'Roles are changed on the main server.' });
      const code = clean(req.body && req.body.code, 60).toLowerCase();
      if (!code) return res.status(400).json({ ok: false, error: 'Role is required.' });
      if (code === 'admin' || code === 'superadmin') return res.status(400).json({ ok: false, error: 'Admin and Superadmin cannot be deleted.' });
      const used = await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE LOWER(role_code) = $1', [code]);
      if (used.rows[0].n > 0) {
        return res.status(400).json({ ok: false, error: `${used.rows[0].n} user(s) still have this role. Move them to another role first, or disable the role.` });
      }
      await pool.query('DELETE FROM roles WHERE LOWER(code) = $1', [code]);
      await access.invalidate();
      res.json({ ok: true });
    } catch (e) {
      sendServerError(res, e);
    }
  });
}

module.exports = { registerAccessRoutes, cleanTemplate, listPages };
