'use strict';

// Hard locks for endpoints that could wipe, leak or take over the system.
//
// Everywhere else the app still accepts the legacy (unverified) identity while
// clients move to session cookies. These routes do not: they need a verified
// session (see auth.js) with the right role, or they answer 401/403 before the
// legacy handler runs. The handlers keep their own checks as a second layer.
//
// Found open in the Sep-2026 audit: anyone on the internet could download or
// restore the whole database, wipe DPR data, create admin users or reset
// passwords by sending a made-up X-User-Name header or body username.

const { isAdminLike, isSuperadmin, hasDataWipe, canManageUsers } = require('./auth');

const ACCESS = {
  session: { allow: (auth) => Boolean(auth), label: 'a logged-in user' },
  admin: { allow: isAdminLike, label: 'Admin or Superadmin' },
  superadmin: { allow: isSuperadmin, label: 'Superadmin' },
  dataWipe: { allow: hasDataWipe, label: 'Admin or the Data Wipe permission' },
  manageUsers: { allow: canManageUsers, label: 'User Management access' }
};

// method '*' matches any method. Paths are matched against the full URL path.
const GUARDED_ROUTES = [
  // Whole-database download (includes password hashes) and restore (runs pg_restore
  // --clean / psql on an uploaded file).
  { method: 'GET', path: /^\/api\/admin\/backup\/?$/, need: 'admin' },
  // Who still uses the legacy (unverified) identity — lists usernames and endpoints.
  { method: 'GET', path: /^\/api\/admin\/legacy-auth-usage\/?$/, need: 'admin' },
  { method: 'POST', path: /^\/api\/admin\/restore\/?$/, need: 'superadmin' },
  // Bulk wipes.
  { method: 'POST', path: /^\/api\/admin\/clear-data\/?$/, need: 'dataWipe' },
  { method: 'POST', path: /^\/api\/admin\/clear-std-actual\/?$/, need: 'dataWipe' },
  { method: 'POST', path: /^\/api\/dpr\/hourly\/clear\/?$/, need: 'admin' },
  // User and password management.
  { method: '*', path: /^\/api\/admin\/users(\/|$)/, need: 'admin' },
  { method: 'POST', path: /^\/api\/users\/(save|delete|password)\/?$/, need: 'manageUsers' },
  // Passkeys (src/modules/passkeys): own passkeys need a session; removing another
  // user's passkeys needs Superadmin. Passkey sign-in is /api/passkey-login (public).
  { method: '*', path: /^\/api\/passkeys\/admin(\/|$)/, need: 'superadmin' },
  { method: '*', path: /^\/api\/passkeys(\/|$)/, need: 'session' },
  // Force-logout of any account.
  { method: 'POST', path: /^\/api\/logout-all\/?$/, need: 'session' },
  // AI endpoints call a paid model and /ask ran model-written SQL.
  { method: '*', path: /^\/api\/ai(\/|$)/, need: 'session' },
  // Chat: who you are decides which chats you can read.
  { method: '*', path: /^\/api\/chat(\/|$)/, need: 'session' },
  // Visitor management staff side (the public visitor form is /api/visit, no session).
  { method: '*', path: /^\/api\/visitors(\/|$)/, need: 'session' },
  // Invoice Monitoring: the invoice.* rights decide what each person sees and does.
  { method: '*', path: /^\/api\/invoices(\/|$)/, need: 'session' },
  // Store Stock: the store.* rights decide what each person sees and does.
  { method: '*', path: /^\/api\/store(\/|$)/, need: 'session' },
  // KRA online: who you are decides whose KRA you fill, review and approve.
  { method: '*', path: /^\/api\/kra(\/|$)/, need: 'session' },
  // QC label print queue (rights inside). The label PC uses /api/label-station with its own key.
  { method: '*', path: /^\/api\/label-queue(\/|$)/, need: 'session' },
  // STD SFG Qty changes: confirming one changes Mould Master (rights inside).
  { method: '*', path: /^\/api\/sfg-std(\/|$)/, need: 'session' },
  // Points the Modbus collector at factory-LAN IPs.
  { method: 'PUT', path: /^\/api\/machine-data\/config\/[^/]+\/?$/, need: 'admin' },
  // DPR data changes. These handlers took the actor's role from the request body
  // (session.username, or callerRole for set-qty), so anyone could rewrite or delete
  // production records. set-qty trims/deletes rows to hit a target quantity.
  { method: 'POST', path: /^\/api\/dpr\/superadmin-set-qty\/?$/, need: 'superadmin' },
  { method: 'POST', path: /^\/api\/dpr\/edit\/?$/, need: 'admin' },
  { method: 'POST', path: /^\/api\/dpr\/setup\/clear\/?$/, need: 'admin' },
  // The desktop installer bundles the whole server; only admins provision servers.
  { method: 'GET', path: /^\/api\/local-servers\/desktop-installer\/download\/?$/, need: 'admin' },
  // Makes a LOCAL check MAIN for a release and restart to apply it.
  { method: 'POST', path: /^\/api\/update\/force-check\/?$/, need: 'session' },
  // Per-entry deletes: the handler keeps its own role check (supervisor+, or the DPR
  // delete roles); with a verified session its session.username is the real user.
  { method: 'POST', path: /^\/api\/dpr\/(delete|delete-entry|delete-quick|delete-setup)\/?$/, need: 'session' },
  // Vendor master + purchase orders (list, create, delete vendors and their logins).
  // The handlers had no check at all ("TODO: Add Admin Check"). Purchase staff use
  // these pages, so a verified login is required rather than the Admin role.
  { method: '*', path: /^\/api\/vendor\/admin(\/|$)/, need: 'session' },
  // ERP reports and auto-sync. The superadmin check took the username from the query
  // string or body, so anyone could read the sync history, pull the whole ERP feed or
  // trigger a full ERP fetch + OR-JR import + Order Master rebuild. The report reads
  // themselves had no check at all.
  { method: 'GET', path: /^\/api\/reports\/erp-(jr-status|jr-summary|jr-details|bom|mould-item)\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/reports\/erp-(jr-status|jr-summary|jr-details|bom|mould-item)\/sync\/?$/, need: 'superadmin' },
  { method: 'GET', path: /^\/api\/reports\/erp-autosync-history\/?$/, need: 'superadmin' },
  { method: 'POST', path: /^\/api\/reports\/erp-autosync\/run-now\/?$/, need: 'superadmin' },
  // "Import from ERP Data" preview: the handler checks Masters edit permission for
  // the user named in the body; with a session it uses the verified user instead.
  { method: 'POST', path: /^\/api\/upload\/or-jr-erp-preview\/?$/, need: 'session' },
  // Found open in the Oct-2026 audit. The full user list (roles, permissions, factory
  // access) and who-is-online-from-which-IP were readable by anyone; the HR operator
  // list / Excel export carry staff personal data; fix-sync-schema runs DDL on a GET.
  // No client calls these without a session (legacy_auth_usage, 14 days).
  { method: 'GET', path: /^\/api\/users\/?$/, need: 'session' },
  { method: 'GET', path: /^\/api\/activity\/monitor\/?$/, need: 'session' },
  { method: 'GET', path: /^\/api\/hr\/(operators|history|download-operators)\/?$/, need: 'session' },
  { method: 'GET', path: /^\/api\/admin\/fix-sync-schema\/?$/, need: 'admin' },
  // Found open in the Nov-2026 audit: writes whose handlers had no check at all. Only
  // routes that no sessionless client used in 14 days (factory-1 legacy_auth_usage) are
  // listed; the DPR / setup / shift-team / heartbeat routes still used by old tablet
  // logins wait for AUTH_REQUIRE_SESSION.
  { method: 'POST', path: /^\/api\/admin\/(restore-closed-orders|sync\/reset-pull)\/?$/, need: 'admin' },
  { method: 'POST', path: /^\/api\/admin\/close-plant\/?$/, need: 'session' },
  { method: 'DELETE', path: /^\/api\/admin\/close-plant\/[^/]+\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/sync\/(force-full-push|push-uploads)\/?$/, need: 'session' },
  // New roles: Admin only (Dec-2026 access audit).
  { method: 'POST', path: /^\/api\/roles\/create\/?$/, need: 'admin' },
  { method: 'POST', path: /^\/api\/settings\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/notifications\/send\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/hr\/(operators|upload-operators|operators\/delete)\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/dpr\/reasons\/?$/, need: 'session' },
  { method: 'DELETE', path: /^\/api\/dpr\/reasons\/[^/]+\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/labour-parties\/?$/, need: 'session' },
  { method: 'PUT', path: /^\/api\/labour-parties\/[^/]+\/?$/, need: 'session' },
  { method: 'DELETE', path: /^\/api\/labour-parties\/[^/]+\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/upload\/excel\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/assembly\/(lines|plan)\/?$/, need: 'session' },
  { method: 'DELETE', path: /^\/api\/assembly\/(lines|plan)\/[^/]+\/?$/, need: 'session' },
  { method: 'POST', path: /^\/api\/planning\/(stop|restore|restore-plan|reseq|balance|auto-assign-p1)\/?$/, need: 'session' },
  { method: 'DELETE', path: /^\/api\/planning\/priority\/[^/]+\/?$/, need: 'session' },
  // Diagnostic dumps (OR status, extra qty, DPR rows, ids, JC keys/links). No page calls
  // them; they are for an admin chasing a data problem, not for anyone on the internet.
  { method: 'GET', path: /^\/api\/debug(\/|$)/, need: 'admin' },
  { method: 'GET', path: /^\/api\/dpr\/debug\/?$/, need: 'admin' },
  { method: 'GET', path: /^\/api\/planning\/debug-jc-link\/?$/, need: 'admin' },
  // Dec-2026 access audit: the HR employee form creates, edits and deletes logins and
  // took the actor from the X-User-Name header. It needs a verified login.
  { method: '*', path: /^\/api\/hr-performance\/employees(\/|$)/, need: 'session' },
  // Access Center (User Management): own rights for everyone logged in; the catalog and
  // report for user managers; role templates for Admins.
  { method: 'GET', path: /^\/api\/access\/me\/?$/, need: 'session' },
  { method: 'GET', path: /^\/api\/access\/(catalog|report)\/?$/, need: 'manageUsers' },
  { method: 'POST', path: /^\/api\/access\/roles\/(save|delete)\/?$/, need: 'admin' },
  { method: '*', path: /^\/api\/access(\/|$)/, need: 'admin' }
];

// Express routes case-insensitively by default and answers HEAD with the GET handler,
// so "/API/admin/backup" or "HEAD /api/admin/backup" used to reach the handler while
// skipping these (case-sensitive, GET-only) rules. Match on the lower-cased path and
// treat HEAD as GET. createApp also turns on case-sensitive routing as a second layer.
function findGuard(method, path) {
  let m = String(method || '').toUpperCase();
  if (m === 'HEAD') m = 'GET';
  const p = String(path || '').toLowerCase();
  return GUARDED_ROUTES.find((rule) => (rule.method === '*' || rule.method === m) && rule.path.test(p)) || null;
}

function routeGuardMiddleware(req, res, next) {
  const path = `${req.baseUrl || ''}${req.path || ''}`;
  const rule = findGuard(req.method, path);
  if (!rule) return next();

  const access = ACCESS[rule.need];
  if (!req.auth) {
    return res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Please log in again to use this feature (your login needs to be refreshed).'
    });
  }
  if (!access.allow(req.auth)) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: `This action needs ${access.label}.` });
  }
  return next();
}

module.exports = { routeGuardMiddleware, GUARDED_ROUTES, findGuard };
