'use strict';

// One Page Report, "Mould planned but not started". Needs a real PostgreSQL (CI has DB_HOST).

const { Pool } = require('pg');
const { NOT_STARTED_SQL } = require('../src/modules/onePageReport/registerOnePageReportRoutes');

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('One Page Report: planned but not started', () => {
  const SCHEMA = `opr_not_started_test_${process.pid}`;
  const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, options: `-c search_path=${SCHEMA}` };
  let admin; let pool; let today;
  const PAST = '2026-01-10';
  const list = async (date, factory = 1) => (await pool.query(NOT_STARTED_SQL, [date, factory])).rows.map(r => `${r.plan_id}@${r.machine}`);
  const plan = (id, machine, status = 'Running', factory = 1) => pool.query(
    'INSERT INTO plan_board (plan_id, machine, status, factory_id, mould_name) VALUES ($1,$2,$3,$4,$1)', [id, machine, status, factory]);
  const dpr = (id, machine, date, good = 0, at = '2026-01-10T08:00:00Z', factory = 1) => pool.query(
    'INSERT INTO dpr_hourly (plan_id, machine, dpr_date, good_qty, reject_qty, created_at, factory_id) VALUES ($1,$2,$3,$4,0,$5,$6)', [id, machine, date, good, at, factory]);

  beforeAll(async () => {
    admin = new Pool({ ...db, options: undefined, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 2 });
    await pool.query(`CREATE TABLE plan_board (id SERIAL PRIMARY KEY, plan_id TEXT, machine TEXT, status TEXT, factory_id INT, mould_name TEXT, item_name TEXT, order_no TEXT, is_deleted BOOLEAN DEFAULT false)`);
    await pool.query(`CREATE TABLE dpr_hourly (id SERIAL PRIMARY KEY, plan_id TEXT, machine TEXT, dpr_date DATE, good_qty NUMERIC, reject_qty NUMERIC, created_at TIMESTAMPTZ, factory_id INT, is_deleted BOOLEAN DEFAULT false)`);
    await pool.query(`CREATE TABLE machines (machine TEXT, factory_id INT, is_active BOOLEAN DEFAULT true, machine_process TEXT)`);
    await pool.query(`INSERT INTO machines (machine, factory_id, is_active, machine_process) VALUES ('M1',1,true,NULL), ('M2',1,true,'Moulding'), ('PR1',1,true,'Printing'), ('OLD',1,false,'Moulding')`);
    today = (await pool.query(`SELECT (NOW() AT TIME ZONE 'Asia/Kolkata' - INTERVAL '7 hours')::date::text AS d`)).rows[0].d;
  });
  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  beforeEach(() => pool.query('TRUNCATE plan_board, dpr_hourly'));

  test('a past date keeps the machine of that day after the plan is moved', async () => {
    await plan('P1', 'M2');
    await dpr('P1', 'M1', PAST);
    expect(await list(PAST)).toEqual(['P1@M1']);
  });

  test('moved during the day: the last entry of that day counts', async () => {
    await plan('P1', 'OLD');
    await dpr('P1', 'M1', PAST, 0, '2026-01-10T08:00:00Z');
    await dpr('P1', 'M2', PAST, 0, '2026-01-10T12:00:00Z');
    expect(await list(PAST)).toEqual(['P1@M2']);
  });

  test('today shows a Running plan once, on the machine where it stands now', async () => {
    await plan('P1', 'M2');
    await dpr('P1', 'M1', today);
    expect(await list(today)).toEqual(['P1@M2']);
  });

  test('printing and inactive machines are left out', async () => {
    await plan('P1', 'M1'); await plan('P2', 'PR1'); await plan('P3', 'OLD');
    expect(await list(today)).toEqual(['P1@M1']);
  });

  test('a plan that made pieces by that date is not listed; pieces made later do not count', async () => {
    await plan('P1', 'M1'); await plan('P2', 'M2');
    await dpr('P1', 'M1', '2026-01-09', 5); await dpr('P1', 'M1', PAST);
    await dpr('P2', 'M2', PAST); await dpr('P2', 'M2', '2026-01-11', 9);
    expect(await list(PAST)).toEqual(['P2@M2']);
  });

  test('the same plan number in another factory is a different plan', async () => {
    await plan('P1', 'M1');
    await dpr('P1', 'X9', PAST, 50, '2026-01-10T08:00:00Z', 2);
    await dpr('P1', 'M1', PAST);
    expect(await list(PAST)).toEqual(['P1@M1']);
  });
});
