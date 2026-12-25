'use strict';

// Direct printing of QC labels from the factory server to a TSC network printer, against a
// stand-in printer. The database part runs on a throwaway schema (CI has DB_HOST).

const net = require('net');
const { Pool } = require('pg');
const tspl = require('../src/modules/jobLabels/tspl');
const { renderLabels } = require('../src/modules/jobLabels/labelImage');
const direct = require('../src/modules/jobLabels/directPrinter');
const { ensureLabelQueueSchema } = require('../src/modules/jobLabels/labelQueue');

/** Answers <ESC>!? with `status`, keeps the jobs it got. breakOnJob: cuts the connection. */
function fakePrinter() {
  const p = { status: 0, jobs: [], breakOnJob: false, server: null, sockets: new Set() };
  p.server = net.createServer((s) => {
    p.sockets.add(s);
    s.on('error', () => {});
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      if (d.length === 3 && d[0] === 0x1b) return s.write(Buffer.from([p.status]));
      buf = Buffer.concat([buf, d]);
      if (p.breakOnJob) return s.destroy();
      const end = Buffer.from('PRINT 1,1\r\n');
      if (buf.subarray(-end.length).equals(end)) { p.jobs.push(buf); buf = Buffer.alloc(0); }
    });
  });
  p.listen = (port = 0) => new Promise((ok) => p.server.listen(port, '127.0.0.1', () => { p.port = p.server.address().port; ok(p); }));
  p.close = () => new Promise((ok) => { p.sockets.forEach((s) => s.destroy()); p.server.close(ok); });
  return p;
}
const rows = (job) => job.toString('latin1').split('PRINT 1,1').length - 1;

describe('label image and TSPL', () => {
  const set = tspl.cleanSettings({});
  test('a label is a 50 x 50 mm page of dots with its frame inside the label', async () => {
    const [p] = await renderLabels([{ separator: true, line: 'B', machine_name: 'B-1', labels: 2 }], set);
    expect([p.w, p.h, p.data.length]).toEqual([600, 600, 360000]);
    expect(p.data[300 * 600 + 2]).toBe(255); // margin
    expect(p.data[300 * 600 + 13]).toBe(0); // left frame line
    expect(p.data[300 * 600 + 580]).toBe(255); // right of the 93 % design
  });
  test('two labels per row; an odd last label prints alone', async () => {
    const l = { machine_name: 'B-1', qc_status: 'QC HOLD', label_no: 1, total_labels: 3 };
    const text = tspl.buildJob(await renderLabels([l, l, l], set), set).toString('latin1');
    expect(text).toMatch(/^SIZE 100 mm,50 mm\r\nGAP 2 mm,0 mm/);
    expect(text.match(/BITMAP \d+,0,75,600/g)).toEqual(['BITMAP 0,0,75,600', 'BITMAP 600,0,75,600', 'BITMAP 0,0,75,600']);
    expect(text.split('PRINT 1,1').length - 1).toBe(2);
  });
  test('settings stay in the printer\'s range', () => {
    expect(tspl.cleanSettings({ density: 99, speed: 'x', dpi: 5, scalePct: 10 })).toMatchObject({ density: 15, speed: 3, dpi: 300, scalePct: 80 });
  });
  test('printer states', () => {
    expect(tspl.readStatus(0).ok).toBe(true);
    expect(tspl.readStatus(0x04)).toMatchObject({ ok: false, text: 'Out of labels' });
    expect(tspl.readStatus(0x20)).toMatchObject({ ok: false, busy: true });
  });
});

