'use strict';

// Missed labels (DPR > Print STD Label): which hours are offered, and that an hour never
// gets its labels twice. The database part runs on a throwaway schema (CI has DB_HOST).

const { Pool } = require('pg');
const { unitsOf, period, unitList, listMissed, addMissed, TEXT } = require('../src/modules/jobLabels/missedLabels');
const { findGuard } = require('../src/app/routeGuards');

const hour = (o) => ({ good_qty: 40, qc_good_qty: 38, v_status: 'Verified', hold_qty: 0, rework_qty: 0, made: [], waiting: [], ...o });

describe('labels an hour should have', () => {
  test('verified, rejected, not verified, deviation', () => {
    expect(unitsOf(hour())).toEqual([{ status: 'OK', qty: 38, good: 38 }]);
    expect(unitsOf(hour({ v_status: 'Rejected' }))).toEqual([{ status: 'REJECT', qty: 40 }]);
    expect(unitsOf(hour({ v_status: null }))).toEqual([{ status: 'OK', qty: 40, blocked: TEXT.unverified }]);
    expect(unitsOf(hour({ v_status: 'Deviation' }))[0].blocked).toBe(TEXT.deviation);
  });
  test('held pieces get their own label; the server is given the full good qty', () => {
    expect(unitsOf(hour({ hold_qty: 8 }))).toEqual([{ status: 'HOLD', qty: 8 }, { status: 'OK', qty: 30, good: 38 }]);
    expect(unitsOf(hour({ hold_qty: 38 }))).toEqual([{ status: 'HOLD', qty: 38 }]);
  });
  test('nothing for labels that were made; waiting ones cannot be added', () => {
    expect(unitsOf(hour({ made: ['QC OK'] }))).toEqual([]);
    expect(unitsOf(hour({ v_status: 'Deviation', made: ['QC HOLD'] }))).toEqual([]);
    expect(unitsOf(hour({ waiting: ['OK'] }))[0].blocked).toBe(TEXT.waiting);
  });
});

