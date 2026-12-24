'use strict';

// Mould Master "SFG Label Print": only Yes prints. The fill runs on a throwaway schema.

const { Pool } = require('pg');
const { ensureSfgLabelFlag, normalizeSfgLabelPrint, sfgLabelBlockReason } = require('../src/modules/jobLabels/sfgLabelFlag');

test('only Yes prints; No and not set do not', () => {
  expect(['Yes', ' yes ', 'Y', 'TRUE'].map(normalizeSfgLabelPrint)).toEqual(['Yes', 'Yes', 'Yes', 'Yes']);
  expect(['No', 'n', '', null, 'maybe'].map(normalizeSfgLabelPrint)).toEqual(['No', 'No', null, null, null]);
  expect(sfgLabelBlockReason('Yes', 'BUCKET')).toBeNull();
  expect(sfgLabelBlockReason('No', 'BUCKET')).toMatch(/set to No for BUCKET/);
  expect(sfgLabelBlockReason(null, 'BUCKET')).toMatch(/not set for BUCKET/);
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('first fill', () => {
  const SCHEMA = `sfg_flag_test_${process.pid}`;
  let admin; let pool;
  beforeAll(async () => {
    const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME };
    admin = new Pool({ ...db, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 4, options: `-c search_path=${SCHEMA}` });
  });
  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  beforeEach(() => pool.query(`
    DROP TABLE IF EXISTS moulds;
    CREATE TABLE moulds (id SERIAL, sfg_std_packing TEXT, updated_at TIMESTAMPTZ DEFAULT '2026-12-01T00:00:00Z');
    INSERT INTO moulds (sfg_std_packing) VALUES ('8'), ('9.5'), ('10'), ('1,200'), ('50 PCS'), (''), (NULL)`));
  const flags = async () => (await pool.query('SELECT sfg_label_print AS f FROM moulds ORDER BY id')).rows.map((r) => r.f);

  test('below 10 No, 10 and above Yes, no std stays empty; workers at once are safe', async () => {
    await Promise.all([1, 2, 3].map(() => ensureSfgLabelFlag(pool, { local: false })));
    expect(await flags()).toEqual(['No', 'No', 'Yes', 'Yes', 'Yes', null, null]);
    expect((await pool.query(`SELECT COUNT(*)::int n FROM moulds WHERE updated_at <> '2026-12-01T00:00:00Z'`)).rows[0].n).toBe(0);
  });

  test('a restart never overwrites what Mould Master says', async () => {
    await ensureSfgLabelFlag(pool, { local: false });
    await pool.query(`UPDATE moulds SET sfg_label_print = CASE id WHEN 1 THEN 'Yes' ELSE NULL END WHERE id IN (1, 3)`);
    await ensureSfgLabelFlag(pool, { local: false });
    expect((await flags()).slice(0, 3)).toEqual(['Yes', 'No', null]);
  });

  test('a LOCAL is left older than MAIN, so its first full pull takes MAIN\'s values', async () => {
    await ensureSfgLabelFlag(pool, { local: true });
    expect((await pool.query(`SELECT COUNT(*)::int n FROM moulds WHERE updated_at < '2026-12-01T00:00:00Z'`)).rows[0].n).toBe(7);
  });
});
