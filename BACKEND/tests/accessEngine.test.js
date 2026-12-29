'use strict';

const access = require('../src/modules/access/accessEngine');
const { cleanTemplate } = require('../src/modules/access/registerAccessRoutes');
const { findGuard } = require('../src/app/routeGuards');

const { setCache } = access.__test;

afterEach(() => setCache({}));

describe('access engine – defaults keep the old role rules', () => {
  test('superadmin always has every right, even if unticked', () => {
    setCache({ roles: [{ code: 'superadmin', permissions: { __rights: { 'dpr.delete_entry': false } } }] });
    const sa = { username: 'boss', role_code: 'superadmin', permissions: { __rights: { 'dpr.delete_entry': false } } };
    expect(access.hasRight(sa, 'dpr.delete_entry')).toBe(true);
    expect(access.hasRight({ username: 'superadmin', role_code: 'admin' }, 'masters.verify_nkb')).toBe(true);
    expect(Object.values(access.effectiveRights(sa)).every(Boolean)).toBe(true);
  });

  test('admin has every right by default', () => {
    const admin = { username: 'a', role_code: 'admin' };
    for (const r of access.RIGHTS) expect(access.hasRight(admin, r.key)).toBe(true);
  });

  test('old hard-coded role lists are the defaults', () => {
    expect(access.hasRight({ username: 'p', role_code: 'planner' }, 'dpr.delete_entry')).toBe(true);
    expect(access.hasRight({ username: 'p', role_code: 'sr__ppc_manager' }, 'planning.delete_plan')).toBe(true);
    expect(access.hasRight({ username: 'p', role_code: 'Sr. PPC Manager' }, 'planning.extra_qty')).toBe(true);
    expect(access.hasRight({ username: 'p', role_code: 'ppc_manager' }, 'planning.extra_qty')).toBe(false);
    expect(access.hasRight({ username: 'h', role_code: 'hr_manager' }, 'hr.manage')).toBe(true);
    expect(access.hasRight({ username: 'o', role_code: 'operator' }, 'hr.manage')).toBe(false);
    expect(access.hasRight({ username: 'm', role_code: 'molding_assistant_manager' }, 'planning.approve_moulding')).toBe(true);
    expect(access.hasRight({ username: 't', role_code: 'maintenance_tech' }, 'maintenance.manage_mould')).toBe(true);
    expect(access.hasRight({ username: 'q', role_code: 'operator' }, 'masters.verify_nkb')).toBe(false);
  });

  test('role label matches where the old code matched labels', () => {
    setCache({ roles: [{ code: 'shift_lead', label: 'JMS Supervisor' }, { code: 'gm2', label: 'General Manager (Plant)' }] });
    expect(access.hasRight({ username: 'x', role_code: 'shift_lead' }, 'dpr.delete_entry')).toBe(true);
    expect(access.hasRight({ username: 'x', role_code: 'gm2' }, 'masters.verify_gm')).toBe(true);
    expect(access.hasRight({ username: 'x', role_code: 'shift_lead' }, 'planning.delete_plan')).toBe(false);
  });

  test('role pattern (Order Tracker WIP: any ppc / plan role)', () => {
    expect(access.hasRight({ username: 'x', role_code: 'planning_head' }, 'planning.order_wip')).toBe(true);
    expect(access.hasRight({ username: 'x', role_code: 'quality' }, 'planning.order_wip')).toBe(false);
  });

  test('unknown right is refused for everyone but superadmin', () => {
    expect(access.hasRight({ username: 'a', role_code: 'admin' }, 'no.such.right')).toBe(false);
    expect(access.hasRight({ username: 'a', role_code: 'superadmin' }, 'no.such.right')).toBe(true);
  });
});

describe('access engine – ticks', () => {
  test("a person's own tick wins over role template and default", () => {
    setCache({ roles: [{ code: 'operator', permissions: { __rights: { 'dpr.delete_entry': false } } }] });
    const op = { username: 'ram', role_code: 'operator', permissions: { __rights: { 'dpr.delete_entry': true } } };
    expect(access.explainRight(op, 'dpr.delete_entry')).toEqual({ allowed: true, source: 'user' });
    const planner = { username: 'p', role_code: 'planner', permissions: { __rights: { 'dpr.delete_entry': false } } };
    expect(access.explainRight(planner, 'dpr.delete_entry')).toEqual({ allowed: false, source: 'user' });
  });

  test('role template wins over the default', () => {
    setCache({ roles: [{ code: 'store', permissions: { __rights: { 'shifting.close_job': true } } },
      { code: 'planner', permissions: { __rights: { 'dpr.delete_entry': false } } }] });
    expect(access.explainRight({ username: 's', role_code: 'store' }, 'shifting.close_job')).toEqual({ allowed: true, source: 'role' });
    expect(access.explainRight({ username: 'p', role_code: 'planner' }, 'dpr.delete_entry')).toEqual({ allowed: false, source: 'role' });
  });

  test('admin can be refused a right by an explicit untick', () => {
    const admin = { username: 'a', role_code: 'admin', permissions: { __rights: { 'planning.extra_qty': false } } };
    expect(access.hasRight(admin, 'planning.extra_qty')).toBe(false);
  });

  test('user ticks are read from the cache when the caller passes only username + role', () => {
    setCache({ users: [{ username: 'Ravi', role_code: 'operator', permissions: { __rights: { 'quality.fpa_approve': true } } }] });
    expect(access.hasRight({ username: 'ravi', role_code: 'operator' }, 'quality.fpa_approve')).toBe(true);
  });

  test('pages: own tick over role tick; role app ticks only when set', () => {
    setCache({ roles: [{ code: 'operator', permissions: { __pages: { 'dpr.html': false, 'pdf_tools.html': true }, __apps: { dpr: true } } }] });
    const u = { username: 'x', role_code: 'operator', permissions: { __pages: { 'DPR.html': true } } };
    expect(access.effectivePages(u)).toEqual({ 'dpr.html': true, 'pdf_tools.html': true });
    expect(access.roleApps(u)).toEqual({ dpr: true });
    expect(access.roleApps({ username: 'y', role_code: 'planner' })).toBeNull();
  });
});

describe('role template cleaning', () => {
  test('keeps known rights, page/app booleans and action maps; drops junk', () => {
    const out = cleanTemplate({
      __rights: { 'dpr.delete_entry': true, 'made.up': true, 'hr.manage': 'yes' },
      __pages: { 'dpr.html': true, 'x.html': 'no' },
      __apps: { dpr: false },
      planning: { view: true, edit: false, hack: 'x' },
      ai_access: true,
      bad: [1, 2]
    });
    expect(out).toEqual({
      __rights: { 'dpr.delete_entry': true },
      __pages: { 'dpr.html': true },
      __apps: { dpr: false },
      planning: { view: true, edit: false },
      ai_access: true
    });
  });
});

describe('access route guards', () => {
  test('me = any login, catalog/report = user managers, roles = admin', () => {
    expect(findGuard('GET', '/api/access/me').need).toBe('session');
    expect(findGuard('GET', '/api/access/catalog').need).toBe('manageUsers');
    expect(findGuard('GET', '/api/access/report').need).toBe('manageUsers');
    expect(findGuard('POST', '/api/access/roles/save').need).toBe('admin');
    expect(findGuard('POST', '/api/access/roles/delete').need).toBe('admin');
    expect(findGuard('POST', '/api/access/anything').need).toBe('admin');
  });
});
