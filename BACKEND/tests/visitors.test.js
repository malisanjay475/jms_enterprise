'use strict';

const core = require('../src/modules/visitors/visitorCore');
const { isPublicApi } = require('../src/app/sessionPolicy');

const IST = (iso) => new Date(iso).getTime(); // instants given in UTC
const visit = (o = {}) => ({
  id: 1, factory_id: 1, kind: 'walkin', status: 'pending', department: 'Purchase',
  host_username: 'Ravi', created_by: 'visitor', visit_date: core.istToday(), time_to: '', ...o
});

describe('visitor rules', () => {
  test('mobile numbers are normalised to 10 digits', () => {
    expect(core.normalizeMobile('+91 98765 43210')).toBe('9876543210');
    expect(core.normalizeMobile('09876543210')).toBe('9876543210');
    expect(core.normalizeMobile('12345')).toBe('');
    expect(core.normalizeMobile('5876543210')).toBe(''); // Indian mobiles start 6-9
  });

  test('India date and time', () => {
    expect(core.istToday(IST('2026-12-11T19:00:00Z'))).toBe('2026-12-12'); // 00:30 IST next day
    expect(core.istNow(IST('2026-12-11T04:30:00Z'))).toBe('10:00');
  });

  test('pass token is read from a scanned link or the bare token', () => {
    const t = 'a'.repeat(32);
    expect(core.tokenFromScan(`https://x.test/visit.html?p=${t}`)).toBe(t);
    expect(core.tokenFromScan(t.toUpperCase())).toBe(t);
    expect(core.tokenFromScan('VIS-00001')).toBe('');
  });

  test('daily gate code changes by day and is checked', () => {
    const s = 'secret';
    const now = IST('2026-12-11T06:00:00Z');
    const c = core.dailyCode(s, 'ab12', core.istToday(now));
    expect(c).toMatch(/^[a-f0-9]{10}$/);
    expect(core.dailyCodeOk(s, 'ab12', c, now)).toBe(true);
    expect(core.dailyCodeOk(s, 'ab12', c, now + 86400000)).toBe(false);
    expect(core.dailyCodeOk(s, 'other', c, now)).toBe(false);
    expect(core.dailyCodeOk(s, 'ab12', '', now)).toBe(false);
  });

  test('host key hides the username and cannot be forged', () => {
    const k = core.hostKey('secret', 'Ravi Kumar');
    expect(k).not.toContain('Ravi');
    expect(core.hostFromKey('secret', k)).toBe('Ravi Kumar');
    expect(core.hostFromKey('other-secret', k)).toBeNull();
    expect(core.hostFromKey('secret', k.slice(0, -2) + 'AA')).toBeNull();
    expect(core.hostFromKey('secret', 'garbage')).toBeNull();
  });

  test('overstay after the time window or the day', () => {
    const now = IST('2026-12-11T12:00:00Z'); // 17:30 IST
    const day = core.istToday(now);
    expect(core.overstay({ status: 'inside', visit_date: day, time_to: '17:00' }, now)).toBe(true);
    expect(core.overstay({ status: 'inside', visit_date: day, time_to: '18:00' }, now)).toBe(false);
    expect(core.overstay({ status: 'inside', visit_date: '2026-12-10', time_to: '' }, now)).toBe(true);
    expect(core.overstay({ status: 'approved', visit_date: '2026-12-10', time_to: '' }, now)).toBe(false);
  });
});

