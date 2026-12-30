'use strict';

const { Pool } = require('pg');
const { planCodes, isOtherFactory, runPlan } = require('../src/modules/packing/runningPlan');

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
const dbDescribe = hasDb ? describe : describe.skip;

describe('packing: which table a plan runs on', () => {
  test('the plan\'s own tables, or only the table asked for', () => {
    expect(planCodes({ tables: 'B3, B4' })).toEqual(['B3', 'B4']);
    expect(planCodes({ tables: 'B3, B4' }, 'B4')).toEqual(['B4']);
    expect(planCodes({ tables: null })).toEqual(['']);
  });

  test('a plan of another factory is refused only when one factory is selected', () => {
    expect(isOtherFactory({ factory_id: 2 }, 1)).toBe(true);
    expect(isOtherFactory({ factory_id: 1 }, 1)).toBe(false);
    expect(isOtherFactory({ factory_id: 2 }, null)).toBe(false);
    expect(isOtherFactory({ factory_id: 2 }, 'all')).toBe(false);
  });
});

dbDescribe('packing: starting a plan, on PostgreSQL', () => {
  let pool;
  let client;
  beforeAll(async () => {
    pool = new Pool({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER,
      password: process.env.DB_PASSWORD, database: process.env.DB_NAME, max: 1
    });
    client = await pool.connect();
  });
  afterAll(async () => { client.release(); await pool.end(); });

  beforeEach(async () => {
    await client.query('BEGIN'); // every test is rolled back
    await client.query(`
      CREATE TEMP TABLE assembly_plans (id INT, factory_id INT, table_id TEXT, tables TEXT, status TEXT, plan_qty INT, scanned_qty INT,
        finished_at TIMESTAMP, finished_by TEXT, finish_qty INT, updated_at TIMESTAMP) ON COMMIT DROP;
      INSERT INTO assembly_plans (id, factory_id, table_id, tables, status, plan_qty, scanned_qty) VALUES
        (1, 1, 'B1', 'B2', 'RUNNING', 100, 10),
        (2, 1, 'B1', 'B5', 'RUNNING', 100, 100),
        (3, 1, 'B1', 'B6, B7', 'RUNNING', 100, 0),
        (4, 1, 'B1', NULL, 'RUNNING', 100, 0),
        (5, 2, 'B1', 'B5', 'RUNNING', 100, 0),
        (6, 1, 'C1', 'B5', 'RUNNING', 100, 0),
        (10, 1, 'B1', 'B5', 'PLANNED', 100, 0),
        (11, 1, 'B1', 'b7', 'PLANNED', 100, 0),
        (12, 1, 'B1', '', 'PLANNED', 100, 0)`);
  });
  afterEach(() => client.query('ROLLBACK'));

  const start = async (id, opts) => runPlan(client, (await client.query('SELECT * FROM assembly_plans WHERE id = $1', [id])).rows[0], opts);
  const running = async () => (await client.query(`SELECT id FROM assembly_plans WHERE status = 'RUNNING' ORDER BY id`)).rows.map(r => r.id);

  test('only the job on the same table, station and factory stops', async () => {
    expect(await start(10)).toEqual([2]);
    expect(await running()).toEqual([1, 3, 4, 5, 6, 10]);
  });

  test('a job on two tables stops when one of them is taken', async () => {
    expect(await start(11)).toEqual([3]);
    expect(await running()).toEqual([1, 2, 4, 5, 6, 11]);
  });

  test('a plan with no table replaces only another plan with no table', async () => {
    expect(await start(12)).toEqual([4]);
    expect(await running()).toEqual([1, 2, 3, 5, 6, 12]);
  });

  test('a stopped job with its qty packed is Done, one still short goes back to Planned', async () => {
    await start(10, { finishPacked: true, user: 'sup' });
    await start(11, { finishPacked: true, user: 'sup' });
    const r = await client.query('SELECT id, status, finished_by FROM assembly_plans WHERE id IN (2, 3) ORDER BY id');
    expect(r.rows).toEqual([{ id: 2, status: 'DONE', finished_by: 'sup' }, { id: 3, status: 'PLANNED', finished_by: null }]);
  });
});
