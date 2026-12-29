'use strict';

// Create Plan > WIP button: plan 5,000 with 1,000 from WIP stock = 4,000 to make.
const { applyPlanWip, keepColourWip, isWipOnly, PLAN_COVER_SQL } = require('../src/modules/planning/planWip');
const { buildOrder } = require('../src/modules/orderTracker/registerOrderTrackerRoutes');
const { buildParts } = require('../src/modules/orderTracker/orderParts');

const colour = (colourName, planQty, wipQty) => ({ colourName, planQty, ...(wipQty == null ? {} : { wipQty }) });

describe('applyPlanWip', () => {
  test('5,000 with 1,000 in WIP leaves 4,000 for the machine', () => {
    expect(applyPlanWip({ planQty: 5000, wipQty: 1000 }))
      .toMatchObject({ totalQty: 5000, wipQty: 1000, machineQty: 4000, fullyWip: false });
  });

  test('without WIP nothing changes', () => {
    const colourDetails = [colour('Red', 5000)];
    const r = applyPlanWip({ planQty: 5000, colourDetails });
    expect(r).toMatchObject({ wipQty: 0, machineQty: 5000, fullyWip: false });
    expect(r.colourDetails).toBe(colourDetails);
  });

  test('every colour is reduced by its own WIP', () => {
    const r = applyPlanWip({ planQty: 5000, wipQty: 1000, colourDetails: [colour('Red', 3000, 1000), colour('Blue', 2000)] });
    expect(r.machineQty).toBe(4000);
    expect(r.colourDetails).toEqual([colour('Red', 2000, 1000), colour('Blue', 2000)]);
  });

  test('all from WIP: nothing left to mould', () => {
    expect(applyPlanWip({ planQty: 500, colourDetails: [colour('Red', 500, 500)] }))
      .toMatchObject({ machineQty: 0, wipQty: 500, fullyWip: true });
  });

  test.each([
    ['more than the plan', { planQty: 500, wipQty: 600 }],
    ['more than one colour', { planQty: 500, colourDetails: [colour('Red', 100, 200), colour('Blue', 400)] }],
    ['total and colours differ', { planQty: 500, wipQty: 50, colourDetails: [colour('Red', 500, 60)] }],
    ['negative', { planQty: 500, wipQty: -1 }],
    ['part of a piece', { planQty: 500, wipQty: 1.5 }],
    ['not a number', { planQty: 500, wipQty: 'abc' }]
  ])('refuses WIP: %s', (_name, plan) => {
    expect(() => applyPlanWip(plan)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

test('an edit screen that does not send wipQty keeps the saved one', () => {
  const saved = [colour('Red', 2000, 1000), colour('Blue', 2000)];
  expect(keepColourWip([colour('red ', 1500), colour('Blue', 2000)], saved)).toEqual([colour('red ', 1500, 1000), colour('Blue', 2000)]);
  expect(keepColourWip([colour('Red', 1500, 0)], saved)).toEqual([colour('Red', 1500, 0)]);
});

test('isWipOnly', () => {
  expect(isWipOnly(colour('Red', 0, 10))).toBe(true);
  expect(isWipOnly(colour('Red', 5, 10))).toBe(false);
  expect(isWipOnly(colour('Red', 0))).toBe(false);
  expect(PLAN_COVER_SQL('pb')).toBe('(COALESCE(pb.plan_qty, 0) + COALESCE(pb.plan_wip_qty, 0))');
});

test('Order Tracker: WIP taken at Create Plan counts as made, colour by colour', () => {
  const o = buildOrder('001', {
    jcRows: [{ order_no: '001', jr_qty: 5000, job_card_no: 'JC1', prod_plan_qty: 5000, planned_comp_date: '2099-01-01' }],
    bomRows: [{ mould_no: 'LID', mould_name: 'LID', item_qty: 5000, jr_qty: 5000, cycle_time: 30, cavity: 1 }],
    planRows: [{
      plan_id: 'P1', mould_code: 'LID', machine: 'M-1', status: 'PLANNED',
      plan_qty: 5000, plan_wip_qty: 1000, created_at: '2026-10-09T05:00:00Z',
      colour_details: [colour('Red', 2000, 1000), colour('Blue', 2000)]
    }],
    dprRows: [],
    mouldStd: new Map()
  });
  const lid = o.moulds[0];
  expect([lid.produced, lid.required]).toEqual([1000, 5000]);
  expect(lid.plans[0]).toMatchObject({ plan_qty: 5000, plan_wip_qty: 1000 });
  expect(o).toMatchObject({ status: 'NOT_STARTED', unlinked_qty: 0 });
  const part = buildParts(o, { items: [], drops: [], colours: [] }).parts[0];
  expect(part.wip_qty).toBe(1000);
  expect(part.colours.find((c) => c.colour === 'Red')).toMatchObject({ produced: 1000, wip: 1000 });
});

describe('splitting the WIP total over the colours on the page', () => {
  const win = {};
  new Function('window', require('fs').readFileSync(require('path').join(__dirname, '../PUBLIC/assets/plan-wip.js'), 'utf8'))(win);
  const split = win.jmsSplitWip;

  test('colours with stock first, then the rest by plan qty', () => {
    expect(split(1000, [{ plan: 3000, stock: 1000 }, { plan: 2000, stock: 0 }])).toEqual([1000, 0]);
    expect(split(1500, [{ plan: 3000, stock: 1000 }, { plan: 2000, stock: 0 }])).toEqual([1250, 250]);
    expect(split(1000, [{ plan: 3000, stock: 0 }, { plan: 2000, stock: 0 }])).toEqual([600, 400]);
  });
  test('always whole pieces that add up, never above a colour', () => {
    const rows = [{ plan: 7, stock: 0 }, { plan: 7, stock: 3 }, { plan: 7, stock: 0 }];
    for (let t = 0; t <= 21; t += 1) {
      const s = split(t, rows);
      expect(s.reduce((a, b) => a + b, 0)).toBe(t);
      s.forEach((v, i) => expect(v).toBeLessThanOrEqual(rows[i].plan));
    }
    expect(split(99, rows)).toEqual([7, 7, 7]);
  });
  test('tag only when WIP was used', () => {
    expect(win.jmsWipTag(0)).toBe('');
    expect(win.jmsWipTag(1000)).toContain('+1,000 WIP');
    expect(win.jmsWipByColour(JSON.stringify([colour('Red', 1, 5)])).get('RED')).toBe(5);
  });
});