test('period and units from the page', () => {
  expect(period({ from: '2026-12-26', shift: 'Night', to: '2026-12-28' })).toEqual({ from: '2026-12-26', shift: 'Night', to: '2026-12-28' });
  expect(period({ from: '2026-12-28', to: '2026-12-26' }).error).toBeTruthy();
  expect(period({ from: '2026-12-01', to: '2026-12-26' }).error).toMatch(/at most/);
  expect(period({ from: '2026-02-30', to: '2026-03-01' }).error).toBeTruthy();
  expect(unitList([{ id: 1, status: 'ok' }, { id: 1, status: 'OK' }, { id: 'x', status: 'OK' }, { id: 2, status: 'toString' }, null])).toEqual([{ id: 1, status: 'OK' }]);
  expect(findGuard('POST', '/api/label-queue/missed').need).toBe('session');
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('on a database', () => {
  const SCHEMA = `missed_labels_test_${process.pid}`;
  let admin; let pool;
  const refused = (m, x) => Object.assign(new Error(m), { printStatus: 409, ...x });
  const played = [];
  const deps = {
    sort: (rows) => [...rows].sort((a, b) => a.dpr_date.localeCompare(b.dpr_date) || a.id - b.id),
    summary: async (job) => {
      if (job.plan_id === 'OFF') throw refused('set to No', { sfgLabelOff: true });
      if (job.plan_id === 'UNSET') throw refused('not set');
      return { sfg_std: 10, remaining_labels: job.plan_id === 'FULL' ? 0 : 50, plan_qty: 500, jc_no: job.jc_no, header: { mould_no: 'M1', mould_name: 'Mould 1' } };
    },
    carryKey: (sum, colour, status) => `${colour}|${status}`,
    hold: async (entry) => (entry.id === 7 ? 'waits' : null),
    play: async (ref, status, qty) => {
      played.push([ref.dpr_entry_id, status, qty]);
      await pool.query(`INSERT INTO qc_label_carry_log (dpr_entry_id, qc_status) VALUES ($1, $2)`, [ref.dpr_entry_id, `QC ${status}`]);
      return { queued: Math.floor(qty / 10) };
    }
  };
  beforeAll(async () => {
    const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME };
    admin = new Pool({ ...db, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new Pool({ ...db, max: 3, options: `-c search_path=${SCHEMA}` });
    await pool.query(`
      CREATE TABLE plan_board (id SERIAL, plan_id TEXT, order_no TEXT, our_code TEXT, mould_name TEXT, factory_id INT);
      CREATE TABLE machines (id SERIAL, machine TEXT, line TEXT, building TEXT, factory_id INT);
      CREATE TABLE dpr_hourly (id INT, machine TEXT, line TEXT, dpr_date DATE, shift TEXT, hour_slot TEXT, colour TEXT, good_qty NUMERIC, plan_id TEXT, order_no TEXT, jobcard_no TEXT, factory_id INT, is_deleted BOOLEAN DEFAULT false);
      CREATE TABLE qc_verifications (id SERIAL, dpr_entry_id INT, status TEXT, qc_good_qty NUMERIC, verified_by TEXT, verified_at TIMESTAMPTZ);
      CREATE TABLE qc_holds (dpr_entry_id INT, qty_on_hold INT, status TEXT, hold_type TEXT);
      CREATE TABLE qc_label_carry (carry_key TEXT, qty INT);
      CREATE TABLE qc_label_carry_log (dpr_entry_id INT, qc_status TEXT, created_at TIMESTAMPTZ DEFAULT '2026-12-21T06:00:00Z');
      CREATE TABLE job_card_label_print_log (dpr_entry_id INT, qc_status TEXT, source TEXT, factory_id INT);
      CREATE TABLE label_std_waits (dpr_entry_id INT, action TEXT, status TEXT);
      CREATE TABLE label_print_jobs (id SERIAL, dpr_entry_id INT, status TEXT, error TEXT, printed_by TEXT);
      CREATE TABLE mould_audit_logs (mould_id TEXT, action_type TEXT, changed_fields JSONB, changed_at TIMESTAMP, factory_id INT);
      INSERT INTO machines (machine, line, factory_id) VALUES ('B-1', 'B', 1);
      INSERT INTO mould_audit_logs VALUES ('M1', 'UPDATE', '{"sfg_label_print":{"old":null,"new":"Yes"}}', '2026-12-28 06:25', 1);
      INSERT INTO dpr_hourly (id, machine, dpr_date, shift, hour_slot, colour, good_qty, plan_id, order_no, factory_id) VALUES
        (1, 'B-1', '2026-12-26', 'Day',   '09-10', 'Blue', 40, 'P', 'O', 1), (2, 'B-1', '2026-12-26', 'Night', '06-07', 'Blue', 19, 'P', 'O', 1),
        (3, 'B-1', '2026-12-28', 'Day',   '09-10', 'Blue', 38, 'P', 'O', 1), (4, 'B-1', '2026-12-28', 'Day',   '10-11', 'Blue', 74, 'P', 'O', 1),
        (5, 'B-1', '2026-12-28', 'Day',   '10-11', 'Blue', 10, 'OFF', 'O', 1), (6, 'B-1', '2026-12-28', 'Day',   '10-11', 'Blue', 10, 'FULL', 'O', 1),
        (7, 'B-1', '2026-12-28', 'Day',   '11-12', 'Blue', 10, 'P', 'O', 1), (8, 'B-1', '2026-12-28', 'Day',   '11-12', 'Blue', 10, 'P', 'O', 2),
        (9, 'B-1', '2026-12-28', 'Day',   '12-13', 'Blue', 10, 'UNSET', 'O', 1), (10, 'B-1', '2026-12-20', 'Day',   '12-13', 'Blue', 10, 'P', 'O', 1);
      INSERT INTO qc_verifications (dpr_entry_id, status, qc_good_qty, verified_at)
        SELECT id, 'Verified', good_qty, '2026-12-28T05:45:00Z' FROM dpr_hourly WHERE id <> 2;
      INSERT INTO qc_label_carry_log (dpr_entry_id, qc_status) VALUES (1, 'QC OK');`);
  });
  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`); await admin.end(); }
  });
  const list = (from, shift) => listMissed(pool, deps, { factoryId: 1, from, shift, to: '2026-12-28' });

  test('lists the hours without labels, with the reason', async () => {
    const { rows, jobs } = await list('2026-12-26', 'Night');
    // 5: this mould prints no labels. 8: another factory.
    expect(rows.map((r) => [r.id, r.blocked])).toEqual([[2, true], [3, false], [4, false], [6, true], [7, false], [9, true]]);
    const why = Object.fromEntries(rows.map((r) => [r.id, r.reason]));
    expect(why[2]).toBe(TEXT.unverified);
    expect(why[3]).toBe(TEXT.flagLate); // 05:45 UTC checked, 06:25 UTC set to Yes
    expect(why[6]).toMatch(/All labels for this job are printed/);
    expect(why[9]).toBe('not set');
    expect(jobs[rows[1].job]).toMatchObject({ std: 10, remaining: 50 });
  });
  test('hours before this server made labels are not missed', async () => {
    expect((await list('2026-12-20', 'Day')).rows.map((r) => r.id)).not.toContain(10);
  });
  test('adds oldest first, only what may be added, and never twice', async () => {
    const units = [4, 3, 2, 7, 1].map((id) => ({ id, status: 'OK' }));
    const out = await addMissed(pool, deps, { units, by: 'sup', factoryId: 1 });
    expect(played).toEqual([[3, 'OK', 38], [4, 'OK', 74]]);
    expect(out).toMatchObject({ labels: 10, hours: 2, waiting: 1, already: 1 });
    expect(out.skipped).toEqual([{ id: 2, place: 'B-1 06-07', error: TEXT.unverified }]);
    expect(await addMissed(pool, deps, { units: units.slice(0, 2), by: 'sup', factoryId: 1 })).toMatchObject({ labels: 0, already: 2 });
    expect(await addMissed(pool, deps, { units: [{ id: 8, status: 'OK' }], by: 'sup', factoryId: 1 })).toMatchObject({ labels: 0, already: 1 });
  });
});