test('only printers on the factory network can be set', () => {
  expect(direct.cleanAddress('192.168.1.123')).toEqual({ host: '192.168.1.123', port: 9100 });
  for (const h of ['8.8.8.8', '127.0.0.1', '169.254.169.254', 'printer.example.com', '']) expect(direct.cleanAddress(h).error).toBeTruthy();
  expect(direct.cleanAddress('192.168.1.5', 5432).error).toBeTruthy();
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('printing the queue', () => {
  const SCHEMA = `label_direct_test_${process.pid}`;
  const fast = { pollMs: 20, silentMs: 1000 };
  const oldType = process.env.SERVER_TYPE;
  let admin; let pool; let pr;
  beforeAll(async () => {
    process.env.SERVER_TYPE = 'LOCAL';
    const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME };
    admin = new Pool({ ...db, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 5, options: `-c search_path=${SCHEMA}` });
    await ensureLabelQueueSchema(pool);
    await direct.ensureSchema(pool);
  });
  afterAll(async () => {
    if (oldType === undefined) delete process.env.SERVER_TYPE; else process.env.SERVER_TYPE = oldType;
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  beforeEach(async () => {
    pr = await fakePrinter().listen();
    await pool.query('TRUNCATE label_print_jobs, label_print_history, label_direct_printers RESTART IDENTITY');
    await direct.savePrinter(pool, 1, { host: '127.0.0.1', port: pr.port, enabled: true, settings: {} }, 'adm');
  });
  afterEach(() => pr.close());

  const add = (batch, seq, n = 2, status = 'PENDING', by = null) => pool.query(
    `INSERT INTO label_print_jobs (factory_id, machine, label_count, labels, status, batch_no, print_seq, separator, printed_by)
     VALUES (1, 'B-1', $3, $4::jsonb, $5, $1, $2, $6::jsonb, $7)`,
    [batch, seq, n, JSON.stringify(Array.from({ length: n }, () => ({ machine_name: 'B-1' }))), status, seq === 1 ? JSON.stringify({ separator: true, labels: n }) : null, by]);
  const all = async () => (await pool.query('SELECT status, error FROM label_print_jobs ORDER BY id')).rows;

  test('prints each release as its own job, with the separator, once', async () => {
    await add(2, 1); await add(1, 2); await add(1, 1); await add(3, 1, 2, 'QUEUED');
    await Promise.all([direct.tick(pool, fast), direct.tick(pool, fast)]);
    expect((await all()).map((j) => j.status)).toEqual(['PRINTED', 'PRINTED', 'PRINTED', 'QUEUED']);
    expect((await pool.query('SELECT job_id, labels, separators, reprint FROM label_print_history ORDER BY job_id')).rows.map((r) => [r.job_id, r.labels, r.separators, r.reprint]))
      .toEqual([[1, 2, 1, false], [2, 2, 0, false], [3, 2, 1, false]]);
    expect(pr.jobs.map(rows)).toEqual([3, 2]); // 1 + 2 + 2 labels, then 1 + 2
  });

  test('out of labels: jobs wait, then print by themselves', async () => {
    await add(1, 1);
    pr.status = 0x04;
    await direct.tick(pool, fast);
    expect((await all())[0].status).toBe('PENDING');
    pr.status = 0;
    await direct.tick(pool, fast);
    expect((await all())[0].status).toBe('PRINTED');
  });

  test('labels run out while printing: not finished until the printer is idle', async () => {
    await add(1, 1);
    const run = direct.tick(pool, { pollMs: 50, silentMs: 5000 });
    while (!pr.jobs.length) await new Promise((r) => setTimeout(r, 2));
    pr.status = 0x04;
    await new Promise((r) => setTimeout(r, 250));
    expect((await all())[0].status).toBe('PRINTING');
    pr.status = 0;
    await run;
    expect((await all())[0].status).toBe('PRINTED');
    expect(pr.jobs.length).toBe(1);
  });

  test('printer off: nothing is lost', async () => {
    await add(1, 1);
    await pr.close();
    await direct.tick(pool, fast);
    expect((await all())[0].status).toBe('PENDING');
    pr = await fakePrinter().listen(pr.port);
    await direct.tick(pool, fast);
    expect((await all())[0].status).toBe('PRINTED');
  });

  test('connection breaks while printing: a person decides, no double print', async () => {
    await add(1, 1);
    pr.breakOnJob = true;
    await direct.tick(pool, fast);
    expect((await all())[0]).toMatchObject({ status: 'FAILED', error: expect.stringContaining('Check which labels came out') });
    pr.breakOnJob = false;
    await direct.tick(pool, fast);
    expect(pr.jobs.length).toBe(0);
  });

  test('a job left by a server that stopped is not printed again by itself', async () => {
    await add(1, 1, 2, 'PRINTING', 'Direct printer');
    await add(1, 2, 2, 'PRINTING', 'Label PC');
    await direct.tick(pool, fast);
    expect((await all()).map((j) => j.status)).toEqual(['FAILED', 'PRINTING']);
    expect(pr.jobs.length).toBe(0);
  });

  test('switched off, or on the main server: label PCs keep the jobs', async () => {
    expect(await direct.isOn(pool, 1)).toBe(true);
    process.env.SERVER_TYPE = 'MAIN';
    expect(await direct.isOn(pool, 1)).toBe(false);
    process.env.SERVER_TYPE = 'LOCAL';
    await pool.query('UPDATE label_direct_printers SET enabled = false');
    expect(await direct.isOn(pool, 1)).toBe(false);
    await add(1, 1);
    await direct.tick(pool, fast);
    expect((await all())[0].status).toBe('PENDING');
  });
});
