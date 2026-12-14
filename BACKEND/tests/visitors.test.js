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

describe('phase 3: blocklist and reports', () => {
  const actor = (o = {}) => core.makeActor({ username: 'meena', role: 'operator', factory_id: 1, people: [], approverOf: [{ factory_id: 1, department: 'Purchase', level: 'main' }], ...o });

  test('a blocklisted visitor needs a note even from the department approver', () => {
    const a = actor();
    expect(core.allowed(a, visit({ blocked: false }), {}).note_required).toBe(false);
    const c = core.allowed(a, visit({ blocked: true }), {});
    expect(c.approve).toBe(true);
    expect(c.note_required).toBe(true);
  });

  test('overstay minutes: past the booked end time, past the day, still inside', () => {
    const v = { visit_date: '2026-12-10', time_to: '12:00', checkin_at: '2026-12-10T05:00:00Z' };
    expect(core.overstayMinutes({ ...v, checkout_at: '2026-12-10T06:00:00Z' })).toBeNull();      // left 11:30 IST
    expect(core.overstayMinutes({ ...v, checkout_at: '2026-12-10T07:00:00Z' })).toBe(30);        // left 12:30 IST
    expect(core.overstayMinutes({ ...v, time_to: '', checkout_at: '2026-12-10T12:00:00Z' })).toBeNull(); // same day
    expect(core.overstayMinutes({ ...v, time_to: '', checkout_at: '2026-12-10T19:00:00Z' })).toBe(31);  // 00:30 IST next day
    expect(core.overstayMinutes({ ...v, checkout_at: null }, new Date('2026-12-10T07:30:00Z').getTime())).toBe(60);
    expect(core.overstayMinutes({ visit_date: '2026-12-10', time_to: '12:00', checkin_at: null })).toBeNull();
  });

  test('report totals, waits, groups and overstays', () => {
    const rows = [
      { visit_no: 'VIS-1', kind: 'walkin', status: 'left', department: 'Purchase', host_username: 'ravi', host_name: 'Ravi', company: 'ABC',
        people_count: 2, visit_date: '2026-12-10', time_to: '', created_at: '2026-12-10T04:00:00Z', decided_at: '2026-12-10T04:10:00Z',
        checkin_at: '2026-12-10T04:12:00Z', checkout_at: '2026-12-10T05:12:00Z', escalated_at: null },
      { visit_no: 'VIS-2', kind: 'walkin', status: 'rejected', department: 'Purchase', host_username: 'ravi', host_name: 'Ravi', company: 'abc ',
        people_count: 1, visit_date: '2026-12-10', time_to: '', created_at: '2026-12-10T06:00:00Z', decided_at: '2026-12-10T06:30:00Z',
        checkin_at: null, checkout_at: null, escalated_at: '2026-12-10T06:10:00Z' },
      { visit_no: 'VIS-3', kind: 'booked', status: 'left', department: 'Stores', host_username: 'meena', host_name: 'Meena', company: '',
        people_count: 1, visit_date: '2026-12-11', time_to: '11:00', created_at: '2026-12-09T04:00:00Z', decided_at: '2026-12-09T04:05:00Z',
        checkin_at: '2026-12-11T04:00:00Z', checkout_at: '2026-12-11T06:00:00Z', escalated_at: null },
      { visit_no: 'VIS-4', kind: 'booked', status: 'no_show', department: 'Stores', host_username: 'meena', host_name: 'Meena', company: '',
        people_count: 1, visit_date: '2026-12-11', time_to: '', created_at: '2026-12-09T04:00:00Z', decided_at: null,
        checkin_at: null, checkout_at: null, escalated_at: null }
    ];
    const r = core.buildReport(rows, new Date('2026-12-11T10:00:00Z').getTime());
    expect(r.totals).toMatchObject({ visits: 4, walkins: 2, booked: 2, came: 2, people: 3, rejected: 1, no_show: 1, escalated: 1 });
    expect(r.totals.avg_wait_min).toBe(20);        // walk-ins only: 10 and 30
    expect(r.totals.median_wait_min).toBe(20);
    expect(r.totals.waited_over_15).toBe(1);
    expect(r.totals.avg_inside_min).toBe(90);      // 60 and 120
    expect(r.by_day.map((d) => [d.day, d.visits])).toEqual([['2026-12-10', 2], ['2026-12-11', 2]]);
    expect(r.by_department[0]).toMatchObject({ department: 'Purchase', visits: 2, rejected: 1, escalated: 1 });
    expect(r.by_host.map((h) => h.host)).toEqual(['Ravi', 'Meena']);
    expect(r.overstays).toHaveLength(1);           // VIS-3 left 11:30 IST, booked till 11:00
    expect(r.overstays[0]).toMatchObject({ visit_no: 'VIS-3', over_min: 30, still_inside: false });
    expect(r.by_hour).toEqual([{ hour: 9, arrivals: 2 }]); // 09:42 and 09:30 IST
    expect(r.companies).toEqual([{ company: 'ABC', visits: 2, came: 1 }]);
  });

  test('empty report', () => {
    const r = core.buildReport([]);
    expect(r.totals.visits).toBe(0);
    expect(r.totals.avg_wait_min).toBeNull();
    expect(r.overstays).toEqual([]);
  });
});

