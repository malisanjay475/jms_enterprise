'use strict';

// Who may change whose login. Used by User Management (/api/users/*) and the HR
// employee form (/api/hr-performance/employees), which both write the users table.
//
// Rules (Dec-2026 audit):
//  - Superadmin can do anything.
//  - Only a Superadmin may create, edit, delete or reset the password of a Superadmin,
//    or give someone the Superadmin role.
//  - Only an Admin (or Superadmin) may do the same for an Admin, or give the Admin role.
//  - Someone who manages users but is not an Admin may not change their own role or
//    rights (they could otherwise give themselves everything).

function roleOf(user) {
  return String((user && (user.role_code ?? user.role)) || '').trim().toLowerCase();
}

function isSuperadmin(user) {
  return roleOf(user) === 'superadmin';
}

function isAdminLike(user) {
  const r = roleOf(user);
  return r === 'admin' || r === 'superadmin';
}

/**
 * @param {object} actor   the logged-in user ({ id, role_code })
 * @param {object|null} target  the existing user being changed (null when creating)
 * @param {object} [opts]
 * @param {string} [opts.newRole]       role being given (omit when the role is not changing)
 * @param {boolean} [opts.accessChange] true when role / rights / factories are being changed
 * @returns {string|null} an error message, or null when allowed
 */
function userChangeError(actor, target, opts = {}) {
  if (!actor) return 'Please log in again.';
  if (isSuperadmin(actor)) return null;

  const newRole = opts.newRole != null ? String(opts.newRole).trim().toLowerCase() : null;
  if (newRole === 'superadmin' || (target && isSuperadmin(target))) {
    return 'Only a Superadmin can create, change or remove a Superadmin.';
  }
  if (isAdminLike(actor)) return null;

  if (newRole === 'admin' || (target && isAdminLike(target))) {
    return 'Only an Admin or Superadmin can create, change or remove an Admin.';
  }
  if (opts.accessChange && target && actor.id != null && Number(actor.id) === Number(target.id)) {
    return 'You cannot change your own role or rights. Ask an Admin.';
  }
  return null;
}

module.exports = { userChangeError, isAdminLike, isSuperadmin, roleOf };
