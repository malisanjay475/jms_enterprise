'use strict';

// QC label queue (DPR > Print STD Label): print order, one release per label, and the
// label PC's own key. The database part runs on a throwaway schema (CI has DB_HOST).

const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const { registerLabelQueueRoutes, ensureLabelQueueSchema, enqueue, undoEntry, autoQueueOn, sortJobs, withSeparators, hourRank } = require('../src/modules/jobLabels/labelQueue');
const { isPublicApi } = require('../src/app/sessionPolicy');
const { findGuard } = require('../src/app/routeGuards');

const num = (s) => Number(String(s).match(/(\d+)\s*$/)[1]);
const makeMachineOrder = (rows) => {
  const line = new Map(rows.map((r) => [r.machine, r.line]));
  return (a, b) => String(line.get(a)).localeCompare(String(line.get(b))) || num(a) - num(b);
};

describe('print order', () => {
  const order = makeMachineOrder([{ machine: 'B-1', line: 'B' }, { machine: 'B-10', line: 'B' }, { machine: 'B-2', line: 'B' }, { machine: 'C-1', line: 'C' }]);
  const job = (id, machine, hour_slot, dpr_date = '2026-12-24') => ({ id, machine, line: machine[0], hour_slot, dpr_date, label_count: 2 });

  test('line, machine number, then production hour', () => {
    const out = sortJobs([job(1, 'C-1', '08-09'), job(2, 'B-10', '08-09'), job(3, 'B-2', '01-02'), job(4, 'B-2', '20-21'), job(5, 'B-1', '09-10')], order);
    expect(out.map((j) => j.id)).toEqual([5, 4, 3, 2, 1]);
  });
  test('the production day starts at 07', () => {
    expect(hourRank('07-08')).toBe(0);
    expect(hourRank('06-07')).toBe(23);
  });
  test('one separator per machine with that machine\'s label count', () => {
    const out = withSeparators([job(1, 'B-1', '08-09'), job(2, 'B-1', '09-10'), job(3, 'C-1', '08-09')]);
    expect(out.map((j) => j.separator && j.separator.labels)).toEqual([4, null, 2]);
  });
});

