'use strict';

const core = require('../src/modules/hrms/hrmsCore');

describe('hrmsCore periods', () => {
  test('parses month, quarter and year', () => {
    expect(core.parsePeriod('2026-12')).toMatchObject({ key: '2026-12', type: 'month', start: '2026-12-01', end: '2026-12-31' });
    expect(core.parsePeriod('2026-02').end).toBe('2026-02-28');
    expect(core.parsePeriod('2028-02').end).toBe('2028-02-29');
    expect(core.parsePeriod('2026-q4')).toMatchObject({ key: '2026-Q4', type: 'quarter', start: '2026-10-01', end: '2026-12-31' });
    expect(core.parsePeriod('2026')).toMatchObject({ type: 'year', start: '2026-01-01', end: '2026-12-31' });
  });
  test('rejects bad periods', () => {
    expect(core.parsePeriod('2026-13')).toBeNull();
    expect(core.parsePeriod('2026-Q5')).toBeNull();
    expect(core.parsePeriod("2026-12'; drop")).toBeNull();
    expect(core.parsePeriod('')).toBeNull();
  });
  test('current, previous and last months', () => {
    expect(core.currentPeriods('2026-11-05')).toEqual({ month: '2026-11', quarter: '2026-Q4', year: '2026' });
    expect(core.previousPeriod('2026-01')).toBe('2025-12');
    expect(core.previousPeriod('2026-Q1')).toBe('2025-Q4');
    expect(core.previousPeriod('2026')).toBe('2025');
    expect(core.lastMonths('2026-02', 3)).toEqual(['2025-12', '2026-01', '2026-02']);
  });
});

describe('hrmsCore scoring', () => {
  test('goal achievement by direction, capped at 120', () => {
    expect(core.goalAchievement({ direction: 'higher', target_value: 200, actual_value: 150 })).toBe(75);
    expect(core.goalAchievement({ direction: 'higher', target_value: 100, actual_value: 300 })).toBe(120);
    expect(core.goalAchievement({ direction: 'lower', target_value: 2, actual_value: 4 })).toBe(50);
    expect(core.goalAchievement({ direction: 'lower', target_value: 2, actual_value: 0 })).toBe(120);
    expect(core.goalAchievement({ direction: 'yes_no', target_value: 1, actual_value: 1 })).toBe(100);
    expect(core.goalAchievement({ direction: 'yes_no', target_value: 1, actual_value: 0 })).toBe(0);
    expect(core.goalAchievement({ direction: 'higher', target_value: 100, actual_value: null })).toBeNull();
  });
  test('manager score overrides the calculation', () => {
    expect(core.goalAchievement({ direction: 'higher', target_value: 100, actual_value: 10, manager_score: 90 })).toBe(90);
  });
  test('weighted goals score counts empty goals as 0', () => {
    const s = core.goalsScore([
      { direction: 'higher', target_value: 100, actual_value: 100, weightage: 60 },
      { direction: 'higher', target_value: 100, actual_value: null, weightage: 40 }
    ]);
    expect(s).toEqual({ count: 2, entered: 1, total_weight: 100, percent: 60 });
    expect(core.goalsScore([]).percent).toBeNull();
  });
  test('final score blends 70/30 and falls back to whichever exists', () => {
    expect(core.finalScore(80, 50)).toBe(71);
    expect(core.finalScore(null, 50)).toBe(50);
    expect(core.finalScore(80, null)).toBe(80);
    expect(core.finalScore(null, null)).toBeNull();
  });
  test('grades', () => {
    expect(core.grade(95).grade).toBe('A+');
    expect(core.grade(80).grade).toBe('A');
    expect(core.grade(70).grade).toBe('B');
    expect(core.grade(55).grade).toBe('C');
    expect(core.grade(10).grade).toBe('D');
    expect(core.grade(null).grade).toBe('-');
  });
  test('checklist status words', () => {
    expect(core.checklistStatus('Done')).toBe('completed');
    expect(core.checklistStatus('half')).toBe('partial');
    expect(core.checklistStatus('x')).toBe('not_done');
  });
});

