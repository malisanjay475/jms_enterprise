'use strict';

// Speed work on the LIVE report / planning endpoints, kept response-identical:
//  - GET /api/planning/board no longer runs the plan_board/machines/moulds self-heal
//    UPDATEs in the request; they run in the background (runPlanBoardSelfHeal).
//  - GET /api/planning/completed?mode=hierarchical: 3 queries per order -> 3 in total.
//  - GET /api/planning/completed (flat): filter + LIMIT first, then enrich.
//  - GET /api/orders/pending: the cached answer is also kept gzipped.
// Part 1 uses a fake pool (always runs). Part 2 runs the real routes on a real
// PostgreSQL in a throwaway schema (CI has one: DB_HOST); without it it is skipped.

jest.mock('../src/modules/hrPerformance/registerHrPerformanceRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);
jest.mock('../src/modules/interviewPanel/registerInterviewPanelRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);

const express = require('express');
const request = require('supertest');
const registerLegacyRoutes = require('../src/legacy/registerLegacyRoutes');

const services = { aiService: { init: jest.fn() }, syncService: { triggerSync: jest.fn() }, updaterService: {} };

function makeApp(pool) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { username: 'superadmin' };
    next();
  });
  const hooks = registerLegacyRoutes({ app, pool, config: { geminiApiKey: '' }, services });
  return { app, hooks };
}

// Fake pool: answers by SQL text and records every statement.
function fakePool(handler) {
  const calls = [];
  const query = jest.fn(async (text, params) => {
    calls.push({ text: String(text), params });
    const rows = handler(String(text), params) || [];
    return { rows, rowCount: rows.length };
  });
  const client = { query, release: jest.fn() };
  return { calls, pool: { query, connect: jest.fn(async () => client), on: jest.fn() } };
}

