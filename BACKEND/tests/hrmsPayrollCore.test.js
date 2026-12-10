'use strict';

const p = require('../src/modules/hrms/payrollCore');

const sum = (o = {}) => ({ calendar_days: 30, payable_days: 30, ot_minutes: 0, ...o });
const monthly = (o = {}) => ({ pay_type: 'monthly', effective_from: '2026-04-01', basic: 10000, da: 0, hra: 4000, conveyance: 0, special: 6000, other: 0, ...o });
const slip = (o = {}) => p.computePayslip({ month: '2026-11', structure: monthly(o.s), summary: sum(o.sum), days: o.days || [], settings: o.settings,
  adjustments: o.adj, advances: o.adv, employee: o.emp || {}, ytd: o.ytd || {} });

describe('payroll: earnings', () => {
  test('full month pays the fixed salary', () => {
    const r = slip();
    expect(r.gross).toBe(20000);
    expect(r.paid_days).toBe(30);
  });

  test('loss of pay is pro-rata on calendar days', () => {
    const r = slip({ sum: { payable_days: 27 } });
    expect(r.gross).toBe(18000);
    expect(r.lop_days).toBe(3);
  });

  test('mid-month joiner is paid on the full month length', () => {
    const r = p.computePayslip({ month: '2026-11', calendar_days: 30, structure: monthly(), summary: sum({ calendar_days: 15, payable_days: 15 }), settings: {} });
    expect(r.gross).toBe(10000);
  });

  test('daily-rated: weekly offs not worked are not paid, holidays are', () => {
    const days = [{ status: 'WO' }, { status: 'WO' }, { status: 'WO' }, { status: 'WO' }, { status: 'H' }];
    const r = p.computePayslip({ month: '2026-11', structure: { pay_type: 'daily', effective_from: '2026-04-01', daily_rate: 500 },
      summary: sum({ payable_days: 30 }), days, settings: {} });
    expect(r.paid_units).toBe(26);
    expect(r.gross).toBe(13000);
  });

  test('overtime at double the ordinary rate (basic + DA / 26 / 8)', () => {
    const r = slip({ s: { basic: 10400, special: 5600 }, sum: { ot_minutes: 120 } });
    const ot = r.earnings.find((e) => e.key === 'ot');
    expect(ot.amount).toBe(200); // 10400/26/8 = 50/h x 2 x 2h
  });
});

describe('payroll: PF', () => {
  test('12% of basic + DA, capped at 15,000; EPS 8.33% max 1,250', () => {
    const r = slip({ s: { basic: 20000, hra: 0, special: 0 } });
    expect(r.pf.wage).toBe(15000);
    expect(r.pf.ee).toBe(1800);
    expect(r.pf.eps).toBe(1250);
    expect(r.pf.er).toBe(550);
  });

  test('pf on full wage when the employee opted in', () => {
    const r = slip({ s: { basic: 20000, hra: 0, special: 0, pf_on_full_wage: true } });
    expect(r.pf.ee).toBe(2400);
    expect(r.pf.eps).toBe(1250);
    expect(r.pf.er).toBe(1150);
  });

  test('no pension from age 58: all employer share goes to EPF', () => {
    const r = slip({ s: { basic: 10000, hra: 0, special: 0 }, emp: { date_of_birth: '1966-01-15' } });
    expect(r.pf.eps).toBe(0);
    expect(r.pf.er).toBe(1200);
  });

  test('all-but-HRA wage mode adds special allowance', () => {
    const r = slip({ s: { basic: 8000, hra: 2000, special: 4000 }, settings: { pf_wage_mode: 'all_but_hra' } });
    expect(r.pf.wage).toBe(12000);
  });
});

describe('payroll: ESIC, PT, LWF', () => {
  test('ESIC when fixed gross is up to 21,000, rounded up', () => {
    const r = slip({ s: { basic: 9000, hra: 3000, special: 3123 } });
    expect(r.esic.covered).toBe(true);
    expect(r.esic.ee).toBe(114); // 15123 x 0.75% = 113.42 -> 114
    expect(r.esic.er).toBe(492); // 15123 x 3.25% = 491.5 -> 492
  });

  test('no ESIC above 21,000', () => {
    expect(slip({ s: { basic: 12000, hra: 5000, special: 5000 } }).esic.covered).toBe(false);
  });

  test('no employee ESIC when the average daily wage is 176 or less', () => {
    const r = slip({ s: { basic: 5000, hra: 0, special: 0 } });
    expect(r.esic.ee).toBe(0);
    expect(r.esic.er).toBeGreaterThan(0);
  });

  test('Gujarat PT: nil below 12,000, 200 from 12,000', () => {
    expect(slip({ s: { basic: 11999, hra: 0, special: 0 } }).pt).toBe(0);
    expect(slip({ s: { basic: 12000, hra: 0, special: 0 } }).pt).toBe(200);
  });

  test('Maharashtra-style February extra', () => {
    const st = { pt_slabs: p.STATE_PRESETS.MH.pt, pt_feb_extra: 100 };
    const r = p.computePayslip({ month: '2027-02', structure: monthly(), summary: sum({ calendar_days: 28, payable_days: 28 }), settings: st });
    expect(r.pt).toBe(300);
  });

  test('Gujarat LWF only in June and December', () => {
    expect(slip().lwf.ee).toBe(0);
    const r = p.computePayslip({ month: '2026-12', structure: monthly(), summary: sum({ calendar_days: 31, payable_days: 31 }), settings: {} });
    expect(r.lwf).toEqual({ ee: 6, er: 12 });
  });
});