describe('hrmsCore goal sheet', () => {
  const g = (o) => ({ title: 'Output', direction: 'higher', target_value: 100, weightage: 50, ...o });
  test('accepts a sheet that adds up to 100', () => {
    const { goals } = core.validateGoalSheet([g(), g({ title: 'Rejection', direction: 'lower', target_value: 2 })]);
    expect(goals).toHaveLength(2);
    expect(goals[1].display_order).toBe(2);
  });
  test('rejects weightage that does not add up', () => {
    expect(() => core.validateGoalSheet([g(), g({ weightage: 40 })])).toThrow(/add up to 100 \(now 90\)/);
  });
  test('rejects missing target and title', () => {
    expect(() => core.validateGoalSheet([g({ target_value: '' , weightage: 100 })])).toThrow(/target/);
    expect(() => core.validateGoalSheet([g({ title: ' ', weightage: 100 })])).toThrow(/what the goal is/);
  });
  test('yes / no goals need no target', () => {
    const { goals } = core.validateGoalSheet([g({ direction: 'yes_no', target_value: null, weightage: 100 })]);
    expect(goals[0].target_value).toBe(1);
  });
  test('empty sheet is allowed (clears goals)', () => {
    expect(core.validateGoalSheet([]).goals).toEqual([]);
  });
});

describe('hrmsCore KYC', () => {
  test('cleans and validates statutory numbers', () => {
    const d = core.validateDetails({ pan: 'abcde1234f', uan: '1001 2345 6789', bank_ifsc: 'sbin0001234', bank_account: '12345678901', emergency_phone: '+919876543210' });
    expect(d).toEqual({ pan: 'ABCDE1234F', uan: '100123456789', bank_ifsc: 'SBIN0001234', bank_account: '12345678901', emergency_phone: '9876543210' });
  });
  test('keeps only the last 4 digits of Aadhaar', () => {
    expect(core.validateDetails({ aadhaar: '2345 6789 0123' })).toEqual({ aadhaar_last4: '0123' });
    expect(() => core.validateDetails({ aadhaar: '123456789012' })).toThrow(/cannot start/);
    expect(() => core.validateDetails({ aadhaar: '12345' })).toThrow(/12 digits/);
  });
  test('rejects bad values', () => {
    expect(() => core.validateDetails({ pan: 'ABC123' })).toThrow(/PAN/);
    expect(() => core.validateDetails({ uan: '123' })).toThrow(/UAN/);
    expect(() => core.validateDetails({ date_of_joining: '2026-02-30' })).toThrow(/valid date/);
    expect(() => core.validateDetails({ employment_type: 'boss' })).toThrow(/employment type/);
    expect(() => core.validateDetails({ date_of_joining: '2026-05-01', exit_date: '2026-01-01' })).toThrow(/before the joining/);
  });
  test('blank clears a field, missing keys are left alone', () => {
    expect(core.validateDetails({ pan: '', gender: '' })).toEqual({ pan: null, gender: null });
    expect(core.validateDetails({})).toEqual({});
  });
  test('masks PAN, bank and Aadhaar for the employee view', () => {
    const m = core.maskDetails({ pan: 'ABCDE1234F', bank_account: '12345678901', aadhaar_last4: '0123', uan: '100123456789' });
    expect(m.pan).toBe('AB•••••34F');
    expect(m.bank_account).toBe('•••••••8901');
    expect(m.aadhaar_last4).toBe('•••• •••• 0123');
    expect(m.uan).toBe('100123456789');
  });
  test('service length', () => {
    expect(core.serviceLength('2023-08-15', '2026-12-10')).toBe('3 y 3 m');
    expect(core.serviceLength('2026-11-01', '2026-12-10')).toBe('1 m');
    expect(core.serviceLength(null)).toBeNull();
  });
});