describe('fake pool: query counts and response shape', () => {
  it('hierarchical completed report uses 4 queries for any number of orders (was 1 + 3 per order)', async () => {
    const orders = Array.from({ length: 30 }, (_, i) => ({
      order_no: `OR-${i}`, client_name: `C${i}`, item_name: `I${i}`, qty: 10, created_at: '2026-01-01T00:00:00.000Z',
      completed_at: `2026-02-${String((i % 27) + 1).padStart(2, '0')}T00:00:00.000Z`, status: 'Completed'
    }));
    const { calls, pool } = fakePool((sql) => {
      if (/FROM orders\s+WHERE status = 'Completed'/.test(sql)) return orders;
      if (/FROM mould_planning_report/.test(sql)) return [{ or_jr_no: 'OR-1', total: 3 }, { or_jr_no: 'OR-2', total: 1 }];
      if (/FROM plan_board WHERE order_no = ANY/.test(sql)) {
        return [
          { __order_no: 'OR-1', mould_name: 'M2', mould_code: 'C2', machine: 'A', plan_qty: 5, status: 'COMPLETED', type: 'Planned', time: '2026-01-03T00:00:00.000Z', user_name: 'System' },
          { __order_no: 'OR-1', mould_name: 'M1', mould_code: 'C1', machine: 'B', plan_qty: 7, status: 'COMPLETED', type: 'Planned', time: '2026-01-01T00:00:00.000Z', user_name: 'System' }
        ];
      }
      if (/FROM planning_drops WHERE order_no = ANY/.test(sql)) {
        return [{ __order_no: 'OR-1', mould_name: 'M3', mould_code: 'C3', machine: 'N/A', plan_qty: 0, status: 'Dropped', type: 'Dropped', time: '2026-01-02T00:00:00.000Z', user_name: 'System', remarks: 'x' }];
      }
      return [];
    });
    const { app } = makeApp(pool);
    calls.length = 0;
    const res = await request(app).get('/api/planning/completed?mode=hierarchical').set('x-factory-id', '1');
    expect(res.status).toBe(200);
    const reportCalls = calls.filter((c) => /mould_planning_report|plan_board|planning_drops|FROM orders/.test(c.text));
    expect(reportCalls).toHaveLength(4);
    expect(res.body.data).toHaveLength(30);
    // Same shape as the old per-order build: header + rows sorted by time, no helper key.
    expect(res.body.data[1]).toEqual({
      header: { orderNo: 'OR-1', client: 'C1', product: 'I1', totalMoulds: 3, status: 'Fully Planned', completedAt: '2026-02-02T00:00:00.000Z' },
      rows: [
        { mould_name: 'M1', mould_code: 'C1', machine: 'B', plan_qty: 7, status: 'COMPLETED', type: 'Planned', time: '2026-01-01T00:00:00.000Z', user_name: 'System' },
        { mould_name: 'M3', mould_code: 'C3', machine: 'N/A', plan_qty: 0, status: 'Dropped', type: 'Dropped', time: '2026-01-02T00:00:00.000Z', user_name: 'System', remarks: 'x' },
        { mould_name: 'M2', mould_code: 'C2', machine: 'A', plan_qty: 5, status: 'COMPLETED', type: 'Planned', time: '2026-01-03T00:00:00.000Z', user_name: 'System' }
      ]
    });
    expect(res.body.data[0]).toEqual({
      header: { orderNo: 'OR-0', client: 'C0', product: 'I0', totalMoulds: 0, status: 'Fully Planned', completedAt: '2026-02-01T00:00:00.000Z' },
      rows: []
    });
  });

  it('hierarchical report with no orders runs only the orders query', async () => {
    const { calls, pool } = fakePool(() => []);
    const { app } = makeApp(pool);
    calls.length = 0;
    const res = await request(app).get('/api/planning/completed?mode=hierarchical').set('x-factory-id', '1');
    expect(res.body).toEqual({ ok: true, data: [] });
    expect(calls.filter((c) => /mould_planning_report|plan_board|planning_drops/.test(c.text))).toHaveLength(0);
  });

  it('flat completed report enriches only the LIMITed page (lookups sit outside the inner LIMIT)', async () => {
    const { calls, pool } = fakePool(() => []);
    const { app } = makeApp(pool);
    calls.length = 0;
    await request(app).get('/api/planning/completed?limit=50').set('x-factory-id', '1');
    const sql = calls.map((c) => c.text).find((t) => /pb\.status = 'COMPLETED'/.test(t));
    expect(sql).toBeTruthy();
    const inner = sql.slice(sql.indexOf('AS __rn FROM ('), sql.indexOf(') page'));
    expect(inner).toMatch(/LIMIT \$\d+/);
    expect(inner).not.toMatch(/dpr_hourly|plan_audit_logs|or_jr_report/);
    expect(sql.slice(sql.indexOf(') page'))).toMatch(/dpr_hourly[\s\S]*plan_audit_logs[\s\S]*plan_audit_logs/);
  });

  it('planning board GET issues no UPDATE (self-heal runs in the background)', async () => {
    const { calls, pool } = fakePool(() => []);
    const { app } = makeApp(pool);
    calls.length = 0;
    const res = await request(app).get('/api/planning/board').set('x-factory-id', '1');
    expect(res.body).toEqual({ ok: true, data: { plans: [] } });
    expect(calls.filter((c) => /^\s*UPDATE\b/i.test(c.text))).toHaveLength(0);
    expect(calls.filter((c) => /FROM plan_board pb/.test(c.text))).toHaveLength(1);
  });

  it('orders/pending serves the cached answer gzipped (once) or plain, with identical JSON', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ order_no: `OR-${i}`, priority: i % 3 ? 'Normal' : 'Urgent', created_at: '2026-01-01', item_name: 'x'.repeat(40) }));
    const { calls, pool } = fakePool((sql) => {
      if (/AS sig/.test(sql)) return [{ sig: '5:123/9:456' }];
      if (/SELECT DISTINCT ON \(o\.order_no\)/.test(sql)) return rows;
      return [];
    });
    const { app } = makeApp(pool);
    calls.length = 0;
    // (supertest transparently gunzips, so bodies compare as parsed JSON)
    const gz1 = await request(app).get('/api/orders/pending').set('Accept-Encoding', 'gzip');
    expect(gz1.headers['content-encoding']).toBe('gzip');
    expect(gz1.headers.vary).toMatch(/Accept-Encoding/);
    const plain = await request(app).get('/api/orders/pending').set('Accept-Encoding', 'identity');
    expect(plain.headers['content-encoding']).toBeUndefined();
    const gz2 = await request(app).get('/api/orders/pending').set('Accept-Encoding', 'gzip, deflate, br');
    expect(gz2.headers['content-encoding']).toBe('gzip');
    // The build query ran once; later hits only check the signature.
    expect(calls.filter((c) => /SELECT DISTINCT ON \(o\.order_no\)/.test(c.text))).toHaveLength(1);
    expect(gz2.body).toEqual(plain.body);
    expect(plain.body.ok).toBe(true);
    expect(plain.body.data.map((r) => r.order_no).slice(0, 3)).toEqual(['OR-0', 'OR-3', 'OR-6']);
    expect(gz1.body).toEqual(plain.body);
  });
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
const dbDescribe = hasDb ? describe : describe.skip;
const SCHEMA = `perf_reports_test_${process.pid}`;

