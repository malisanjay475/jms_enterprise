'use strict';

const c = require('../src/modules/hrms/contractCore');

const PAY = {
  pf_ceiling: 15000, pf_ee_pct: 12, pf_er_pct: 12, edli_pct: 0.5, pf_admin_pct: 0.5,
  esic_ceiling: 21000, esic_ee_pct: 0.75, esic_er_pct: 3.25, esic_ee_exempt_daily: 176,
  ot_multiplier: 2, pt_slabs: [{ from: 0, amount: 0 }, { from: 12000, amount: 200 }], min_wage: { unskilled: 11752 }
};
const month = (statusOf, ot = {}) => {
  const d = {};
  for (let i = 1; i <= 30; i++) d[`2026-11-${String(i).padStart(2, '0')}`] = { status: statusOf(i), ot_hours: ot[i] || 0 };
  return d;
};

describe('contract: muster', () => {
  test('counts and paid days', () => {
    const s = c.musterSummary(month((i) => (i % 7 === 0 ? 'WO' : i === 3 ? 'H' : i === 5 ? 'A' : i === 10 ? 'PH' : 'P'), { 2: 2, 4: 1.5 }));
    expect(s).toMatchObject({ present: 23, half: 1, holidays: 1, weekly_off: 4, absent: 1, paid_days: 24.5, worked_days: 23.5, ot_hours: 3.5 });
  });
  test('weekly off paid when set', () => {
    expect(c.musterSummary(month((i) => (i % 7 === 0 ? 'WO' : 'P')), { weekly_off_paid: true }).paid_days).toBe(30);
  });
  test('device punches to muster', () => {
    const h = 3600000;
    expect(c.musterFromPunches([0, 9 * h])).toMatchObject({ status: 'P', hours: 9 });
    expect(c.musterFromPunches([0, 3 * h]).status).toBe('H');
    expect(c.musterFromPunches([5]).status).toBe('P');
    expect(c.musterFromPunches([])).toBeNull();
  });
});

describe('contract: wages', () => {
  const sum = c.musterSummary(month((i) => (i % 7 === 0 ? 'WO' : 'P'), { 2: 4 }));
  test('wage line with PF, ESIC, PT, OT', () => {
    const l = c.wageLine({ worker: { daily_wage: 500, skill: 'unskilled' }, summary: sum, payroll: PAY, month: '2026-11' });
    expect(l.basic).toBe(13000);
    expect(l.ot).toBe(500);            // 4 h x 500/8 x 2
    expect(l.gross).toBe(13500);
    expect(l.pf).toMatchObject({ wage: 13000, ee: 1560, er: 1560, edli: 65, admin: 65 });
    expect(l.esic).toMatchObject({ covered: true, ee: 102, er: 439 });
    expect(l.pt).toBe(200);
    expect(l.net).toBe(13500 - 1560 - 102 - 200);
    expect(l.employer).toEqual({ pf: 1690, esic: 439 });
    expect(l.warnings).toEqual([]);
  });
  test('PF capped, ESIC not covered above ceiling', () => {
    const l = c.wageLine({ worker: { daily_wage: 900 }, summary: { paid_days: 26, worked_days: 26, ot_hours: 0 }, payroll: PAY, month: '2026-11' });
    expect(l.pf.wage).toBe(15000);
    expect(l.esic.covered).toBe(false);
  });
  test('ESIC employee share waived at low wage, below minimum wage warned', () => {
    const l = c.wageLine({ worker: { daily_wage: 170, skill: 'unskilled' }, summary: { paid_days: 10, worked_days: 10, ot_hours: 0 }, payroll: PAY, month: '2026-11' });
    expect(l.esic.ee).toBe(0);
    expect(l.esic.er).toBe(56);
    expect(l.warnings[0]).toMatch(/below the minimum wage ₹452/);
  });
  test('no PF / ESIC when switched off; deduction over half warned', () => {
    const l = c.wageLine({ worker: { daily_wage: 400, pf: false, esic: false }, summary: { paid_days: 10, worked_days: 10, ot_hours: 0 }, payroll: PAY, month: '2026-11', deduction: 2500 });
    expect(l.pf.ee + l.esic.ee).toBe(0);
    expect(l.net).toBe(1500);
    expect(l.warnings.join()).toMatch(/more than half/);
  });
});

describe('contract: bill and checks', () => {
  const lines = [
    { gross: 13500, paid_days: 26, ot_hours: 4, net: 11638, pt: 200, pf: { ee: 1560 }, esic: { ee: 102 }, employer: { pf: 1690, esic: 439 } },
    { gross: 10000, paid_days: 20, ot_hours: 0, net: 8725, pt: 0, pf: { ee: 1200 }, esic: { ee: 75 }, employer: { pf: 1300, esic: 325 } }
  ];
  test('GST on service charge', () => {
    const b = c.bill(lines, { service_pct: 10, gst_pct: 18, gst_on: 'charge', tds_pct: 1 });
    expect(b.cost).toBe(23500 + 2990 + 764);
    expect(b.service_charge).toBe(2725);
    expect(b.gst).toBe(491);
    expect(b.invoice).toBe(27254 + 2725 + 491);
    expect(b.tds).toBe(300);
    expect(b.payable).toBe(b.invoice - 300);
    expect(b.pf_total).toBe(2760 + 2990);
  });
  test('GST on whole bill', () => {
    const b = c.bill(lines, { service_pct: 10, gst_on: 'total' });
    expect(b.gst_base).toBe(27254 + 2725);
    expect(b.gst).toBe(5396);
  });
  test('wage due date', () => {
    expect(c.wageDueDate('2026-11', 50)).toBe('2026-12-07');
    expect(c.wageDueDate('2026-12', 1200)).toBe('2027-01-10');
  });
  test('contractor checks', () => {
    const r = c.contractorChecks({ licence_no: 'L1', licence_valid_to: '2026-12-20', licence_max_workers: 5 }, { today: '2026-12-10', activeWorkers: 7 });
    expect(r.map((x) => x.text).join('|')).toMatch(/ends in 10 days.*7 workers, licence allows 5.*No PF.*No ESIC/);
    expect(c.contractorChecks({ licence_no: 'L1', licence_valid_to: '2026-12-01', pf_code: 'x', esic_code: 'y' }, { today: '2026-12-10', activeWorkers: 1 })[0])
      .toEqual({ level: 'bad', text: 'Licence expired 9 days ago' });
  });
  test('helpers', () => {
    expect(c.nextWorkerCode(['CW-0009', 'CW-0010', 'X'])).toBe('CW-0011');
    expect(c.nextWorkerCode([])).toBe('CW-0001');
    expect(c.ageOn('2008-12-11', '2026-12-10')).toBe(17);
    expect(c.cleanAadhaarLast4('1234 5678 9012')).toBe('9012');
    expect(c.validIfsc('SBIN0001234')).toBe(true);
    expect(c.validGstin('24ABCDE1234F1Z5')).toBe(true);
    expect(c.validPan('ABCDE1234F')).toBe(true);
    expect(c.daysInMonth('2028-02')).toBe(29);
  });
});
