'use strict';

const dc = require('../src/modules/packing/packingDayClose');
const rep = require('../src/modules/packing/packingTablePlanReport');
const { readEntry } = require('../src/modules/packing/registerPackingTableDayRoutes');

const at = (s) => Date.parse(s + '+05:30');
const DAY = '2026-12-09';
const every = (from, to, stepMin) => { const out = []; for (let t = at(from); t < at(to); t += stepMin * 60000) out.push(t); return out; };

describe('lunch 12:30-13:00', () => {
  const b = dc.dayBounds(DAY);
  const plan = { id: 1, tables: 'A1', plan_qty: 900, start_local: `${DAY}T09:00:00`, end_local: `${DAY}T17:00:00`, left: 100 };

  test('the lunch pause is not a stoppage', () => {
    const scans = [...every(`${DAY}T09:00:00`, `${DAY}T12:30:00`, 2), ...every(`${DAY}T13:00:00`, `${DAY}T17:00:00`, 2)];
    expect(dc.stoppagesOf(scans, [plan], b, at(`${DAY}T20:00:00`))).toEqual([]);
  });

  test('a pause running into lunch counts only its working minutes', () => {
    const scans = [...every(`${DAY}T09:00:00`, `${DAY}T12:10:00`, 2), ...every(`${DAY}T13:10:00`, `${DAY}T17:00:00`, 2)];
    const g = dc.stoppagesOf(scans, [plan], b, at(`${DAY}T20:00:00`));
    expect(g).toHaveLength(1);
    /* 12:08-12:30 (22) + 13:00-13:10 (10) */
    expect(g[0].minutes).toBe(32);
  });
});