describe('factory LOCAL copy', () => {
  const notify = require('../src/modules/visitors/visitorNotify');

  test('visit numbers from MAIN and from a factory server are read back', () => {
    expect(core.visitNoFrom('VIS-12')).toBe('VIS-00012');
    expect(core.visitNoFrom('vis 00012')).toBe('VIS-00012');
    expect(core.visitNoFrom('VIS-F2-3')).toBe('VIS-F2-0003');
    expect(core.visitNoFrom('vis-f1-0007')).toBe('VIS-F1-0007');
    expect(core.visitNoFrom('9876543210')).toBe('');
  });

  test('factory server address is only http(s)://host[:port]', () => {
    expect(core.cleanLocalUrl('')).toBe('');
    expect(core.cleanLocalUrl('http://192.168.1.173:3001/')).toBe('http://192.168.1.173:3001');
    expect(core.cleanLocalUrl('javascript:alert(1)')).toBeNull();
    expect(core.cleanLocalUrl('http://x.test/visitor_gate.html')).toBeNull();
  });

  test('no "please approve" message once the visit was decided (e.g. on the factory server)', async () => {
    const db = { query: async () => ({ rows: [{ username: 'meena' }] }) };
    const v = { visit_no: 'VIS-F1-0001', factory_id: 1, kind: 'walkin', status: 'approved', visitor_name: 'Sam', department: 'Purchase',
      purpose: 'Meeting', host_username: 'ravi', created_by: 'guard1', visit_date: core.istToday(), people_count: 1 };
    expect(await notify.messagesFor(db, { kind: 'submitted', by_user: 'guard1' }, v)).toEqual([]);
    const waiting = await notify.messagesFor(db, { kind: 'submitted', by_user: 'guard1' }, { ...v, status: 'pending' });
    expect(waiting[0].to).toEqual(['ravi']);
    const inside = await notify.messagesFor(db, { kind: 'checked_in', by_user: 'guard1', created_at: new Date() }, { ...v, status: 'inside' });
    expect(inside[0].to).toEqual(['ravi']); // not the guard who did it
  });
});

describe('all visitors + dashboard', () => {
  const mk = (role, people = []) => core.makeActor({ username: 'u', role, people });
  test('only Super Admin, Admin, CFO, visitor admins and the view-only list see all visitors', () => {
    expect(mk('superadmin').anySeesAll).toBe(true);
    expect(mk('admin').anySeesAll).toBe(true);
    expect(mk('cfo').anySeesAll).toBe(true);
    expect(mk('unit_cfo').anySeesAll).toBe(true);
    expect(mk('operator').anySeesAll).toBe(false);
    expect(mk('cfox').anySeesAll).toBe(false);
    const viewer = mk('operator', [{ kind: 'viewer', factory_id: 2 }]);
    expect(viewer.seesAll(2)).toBe(true);
    expect(viewer.seesAll(1)).toBe(false);
    expect(core.canSee(viewer, { factory_id: 2, department: 'x' })).toBe(true);
    expect(core.canDecide(viewer, { factory_id: 2, department: 'x', status: 'pending', kind: 'walkin' })).toBe(false);
    expect(core.canSee(mk('operator'), { factory_id: 2, department: 'x' })).toBe(false);
  });
  test('dashboard counts today, 30 days and 12 months', () => {
    const s = core.buildStats([
      { visit_date: '2026-12-13', status: 'inside', kind: 'walkin', people_count: 2, checkin_at: '2026-12-13T05:00:00Z' },
      { visit_date: '2026-12-13', status: 'pending', kind: 'walkin' },
      { visit_date: '2026-12-13', status: 'approved', kind: 'booked' },
      { visit_date: '2026-11-02', status: 'left', kind: 'booked', checkin_at: '2026-11-02T06:00:00Z', checkout_at: '2026-11-02T08:00:00Z' }
    ], '2026-12-13');
    expect(s.today).toMatchObject({ visits: 3, came: 1, people: 2, inside: 1, waiting: 1, expected: 1 });
    expect(s.days).toHaveLength(30);
    expect(s.days[29]).toMatchObject({ day: '2026-12-13', visits: 3, came: 1 });
    expect(s.months).toHaveLength(12);
    expect(s.months[10]).toMatchObject({ month: '2026-11', visits: 1, came: 1 });
    expect(s.month).toMatchObject({ month: '2026-12', visits: 3, came: 1 });
  });
  test('left today counts overnight visitors who went out today', () => {
    const s = core.buildStats([
      { visit_date: '2026-12-12', status: 'left', kind: 'booked', checkin_at: '2026-12-12T12:00:00Z', checkout_at: '2026-12-13T04:00:00Z' },
      { visit_date: '2026-12-13', status: 'left', kind: 'walkin', checkin_at: '2026-12-13T05:00:00Z', checkout_at: '2026-12-13T07:00:00Z' },
      { visit_date: '2026-12-11', status: 'left', kind: 'booked', checkin_at: '2026-12-11T05:00:00Z', checkout_at: '2026-12-11T07:00:00Z' }
    ], '2026-12-13');
    expect(s.today).toMatchObject({ came: 1, left: 2 });
  });
});

describe('physical visitor passes', () => {
  test('pass numbers are read from text or a list', () => {
    expect(core.parsePasses('3, 7 3')).toEqual([3, 7]);
    expect(core.parsePasses([12, '4'])).toEqual([4, 12]);
    expect(core.parsePasses('')).toEqual([]);
    expect(core.parsePasses('2, x')).toBeNull();
    expect(core.parsePasses([0])).toBeNull();
  });
  test('one free pass per person, inside the gate range', () => {
    expect(core.passProblem([3, 7], 2, 20, [])).toBeNull();
    expect(core.passProblem([3], 2, 20, [])).toMatch(/Give 2 visitor passes/);
    expect(core.passProblem([3, 7], 1, 20, [])).toMatch(/Give 1 visitor pass/);
    expect(core.passProblem([21], 1, 20, [])).toMatch(/1 to 20/);
    expect(core.passProblem([7], 1, 20, [7, 9])).toMatch(/Pass 7 is with a visitor/);
    expect(core.passProblem([], 3, 0, [])).toBeNull(); // passes switched off
  });
});
