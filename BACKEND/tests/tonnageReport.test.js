'use strict';

// GET /api/reports/tonnage on a real PostgreSQL, in a throwaway schema. Plan ids repeat across
// factories, so an entry must be weighed once, not once per plan that shares its id.
// CI always has a database (DB_HOST is set); without it the tests are skipped.

jest.mock('../src/modules/hrPerformance/registerHrPerformanceRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);
jest.mock('../src/modules/interviewPanel/registerInterviewPanelRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
const dbDescribe = hasDb ? describe : describe.skip;

const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const registerLegacyRoutes = require('../src/legacy/registerLegacyRoutes');

const SCHEMA = `tonnage_test_${process.pid}`;

dbDescribe('Tonnage Report', () => {
  let admin;
  let pool;
  let app;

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
    pool = new Pool({ ...db, max: 3, options: `-c search_path=${SCHEMA}` });
    await pool.query(`
      CREATE TABLE plan_board (id SERIAL PRIMARY KEY, plan_id TEXT, item_code TEXT, factory_id INT);
      CREATE TABLE moulds (mould_number TEXT, std_wt_kg NUMERIC, factory_id INT);
      CREATE TABLE machines (machine TEXT, line TEXT, building TEXT, is_active BOOLEAN);
      CREATE TABLE dpr_hourly (
        dpr_date DATE, shift TEXT, machine TEXT, mould_no TEXT, plan_id TEXT, factory_id INT,
        good_qty NUMERIC, reject_qty NUMERIC, is_deleted BOOLEAN DEFAULT false);
      INSERT INTO moulds VALUES ('A', 1, 1), ('A', 2, 4), ('B', 3, 1), ('B', 5, 4);
      -- P1 exists in three factories
      INSERT INTO plan_board (plan_id, item_code, factory_id) VALUES
        ('P1', 'A', 1), ('P1', 'B', 4), ('P1', 'A', 3), ('P2', 'A', 4);
      INSERT INTO dpr_hourly (dpr_date, shift, machine, mould_no, plan_id, factory_id, good_qty, reject_qty, is_deleted) VALUES
        ('2026-10-21', 'Day',   'M-1', 'A',  'P1', 4, 1000, 100, false), -- mould weight 2
        ('2026-10-21', 'Night', 'M-1', NULL, 'P1', 4, 1000, 0,   false), -- own factory's plan: B = 5
        ('2026-10-21', 'Night', ' ',   'X',  '4',  4, 1000, 0,   false), -- plan by row id: A = 2
        ('2026-10-22', 'Day',   'M-2', 'X',  NULL, 4, 1000, 0,   false), -- no weight known
        ('2026-10-22', 'Day',   'M-2', 'A',  'P1', 4, 9000, 0,   true),
        ('2026-10-22', 'Day',   'M-2', 'A',  'P1', 1, 9000, 0,   false);`);
    app = express();
    app.use(express.json());
    registerLegacyRoutes({
      app,
      pool,
      config: { geminiApiKey: '' },
      services: { aiService: { init: jest.fn() }, syncService: { triggerSync: jest.fn() }, updaterService: {} }
    });
  });

  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await admin.end();
  });

  const report = async (extra) => (await request(app)
    .get(`/api/reports/tonnage?factory_id=4&from=2026-10-20&to=2026-11-20&${extra}`)
    .set('x-factory-id', '4')).body;
  const brief = rows => rows.map(r => [r.period_start, r.shift, r.machine, Number(r.good_tonnage), Number(r.reject_tonnage)]);

  it('weighs each entry once, per day and shift', async () => {
    const res = await report('group=daily&shift=split');
    expect(res.ok).toBe(true);
    expect(brief(res.periods)).toEqual([
      ['2026-10-22', 'Day', undefined, 0, 0],
      ['2026-10-21', 'Day', undefined, 2, 0.2],
      ['2026-10-21', 'Night', undefined, 7, 0]
    ]);
    expect(res.data).toEqual(res.periods);
    expect(res.summary).toMatchObject({ good_tonnage: 9, reject_tonnage: 0.2, overall_tonnage: 9.2, periods: 3 });
  });

  it('gives machine rows that add up to the same totals', async () => {
    const res = await report('group=monthly&shift=all&machine=1');
    expect(brief(res.data).sort()).toEqual([
      ['2026-10-01', undefined, 'M-1', 7, 0.2],
      ['2026-10-01', undefined, 'M-2', 0, 0],
      ['2026-10-01', undefined, 'Unassigned', 2, 0]
    ]);
    expect(res.summary).toMatchObject({ good_tonnage: 9, overall_tonnage: 9.2 });
  });

  it('keeps to one shift when asked', async () => {
    expect((await report('group=yearly&shift=Night')).summary).toMatchObject({ good_tonnage: 7, reject_tonnage: 0 });
  });
});
