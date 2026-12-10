'use strict';

const c = require('../src/modules/hrms/attendanceCore');

const [GEN, A, B, C] = c.DEFAULT_SHIFTS;
// IST wall clock -> epoch ms
const at = (day, time) => c.fromLocalMin(c.dayStartMin(day) + c.timeMin(time));

describe('time helpers', () => {
  test('IST day and minutes round-trip', () => {
    const ms = at('2026-12-10', '09:05');
    expect(new Date(ms).toISOString()).toBe('2026-12-10T03:35:00.000Z');
    const lm = c.toLocalMin(ms);
    expect(c.dayOfMin(lm)).toBe('2026-12-10');
    expect(c.hhmm(lm)).toBe('09:05');
  });

  test('month days, weekday, validity', () => {
    expect(c.monthDays('2026-02')).toHaveLength(28);
    expect(c.monthDays('2028-02')).toHaveLength(29);
    expect(c.monthDays('2026-13')).toEqual([]);
    expect(c.weekday('2026-12-13')).toBe(0); // Sunday
    expect(c.validDay('2026-02-30')).toBe(false);
    expect(c.addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('sessions: punches -> work day', () => {
  test('night shift out after midnight stays on the start day', () => {
    const m = c.sessionsByDay([at('2026-12-10', '21:55'), at('2026-12-11', '06:04')], [C]);
    expect([...m.keys()]).toEqual(['2026-12-10']);
    expect(m.get('2026-12-10').punches).toHaveLength(2);
  });

  test('auto shift picks the nearest start (weekly rotation)', () => {
    const all = [GEN, A, B, C];
    const m = c.sessionsByDay([
      at('2026-12-07', '05:52'), at('2026-12-07', '14:03'), // A
      at('2026-12-14', '13:55'), at('2026-12-14', '22:01'), // B
      at('2026-12-21', '21:58'), at('2026-12-22', '06:00') // C
    ], all);
    expect(m.get('2026-12-07').shift.code).toBe('A');
    expect(m.get('2026-12-14').shift.code).toBe('B');
    expect(m.get('2026-12-21').shift.code).toBe('C');
    expect(m.has('2026-12-22')).toBe(false);
  });

  test('lunch punches stay inside one session', () => {
    const m = c.sessionsByDay([at('2026-12-10', '09:00'), at('2026-12-10', '13:00'), at('2026-12-10', '13:30'), at('2026-12-10', '17:35')], [GEN]);
    expect(m.get('2026-12-10').punches).toHaveLength(4);
  });
});

describe('evaluatePunches', () => {
  const ev = (inT, outT, shift = GEN, day = '2026-12-10') => {
    const start = c.dayStartMin(day) + c.timeMin(shift.start_time);
    const pts = [c.dayStartMin(day) + c.timeMin(inT)];
    if (outT) pts.push(c.dayStartMin(day) + c.timeMin(outT));
    return c.evaluatePunches(pts, shift, start);
  };

  test('full day, break taken off after 5 h', () => {
    const r = ev('08:55', '17:32');
    expect(r.status).toBe('P');
    expect(r.worked_minutes).toBe(517 - 30);
    expect(r.late_minutes).toBe(0);
  });

  test('late beyond grace, half day, short day', () => {
    expect(ev('09:09', '17:30').late_minutes).toBe(0);
    expect(ev('09:25', '17:30').late_minutes).toBe(25);
    expect(ev('09:00', '13:30').status).toBe('HD');
    expect(ev('09:00', '12:00').status).toBe('A');
  });

  test('one punch = missed punch', () => {
    expect(ev('09:00', null).status).toBe('MP');
  });

  test('OT in 30 minute blocks past the shift, 9 h limit flag', () => {
    const r = ev('09:00', '20:10'); // 670 gross - 30 = 640; shift net 480 -> 160 extra -> 150
    expect(r.ot_minutes).toBe(150);
    expect(r.over_limit).toBe(true);
    expect(ev('09:00', '17:50').ot_minutes).toBe(0); // 20 min extra < 30
  });
});

describe('buildDays + summarizeDays', () => {
  const base = {
    shifts: c.DEFAULT_SHIFTS, assigned: GEN, weekly_off: [0], today: '2026-12-10',
    days: c.daysBetween('2026-12-01', '2026-12-12'), holidays: new Map([['2026-12-08', 'Test holiday']]),
    leaves: new Map(), overrides: new Map(), punches: []
  };
  const punchDays = (days, inT = '09:00', outT = '17:35') => days.flatMap((d) => [at(d, inT), at(d, outT)]);

  test('present, absent, holiday, weekly off, future, today', () => {
    const days = c.buildDays({ ...base, punches: punchDays(['2026-12-01', '2026-12-02']) });
    const s = (d) => days.find((x) => x.day === d).status;
    expect(s('2026-12-01')).toBe('P');
    expect(s('2026-12-03')).toBe('A');
    expect(s('2026-12-06')).toBe('WO');
    expect(s('2026-12-08')).toBe('H');
    expect(s('2026-12-10')).toBe('PENDING');
    expect(s('2026-12-11')).toBe('FUTURE');
  });

  test('worked on holiday earns comp-off; leave and half leave', () => {
    const days = c.buildDays({
      ...base,
      punches: punchDays(['2026-12-08', '2026-12-04']),
      leaves: new Map([['2026-12-03', { code: 'CL', paid: true, half: 'none' }], ['2026-12-04', { code: 'SL', paid: true, half: 'first' }],
        ['2026-12-05', { code: 'LWP', paid: false, half: 'none' }]])
    });
    const d = (k) => days.find((x) => x.day === k);
    expect(d('2026-12-08').status).toBe('HW');
    expect(d('2026-12-08').comp_off).toBe(1);
    expect(d('2026-12-03').status).toBe('L');
    expect(d('2026-12-04')).toMatchObject({ status: 'HL', leave: 0.5, present: 0.5, absent: 0 });
    const s = c.summarizeDays(days);
    expect(s.paid_leave).toBe(1.5);
    expect(s.unpaid_leave).toBe(1);
    expect(s.comp_off_earned).toBe(1);
  });

  test('regularised times and on-duty override', () => {
    const days = c.buildDays({
      ...base,
      punches: [at('2026-12-02', '09:00')],
      overrides: new Map([['2026-12-02', { in_time: '09:00', out_time: '17:40', source: 'regularization' }], ['2026-12-03', { status: 'OD' }]])
    });
    expect(days.find((x) => x.day === '2026-12-02').status).toBe('P');
    expect(days.find((x) => x.day === '2026-12-03').status).toBe('OD');
  });

  test('not employed before joining, late cut every 3 late marks', () => {
    const lateDays = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    const days = c.buildDays({ ...base, doj: '2026-12-01', punches: punchDays(lateDays, '09:30', '17:45') });
    const s = c.summarizeDays(days, { late_marks_per_half_day: 3 });
    expect(s.late_marks).toBe(4);
    expect(s.late_cut).toBe(0.5);
    const before = c.buildDays({ ...base, doj: '2026-12-05' });
    expect(before[0].status).toBe('NA');
  });

  test('payable days = calendar - absent - unpaid - late cut', () => {
    const days = c.buildDays({ ...base, today: '2026-12-12', punches: punchDays(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07', '2026-12-09']) });
    const s = c.summarizeDays(days);
    // 12 days: 7 present, Sun 6 WO, 8 holiday, absent 10, 11 -> 2 absent (12th is Sat, no punch -> today pending)
    expect(s.absent).toBe(2);
    expect(s.payable_days).toBe(10);
  });
});

describe('punch file import', () => {
  test('reads common biometric exports', () => {
    const { punches, errors } = c.parsePunchFile([
      'Emp Code,Date,Time',
      'E001,10/12/2026,09:02:11',
      'E001,2026-12-10 17:40',
      '"E002";10-Dec-2026;05:31 PM',
      'E003\t10.12.2026 21:58',
      'E004,31/02/2026,09:00',
      ''
    ].join('\n'));
    expect(errors).toHaveLength(1);
    expect(errors[0].line).toBe(6);
    expect(punches.map((p) => [p.code, p.day, p.time])).toEqual([
      ['E001', '2026-12-10', '09:02'], ['E001', '2026-12-10', '17:40'], ['E002', '2026-12-10', '17:31'], ['E003', '2026-12-10', '21:58']
    ]);
    expect(punches[0].ms).toBe(at('2026-12-10', '09:02'));
  });
});

describe('leave rules', () => {
  const off = (d) => c.weekday(d) === 0 || d === '2026-12-08';

  test('leave days skip weekly off and holidays; half day', () => {
    expect(c.leaveDays({ from: '2026-12-05', to: '2026-12-09' }, off)).toBe(3);
    expect(c.leaveDays({ from: '2026-12-09', to: '2026-12-09', half: 'first' }, off)).toBe(0.5);
    expect(c.leaveDays({ from: '2026-12-06', to: '2026-12-06', half: 'first' }, off)).toBe(0);
  });

  test('request validation', () => {
    const cl = c.DEFAULT_LEAVE_TYPES[1];
    const ml = c.DEFAULT_LEAVE_TYPES[4];
    expect(c.validateLeaveRequest({ from_day: '2026-12-10', reason: 'Family' }, cl, '2026-12-10')).toMatchObject({ from: '2026-12-10', to: '2026-12-10', half: 'none' });
    expect(() => c.validateLeaveRequest({ from_day: '2026-12-30', to_day: '2027-01-02', reason: 'x' }, cl)).toThrow(/year end/);
    expect(() => c.validateLeaveRequest({ from_day: '2026-12-10', half: 'first', reason: 'x' }, ml)).toThrow(/half day/);
    expect(() => c.validateLeaveRequest({ from_day: '2026-12-10' }, cl)).toThrow(/reason/);
  });

  test('Factories Act EL and pro-rata quotas', () => {
    expect(c.factoriesActEl(239)).toBe(0);
    expect(c.factoriesActEl(240)).toBe(12);
    expect(c.factoriesActEl(299)).toBe(14);
    expect(c.factoriesActEl(230, 245)).toBe(11); // 15 days leave make it eligible, earn only on worked days
    expect(c.proRataQuota(7, '2025-03-01', 2026)).toBe(7);
    expect(c.proRataQuota(7, '2026-07-15', 2026)).toBe(3.5); // 6 months left -> 3.5
    expect(c.proRataQuota(7, '2026-12-01', 2026)).toBe(0.5);
    expect(c.proRataQuota(7, '2027-01-01', 2026)).toBe(0);
  });

  test('shift and leave type validation', () => {
    expect(c.validateShift({ code: 'g', name: 'Gen', start_time: '09:00', end_time: '17:30' }).code).toBe('G');
    expect(() => c.validateShift({ code: 'AUTO', name: 'x', start_time: '09:00', end_time: '17:00' })).toThrow();
    expect(() => c.validateShift({ code: 'X', name: 'x', start_time: '09:00', end_time: '12:00' })).toThrow(/longer than the shift/);
    expect(c.validateShift({ code: 'N', name: 'Night', start_time: '22:00', end_time: '06:00' }).full_day_minutes).toBe(420);
    expect(() => c.validateLeaveType({ code: 'CL', name: 'Casual', accrual: 'yearly' })).toThrow(/days per year/);
    expect(c.validateLeaveType({ code: 'cl', name: 'Casual', accrual: 'yearly', annual_quota: '7' })).toMatchObject({ code: 'CL', annual_quota: 7, paid: true });
  });
});
