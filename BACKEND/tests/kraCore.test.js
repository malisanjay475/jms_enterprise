'use strict';

const C = require('../src/modules/kra/kraCore');
const { IT_TEAM_TEMPLATES } = require('../src/modules/kra/kraSeeds');

describe('KRA periods', () => {
  test('a week is Monday..Sunday and belongs to the month of its Saturday', () => {
    const p = C.periodOf('weekly', '2027-01-01'); // Friday
    expect(p.start).toBe('2026-12-28');
    expect(p.end).toBe('2027-01-03');
    expect(p.month).toBe('2027-01-01'); // Saturday 2-Jan
  });

  test('monthly period is the calendar month', () => {
    expect(C.periodOf('monthly', '2027-02-14')).toMatchObject({ start: '2027-02-01', end: '2027-02-28' });
  });

  test('daily periods skip Sundays and stop at the cut-off', () => {
    const days = C.periodsInMonth('daily', '2027-01', '2027-01-01', null, '2027-01-05');
    expect(days.map((d) => d.start)).toEqual(['2027-01-01', '2027-01-02', '2027-01-04', '2027-01-05']);
    expect(days[3].open).toBe(true);
  });

  test('weeks in January 2027 for a KRA starting 1-Jan', () => {
    const w = C.periodsInMonth('weekly', '2027-01', '2027-01-01', null, '2027-01-31');
    expect(w.map((x) => x.start)).toEqual(['2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']);
  });

  test('the month is open until it ends', () => {
    expect(C.periodsInMonth('monthly', '2027-01', '2027-01-01', null, '2027-01-20')).toEqual([]);
    expect(C.periodsInMonth('monthly', '2027-01', '2027-01-01', null, '2027-01-20', true)[0].open).toBe(true);
  });
});

describe('KRA scoring', () => {
  const item = (o) => ({ marks: 10, scoring: 'linear', ...o });

  test('at least: in proportion, capped at full marks', () => {
    const it = item({ input_type: 'count', target_op: '>=', target_num: 2 });
    expect(C.suggestedMarks(it, { actual_num: 1 })).toBe(5);
    expect(C.suggestedMarks(it, { actual_num: 3 })).toBe(10);
  });

  test('at most (bugs < 5%): full up to the limit, 0 at twice the limit', () => {
    const it = item({ input_type: 'percent', target_op: '<=', target_num: 5 });
    expect(C.suggestedMarks(it, { actual_num: 4 })).toBe(10);
    expect(C.suggestedMarks(it, { actual_num: 7.5 })).toBe(5);
    expect(C.suggestedMarks(it, { actual_num: 12 })).toBe(0);
  });

  test('all or nothing', () => {
    const it = item({ input_type: 'percent', target_op: '>=', target_num: 100, scoring: 'all_or_nothing' });
    expect(C.suggestedMarks(it, { actual_num: 99 })).toBe(0);
    expect(C.suggestedMarks(it, { actual_num: 100 })).toBe(10);
  });

  test('auto uses the system value, manager waits for the reviewer', () => {
    expect(C.suggestedMarks(item({ input_type: 'auto', target_op: '>=', target_num: 90 }), { auto_value: 45, actual_num: 100 })).toBe(5);
    expect(C.suggestedMarks(item({ input_type: 'manager' }), { actual_num: 1 })).toBeNull();
  });

  test('approved marks win over the suggestion', () => {
    const it = item({ input_type: 'count', target_op: '>=', target_num: 2 });
    expect(C.entryMarks(it, { actual_num: 2, marks_awarded: 7, entry_state: 'approved' })).toBe(7);
    expect(C.entryMarks(it, { actual_num: 2, marks_awarded: 7, entry_state: 'submitted' })).toBe(10);
  });
});

describe('IT team templates', () => {
  test.each(IT_TEAM_TEMPLATES.map((t) => [t.code, t]))('%s adds up to 100', (_code, t) => {
    const sum = t.items.reduce((s, i) => s + i.marks, 0);
    expect(Math.round(sum * 100) / 100).toBe(100);
  });
});

describe('KRA period status (missed / due / before go-live)', () => {
  const C = require('../src/modules/kra/kraCore');
  const week = { type: 'week', start: '2026-12-07', end: '2026-12-13', open: false };
  test('a closed week is still due inside the lock days', () => {
    expect(C.periodStatus(week, { today: '2026-12-16', lockDays: 3, assignedOn: '2026-11-20' })).toBe('due');
  });
  test('after the lock days it is missed', () => {
    expect(C.periodStatus(week, { today: '2026-12-17', lockDays: 3, assignedOn: '2026-11-20' })).toBe('missed');
  });
  test('a week whose window closed before the KRA was given is not counted', () => {
    expect(C.periodStatus(week, { today: '2026-12-17', lockDays: 3, assignedOn: '2026-12-17' })).toBe('before');
  });
  test('a late fill the reviewer allowed makes it due again', () => {
    expect(C.periodStatus(week, { today: '2026-12-20', lockDays: 3, assignedOn: '2026-11-20', unlockUntil: '2026-12-21' })).toBe('due');
    expect(C.periodStatus(week, { today: '2026-12-22', lockDays: 3, assignedOn: '2026-11-20', unlockUntil: '2026-12-21' })).toBe('missed');
  });
  test('an open period stays open', () => {
    expect(C.periodStatus({ ...week, open: true }, { today: '2026-12-10', lockDays: 3 })).toBe('open');
  });
  test('istDay gives the IST date', () => {
    expect(C.istDay('2026-12-16T20:00:00Z')).toBe('2026-12-17');
  });
});