dbDescribe('real PostgreSQL: completed report values and background self-heal', () => {
  const { Pool } = require('pg');
  let admin;
  let pool;
  let app;
  let hooks;

  beforeAll(async () => {
    const db = {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME
    };
    admin = new Pool({ ...db, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 4, options: `-c search_path=${SCHEMA}` });
    await pool.query(`
      CREATE TABLE factories (id INT PRIMARY KEY, name TEXT);
      CREATE TABLE machines (id SERIAL PRIMARY KEY, machine TEXT, line TEXT, building TEXT, factory_id INT,
        machine_process TEXT DEFAULT 'Moulding', labour_party_id INT, is_active BOOLEAN DEFAULT true);
      CREATE TABLE labour_parties (id SERIAL PRIMARY KEY, party_name TEXT);
      CREATE TABLE moulds (id SERIAL PRIMARY KEY, mould_number TEXT, mould_name TEXT, cycle_time NUMERIC, no_of_cav NUMERIC,
        primary_machine TEXT, secondary_machine TEXT, std_wt_kg NUMERIC, pcs_per_hour NUMERIC, factory_id INT, updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE orders (id SERIAL PRIMARY KEY, order_no TEXT, client_name TEXT, item_name TEXT, qty NUMERIC, priority TEXT,
        status TEXT, factory_id INT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE or_jr_report (id SERIAL PRIMARY KEY, or_jr_no TEXT, or_jr_date DATE, job_card_no TEXT, job_card_date DATE, remarks_all TEXT);
      CREATE TABLE mould_planning_summary (id SERIAL PRIMARY KEY, or_jr_no TEXT, mould_no TEXT, mould_name TEXT, cycle_time NUMERIC,
        cavity NUMERIC, factory_id INT, plan_date DATE);
      CREATE TABLE mould_planning_report (id SERIAL PRIMARY KEY, or_jr_no TEXT, mould_name TEXT);
      CREATE TABLE planning_drops (id SERIAL PRIMARY KEY, order_no TEXT, mould_name TEXT, mould_no TEXT, remarks TEXT, created_at TIMESTAMPTZ);
      CREATE TABLE dpr_hourly (id SERIAL PRIMARY KEY, plan_id TEXT, factory_id INT, good_qty NUMERIC, is_deleted BOOLEAN DEFAULT false,
        jobcard_no TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE plan_audit_logs (id SERIAL PRIMARY KEY, plan_id INT, action TEXT, created_at TIMESTAMPTZ);
      CREATE TABLE plan_board (id SERIAL PRIMARY KEY, plan_id TEXT, plant TEXT, building TEXT, line TEXT, machine TEXT, seq INT,
        order_no TEXT, item_name TEXT, mould_name TEXT, mould_code TEXT, plan_qty NUMERIC, bal_qty NUMERIC, our_code TEXT,
        created_by TEXT, start_date TIMESTAMPTZ, end_date TIMESTAMPTZ, status TEXT, updated_at TIMESTAMPTZ DEFAULT NOW(),
        factory_id INT, plan_type TEXT, remarks TEXT, source_factory_id INT, transfer_id INT, jc_approval_status TEXT,
        job_card_given BOOLEAN DEFAULT false, job_card_no TEXT, machine_priority TEXT, completed_by TEXT, completed_at TIMESTAMPTZ,
        jc_given_by TEXT, jc_given_at TIMESTAMPTZ, priority_set_by TEXT, priority_set_at TIMESTAMPTZ,
        wip_qty NUMERIC, wip_by TEXT, wip_at TIMESTAMPTZ, plan_wip_qty NUMERIC);`);
    ({ app, hooks } = makeApp(pool));
  });

  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await admin.end();
  });

  beforeEach(async () => {
    await pool.query(`
      TRUNCATE factories, machines, labour_parties, moulds, orders, or_jr_report, mould_planning_summary, mould_planning_report,
               planning_drops, dpr_hourly, plan_audit_logs, plan_board RESTART IDENTITY;
      INSERT INTO factories VALUES (1, 'Unit 1');
      INSERT INTO orders (order_no, client_name, item_name, factory_id, status) VALUES ('OR-1', 'Acme', 'Bottle', 1, 'Pending');
      INSERT INTO or_jr_report (or_jr_no, job_card_no) VALUES ('OR-1', 'JC-1');
      -- Two mould master rows with the same name: the report's moulds join fans plan 1 out
      -- into two rows; that must stay exactly as it was.
      INSERT INTO moulds (mould_number, mould_name, cycle_time, no_of_cav, factory_id) VALUES
        ('M-1', 'Cap', 36, 2, 1), ('M-1B', 'Cap', 36, 2, 1), ('M-2', 'Lid', 20, 1, 1);
      INSERT INTO plan_board (plan_id, plant, machine, order_no, item_name, mould_name, mould_code, plan_qty, status, factory_id, completed_by, completed_at) VALUES
        ('PLN-1', 'DUNGRA', 'A-1', 'OR-1', 'Bottle', 'Cap', 'M-1', 1000, 'COMPLETED', 1, 'u1', '2026-03-02 10:00+00'),
        ('PLN-2', 'DUNGRA', 'A-2', 'OR-1', 'Bottle', 'Lid', 'M-2', 500,  'COMPLETED', 1, 'u2', '2026-03-03 10:00+00'),
        ('PLN-3', 'DUNGRA', 'A-3', 'OR-1', 'Bottle', 'Lid', 'M-2', 500,  'COMPLETED', 1, 'u3', '2026-03-01 10:00+00'),
        ('PLN-4', 'DUNGRA', 'A-4', 'OR-1', 'Bottle', 'Lid', 'M-2', 500,  'Running',   1, NULL, NULL);
      INSERT INTO dpr_hourly (plan_id, factory_id, good_qty) VALUES ('PLN-2', 1, 300), ('PLN-2', 1, 100), ('2', 1, 5), ('PLN-2', 1, 999);
      UPDATE dpr_hourly SET is_deleted = true WHERE good_qty = 999;
      INSERT INTO plan_audit_logs (plan_id, action, created_at) VALUES
        (2, 'START', '2026-03-03 08:00+00'), (2, 'START', '2026-03-03 09:00+00'), (2, 'COMPLETE', '2026-03-03 09:30+00'), (2, 'COMPLETE', '2026-03-03 10:00+00');`);
  });

  it('flat completed report: same columns, order, fan-out rows and computed values', async () => {
    const res = await request(app).get('/api/planning/completed?limit=3').set('x-factory-id', '1');
    expect(res.body.ok).toBe(true);
    const rows = res.body.data;
    // LIMIT applies to the fanned-out rows, newest first: PLN-2, then PLN-1 twice (two 'Cap' moulds).
    expect(rows.map((r) => r.planId)).toEqual(['PLN-2', 'PLN-1', 'PLN-1']);
    expect(Object.keys(rows[0])).toEqual([
      'id', 'planId', 'plant', 'machine', 'priority', 'orderNo', 'itemName', 'mouldName', 'mouldCode', 'clientName',
      'planQty', 'completedBy', 'completedAt', 'remarks', 'jcNo', 'producedQty', 'stdCycle', 'stdCav', 'actualStart',
      'actualEnd', 'expectedQty', 'performance'
    ]);
    expect(rows[0]).toEqual(expect.objectContaining({
      clientName: 'Acme', jcNo: 'JC-1', producedQty: '405', stdCycle: '20', stdCav: '1',
      // earliest START, latest COMPLETE: 2 h -> 7200 s / 20 s x 1 cav = 360 expected; 405/360 = 113 %
      expectedQty: 360, performance: 113
    }));
    expect(new Date(rows[0].actualStart).toISOString()).toBe('2026-03-03T08:00:00.000Z');
    expect(new Date(rows[0].actualEnd).toISOString()).toBe('2026-03-03T10:00:00.000Z');
    expect(rows[1]).toEqual(expect.objectContaining({ producedQty: '0', actualStart: null, expectedQty: 0, performance: 0 }));

    const search = await request(app).get('/api/planning/completed?search=jc-1&limit=10').set('x-factory-id', '1');
    expect(search.body.data.map((r) => r.planId)).toEqual(['PLN-2', 'PLN-1', 'PLN-1', 'PLN-3']);
    const none = await request(app).get('/api/planning/completed?search=zzz').set('x-factory-id', '1');
    expect(none.body.data).toEqual([]);
  });

  it('board GET leaves dirty codes alone; the background self-heal fixes them, is locked and idempotent', async () => {
    await pool.query(`
      INSERT INTO machines (machine, factory_id) VALUES ('B -L1>HYD-1', 1), ('hyd-2', 1);
      INSERT INTO moulds (mould_number, mould_name, primary_machine, secondary_machine, factory_id) VALUES
        ('M-9', 'Nine', 'B -L1>HYD-1', 'B -L1>HYD-1, E -L2>hyd-2', 1);
      UPDATE plan_board SET machine = 'HYD-2 ' WHERE plan_id = 'PLN-4';
      INSERT INTO plan_board (plan_id, machine, order_no, status, factory_id, updated_at) VALUES
        ('PLN-5', 'hyd-2', 'OR-1', 'Running', 1, '2026-01-01');`);
    const board = await request(app).get('/api/planning/board').set('x-factory-id', '1');
    expect(board.body.ok).toBe(true);
    expect((await pool.query(`SELECT machine FROM machines ORDER BY id`)).rows.map((r) => r.machine)).toEqual(['B -L1>HYD-1', 'hyd-2']);

    // A second run while one holds the lock does nothing.
    const holder = await pool.connect();
    await holder.query('SELECT pg_advisory_lock($1)', [0x4a4d5342]);
    expect(await hooks.runPlanBoardSelfHeal('test')).toBe(false);
    await holder.query('SELECT pg_advisory_unlock($1)', [0x4a4d5342]);
    holder.release();

    expect(await hooks.runPlanBoardSelfHeal('test')).toBe(true);
    expect((await pool.query(`SELECT machine, building, line FROM machines ORDER BY id`)).rows).toEqual([
      { machine: 'HYD-1', building: 'B', line: '1' },
      { machine: 'hyd-2', building: null, line: null }
    ]);
    expect((await pool.query(`SELECT primary_machine, secondary_machine FROM moulds WHERE mould_number = 'M-9'`)).rows[0])
      .toEqual({ primary_machine: 'HYD-1', secondary_machine: 'HYD-1, hyd-2' });
    // plan machine normalised to the master's exact code; only one RUNNING plan per machine.
    expect((await pool.query(`SELECT plan_id, machine, status FROM plan_board WHERE plan_id IN ('PLN-4', 'PLN-5') ORDER BY plan_id`)).rows)
      .toEqual([{ plan_id: 'PLN-4', machine: 'hyd-2', status: 'Running' }, { plan_id: 'PLN-5', machine: 'hyd-2', status: 'Stopped' }]);

    // Once healed, further runs write nothing.
    await hooks.runPlanBoardSelfHeal('test');
    const sig = async () => (await pool.query(`SELECT (SELECT SUM(xmin::text::bigint) FROM machines) || '/' || (SELECT SUM(xmin::text::bigint) FROM moulds) || '/' || (SELECT SUM(xmin::text::bigint) FROM plan_board) AS s`)).rows[0].s;
    const before = await sig();
    await hooks.runPlanBoardSelfHeal('test');
    expect(await sig()).toBe(before);
  });
});
