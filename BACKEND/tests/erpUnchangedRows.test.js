'use strict';

// ERP feed save: rows that did not change must keep their updated_at, or every LOCAL
// server pulls them again. Label queue schema: a boot during a backup must not wait.
// Both need a real PostgreSQL (CI has DB_HOST).

const { Pool } = require('pg');
const { upsertErpRows } = require('../src/modules/erp/upsertErpRows');
const { ensureLabelQueueSchema } = require('../src/modules/jobLabels/labelQueue');

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('on a database', () => {
  const SCHEMA = `erp_unchanged_test_${process.pid}`;
  const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, options: `-c search_path=${SCHEMA}` };
  const OLD = '2026-01-01T00:00:00.000Z';
  const feed = { table: 'erp_t', columns: ['a', 'b'] };
  let admin; let pool;

  beforeAll(async () => {
    admin = new Pool({ ...db, options: undefined, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 5 });
    await pool.query(`CREATE TABLE erp_t (id SERIAL PRIMARY KEY, row_key TEXT NOT NULL UNIQUE, a TEXT, b TEXT, synced_at TIMESTAMPTZ, updated_at TIMESTAMPTZ)`);
  });
  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE erp_t');
    await pool.query(`INSERT INTO erp_t (row_key, a, b, synced_at, updated_at) VALUES ('k1','1',NULL,$1,$1), ('k2','2','x',$1,$1), ('k3','3','y',$1,$1)`, [OLD]);
  });
  const stamped = async () => (await pool.query(`SELECT row_key FROM erp_t WHERE updated_at > $1 ORDER BY 1`, [OLD])).rows.map((r) => r.row_key);

  test('only new and changed rows are stamped, NULLs included', async () => {
    const tuples = [['k1', '1', null], ['k2', '2', null], ['k3', '3', 'y'], ['k4', '4', 'z']];
    expect(await upsertErpRows(pool, { ...feed, tuples })).toEqual({ inserted: 1, updated: 1, unchanged: 2 });
    expect(await stamped()).toEqual(['k2', 'k4']);
    expect((await pool.query(`SELECT b FROM erp_t WHERE row_key = 'k2'`)).rows[0].b).toBeNull();
  });

  test('an all-unchanged feed stamps one row, so "last fetched" stays right', async () => {
    const tuples = [['k1', '1', null], ['k2', '2', 'x'], ['k3', '3', 'y']];
    expect(await upsertErpRows(pool, { ...feed, tuples })).toEqual({ inserted: 0, updated: 0, unchanged: 3 });
    expect(await stamped()).toEqual(['k1']);
    const { rows } = await pool.query(`SELECT now() - max(synced_at) < interval '1 minute' AS fresh FROM erp_t`);
    expect(rows[0].fresh).toBe(true);
  });

  test('feeds larger than one chunk are counted in full', async () => {
    const tuples = Array.from({ length: 1201 }, (_, i) => [`n${i}`, String(i), null]);
    expect(await upsertErpRows(pool, { ...feed, tuples })).toEqual({ inserted: 1201, updated: 0, unchanged: 0 });
    tuples[1200] = ['n1200', 'new', null];
    expect(await upsertErpRows(pool, { ...feed, tuples })).toEqual({ inserted: 0, updated: 1, unchanged: 1200 });
  });

  test('a later boot does not wait for a backup holding label_print_jobs', async () => {
    await ensureLabelQueueSchema(pool);
    const backup = await pool.connect();
    // A new pool stands for a restarted server.
    const reboot = new Pool({ ...db, max: 1, options: `${db.options} -c lock_timeout=1500` });
    try {
      await backup.query('BEGIN');
      await backup.query('LOCK TABLE label_print_jobs IN ACCESS SHARE MODE'); // what pg_dump takes
      await ensureLabelQueueSchema(reboot);
      // Same lock, schema version unknown: the DDL is needed and does have to wait.
      await reboot.query(`SELECT 1`);
      await expect(reboot.query('ALTER TABLE label_print_jobs ADD COLUMN IF NOT EXISTS shift TEXT')).rejects.toThrow(/lock timeout/);
    } finally {
      await backup.query('ROLLBACK');
      backup.release();
      await reboot.end();
    }
  });

  test('a changed schema version is applied again', async () => {
    await ensureLabelQueueSchema(pool);
    await pool.query(`ALTER TABLE label_print_jobs DROP COLUMN batch_no; COMMENT ON TABLE label_print_jobs IS 'label-queue-schema:old'`);
    const reboot = new Pool({ ...db, max: 1 });
    try {
      await ensureLabelQueueSchema(reboot);
      const { rows } = await reboot.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'label_print_jobs' AND column_name = 'batch_no'`, [SCHEMA]);
      expect(rows).toHaveLength(1);
    } finally { await reboot.end(); }
  });
});
