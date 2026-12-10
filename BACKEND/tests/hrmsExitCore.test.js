'use strict';

const x = require('../src/modules/hrms/exitCore');

describe('exit: service and gratuity', () => {
  test('service length counts the last day', () => {
    expect(x.serviceLength('2021-01-01', '2025-12-31')).toMatchObject({ years: 5, months: 0, days: 0 });
    expect(x.serviceLength('2020-04-15', '2026-11-30')).toMatchObject({ years: 6, months: 7, days: 16 });
  });

  test('part year over 6 months counts as a year', () => {
    expect(x.gratuityYears({ years: 6, months: 7, days: 0 })).toBe(7);
    expect(x.gratuityYears({ years: 6, months: 6, days: 0 })).toBe(6);
    expect(x.gratuityYears({ years: 6, months: 6, days: 3 })).toBe(7);
  });

  test('15/26 x Basic+DA x years', () => {
    const g = x.gratuity({ doj: '2020-04-15', lwd: '2026-11-30', basicDa: 26000 });
    expect(g.eligible).toBe(true);
    expect(g.years).toBe(7);
    expect(g.amount).toBe(105000); // 26000 x 15 x 7 / 26
  });

  test('no gratuity before 5 years on resignation', () => {
    const g = x.gratuity({ doj: '2022-01-01', lwd: '2026-11-30', basicDa: 20000 });
    expect(g.eligible).toBe(false);
    expect(g.amount).toBe(0);
  });

  test('death: no minimum service', () => {
    const g = x.gratuity({ doj: '2025-01-01', lwd: '2026-11-30', basicDa: 26000, type: 'death' });
    expect(g.eligible).toBe(true);
    expect(g.amount).toBe(30000); // 2 years (1 y 11 m)
  });

  test('capped at 20 lakh', () => {
    expect(x.gratuity({ doj: '1990-01-01', lwd: '2026-11-30', basicDa: 500000 }).amount).toBe(2000000);
  });
});

describe('exit: bonus', () => {
  const m = (earned, fixed = earned, days = 30) => ({ basic_da_earned: earned, basic_da_fixed: fixed, paid_days: days });

  test('8.33% of capped wage', () => {
    const b = x.bonus(Array.from({ length: 12 }, () => m(10000)));
    expect(b.eligible).toBe(true);
    expect(b.wage).toBe(84000); // 7000 x 12
    expect(b.amount).toBe(6997);
  });

  test('higher rate and wage under the ceiling', () => {
    const b = x.bonus([m(6000), m(6000)], {}, 20);
    expect(b.amount).toBe(2400);
  });

  test('not eligible above 21,000 Basic + DA', () => {
    expect(x.bonus([m(22000)]).eligible).toBe(false);
  });

  test('not eligible under 30 days', () => {
    expect(x.bonus([m(5000, 9000, 20)]).reason).toMatch(/30 days/);
  });

  test('at least 100', () => {
    expect(x.bonus([m(500, 9000, 31)]).amount).toBe(100);
  });
});

describe('exit: encashment, notice, settlement', () => {
  test('leave encashment on Basic + DA / 26', () => {
    expect(x.leaveEncashment(12.5, 13000)).toEqual({ days: 12.5, per_day: 500, amount: 6250 });
  });

  test('short notice is recovered on resignation', () => {
    const n = x.noticePay({ type: 'resignation', noticeDate: '2026-11-11', lwd: '2026-11-30', required: 30, gross: 21000 });
    expect(n).toMatchObject({ served: 20, short: 10, amount: 7000, direction: 'recover' });
  });

  test('full notice: nothing', () => {
    expect(x.noticePay({ type: 'resignation', noticeDate: '2026-11-01', lwd: '2026-11-30', required: 30, gross: 21000 }).amount).toBe(0);
  });

  test('waived notice: nothing', () => {
    expect(x.noticePay({ type: 'resignation', noticeDate: '2026-11-25', lwd: '2026-11-30', required: 30, gross: 21000, waived: true }).amount).toBe(0);
  });

  test('termination without notice is paid to the employee', () => {
    expect(x.noticePay({ type: 'termination', noticeDate: '2026-11-30', lwd: '2026-11-30', required: 30, gross: 30000 }).direction).toBe('pay');
  });

  test('settlement adds up', () => {
    const s = x.settlement({
      finalSalary: { label: 'Nov 2026', gross: 20000, deductions: [{ key: 'pf', label: 'PF', amount: 1200 }] },
      encash: { days: 10, amount: 5000 }, gratuity: { years: 7, amount: 105000 }, bonus: { fy: '2026-27', amount: 4000 },
      notice: { short: 10, amount: 7000, direction: 'recover' }, advances: [{ balance: 3000 }],
      extra: [{ kind: 'deduction', label: 'Uniform', amount: 500 }, { kind: 'earning', label: 'Incentive', amount: 0 }]
    });
    expect(s.total_earnings).toBe(134000);
    expect(s.total_deductions).toBe(11700);
    expect(s.net).toBe(122300);
    expect(s.earnings.map((e) => e.key)).toEqual(['salary', 'encash', 'gratuity', 'bonus']);
  });
});

describe('recruitment helpers', () => {
  test('stage moves', () => {
    expect(x.canMove('applied', 'interview')).toBe(true);
    expect(x.canMove('applied', 'joined')).toBe(false);
    expect(x.canMove('offer', 'joined')).toBe(true);
    expect(x.canMove('joined', 'rejected')).toBe(false);
  });

  test('Indian mobile numbers', () => {
    expect(x.cleanPhone('+91 98765 43210')).toBe('9876543210');
    expect(x.cleanPhone('09876543210')).toBe('9876543210');
    expect(x.cleanPhone('12345')).toBeNull();
  });
});
