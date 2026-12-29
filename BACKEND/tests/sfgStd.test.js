'use strict';

// STD SFG Qty check (src/modules/sfgStd): the supervisor's answer, the JMS Supervisor's
// decision, QC and labels meanwhile, and the way from a factory server to MAIN and back.
// The database part runs on throwaway schemas (CI has DB_HOST).

const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const core = require('../src/modules/sfgStd/sfgStd');
const waits = require('../src/modules/sfgStd/labelWaits');
const { registerSfgStdRoutes, whoEntered, RIGHT } = require('../src/modules/sfgStd/registerSfgStdRoutes');
const labelQueue = require('../src/modules/jobLabels/labelQueue');
const { hasRight } = require('../src/modules/access/accessEngine');
const { findGuard } = require('../src/app/routeGuards');
const syncService = require('../services/sync.service');

describe('rules without a database', () => {
  test('STD from Mould Master text', () => {
    expect(['20', ' 1,200 ', '50 PCS', '', null, '0', 'abc'].map(core.stdNumber)).toEqual([20, 1200, 50, null, null, null, null]);
  });
  test('a typed qty is a whole number above 0', () => {
    expect(['25', ' 7 ', '0', '-5', '2.5', '1e3', '', null, '9999999'].map(core.wholeQty)).toEqual([25, 7, null, null, null, null, null, null, null]);
  });
  test('answers that cannot be saved', () => {
    const std = { std: 20, pending: null };
    expect(core.checkAnswer({ answer: 'RIGHT' }, std)).toBe(20);
    expect(core.checkAnswer({ answer: 'WRONG', qty: '25' }, std)).toBe(25);
    expect(() => core.checkAnswer({ answer: 'WRONG', qty: '20' }, std)).toThrow('same as STD');
    expect(() => core.checkAnswer({ answer: 'RIGHT' }, { std: null, pending: null })).toThrow('not filled in Mould Master');
    expect(() => core.checkAnswer({ answer: 'RIGHT', seen: 20 }, { std: 25, pending: null })).toThrow('is now 25');
    expect(core.readAnswer({})).toBeNull();
  });
  test('a rejected qty is not a confirmation', () => {
    const s = (change_status) => ({ sfg_std_at: new Date(), change_status });
    expect(core.isConfirmed(s('PENDING'))).toBe(true);
    expect(core.isConfirmed(s('REJECTED'))).toBe(false);
    expect(core.isConfirmed({ sfg_std_at: null })).toBe(false);
    expect(core.isConfirmed(null)).toBe(false);
  });
  test('who may confirm', () => {
    expect(hasRight({ username: 'a', role_code: 'jms_supervisor' }, RIGHT)).toBe(true);
    expect(hasRight({ username: 'b', role_code: 'supervisor' }, RIGHT)).toBe(false);
    expect(hasRight({ username: 'c', role_code: 'qc_supervisor' }, RIGHT)).toBe(false);
    expect(findGuard('POST', '/api/sfg-std/confirm').need).toBe('session');
    expect(findGuard('GET', '/api/sfg-std').need).toBe('session');
  });
  test('entered by: person and login', () => {
    expect(whoEntered({ EnteredBy: 'Ravi' }, { username: 'BL1' }, {})).toBe('Ravi (BL1)');
    expect(whoEntered({}, { username: 'BL1' }, {})).toBe('BL1');
  });
});