describe('who may decide', () => {
  const host = core.makeActor({ username: 'ravi', role: 'operator' });
  const approver = core.makeActor({ username: 'meena', role: 'operator', approverOf: [{ factory_id: 1, department: 'purchase', level: 'main' }] });
  const otherDept = core.makeActor({ username: 'raj', role: 'operator', approverOf: [{ factory_id: 1, department: 'Stores', level: 'main' }] });
  const guard = core.makeActor({ username: 'guard1', role: 'operator', people: [{ kind: 'security', factory_id: 1 }] });
  const booker = core.makeActor({ username: 'sunil', role: 'operator', people: [{ kind: 'booker', factory_id: 1 }] });
  const admin = core.makeActor({ username: 'boss', role: 'superadmin' });

  test('walk-in: host, department approver and admin decide; others do not', () => {
    const v = visit();
    expect(core.canDecide(host, v)).toBe(true);
    expect(core.canDecide(approver, v)).toBe(true);
    expect(core.canDecide(admin, v)).toBe(true);
    expect(core.canDecide(otherDept, v)).toBe(false);
    expect(core.canDecide(guard, v)).toBe(false);
  });

  test('security decides only when the factory allows it, and must write a note', () => {
    const v = visit();
    expect(core.canDecide(guard, v, { security_can_approve: true })).toBe(true);
    expect(core.allowed(guard, v, { security_can_approve: true }).note_required).toBe(true);
    expect(core.allowed(host, v).note_required).toBe(false);
  });

  test('a booker cannot approve their own booking', () => {
    const v = visit({ kind: 'booked', status: 'booked', host_username: 'sunil', created_by: 'sunil' });
    expect(core.canDecide(booker, v)).toBe(false);
    expect(core.canDecide(approver, v)).toBe(true);
    expect(core.allowed(booker, v).cancel).toBe(true);
    expect(core.allowed(booker, v).share).toBe(true);
  });

  test('nothing to decide once approved; only security checks in, and only today', () => {
    const v = visit({ status: 'approved' });
    expect(core.canDecide(approver, v)).toBe(false);
    expect(core.allowed(guard, v).checkin).toBe(true);
    expect(core.allowed(host, v).checkin).toBe(false);
    expect(core.allowed(guard, visit({ status: 'approved', visit_date: '2020-01-01' })).checkin).toBe(false);
    expect(core.allowed(guard, visit({ status: 'inside' })).checkout).toBe(true);
  });

  test('security of another factory has no say', () => {
    const v = visit({ factory_id: 2, status: 'approved' });
    expect(core.allowed(guard, v).checkin).toBe(false);
    expect(core.canSee(guard, v)).toBe(false);
  });

  test('roles add up', () => {
    expect(booker.isBooker).toBe(true);
    expect(approver.isBooker).toBe(true);
    expect(host.isBooker).toBe(false);
    expect(guard.anySecurity).toBe(true);
    expect(admin.isAdmin(5)).toBe(true);
    expect(booker.canBookFor(1)).toBe(true);
    expect(booker.canBookFor(2)).toBe(false);
  });
});

describe('public paths', () => {
  test('only the visitor form is public', () => {
    expect(isPublicApi('/api/visit/gate/ab12cd34ef')).toBe(true);
    expect(isPublicApi('/api/visit/submit')).toBe(true);
    expect(isPublicApi('/api/visit/status/abc')).toBe(true);
    expect(isPublicApi('/api/visit/hosts')).toBe(true);
    expect(isPublicApi('/api/visitors/visits')).toBe(false);
    expect(isPublicApi('/api/visit/other')).toBe(false);
  });
});

describe('notifications', () => {
  const notify = require('../src/modules/visitors/visitorNotify');
  const db = {
    query: jest.fn(async (sql) => {
      if (/FROM vm_approvers/.test(sql)) return { rows: [{ username: 'Meena' }] };
      return { rows: [] };
    })
  };
  const v = { visit_no: 'VIS-00001', factory_id: 1, kind: 'walkin', status: 'pending', visitor_name: 'Amit', company: 'ABC',
    purpose: 'Meeting', department: 'Purchase', host_username: 'Ravi', host_name: 'Ravi', mobile: '9876543210',
    people_count: 1, visit_date: core.istToday(), created_by: 'visitor', blocked: true };

  test('a walk-in goes to the host, with the blocklist warning', async () => {
    const m = await notify.messagesFor(db, { kind: 'submitted', by_user: 'visitor' }, v);
    expect(m).toHaveLength(1);
    expect(m[0].to).toEqual(['Ravi']);
    expect(m[0].text).toMatch(/blocklist/);
  });

  test('escalation goes to the department, not the host again', async () => {
    const m = await notify.messagesFor(db, { kind: 'escalated', by_user: 'system', note: '12 min' }, v);
    expect(m[0].to).toEqual(['Meena']);
  });

  test('no message to the person who acted', async () => {
    const m = await notify.messagesFor(db, { kind: 'approved', by_user: 'Ravi' }, v);
    expect(m[0].to).toEqual([]);
  });
});
