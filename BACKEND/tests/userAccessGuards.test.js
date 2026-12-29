'use strict';

const { userChangeError } = require('../src/app/userAccessGuards');
const { findGuard } = require('../src/app/routeGuards');

const superadmin = { id: 1, role_code: 'superadmin' };
const admin = { id: 2, role_code: 'admin' };
const manager = { id: 3, role_code: 'hr_manager' }; // has User Management or HR access, not Admin
const operator = { id: 4, role_code: 'operator' };

describe('userChangeError', () => {
  test('superadmin can do anything', () => {
    expect(userChangeError(superadmin, admin, { newRole: 'superadmin', accessChange: true })).toBeNull();
    expect(userChangeError(superadmin, superadmin, { newRole: 'superadmin', accessChange: true })).toBeNull();
    expect(userChangeError(superadmin, null, { newRole: 'superadmin' })).toBeNull();
  });

  test('only superadmin can create, change or remove a superadmin', () => {
    expect(userChangeError(admin, null, { newRole: 'superadmin' })).toMatch(/Superadmin/);
    expect(userChangeError(admin, superadmin)).toMatch(/Superadmin/);
    expect(userChangeError(manager, superadmin)).toMatch(/Superadmin/);
  });

  test('admin can manage admins and everyone else', () => {
    expect(userChangeError(admin, null, { newRole: 'admin' })).toBeNull();
    expect(userChangeError(admin, { id: 9, role_code: 'admin' })).toBeNull();
    expect(userChangeError(admin, operator, { newRole: 'planner', accessChange: true })).toBeNull();
    expect(userChangeError(admin, admin, { newRole: 'admin', accessChange: true })).toBeNull();
  });

  test('a non-admin user manager cannot create, change or reset an admin', () => {
    expect(userChangeError(manager, null, { newRole: 'admin' })).toMatch(/Admin/);
    expect(userChangeError(manager, operator, { newRole: 'admin', accessChange: true })).toMatch(/Admin/);
    expect(userChangeError(manager, admin)).toMatch(/Admin/);
  });

  test('a non-admin user manager cannot change their own role or rights', () => {
    expect(userChangeError(manager, { id: 3, role_code: 'hr_manager' }, { newRole: 'hr_manager', accessChange: true }))
      .toMatch(/own role/);
    // ...but may change their own password (no access change).
    expect(userChangeError(manager, { id: 3, role_code: 'hr_manager' })).toBeNull();
  });

  test('a non-admin user manager can manage ordinary users', () => {
    expect(userChangeError(manager, null, { newRole: 'operator' })).toBeNull();
    expect(userChangeError(manager, operator, { newRole: 'planner', accessChange: true })).toBeNull();
    expect(userChangeError(manager, operator)).toBeNull();
  });

  test('no actor is refused', () => {
    expect(userChangeError(null, operator)).toMatch(/log in/);
  });

  test('role names are matched case-insensitively', () => {
    expect(userChangeError({ id: 5, role_code: 'SuperAdmin' }, admin, { newRole: 'ADMIN' })).toBeNull();
    expect(userChangeError(manager, null, { newRole: 'Admin' })).toMatch(/Admin/);
  });
});

describe('route guards (Dec-2026 access audit)', () => {
  test('creating a role needs Admin', () => {
    expect(findGuard('POST', '/api/roles/create').need).toBe('admin');
  });

  test('the HR employee form needs a verified login', () => {
    expect(findGuard('POST', '/api/hr-performance/employees').need).toBe('session');
    expect(findGuard('GET', '/api/hr-performance/employees').need).toBe('session');
    expect(findGuard('DELETE', '/api/hr-performance/employees/12').need).toBe('session');
    expect(findGuard('GET', '/api/hr-performance/employees-other')).toBeNull();
  });
});
