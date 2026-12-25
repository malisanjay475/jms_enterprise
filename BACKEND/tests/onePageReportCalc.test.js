'use strict';

const C = require('../PUBLIC/assets/one-page-report-calc');

const D = '2026-12-24';
const res = (entries, setups = []) => ({ data: { dates: { [D]: { entries, setups } } } });
const e = (dt, x = {}) => ({ plan_id: 'P1', mould_name: 'LID', downtime_breakup: dt, ...x });

describe('One Page Report: typed reasons', () => {
  test.each([
    ['Mould maintenance', '7'], ['Mould problem', '7'], ['Men pawar issue', '1'], ['New mainpawer', '1'],
    ['Controller problem m c stop', '5'], ['Contolar problem', '5'], ['Barrel heater short', '5'],
    ['Nozal Heater shot', '6'], ['Runner sticking', '6'], ['Pre heating', '8'], ['Power trip', '8'],
    ['Crane busy m/C no 3', '12'], ['Crain busy', '12'], ['Triyal mould', '11'], ['Mould change pending', '2'],
    ['Mould loading', '2'], ['Material problem', '4'], ['Material jaam', 'O'], ['Material leakage', 'O'],
    ['No plan', '13'], ['Planing pending MC stop', '13'], ['Cycle time high', 'O'], ['Fitment issue', 'O'], ['', 'O']
  ])('%s -> %s', (t, code) => expect(C.classify(t)).toBe(code));
});

describe('One Page Report: downtime', () => {
  test('codes and typed text add up; one reason never passes 60 min in an hour', () => {
    const rows = C.downtimeRows(D, res({ M1: { '07-08': [e({ 7: 60 }), e({ 7: 60 })], '08-09': [e({ 'OTHER_Mould maintenance': 60 })] } }), res({}));
    expect(C.byReason(rows)).toEqual([{ code: '7', h: 2 }]);
    expect(C.breakdowns(rows, '7', 2)).toEqual([{ machine: 'M1', moulds: ['LID'], texts: ['Mould maintenance'], h: 2 }]);
  });
  test('machine fault is added up across moulds; mould fault is not', () => {
    const day = res({ M1: { '07-08': [e({ 5: 60, 7: 0 })], '08-09': [e({ 5: 60 }, { mould_name: 'BODY' })] } });
    expect(C.breakdowns(C.downtimeRows(D, day, null), '5', 2)[0]).toMatchObject({ h: 2, moulds: ['LID', 'BODY'] });
    const m = res({ M1: { '07-08': [e({ 7: 60 })], '08-09': [e({ 7: 60 }, { mould_name: 'BODY' })] } });
    expect(C.breakdowns(C.downtimeRows(D, m, null), '7', 2)).toEqual([]);
  });
});

describe('One Page Report: machines not running', () => {
  const machines = [{ name: 'B1', building: 'B', line: 'B -L1' }, { name: 'E1', building: 'E', line: 'E -L1' }];
  const run = o => C.machineStates({ machines, closures: [], done: [12, 12], made: () => null, rows: [], ...o });
  const st = (r, n, s) => r.find(x => x.m.name === n && x.s === s);

  test('closed building is not counted as stopped', () => {
    const r = run({ closures: [{ plant: 'E', shift: 'Both' }] });
    expect(st(r, 'E1', 0).st).toBe('closed');
    expect(st(r, 'B1', 0).st).toBe('stopped');
  });
  test('closure for one shift only, whole factory, and by line', () => {
    expect(C.isClosed([{ plant: 'E', shift: 'Night' }], machines[1], 0)).toBe(false);
    expect(C.isClosed([{ plant: 'All', shift: 'Both' }], machines[0], 1)).toBe(true);
    expect(C.isClosed([{ plant: 'B -L1', shift: 'Day' }], machines[0], 0)).toBe(true);
  });
  test('a machine that produced in a closed building still counts as ran', () => {
    expect(st(run({ closures: [{ plant: 'All', shift: 'Both' }], made: () => ({ pcs: 5 }) }), 'E1', 0).st).toBe('ran');
  });
  test('future shift is not judged; no plan is only claimed when the plan list is known', () => {
    expect(st(run({ done: [5, 0] }), 'B1', 1).st).toBe('future');
    expect(st(run({}), 'B1', 0).why).toBe('NOENTRY');
    expect(st(run({ planOn: () => false }), 'B1', 0).why).toBe('13');
  });
  test('main reason is the one with the most time', () => {
    const rows = [{ machine: 'B1', s: 0, code: '7', min: 60 }, { machine: 'B1', s: 0, code: '1', min: 120 }];
    expect(st(run({ made: () => ({ pcs: 0 }), rows }), 'B1', 0).why).toBe('1');
  });
});