describe('payroll: income tax', () => {
  test('new regime: nil up to 12 lakh taxable (87A)', () => {
    expect(p.slabTax(1200000, 'new')).toBe(0);
  });

  test('new regime: marginal relief just above 12 lakh', () => {
    expect(p.slabTax(1210000, 'new')).toBe(10400); // relief caps tax at 10,000 + 4% cess
  });

  test('new regime: 20 lakh taxable', () => {
    // 20k + 40k + 60k + 80k = 200,000 + 4% cess
    expect(p.slabTax(2000000, 'new')).toBe(208000);
  });

  test('old regime: 7 lakh taxable', () => {
    expect(p.slabTax(700000, 'old')).toBe(54600); // 12,500 + 40,000 = 52,500 + cess
  });

  test('monthly TDS spreads the remaining tax', () => {
    // 2 lakh a month, December (FY month 9): projected 24 lakh, std 75k -> 23.25 lakh taxable
    const t = p.monthlyTds({ grossThisMonth: 200000, fixedGross: 200000, monthIndex: 9, ytd: { gross: 1600000, tds: 0 } });
    expect(t).toBe(Math.round(p.slabTax(2325000) / 4));
  });

  test('low pay has no TDS', () => {
    expect(slip().tds).toBe(0);
  });

  test('fyMonthIndex and fyOf', () => {
    expect(p.fyMonthIndex('2026-04')).toBe(1);
    expect(p.fyMonthIndex('2027-03')).toBe(12);
    expect(p.fyOf('2027-01')).toEqual({ label: '2026-27', from: '2026-04', to: '2027-03' });
  });
});

describe('payroll: adjustments, advances, net', () => {
  test('incentive is paid and counts for ESIC; other deduction is cut', () => {
    const r = slip({ s: { basic: 9000, hra: 3000, special: 3000 }, adj: [{ kind: 'earning', label: 'Incentive', amount: 1000 }, { kind: 'deduction', label: 'Canteen', amount: 300 }] });
    expect(r.gross).toBe(16000);
    expect(r.esic.wage).toBe(16000);
    expect(r.deductions.find((d) => d.label === 'Canteen').amount).toBe(300);
  });

  test('advance EMI is cut short so net never goes below zero', () => {
    const r = slip({ s: { basic: 3000, hra: 0, special: 0 }, sum: { payable_days: 15 }, adv: [{ id: 7, emi: 5000, balance: 9000 }] });
    expect(r.net).toBe(0);
    expect(r.recoveries[0].id).toBe(7);
    expect(r.warnings.join(' ')).toMatch(/cut to/);
  });

  test('net = gross - deductions', () => {
    const r = slip({ s: { basic: 15000, hra: 5000, special: 5000 } });
    expect(r.net).toBe(r.gross - r.total_deductions);
    expect(r.ctc_month).toBeGreaterThan(r.gross);
  });

  test('minimum wage warning', () => {
    const r = slip({ s: { basic: 8000 }, emp: { worker_skill: 'Skilled' }, settings: { min_wage: { skilled: 12000 } } });
    expect(r.warnings.join(' ')).toMatch(/minimum wage/);
  });
});

describe('payroll: helpers', () => {
  test('validateStructure', () => {
    expect(p.validateStructure(monthly())).toBeNull();
    expect(p.validateStructure(monthly({ basic: 0 }))).toMatch(/basic/);
    expect(p.validateStructure({ pay_type: 'daily', effective_from: '2026-04-01' })).toMatch(/daily rate/);
  });

  test('splitGross keeps basic at 50%', () => {
    expect(p.splitGross(20000)).toEqual({ basic: 10000, da: 0, hra: 4000, conveyance: 0, special: 6000, other: 0 });
  });

  test('inWords', () => {
    expect(p.inWords(12345)).toBe('Rupees Twelve Thousand Three Hundred Forty Five Only');
    expect(p.inWords(1500000)).toBe('Rupees Fifteen Lakh Only');
  });

  test('ECR line', () => {
    expect(p.ecrLine({ uan: '100200300400', name: 'Amit Kumar', gross: 20000, pf_wage: 15000, eps_wage: 15000, pf_ee: 1800, eps: 1250, epf_er: 550, ncp_days: 2 }))
      .toBe('100200300400#~#AMIT KUMAR#~#20000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#2#~#0');
  });

  test('csv guards formulas', () => {
    expect(p.csv('=SUM(A1)')).toBe('"\'=SUM(A1)"');
    expect(p.csv('a,b')).toBe('"a,b"');
  });
});