describe('table plan report rows', () => {
  const stations = [{ name: 'Assembly Station A', code: 'PACKING-A' }];
  const tables = [{ station_name: 'Assembly Station A', code: 'A1' }, { station_name: 'Assembly Station A', code: 'A2' }, { station_name: 'Assembly Station A', code: 'A3' }];
  const plans = [{
    id: 7, table_id: 'Assembly Station A', tables: 'A1', job_card_no: 'JC/1', item_code: '4570A', item_name: 'Multi Box', client_name: 'Avenue',
    plan_qty: 900, persons: 10, std_persons: 8, machine: 'urgent', duration_min: 900,
    start_local: `${DAY}T09:00:00`, end_local: '2026-12-10T13:00:00', status: 'RUNNING'
  }];
  const scans = new Map([[7, new Map([[DAY, 300], ['2026-12-10', 100]])]]);
  const entries = [{ day: DAY, station_name: 'Assembly Station A', table_code: 'A2', kind: 'NO_PLAN', reason: 'Table close', persons: null, item_name: '', note: '' }];
  const closes = new Map([[`${DAY}|assembly station a`, 'Power cut 30 min']]);
  const rows = rep.buildRows({ days: [DAY, '2026-12-10'], stations, tables, plans, scans, entries, closes, nowMs: at('2026-12-10T18:00:00') });

  test('every table shows on every day: plan, no plan, not planned', () => {
    const d1 = rows.filter(r => r.day === DAY);
    expect(d1.map(r => [r.line, r.kind])).toEqual([['A1', 'PLAN'], ['A2', 'NO_PLAN'], ['A3', 'EMPTY']]);
    expect(d1[1].item).toBe('TABLE CLOSE');
  });

  test('plan figures: day packed, balance to date, day target, manpower and remarks', () => {
    const [p1] = rows.filter(r => r.day === DAY && r.kind === 'PLAN');
    /* 09:00-17:00 today is 450 working min of 450 + 210 */
    expect(p1).toMatchObject({ plan_qty: 900, packed: 300, balance: 600, target: 614, persons: 10, item_code: '4570A', station: 'PACKING-A' });
    expect(p1.remarks).toBe('urgent · Day: Power cut 30 min');
    /* only once per station and day */
    expect(rows.filter(r => r.day === DAY && /Power cut/.test(r.remarks))).toHaveLength(1);
    const [p2] = rows.filter(r => r.day === '2026-12-10' && r.kind === 'PLAN');
    expect(p2).toMatchObject({ packed: 100, balance: 500, target: 286 });
  });

  test('a finished job shows its finish qty on the day it was finished', () => {
    const run = (p) => rep.buildRows({ days: [DAY, '2026-12-10', '2026-12-11'], stations, tables, plans: [{ ...plans[0], status: 'DONE', ...p }], scans: p.scans || scans, entries: [], closes: new Map() })
      .filter(r => r.kind === 'PLAN').map(r => [r.day, r.packed, r.finish_qty, r.balance, r.status]);
    expect(run({ finish_qty: 850, finish_day: '2026-12-10' })).toEqual([[DAY, 300, null, 600, 'short'], ['2026-12-10', 100, 850, 50, 'short']]);
    /* nothing scanned, finished a day after its planned days */
    expect(run({ finish_qty: 900, finish_day: '2026-12-11', scans: new Map() })[2]).toEqual(['2026-12-11', 0, 900, 0, 'done']);
    /* zero is a qty */
    expect(run({ finish_qty: 0, finish_day: DAY, scans: new Map() })[0]).toEqual([DAY, 0, 0, 900, 'short']);
    /* finished before the qty was asked: its scans */
    expect(run({ finish_qty: null, finish_day: '2026-12-10' })[1]).toEqual(['2026-12-10', 100, 400, 500, 'short']);
    /* an open job has none, even with a qty left from an earlier finish */
    expect(run({ status: 'RUNNING', finish_qty: 850, finish_day: DAY })[0]).toEqual([DAY, 300, null, 600, 'short']);
  });

  test('a finished job on two tables counts its finish qty once; an early or scan-only finish still shows', () => {
    const run = (p, s, days) => rep.buildRows({ days, stations, tables, plans: [{ ...plans[0], status: 'DONE', ...p }], scans: s, entries: [], closes: new Map() });
    const two = run({ tables: 'A1,A2', finish_qty: 850, finish_day: DAY }, new Map(), [DAY]).filter(r => r.kind === 'PLAN');
    expect(two.map(r => [r.line, r.finish_qty, r.balance])).toEqual([['A1', 850, 50], ['A2', null, 50]]);
    expect(rep.totalsOf(two).finished).toBe(850);
    const early = run({ finish_qty: 900, finish_day: '2026-12-08' }, new Map(), ['2026-12-08']).filter(r => r.kind === 'PLAN');
    expect(early.map(r => r.finish_qty)).toEqual([900]);
    const scanned = run({ finish_qty: null, finish_day: '2026-12-11' }, new Map([[7, new Map([['2026-12-10', 900]])]]), ['2026-12-11']).filter(r => r.kind === 'PLAN');
    expect(scanned.map(r => [r.packed, r.finish_qty, r.status])).toEqual([[0, 900, 'done']]);
  });

  test('standard persons when the plan has no manpower; totals', () => {
    const r2 = rep.buildRows({ days: [DAY], stations, tables, plans: [{ ...plans[0], persons: null }], scans, entries: [], closes: new Map() });
    expect(r2[0].persons).toBe(8);
    const t = rep.totalsOf(rows.filter(r => r.day === DAY));
    expect(t).toMatchObject({ plans: 1, no_plan: 1, empty: 1, target: 614, packed: 300 });
  });

  test('the Excel sheet has a title, header and total row per day', () => {
    const XLSX = require('xlsx');
    const { wb } = rep.tablePlanWorkbook({ rows }, { from: DAY, to: '2026-12-10' });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets['Table plan'], { header: 1, blankrows: false });
    expect(String(aoa[0][0])).toMatch(/^TABLE PLANNING REPORT \(09-Dec-2026\)$/);
    expect(aoa[1].slice(0, 3)).toEqual(['DATE', 'LINE NO', 'PACKING AREA']);
    expect(aoa[5][0]).toBe('TOTAL :-');
  });
});

describe('table day entry', () => {
  const base = { day: DAY, station: 'Assembly Station A', table: 'a2' };
  test('no plan needs a known reason; Other needs a note', () => {
    expect(readEntry({ ...base, kind: 'NO_PLAN' }).error).toBeTruthy();
    expect(readEntry({ ...base, kind: 'NO_PLAN', reason: 'other' }).error).toBeTruthy();
    expect(readEntry({ ...base, kind: 'NO_PLAN', reason: 'table close' }).entry).toMatchObject({ table: 'A2', reason: 'Table close', persons: null });
  });
  test('WIP stock packing needs manpower', () => {
    expect(readEntry({ ...base, kind: 'WIP' }).error).toBeTruthy();
    expect(readEntry({ ...base, kind: 'WIP', persons: '6', item_name: 'Bucket 51' }).entry).toMatchObject({ kind: 'WIP', persons: 6, item_name: 'Bucket 51' });
  });
});
