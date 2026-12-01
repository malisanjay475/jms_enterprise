'use strict';

const { __test: t } = require('../src/modules/chat/chatAttendance');

describe('chat attendance', () => {
  test('worked minutes, night shift past midnight', () => {
    expect(t.workedMinutes('09:00', '17:30')).toBe(510);
    expect(t.workedMinutes('20:00', '08:00')).toBe(720);
    expect(t.workedMinutes(null, '08:00')).toBe(0);
  });

  test('weekly off cleaned', () => {
    expect(t.cleanWeeklyOff([0, '6', 6, 9, -1, 'x'])).toEqual([0, 6]);
  });

  test('month summary counts up to today', () => {
    // 2026-12-01 is a Tuesday; Sunday off. Today = 2026-12-07 (Mon).
    const recs = [
      { day: '2026-12-01', status: 'present', in_time: '09:00', out_time: '17:00' },
      { day: '2026-12-02', status: 'half', in_time: '09:00', out_time: '13:00' },
      { day: '2026-12-03', status: 'absent' },
      { day: '2026-12-31', status: 'present' }
    ];
    const s = t.summarize('2026-12', recs, [0], '2026-12-07');
    expect(s).toMatchObject({ present: 1, half: 1, absent: 1, off: 1, unmarked: 3, minutes: 720 });
    expect(s.percent).toBe(50);
  });

  test('paid leave: own count, not in %, does not break streak', () => {
    const recs = [
      { day: '2026-12-01', status: 'present' },
      { day: '2026-12-02', status: 'leave' },
      { day: '2026-12-03', status: 'present' }
    ];
    const s = t.summarize('2026-12', recs, [0], '2026-12-03');
    expect(s).toMatchObject({ present: 2, leave: 1, unmarked: 0 });
    expect(s.percent).toBe(100);
    expect(t.streak(recs, [0], '2026-12-03')).toBe(2);
  });

  test('streak skips weekly off and unmarked today', () => {
    const recs = [
      { day: '2026-12-04', status: 'present' },
      { day: '2026-12-05', status: 'half' },
      { day: '2026-12-07', status: 'present' },
      { day: '2026-12-03', status: 'absent' }
    ];
    expect(t.streak(recs, [0], '2026-12-08')).toBe(3);
  });
});