const hasDb = Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
(hasDb ? describe : describe.skip)('on a database', () => {
  const NAMES = [`sfg_std_main_${process.pid}`, `sfg_std_local_${process.pid}`];
  const env = process.env.SERVER_TYPE;
  let admin; let MAIN; let LOCAL; let app; let played;
  const as = (type) => { process.env.SERVER_TYPE = type; };
  const q = async (db, sql, p) => (await db.query(sql, p)).rows;
  const stdOf = async (db, no, f = 1) => (await q(db, 'SELECT sfg_std_packing AS s FROM moulds WHERE mould_number = $1 AND factory_id = $2', [no, f]))[0].s;
  const DATE = '2026-12-26';
  const key = (plan, extra) => ({ planId: plan, shift: 'Day', date: DATE, machine: `B-${plan}`, factoryId: 1, ...extra });
  const wrong = (qty) => ({ answer: 'WRONG', qty });
  const who = { by: 'Ravi (BL1)', line: 'B', orderNo: 'OR-1' };

  beforeAll(async () => {
    const db = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME };
    admin = new Pool({ ...db, max: 1 });
    const make = async (name) => {
      await admin.query(`CREATE SCHEMA ${name}`);
      const pool = new Pool({ ...db, max: 5, options: `-c search_path=${name}` });
      await pool.query(`
        CREATE TABLE roles (code TEXT, label TEXT);
        CREATE TABLE users (username TEXT, role_code TEXT);
        CREATE TABLE server_config (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE machines (id SERIAL, machine TEXT, line TEXT, building TEXT, factory_id INT);
        CREATE TABLE plan_board (id SERIAL, plan_id TEXT, order_no TEXT, our_code TEXT, machine TEXT, mould_name TEXT, mould_code TEXT, status TEXT, factory_id INT);
        CREATE TABLE mould_planning_summary (or_jr_no TEXT, mould_name TEXT, mould_no TEXT);
        CREATE TABLE moulds (id SERIAL, mould_number TEXT, mould_name TEXT, sfg_std_packing TEXT, sfg_label_print TEXT, std_wt_kg NUMERIC, runner_weight NUMERIC,
          no_of_cav NUMERIC, cycle_time NUMERIC, pcs_per_hour NUMERIC, manpower NUMERIC, factory_id INT, updated_at TIMESTAMPTZ DEFAULT '2026-01-01');
        CREATE TABLE mould_audit_logs (id SERIAL, mould_id TEXT, action_type TEXT, changed_fields JSONB, changed_by TEXT, changed_at TIMESTAMPTZ DEFAULT NOW(), factory_id INT);
        CREATE TABLE std_actual (id SERIAL, plan_id TEXT, shift TEXT, dpr_date DATE, machine TEXT, factory_id INT, sfgqty_act NUMERIC, updated_at TIMESTAMPTZ);
        CREATE TABLE dpr_hourly (id SERIAL, plan_id TEXT, machine TEXT, shift TEXT, dpr_date DATE, good_qty NUMERIC, shots NUMERIC, factory_id INT, is_deleted BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT NOW());
        CREATE TABLE qc_verifications (dpr_entry_id INT, qc_good_qty INT);
        CREATE TABLE qc_holds (dpr_entry_id INT, qty_on_hold INT, status TEXT, hold_type TEXT);
        CREATE TABLE job_card_label_print_log (label_uid TEXT, source TEXT, print_reason TEXT, printed_at TIMESTAMP);
        INSERT INTO roles VALUES ('jms_supervisor', 'JMS Supervisor'), ('supervisor', 'Supervisor');
        INSERT INTO users VALUES ('jms', 'jms_supervisor'), ('sup', 'supervisor');`);
      await core.ensureSfgStdSchema(pool);
      await labelQueue.ensureLabelQueueSchema(pool);
      return pool;
    };
    [MAIN, LOCAL] = await Promise.all(NAMES.map(make));
  });

  beforeEach(async () => {
    played = [];
    for (const db of [MAIN, LOCAL]) {
      await db.query(`TRUNCATE plan_board, moulds, mould_audit_logs, std_actual, dpr_hourly, qc_verifications, qc_holds, sfg_std_changes, label_std_waits, label_print_jobs RESTART IDENTITY`);
      await db.query(`INSERT INTO moulds (mould_number, mould_name, sfg_std_packing, sfg_label_print, factory_id) VALUES
        ('M1', 'BODY', '20', 'Yes', 1), ('M1', 'BODY', '90', 'Yes', 2), ('M2', 'TOP', NULL, 'Yes', 1)`);
      await db.query(`INSERT INTO plan_board (plan_id, order_no, machine, mould_name, mould_code, status, factory_id) VALUES
        ('P1', 'OR-1', 'B-P1', 'BODY', 'M1', 'Running', 1), ('P1', 'OR-9', 'Z-9', 'BODY', 'M1', 'Running', 2),
        ('P2', 'OR-2', 'B-P2', 'TOP', 'M2', 'Running', 1), ('P3', 'OR-1', 'B-P3', 'BODY', 'M1', 'Running', 1)`);
      await db.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id) VALUES
        ('P1', 'Day', '${DATE}', 'B-P1', 1), ('P2', 'Day', '${DATE}', 'B-P2', 1), ('P3', 'Day', '${DATE}', 'B-P3', 1)`);
    }
    as('STANDALONE');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { const u = req.headers['x-test-user']; if (u) req.auth = { username: u }; req.headers['x-factory-id'] = '1'; next(); });
    registerSfgStdRoutes(app, MAIN, {
      labelQueue, play: async (ref, action, qty) => { played.push([ref.dpr_entry_id, action, qty]); },
      resolveFactory: async (o) => o.factoryId, noFactoryMessage: 'no factory', onMouldChanged: () => {}, triggerSync: () => {}
    });
  });

  afterAll(async () => {
    if (env === undefined) delete process.env.SERVER_TYPE; else process.env.SERVER_TYPE = env;
    syncService.__test.setRuntimeForTests({ pool: null });
    await Promise.all([MAIN && MAIN.end(), LOCAL && LOCAL.end()]);
    for (const n of NAMES) await admin.query(`DROP SCHEMA IF EXISTS ${n} CASCADE`);
    await admin.end();
  });

  const entry = async (plan, o = {}) => (await q(MAIN,
    `INSERT INTO dpr_hourly (plan_id, machine, shift, dpr_date, good_qty, shots, factory_id, created_at) VALUES ($1, $2, 'Day', $3::date, $4, $4, 1, $5::timestamptz) RETURNING *`,
    [plan, `B-${plan}`, o.date || DATE, o.good ?? 100, o.at || new Date().toISOString()]))[0];

  test('the mould of the right factory, also in All Factories mode', async () => {
    expect((await core.planMould(MAIN, key('P1'))).sfg_std_packing).toBe('20');
    expect((await core.planMould(MAIN, key('P1', { factoryId: null }))).sfg_std_packing).toBe('20');
    expect((await core.planMould(MAIN, { planId: 'P1', machine: 'Z-9', factoryId: null })).sfg_std_packing).toBe('90');
  });

  test('one open request per mould, also when two supervisors answer at once', async () => {
    await Promise.all([core.saveAnswer(MAIN, key('P1'), wrong('25'), who), core.saveAnswer(MAIN, key('P3'), wrong('26'), who)]);
    const rows = await q(MAIN, `SELECT * FROM sfg_std_changes`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'PENDING', old_std: '20', mould_factory_id: 1, factory_id: 1 });
    expect(await stdOf(MAIN, 'M1')).toBe('20');
    // "Yes, right" of one setup does not take back what the other setup asked for.
    await core.saveAnswer(MAIN, key('P1'), { answer: 'RIGHT' }, who);
    expect((await q(MAIN, 'SELECT status FROM sfg_std_changes'))[0].status).toBe('PENDING');
    await core.saveAnswer(MAIN, key('P3'), { answer: 'RIGHT' }, who);
    expect((await q(MAIN, 'SELECT status FROM sfg_std_changes'))[0].status).toBe('CANCELLED');
  });

  test('confirm changes Mould Master of that factory only, once, with history', async () => {
    const { change } = await core.saveAnswer(MAIN, key('P1'), wrong('25'), who);
    const post = (user, body) => request(app).post('/api/sfg-std/confirm').set('x-test-user', user).send(body);
    const items = [{ id: change.sync_id, qty: 24, entered: 25 }];
    expect((await post('sup', { items })).status).toBe(403);
    expect((await post('jms', { items: [{ ...items[0], entered: 30 }] })).body.error).toMatch('changed the qty to 25');
    const both = await Promise.all([post('jms', { items }), post('jms', { items })]);
    expect(both.filter((r) => r.body.ok)).toHaveLength(1);
    expect([await stdOf(MAIN, 'M1'), await stdOf(MAIN, 'M1', 2)]).toEqual(['24', '90']);
    const log = await q(MAIN, 'SELECT * FROM mould_audit_logs');
    expect(log).toHaveLength(1);
    expect(log[0].changed_fields).toEqual({ sfg_std_packing: { old: '20', new: '24' } });
    expect(log[0].changed_by).toBe('jms (SFG STD, entered by Ravi (BL1))');
  });

  test('DPR needs the answer', async () => {
    const block = (k, o) => core.dprBlock(MAIN, k, { production: true, ...o });
    expect(await block(key('P1'))).toMatch(/saved before the update/);
    expect(await block(key('P1'), { production: false, entryType: 'Maintenance' })).toMatch(/saved before the update/);
    expect(await block(key('P1', { shift: 'Night' }))).toMatch(/Save the One-time Setup/);
    expect(await block(key('P1', { shift: 'Night' }), { production: false, entryType: 'Maintenance' })).toBeNull();
    expect(await block(key('P1'), { production: false, entryType: 'NoPlan' })).toBeNull();
    expect(await block(key('NOT-A-PLAN'))).toBeNull();
    await core.saveAnswer(MAIN, key('P1'), { answer: 'RIGHT' }, who);
    expect(await block(key('P1'))).toBeNull();
  });

  test('QC verify waits for Moulding; finished jobs from before the update do not', async () => {
    expect(core.CANNOT_VERIFY).toMatch('Moulding has still not confirmed the SFG Qty');
    expect((await core.entryState(MAIN, (await entry('P1')).id)).needsAnswer).toBe(true);
    const old = { at: '2026-12-01T00:00:00Z' };
    expect((await core.entryState(MAIN, (await entry('P1', { ...old, date: '2026-12-01' })).id)).needsAnswer).toBe(false);
    // Same old entry, but its shift is still open and the job runs: the next DPR entry asks.
    const future = await entry('P1', { ...old, date: '2099-01-01' });
    expect((await core.entryState(MAIN, future.id)).needsAnswer).toBe(true);
    await MAIN.query(`UPDATE plan_board SET status = 'Completed' WHERE plan_id = 'P1'`);
    expect((await core.entryState(MAIN, future.id)).needsAnswer).toBe(false);
  });

  test('labels wait for the decision and come in the order QC checked', async () => {
    const e = await entry('P1');
    const hold = (action, qty) => waits.holdCheck(MAIN, labelQueue, { entry: e, action, qty, by: 'qc', factoryId: 1 });
    expect(await hold('HOLD', 10)).toMatch('Moulding has still not confirmed');
    const { change } = await core.saveAnswer(MAIN, key('P1'), wrong('25'), who);
    expect(await hold('OK', 100)).toMatch('new STD SFG Qty 25');
    expect(await hold('OK', 90)).toMatch('new STD SFG Qty 25'); // checked again: only the newest counts
    const play = async (ref, action, qty) => { played.push([ref.dpr_entry_id, action, qty]); };
    expect(await waits.releaseWaits(MAIN, play)).toBe(0);
    expect(await core.pendingLabelError(MAIN, 'm1', 1)).toMatch('(25)');
    await core.decide(MAIN, { id: change.sync_id, action: 'CONFIRM', qty: 25, by: 'jms', factoryId: 1 });
    await Promise.all([waits.releaseWaits(MAIN, play), waits.releaseWaits(MAIN, play)]);
    expect(played).toEqual([[e.id, 'HOLD', 10], [e.id, 'OK', 90]]);
    expect(await hold('OK', 90)).toBeNull();
  });

  test('blank STD: a rejected qty must be entered again', async () => {
    const e = await entry('P2');
    const { change } = await core.saveAnswer(MAIN, key('P2'), wrong('15'), who);
    await core.decide(MAIN, { id: change.sync_id, action: 'REJECT', reason: 'count again', by: 'jms' });
    expect(await core.dprBlock(MAIN, key('P2'), { production: true })).toMatch(/rejected 15\. Confirm STD SFG Qty again/);
    expect(await core.entryState(MAIN, e.id)).toMatchObject({ needsAnswer: true, wait: 'REJECTED' });
  });

  describe('after a Reject nothing goes ahead until the qty is confirmed', () => {
    let e;
    const play = async (ref, action, qty) => { played.push([ref.dpr_entry_id, action, qty]); };
    const state = async () => core.entryState(MAIN, e.id);
    beforeEach(async () => {
      e = await entry('P1');
      const { change } = await core.saveAnswer(MAIN, key('P1'), wrong('25'), who);
      await waits.holdCheck(MAIN, labelQueue, { entry: e, action: 'OK', qty: 100, by: 'qc', factoryId: 1 });
      await core.decide(MAIN, { id: change.sync_id, action: 'REJECT', reason: 'count again', by: 'jms', factoryId: 1 });
      expect(await waits.releaseWaits(MAIN, play)).toBe(0);
      expect(await state()).toMatchObject({ needsAnswer: true, wait: 'REJECTED' });
      expect((await core.setupState(MAIN, key('P1'))).confirmed).toBe(false);
      expect(await core.jobHoldError(MAIN, { planId: 'P1', factoryId: 1 })).toMatch('rejected 25');
      expect(await core.dprBlock(MAIN, key('P1'), { production: true })).toMatch('rejected 25');
    });
    const goesOn = async () => {
      expect(await core.jobHoldError(MAIN, { planId: 'P1', factoryId: 1 })).toBeNull();
      expect(await waits.releaseWaits(MAIN, play)).toBe(1);
      expect(played).toEqual([[e.id, 'OK', 100]]);
      expect(await state()).toMatchObject({ needsAnswer: false, wait: null });
    };

    test('"Yes, right": labels with the old STD', async () => {
      await core.saveAnswer(MAIN, key('P1'), { answer: 'RIGHT', seen: 20 }, who);
      await goesOn();
    });

    test('a new qty: labels only after Confirm', async () => {
      const { change } = await core.saveAnswer(MAIN, key('P1'), wrong('24'), who);
      expect(await state()).toMatchObject({ needsAnswer: false, wait: 'DECISION' });
      expect(await waits.releaseWaits(MAIN, play)).toBe(0);
      await core.decide(MAIN, { id: change.sync_id, action: 'CONFIRM', qty: 24, by: 'jms', factoryId: 1 });
      await goesOn();
    });

    test('the shift is over: a later setup of the job, or a later Confirm of the mould, settles it', async () => {
      await MAIN.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id) VALUES ('P1', 'Night', '${DATE}', 'B-P1', 1)`);
      await core.saveAnswer(MAIN, key('P1', { shift: 'Night' }), { answer: 'RIGHT' }, who);
      await goesOn();
    });
    test('a later Confirm for another job of the mould settles it', async () => {
      const { change } = await core.saveAnswer(MAIN, key('P3'), wrong('30'), who);
      await core.decide(MAIN, { id: change.sync_id, action: 'CONFIRM', qty: 30, by: 'jms', factoryId: 1 });
      await goesOn();
    });

    test('the Reject holds the other shifts of the job too, and any of them can settle it', async () => {
      await MAIN.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id, sfg_std_answer, sfg_std_at) VALUES ('P1', 'Night', '${DATE}', 'B-P1', 1, 'RIGHT', NOW() - INTERVAL '1 day')`);
      const night = key('P1', { shift: 'Night' });
      expect(core.publicState(await core.setupState(MAIN, night))).toMatchObject({ confirmed: false, change: { status: 'REJECTED', entered_qty: 25, reason: 'count again' } });
      expect(await core.dprBlock(MAIN, night, { production: true })).toMatch('rejected 25');
      const d = await entry('P1');
      await MAIN.query(`UPDATE dpr_hourly SET shift = 'Night' WHERE id = $1`, [d.id]);
      expect(await core.entryState(MAIN, d.id)).toMatchObject({ needsAnswer: true, wait: 'REJECTED' });
      await core.saveAnswer(MAIN, night, { answer: 'RIGHT' }, who);
      expect((await core.setupState(MAIN, night)).confirmed).toBe(true);
      await goesOn();
    });

    test('a later "Wrong" whose request has not arrived yet does not free the labels', async () => {
      await MAIN.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id, sfg_std_answer, sfg_std_at, sfg_std_change) VALUES ('P1', 'Night', '${DATE}', 'B-P1', 1, 'WRONG', NOW(), gen_random_uuid())`);
      expect(await state()).toMatchObject({ needsAnswer: false, wait: 'DECISION' });
      expect(await waits.releaseWaits(MAIN, play)).toBe(0);
      // The same setup answered again: its old link to the rejected request is gone.
      await MAIN.query(`UPDATE std_actual SET sfg_std_answer = 'WRONG', sfg_std_at = NOW(), sfg_std_change = gen_random_uuid() WHERE plan_id = 'P1'`);
      expect((await state()).wait).toBe('DECISION');
    });

    test('a job that stopped can be verified, its labels still wait', async () => {
      await MAIN.query(`UPDATE plan_board SET status = 'Completed' WHERE plan_id = 'P1'`);
      expect(await state()).toMatchObject({ needsAnswer: false, wait: 'REJECTED' });
      await MAIN.query(`UPDATE plan_board SET status = 'Running' WHERE plan_id = 'P1'`);
      // An entry from before the update, its shift is over, but the job still runs.
      const old = await entry('P1', { at: '2026-12-01T00:00:00Z', date: '2026-12-01' });
      expect(await core.entryState(MAIN, old.id)).toMatchObject({ needsAnswer: true, wait: 'REJECTED' });
    });

    test('the same plan id in another factory is not held, also in All Factories mode', async () => {
      await MAIN.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id, sfg_std_answer, sfg_std_at) VALUES ('P1', 'Day', '${DATE}', 'Z-9', 2, 'RIGHT', NOW() - INTERVAL '1 day')`);
      const z = { planId: 'P1', shift: 'Day', date: DATE, machine: 'Z-9', factoryId: null };
      expect((await core.setupState(MAIN, z)).confirmed).toBe(true);
      expect((await core.setupState(MAIN, key('P1', { factoryId: null }))).confirmed).toBe(false);
      const d = (await q(MAIN, `INSERT INTO dpr_hourly (plan_id, machine, shift, dpr_date, good_qty, factory_id) VALUES ('P1', 'Z-9', 'Day', '${DATE}', 90, 2) RETURNING id`))[0].id;
      await MAIN.query(`INSERT INTO label_print_jobs (factory_id, qc_status, labels, status, dpr_entry_id) VALUES (NULL, 'QC OK', '[{"mould_no":"M1","label_qty":90,"sfg_std_packing":90}]', 'QUEUED', $1)`, [d]);
      expect(await waits.recheckQueued(MAIN, labelQueue)).toBe(0);
    });

    test('labels asked for by plan, by batch or only by order are held', async () => {
      await MAIN.query(`UPDATE plan_board SET our_code = 'BATCH-1' WHERE plan_id = 'P1' AND factory_id = 1`);
      const ask = (o) => core.labelHoldError(MAIN, { orderNo: 'OR-1', mouldNumber: 'M1', ...o });
      for (const o of [{ planId: 'P1' }, { ourCode: 'BATCH-1' }, {}]) {
        expect(await ask({ ...o, factoryId: 1 })).toMatch('rejected 25');
        expect(await ask({ ...o, factoryId: null })).toMatch('rejected 25');
      }
      expect(await ask({ planId: 'P3', factoryId: 1 })).toBeNull(); // another job of the order
      expect(await ask({ mouldNumber: 'M2', factoryId: 1 })).toBeNull(); // another mould of the order
      expect(await ask({ planId: 'P1', orderNo: 'OR-9', factoryId: null })).toBeNull(); // same plan id, other factory
    });

    test('the next shift had already confirmed the STD before the Reject: nothing to ask', async () => {
      await MAIN.query(`INSERT INTO std_actual (plan_id, shift, dpr_date, machine, factory_id, sfg_std_answer, sfg_std_at)
        SELECT 'P1', 'Night', '${DATE}', 'B-P1', 1, 'RIGHT', c.decided_at - (c.decided_at - s.sfg_std_at) / 2 FROM std_actual s JOIN sfg_std_changes c ON c.sync_id = s.sfg_std_change`);
      await goesOn();
    });

    test('another job of the mould that confirmed the STD is not held', async () => {
      await core.saveAnswer(MAIN, key('P3'), { answer: 'RIGHT' }, who);
      expect(await core.jobHoldError(MAIN, { planId: 'P3', factoryId: 1 })).toBeNull();
      expect(await core.entryState(MAIN, (await entry('P3')).id)).toMatchObject({ needsAnswer: false, wait: null });
      expect((await state()).wait).toBe('REJECTED');
    });

    test('labels queued on the other server before the Reject arrived are taken back once', async () => {
      await MAIN.query(`UPDATE label_std_waits SET status = 'DONE'`);
      await core.saveAnswer(MAIN, key('P3'), { answer: 'RIGHT' }, who);
      const other = await entry('P3');
      for (const id of [e.id, other.id]) {
        await MAIN.query(`INSERT INTO label_print_jobs (factory_id, qc_status, labels, status, dpr_entry_id) VALUES (1, 'QC OK', '[{"mould_no":"M1","label_qty":20,"sfg_std_packing":20}]', 'QUEUED', $1)`, [id]);
      }
      expect(await waits.recheckQueued(MAIN, labelQueue)).toBe(1);
      expect(await q(MAIN, `SELECT dpr_entry_id FROM label_print_jobs WHERE status = 'QUEUED'`)).toEqual([{ dpr_entry_id: other.id }]); // the other job prints on
      expect(await waits.recheckQueued(MAIN, labelQueue)).toBe(0);
      expect(await waits.releaseWaits(MAIN, play)).toBe(0);
    });
  });

  test('a label that keeps failing is given up, a clear answer is final', async () => {
    const e = await entry('P1');
    await core.saveAnswer(MAIN, key('P1'), { answer: 'RIGHT' }, who);
    await MAIN.query(`INSERT INTO label_std_waits (dpr_entry_id, action, qty) VALUES ($1, 'OK', 5), ($1, 'REJECT', 5)`, [e.id]);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (let i = 0; i < 6; i += 1) {
      await waits.releaseWaits(MAIN, async (_r, action) => { throw Object.assign(new Error('x'), action === 'OK' ? {} : { printStatus: 409 }); });
    }
    spy.mockRestore();
    expect(await q(MAIN, 'SELECT action, status, tries FROM label_std_waits ORDER BY id')).toEqual([
      { action: 'OK', status: 'FAILED', tries: 5 }, { action: 'REJECT', status: 'DONE', tries: 0 }]);
  });

  describe('queued labels with the old STD', () => {
    /** What issueJobLabels + enqueue do for one check: full boxes get a label, the rest is carried. */
    const issue = async (db, entryId, qty, stdQty, status = 'QC OK') => {
      const carry = Number((await q(db, `SELECT qty FROM qc_label_carry WHERE carry_key = $1`, [status]))[0]?.qty) || 0;
      const n = Math.floor((qty + carry) / stdQty);
      const left = qty + carry - n * stdQty;
      await db.query(`INSERT INTO qc_label_carry (carry_key, qty) VALUES ($1, $2) ON CONFLICT (carry_key) DO UPDATE SET qty = $2`, [status, left]);
      const [log] = await q(db, `INSERT INTO qc_label_carry_log (carry_key, dpr_entry_id, qc_status, qty, labels) VALUES ($1, $2, $1, $3, $4) RETURNING id`, [status, entryId, qty, n]);
      if (!n) return null;
      const labels = Array.from({ length: n }, () => ({ mould_no: 'M1', label_qty: stdQty, sfg_std_packing: stdQty }));
      return (await q(db, `INSERT INTO label_print_jobs (factory_id, qc_status, labels, status, dpr_entry_id, carry_log_id) VALUES (1, $1, $2::jsonb, 'QUEUED', $3, $4) RETURNING id`,
        [status, JSON.stringify(labels), entryId, log.id]))[0].id;
    };
    const check = async (db, qty) => {
      const [e] = await q(db, `INSERT INTO dpr_hourly (plan_id, machine, shift, dpr_date, good_qty, factory_id) VALUES ('P1', 'B-P1', 'Day', '${DATE}', $1, 1) RETURNING id`, [qty]);
      await db.query(`INSERT INTO qc_verifications VALUES ($1, $2)`, [e.id, qty]);
      return e.id;
    };
    const carryNow = async (db) => (await q(db, `SELECT qty FROM qc_label_carry WHERE carry_key = 'QC OK'`))[0].qty;
    const waiting = (db) => q(db, `SELECT action, qty::int AS qty FROM label_std_waits WHERE status = 'WAITING' ORDER BY id`);
    const back = (db) => waits.pullBackQueued(db, labelQueue, { mouldNumber: 'M1', factoryId: 1, by: 'sup' });
    beforeEach(async () => { for (const db of [MAIN, LOCAL]) await db.query('TRUNCATE qc_label_carry, qc_label_carry_log'); });

    test('no pieces are made up when several checks are taken back', async () => {
      const [a, b] = [await check(MAIN, 30), await check(MAIN, 10)];
      await issue(MAIN, a, 30, 20);
      await issue(MAIN, b, 10, 20);
      expect(await carryNow(MAIN)).toBe(0);
      expect(await back(MAIN)).toBe(2);
      expect(await carryNow(MAIN)).toBe(0);
      expect(await waiting(MAIN)).toEqual([{ action: 'OK', qty: 30 }, { action: 'OK', qty: 10 }]);
    });

    test('pieces already on a printed label are not labelled again', async () => {
      const [a, b] = [await check(MAIN, 30), await check(MAIN, 10)];
      await issue(MAIN, a, 30, 20);
      await MAIN.query(`UPDATE label_print_jobs SET status = 'PRINTED' WHERE id = $1`, [await issue(MAIN, b, 10, 20)]);
      expect(await back(MAIN)).toBe(1);
      expect(await carryNow(MAIN)).toBe(0);
      expect(await waiting(MAIN)).toEqual([{ action: 'OK', qty: 20 }]); // 10 of the 30 are in the printed box
    });

    test('pieces in the part box stay there', async () => {
      const a = await check(MAIN, 25);
      await issue(MAIN, a, 5, 20, 'QC HOLD'); // no full box: only carried
      await issue(MAIN, a, 20, 20);
      await back(MAIN);
      expect((await q(MAIN, `SELECT qty FROM qc_label_carry WHERE carry_key = 'QC HOLD'`))[0].qty).toBe(5);
      expect((await waiting(MAIN)).map((w) => w.action)).toEqual(['OK']);
    });

    test('a qty entered on the other server stops the labels here, before and after Confirm', async () => {
      as('LOCAL');
      await core.saveAnswer(LOCAL, key('P1'), { answer: 'RIGHT' }, who);
      const a = await check(LOCAL, 40);
      await issue(LOCAL, a, 40, 20);
      expect(await waits.recheckQueued(LOCAL, labelQueue)).toBe(0);
      const row = `INSERT INTO sfg_std_changes (sync_id, factory_id, mould_number, mould_factory_id, old_std, entered_qty, status, entered_at, updated_at)
                   VALUES (gen_random_uuid(), 1, 'M1', 1, '20', 25, 'PENDING', NOW(), NOW())`;
      await LOCAL.query(row); // arrived by sync
      expect(await waits.recheckQueued(LOCAL, labelQueue)).toBe(1);
      expect(await waits.recheckQueued(LOCAL, labelQueue)).toBe(0);
      expect(await waits.releaseWaits(LOCAL, async () => { throw new Error('must wait'); })).toBe(0);

      // Confirmed there, and the new STD arrived here: labels are made once, with 25.
      await LOCAL.query(`UPDATE sfg_std_changes SET status = 'CONFIRMED', final_qty = 25, decided_at = NOW()`);
      await LOCAL.query(`UPDATE moulds SET sfg_std_packing = '25' WHERE mould_number = 'M1' AND factory_id = 1`);
      const play = (ref, _action, qty) => issue(LOCAL, ref.dpr_entry_id, qty, 25);
      expect(await waits.releaseWaits(LOCAL, play)).toBe(1);
      expect(await waits.recheckQueued(LOCAL, labelQueue)).toBe(0);

      // Request and decision arrived together, after labels with 20 were queued.
      await issue(LOCAL, await check(LOCAL, 20), 20, 20);
      expect(await waits.recheckQueued(LOCAL, labelQueue)).toBe(2); // both checks: left-over pieces link them
    });

    test('many undecided checks do not block a decided one, and a late new qty keeps the check', async () => {
      await core.saveAnswer(MAIN, key('P1'), { answer: 'RIGHT' }, who);
      const open = (await entry('P2')).id;
      await MAIN.query(`INSERT INTO label_std_waits (dpr_entry_id, action, qty) SELECT $1, 'OK', 1 FROM generate_series(1, 600)`, [open]);
      const e = (await entry('P1')).id;
      await MAIN.query(`INSERT INTO label_std_waits (dpr_entry_id, action, qty) VALUES ($1, 'OK', 7)`, [e]);
      expect(await waits.releaseWaits(MAIN, async () => { throw Object.assign(new Error('x'), { printStatus: 409, sfgStdWait: true }); })).toBe(0);
      expect(await waits.releaseWaits(MAIN, async () => {})).toBe(1);
      expect(await waiting(MAIN)).toHaveLength(600);
    });
  });

  describe('factory server and MAIN', () => {
    /** Send rows through the real sync upsert. */
    const send = async (from, to, table, where = 'true') => {
      // Sync looks its tables up in "public"; here each server is a schema.
      const own = (sql) => (typeof sql === 'string' ? sql.replace(/'public'/g, 'current_schema()').replace(/'public\./g, "'") : sql);
      syncService.__test.setRuntimeForTests({ pool: { query: (sql, p) => to.query(own(sql), p), connect: () => to.connect() } });
      const rows = (await q(from, `SELECT * FROM ${table} WHERE ${where}`)).map(({ id, ...r }) => r);
      return syncService.__test.upsertData(table, rows);
    };

    test('confirmed in the factory: used there at once, written on MAIN, final afterwards', async () => {
      as('LOCAL');
      const { change } = await core.saveAnswer(LOCAL, key('P1'), wrong('25'), who);
      const before = (await q(LOCAL, `SELECT updated_at FROM moulds WHERE mould_number = 'M1' AND factory_id = 1`))[0].updated_at;
      await core.decide(LOCAL, { id: change.sync_id, action: 'CONFIRM', qty: 25, by: 'jms', factoryId: 1 });
      expect(await stdOf(LOCAL, 'M1')).toBe('25');
      expect((await q(LOCAL, `SELECT updated_at FROM moulds WHERE mould_number = 'M1' AND factory_id = 1`))[0].updated_at).toEqual(before);
      expect(await q(LOCAL, 'SELECT 1 FROM mould_audit_logs')).toHaveLength(0);
      expect(await core.applyConfirmed(LOCAL)).toBe(0);

      expect((await send(LOCAL, MAIN, 'sfg_std_changes')).failed).toBe(0);
      expect(await stdOf(MAIN, 'M1')).toBe('20');
      as('MAIN');
      expect((await Promise.all([core.applyConfirmed(MAIN), core.applyConfirmed(MAIN)])).reduce((a, b) => a + b)).toBe(1);
      expect(await stdOf(MAIN, 'M1')).toBe('25');
      // The factory's older copy comes again with a later clock: MAIN keeps "applied".
      await LOCAL.query(`UPDATE sfg_std_changes SET updated_at = NOW() + INTERVAL '1 hour'`);
      await send(LOCAL, MAIN, 'sfg_std_changes');
      expect((await q(MAIN, 'SELECT applied_at FROM sfg_std_changes'))[0].applied_at).not.toBeNull();
      expect(await core.applyConfirmed(MAIN)).toBe(0);
      await send(MAIN, LOCAL, 'sfg_std_changes');
      expect((await q(LOCAL, 'SELECT applied_at FROM sfg_std_changes'))[0].applied_at).not.toBeNull();
      expect(await q(MAIN, 'SELECT 1 FROM mould_audit_logs')).toHaveLength(1);
    });

    test('a later change in Mould Master is not overwritten', async () => {
      as('LOCAL');
      const { change } = await core.saveAnswer(LOCAL, key('P1'), wrong('25'), who);
      await core.decide(LOCAL, { id: change.sync_id, action: 'CONFIRM', qty: 25, by: 'jms', factoryId: 1 });
      await MAIN.query(`UPDATE moulds SET sfg_std_packing = '40' WHERE mould_number = 'M1' AND factory_id = 1`);
      await MAIN.query(`INSERT INTO mould_audit_logs (mould_id, action_type, changed_fields, factory_id, changed_at) VALUES ('M1', 'UPDATE', '{"sfg_std_packing":{"old":"20","new":"40"}}', 1, NOW() + INTERVAL '1 minute')`);
      as('MAIN');
      await send(LOCAL, MAIN, 'sfg_std_changes');
      await core.applyConfirmed(MAIN);
      expect(await stdOf(MAIN, 'M1')).toBe('40');
      expect((await q(MAIN, 'SELECT apply_note FROM sfg_std_changes'))[0].apply_note).toMatch('changed later to 40');
    });

    test('confirmed on MAIN: factory labels wait until the new STD arrived', async () => {
      as('LOCAL');
      const { change } = await core.saveAnswer(LOCAL, key('P1'), wrong('25'), who);
      const e = (await q(LOCAL, `INSERT INTO dpr_hourly (plan_id, machine, shift, dpr_date, good_qty, factory_id) VALUES ('P1', 'B-P1', 'Day', '${DATE}', 50, 1) RETURNING id`))[0];
      await send(LOCAL, MAIN, 'sfg_std_changes');
      as('MAIN');
      await core.decide(MAIN, { id: change.sync_id, action: 'CONFIRM', qty: 25, by: 'jms', factoryId: 1 });
      as('LOCAL');
      await send(MAIN, LOCAL, 'sfg_std_changes');
      expect(await core.entryState(LOCAL, e.id)).toMatchObject({ wait: 'DECISION', needsAnswer: false });
      expect(await core.pendingLabelError(LOCAL, 'M1', 1, '20')).toMatch('on its way');
      await LOCAL.query(`UPDATE moulds SET sfg_std_packing = '25' WHERE mould_number = 'M1' AND factory_id = 1`);
      expect((await core.entryState(LOCAL, e.id)).wait).toBeNull();
      expect(await core.pendingLabelError(LOCAL, 'M1', 1, '25')).toBeNull();
    });
  });
});