test('only the label PC routes work without a login', () => {
  expect(isPublicApi('/api/label-station/claim')).toBe(true);
  expect(isPublicApi('/api/label-queue')).toBe(false);
  expect(isPublicApi('/api/label-queue/devices')).toBe(false);
  expect(findGuard('POST', '/api/label-queue/print').need).toBe('session');
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('queue on a database', () => {
  const SCHEMA = `label_queue_test_${process.pid}`;
  let admin; let pool; let app;
  beforeAll(async () => {
    const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME };
    admin = new Pool({ ...db, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 5, options: `-c search_path=${SCHEMA}` });
    await pool.query(`
      CREATE TABLE roles (code TEXT, label TEXT);
      CREATE TABLE users (username TEXT, role_code TEXT);
      CREATE TABLE machines (id SERIAL, machine TEXT, line TEXT, building TEXT, factory_id INT);
      CREATE TABLE dpr_hourly (id INT, machine TEXT, line TEXT, is_deleted BOOLEAN DEFAULT false);
      CREATE TABLE moulds (mould_number TEXT, factory_id INT, sfg_label_print TEXT);
      CREATE TABLE job_card_label_print_log (label_uid TEXT, source TEXT, print_reason TEXT, printed_at TIMESTAMP);
      INSERT INTO roles VALUES ('jms_supervisor', 'JMS Supervisor'), ('operator', 'Operator');
      INSERT INTO users VALUES ('sup', 'jms_supervisor'), ('op', 'operator'), ('adm', 'admin');
      INSERT INTO machines (machine, line, factory_id) VALUES ('B-1', 'B', 1), ('B-10', 'B', 1), ('C-1', 'C', 1);
      INSERT INTO dpr_hourly (id, machine) VALUES (1, 'B-1'), (2, 'B-10'), (3, 'C-1');`);
    await ensureLabelQueueSchema(pool);
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const u = req.headers['x-test-user'];
      if (u) req.auth = { username: u, role: u === 'adm' ? 'admin' : u };
      req.headers['x-factory-id'] = req.headers['x-factory-id'] || '1';
      next();
    });
    registerLabelQueueRoutes(app, pool, { makeMachineOrder, printPartBox: jest.fn() });
  });
  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  beforeEach(() => pool.query(`TRUNCATE label_print_jobs, label_print_devices, label_queue_settings, job_card_label_print_log, qc_label_carry, qc_label_carry_log RESTART IDENTITY; UPDATE dpr_hourly SET is_deleted = false`));

  const as = (user, method, url, body, headers = {}) => {
    const r = request(app)[method](url).set(headers);
    if (user) r.set('x-test-user', user);
    return body ? r.send(body) : r;
  };
  const add = async (id, machine, n = 2, log = null) => {
    const labels = Array.from({ length: n }, (_, i) => ({ label_uid: `L${id}-${i}`, label_qty: 10 }));
    for (const l of labels) await pool.query(`INSERT INTO job_card_label_print_log VALUES ($1, 'qc')`, [l.label_uid]);
    return enqueue(pool, { labels, carryLogId: log, entry: { id, machine, line: 'LOGIN LINE', dpr_date: '2026-12-24', shift: 'Day', hour_slot: '08-09' }, qcStatus: 'QC OK', by: 'qc', factoryId: 1 });
  };

  test('two lines released at once never mix, and a label is released only once', async () => {
    const c = await add(3, 'C-1'); const b10 = await add(2, 'B-10'); const b1 = await add(1, 'B-1');
    expect((await pool.query(`SELECT line FROM label_print_jobs WHERE id = $1`, [c])).rows[0].line).toBe('C');
    const res = await Promise.all([
      as('sup', 'post', '/api/label-queue/print', { ids: [b10, b1] }),
      as('sup', 'post', '/api/label-queue/print', { ids: [c] }),
      as('adm', 'post', '/api/label-queue/print', { ids: [c] })
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 200, 409]);
    const jobs = (await as('sup', 'get', '/api/label-station/jobs')).body.data.jobs.map((j) => j.id);
    expect(jobs.filter((id) => id !== c)).toEqual([b1, b10]);
    expect([0, 2]).toContain(jobs.indexOf(c));
  });

  test('waiting labels cannot be taken by a label PC', async () => {
    const id = await add(1, 'B-1');
    expect((await as('sup', 'post', '/api/label-station/claim', { ids: [id] })).body.data).toEqual([]);
  });

  test('printing needs the right', async () => {
    const id = await add(1, 'B-1');
    expect((await as('op', 'post', '/api/label-queue/print', { ids: [id] })).status).toBe(403);
    expect((await as('op', 'post', '/api/label-queue/cancel', { ids: [id], reason: 'x' })).status).toBe(403);
  });

  test('a linked PC works without login, for its own factory only, until the link is removed', async () => {
    expect((await as('sup', 'post', '/api/label-queue/devices', { name: 'PC' })).status).toBe(403);
    const dev = (await as('adm', 'post', '/api/label-queue/devices', { name: 'PC' })).body.data;
    const key = { 'x-label-key': dev.key };
    const id = await add(1, 'B-1');
    await as('sup', 'post', '/api/label-queue/print', { ids: [id] });
    await pool.query(`UPDATE label_print_jobs SET factory_id = 2`);
    expect((await as(null, 'post', '/api/label-station/claim', { ids: [id] }, { ...key, 'x-factory-id': '2' })).body.data).toEqual([]);
    await pool.query(`UPDATE label_print_jobs SET factory_id = 1`);
    const [job] = (await as(null, 'post', '/api/label-station/claim', { ids: [id] }, key)).body.data;
    expect(job.separator.labels).toBe(2);
    expect(job.labels[0].label_date).toBe('24-12-2026');
    await as(null, 'post', '/api/label-station/done', { ids: [id], ok: true }, key);
    expect((await pool.query('SELECT status FROM label_print_jobs')).rows[0].status).toBe('PRINTED');
    expect((await pool.query('SELECT key_hash FROM label_print_devices')).rows[0].key_hash).not.toBe(dev.key);
    await as('adm', 'post', `/api/label-queue/devices/${dev.id}/remove`, {});
    expect((await as(null, 'get', '/api/label-station/jobs', null, key)).body.code).toBe('LABEL_KEY');
    expect((await as(null, 'get', '/api/label-station/jobs')).status).toBe(401);
  });

  test('a changed check gives back its labels and carried pieces; released labels stay', async () => {
    await pool.query(`INSERT INTO qc_label_carry (carry_key, qty) VALUES ('k', 5)`); // 25 pcs = 2 x 10 + 5
    await pool.query(`INSERT INTO qc_label_carry_log (carry_key, dpr_entry_id, qc_status, qty, labels) VALUES ('k', 1, 'QC OK', 25, 2)`);
    await add(1, 'B-1', 2, 1);
    expect(await undoEntry(pool, 1, ['QC OK'], { reason: 'again', by: 'qc' })).toBe(1);
    expect((await pool.query('SELECT qty FROM qc_label_carry')).rows[0].qty).toBe(0);
    expect((await pool.query('SELECT COUNT(*)::int n FROM job_card_label_print_log WHERE source IS NOT NULL')).rows[0].n).toBe(0);
    const id = await add(2, 'B-10');
    await as('sup', 'post', '/api/label-queue/print', { ids: [id] });
    expect(await undoEntry(pool, 2, ['QC OK'], { reason: 'again', by: 'qc' })).toBe(0);
  });

  test('labels of a deleted DPR entry are not printed', async () => {
    const id = await add(1, 'B-1');
    await pool.query('UPDATE dpr_hourly SET is_deleted = true WHERE id = 1');
    expect((await as('sup', 'post', '/api/label-queue/print', { ids: [id] })).status).toBe(409);
  });

  test('labels of a mould switched to No are not printed', async () => {
    const id = await add(1, 'B-1');
    await pool.query(`UPDATE label_print_jobs SET labels = jsonb_set(labels, '{0,mould_no}', '"M-1"')`);
    await pool.query(`INSERT INTO moulds VALUES ('M-1', 2, 'No'), ('M-1', 1, 'Yes')`);
    expect((await as('sup', 'get', '/api/label-queue')).body.data.queued.length).toBe(1); // another factory's No
    await pool.query(`UPDATE moulds SET sfg_label_print = 'No'`);
    expect((await as('sup', 'post', '/api/label-queue/print', { ids: [id] })).status).toBe(409);
    expect((await pool.query('SELECT COUNT(*)::int n FROM job_card_label_print_log WHERE source IS NOT NULL')).rows[0].n).toBe(0);
  });

  test('Verify queues labels only where QC labels are used, or where Admin says so', async () => {
    expect(await autoQueueOn(pool, 1)).toBe(false);
    await add(1, 'B-1');
    expect(await autoQueueOn(pool, 1)).toBe(true);
    await as('adm', 'post', '/api/label-queue/settings', { auto_queue: false });
    expect(await autoQueueOn(pool, 1)).toBe(false);
  });
});
