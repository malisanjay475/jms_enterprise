'use strict';

const x = require('../src/modules/hrms/expenseCore');
const pc = require('../src/modules/hrms/payrollCore');

const TODAY = '2026-12-10';

describe('expense: lines and claims', () => {
  test('food under limit with bill', () => {
    expect(x.checkLine({ date: '2026-12-09', category: 'food', description: 'Lunch at vendor', amount: 450, has_bill: true }, { today: TODAY }))
      .toEqual({ amount: 450, errors: [], warnings: [] });
  });
  test('bill needed above amount; over limit warns', () => {
    const r = x.checkLine({ date: '2026-12-09', category: 'food', description: 'Team dinner', amount: 900 }, { today: TODAY });
    expect(r.errors).toEqual(['Attach the bill (needed above ₹200)']);
    expect(r.warnings[0]).toMatch(/above the ₹500 limit/);
  });
  test('own vehicle km x rate, no bill', () => {
    const r = x.checkLine({ date: '2026-12-08', category: 'own_vehicle', description: 'Vapi to Silvassa', km: 62, vehicle: 'two_wheeler' }, { today: TODAY });
    expect(r).toEqual({ amount: 248, errors: [], warnings: [] });
    expect(x.checkLine({ date: '2026-12-08', category: 'own_vehicle', description: 'x', km: 10 }, { today: TODAY }).errors).toContain('Pick the vehicle');
  });
  test('dates', () => {
    expect(x.checkLine({ date: '2026-12-11', category: 'other', description: 'x', amount: 1, has_bill: true }, { today: TODAY }).errors).toContain('Date is in the future');
    expect(x.checkLine({ date: '2026-09-01', category: 'other', description: 'x', amount: 1, has_bill: true }, { today: TODAY }).errors[0]).toMatch(/Older than 60 days/);
  });
  test('band limit and overrides', () => {
    const st = { limits: { food: 300 }, band_limits: { 'Grade A': { food: 1500 } }, bill_above: { food: null } };
    expect(x.policyFor('food', st)).toMatchObject({ limit: 300, bill_above: null });
    expect(x.policyFor('food', st, 'Grade A').limit).toBe(1500);
    expect(x.checkLine({ date: TODAY, category: 'food', description: 'x', amount: 900 }, { settings: st, band: 'Grade A', today: TODAY })).toEqual({ amount: 900, errors: [], warnings: [] });
  });
  test('claim totals, duplicates, max', () => {
    const lines = [{ date: '2026-12-01', category: 'fuel', description: 'Petrol', amount: 500, has_bill: true }, { date: '2026-12-01', category: 'fuel', description: 'Petrol', amount: 500, has_bill: true }];
    const r = x.checkClaim(lines, { today: TODAY, earlier: [{ date: '2026-12-01', category: 'fuel', amount: 500, claim_no: 'EXP-7' }] });
    expect(r.total).toBe(1000);
    expect(r.warnings).toEqual(expect.arrayContaining(['Line 1: same date, type and amount as claim EXP-7', 'Line 2: same as line 1']));
    expect(x.checkClaim([], { today: TODAY }).errors).toContain('Add at least one expense');
    expect(x.checkClaim([{ date: TODAY, category: 'lodging', description: 'x', amount: 60000, has_bill: true }], { today: TODAY }).errors.join()).toMatch(/above ₹50000/);
  });
});

describe('expense: flow', () => {
  test('first step', () => {
    expect(x.firstStep({ managerId: 5, claimantId: 9 })).toBe('submitted');
    expect(x.firstStep({ managerId: null, claimantId: 9 })).toBe('manager_ok');
    expect(x.firstStep({ managerId: 5, claimantId: 9 }, { manager_step: false })).toBe('manager_ok');
    expect(x.firstStep({ managerId: 5, claimantId: 9, managerIsHr: true })).toBe('manager_ok');
  });
  test('who can act', () => {
    const c = { user_id: 9, manager_user_id: 5, status: 'submitted' };
    expect(x.canAct(c, { id: 5, is_hr: false })).toBe('manager');
    expect(x.canAct(c, { id: 2, is_hr: true })).toBe('hr');
    expect(x.canAct(c, { id: 7, is_hr: false })).toBeNull();
    expect(x.canAct({ ...c, status: 'manager_ok' }, { id: 5, is_hr: false })).toBeNull();
    expect(x.canAct({ ...c, status: 'manager_ok' }, { id: 2, is_hr: true })).toBe('hr');
    expect(x.canAct({ ...c, user_id: 2, status: 'manager_ok' }, { id: 2, is_hr: true })).toBeNull();
  });
  test('cuts only down', () => {
    const l = [{ id: 1, amount: 500 }, { id: 2, amount: 300, approved: 250 }];
    expect(x.applyCuts(l, { 1: 400 }).map((y) => y.approved)).toEqual([400, 250]);
    expect(() => x.applyCuts(l, { 2: 300 })).toThrow(/more than claimed/);
  });
  test('pay month skips locked months', () => {
    expect(x.payMonth(TODAY, {})).toBe('2026-12');
    expect(x.payMonth(TODAY, { '2026-12': 'locked', '2027-01': 'paid' })).toBe('2027-02');
  });
});

describe('expense: files, assets', () => {
  test('receipt signatures', () => {
    expect(x.parseReceipt('data:application/pdf;base64,' + Buffer.from('%PDF-1.4 x').toString('base64'))).toMatchObject({ type: 'application/pdf' });
    expect(x.parseReceipt('data:application/pdf;base64,' + Buffer.from('<html>').toString('base64'))).toBeNull();
  });
  test('codes, held, recovery', () => {
    expect(x.nextCode(['AST-0003', 'AST-0010'], 'AST-')).toBe('AST-0011');
    expect(x.stillHeld([{ returnable: true }, { returnable: true, returned_on: '2026-12-01' }, { returnable: false }])).toHaveLength(1);
    expect(x.recoveryValue({ cost: 30000, purchase_date: '2025-12-10', life_years: 3 }, '2026-12-10', 'lost')).toBe(20000);
    expect(x.recoveryValue({ cost: 30000, purchase_date: '2025-12-10', life_years: 3 }, '2026-12-10', 'damaged')).toBe(10000);
    expect(x.recoveryValue({ cost: 30000, purchase_date: '2020-01-01' }, '2026-12-10', 'lost')).toBe(0);
    expect(x.recoveryValue({ cost: 30000 }, '2026-12-10', 'good')).toBe(0);
  });
});

describe('payroll: reimbursement is not wages', () => {
  test('adds to net, not to gross / ESIC / PT', () => {
    const base = { month: '2026-11', calendar_days: 30, structure: { pay_type: 'monthly', basic: 9000, hra: 2500 }, summary: { calendar_days: 30, payable_days: 30 },
      settings: pc.DEFAULT_SETTINGS, employee: {} };
    const a = pc.computePayslip(base);
    const b = pc.computePayslip({ ...base, adjustments: [{ kind: 'reimbursement', label: 'Expense claim EXP-1', amount: 1500 }] });
    expect(b.gross).toBe(a.gross);
    expect(b.pt).toBe(a.pt);
    expect(b.esic).toEqual(a.esic);
    expect(b.net).toBe(a.net + 1500);
    expect(b.reimbursed).toBe(1500);
    expect(b.reimbursements).toEqual([{ key: 'reimb', label: 'Expense claim EXP-1', amount: 1500 }]);
  });
});
