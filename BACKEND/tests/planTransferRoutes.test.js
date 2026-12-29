'use strict';

// Factory Transfers end to end on a real PostgreSQL (throwaway schema): factory 1 owns
// order OR-1, its mould M-1 is also in factory 3's Mould Master. Factory 1 sends 400,
// factory 3 accepts and assigns machine C-1, the plan lands on factory 3 tagged with
// factory 1, and factory 1's balance holds the qty while waiting. CI has a DB (DB_HOST);
// without one the tests are skipped.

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

const SCHEMA = `plan_transfer_test_${process.pid}`;

dbDescribe('factory transfers', () => {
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
    pool = new Pool({ ...db, max: 4, options: `-c search_path=${SCHEMA}` });
    await pool.query(`
      CREATE TABLE factories (id INT PRIMARY KEY, name TEXT, code TEXT, location TEXT, is_active BOOLEAN DEFAULT true);
      CREATE TABLE roles (code TEXT PRIMARY KEY, label TEXT);
      CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT, role_code TEXT, global_access BOOLEAN DEFAULT false, is_active BOOLEAN DEFAULT true,
        permissions JSONB DEFAULT '{}'::jsonb);
      CREATE TABLE user_factories (user_id INT, factory_id INT);
      CREATE TABLE machines (id SERIAL PRIMARY KEY, machine TEXT, line TEXT, building TEXT, tonnage NUMERIC,
        is_active BOOLEAN DEFAULT true, factory_id INT, machine_process TEXT DEFAULT 'Moulding', labour_party_id INT);
      CREATE TABLE labour_parties (id SERIAL PRIMARY KEY, party_name TEXT);
      CREATE TABLE or_jr_report (id SERIAL PRIMARY KEY, or_jr_no TEXT, or_jr_date DATE, job_card_no TEXT, job_card_date DATE,
        remarks_all TEXT, is_closed BOOLEAN DEFAULT false, created_date TIMESTAMPTZ,
        mld_status TEXT, jr_close TEXT, client_name TEXT, product_name TEXT,
        factory_id INT, edited_date TIMESTAMPTZ, or_qty NUMERIC, or_remarks TEXT, jr_remarks TEXT);
      CREATE TABLE moulds (id SERIAL PRIMARY KEY, mould_number TEXT, mould_name TEXT, tonnage NUMERIC, no_of_cav NUMERIC,
        cycle_time NUMERIC, std_wt_kg NUMERIC, primary_machine TEXT, secondary_machine TEXT, moulding_sqn TEXT,
        consumption_ratio_qty NUMERIC, is_active BOOLEAN DEFAULT true, factory_id INT, code TEXT, pcs_per_hour NUMERIC, updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE mould_planning_summary (id SERIAL PRIMARY KEY, or_jr_no TEXT, or_jr_date DATE, item_code TEXT, mould_no TEXT,
        mould_name TEXT, mould_item_qty NUMERIC, product_name TEXT, tonnage NUMERIC, cycle_time NUMERIC, cavity NUMERIC,
        machine_name TEXT, factory_id INT, plan_date DATE, plan_qty NUMERIC);
      CREATE TABLE orders (id SERIAL PRIMARY KEY, order_no TEXT, item_name TEXT, client_name TEXT, factory_id INT, status TEXT, priority TEXT, updated_at TIMESTAMPTZ DEFAULT NOW(), created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE planning_drops (id SERIAL PRIMARY KEY, order_no TEXT, mould_name TEXT, mould_no TEXT, item_code TEXT,
        remarks TEXT, dropped_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE mould_planning_report (id SERIAL PRIMARY KEY, or_jr_no TEXT, factory_id INT, mould_no TEXT, mould_name TEXT,
        mould_item_name TEXT, product_name TEXT, mould_item_qty NUMERIC, plan_qty NUMERIC, item_code TEXT, mould_item_code TEXT, cycle_time NUMERIC, cavity NUMERIC);
      CREATE TABLE plan_audit_logs (id SERIAL PRIMARY KEY, factory_id INT, plan_id INT, action TEXT, details TEXT, user_name TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE job_card_label_print_log (id SERIAL PRIMARY KEY, plan_id TEXT, jc_no TEXT, factory_id INT, printed_at TIMESTAMPTZ);
      CREATE TABLE dpr_hourly (id SERIAL PRIMARY KEY, plan_id TEXT, factory_id INT, good_qty NUMERIC, reject_qty NUMERIC DEFAULT 0, is_deleted BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT NOW(),
        jobcard_no TEXT, order_no TEXT, dpr_date DATE);
      CREATE TABLE plan_board (id SERIAL PRIMARY KEY, plan_id TEXT, plant TEXT, building TEXT, line TEXT, machine TEXT, seq INT,
        order_no TEXT, item_code TEXT, item_name TEXT, mould_name TEXT, mould_code TEXT, plan_qty NUMERIC, bal_qty NUMERIC,
        our_code TEXT, batch_no INT, batch_qty NUMERIC, mould_item_qty NUMERIC, consumption_ratio_qty NUMERIC,
        colour_details JSONB, created_by TEXT, created_at TIMESTAMPTZ, start_date TIMESTAMPTZ, end_date TIMESTAMPTZ,
        status TEXT, updated_at TIMESTAMPTZ, factory_id INT, job_no INT, job_qty NUMERIC, plan_type TEXT,
        source_factory_id INT, transfer_id INT, jc_approval_status TEXT, job_card_given BOOLEAN DEFAULT false,
        job_card_no TEXT, machine_priority TEXT, completed_by TEXT, completed_at TIMESTAMPTZ, job_card_date DATE,
        jc_checked_by TEXT, jc_checked_at TIMESTAMPTZ, jc_approved_by TEXT, jc_approved_at TIMESTAMPTZ,
        jc_rejected_by TEXT, jc_rejected_at TIMESTAMPTZ, ppc_remarks TEXT, moulding_remarks TEXT, jc_linked_at TIMESTAMPTZ,
        jc_given_by TEXT, jc_given_at TIMESTAMPTZ, priority_set_by TEXT, priority_set_at TIMESTAMPTZ,
        remarks TEXT, plan_wip_qty NUMERIC);
      CREATE TABLE plan_transfers (
        id SERIAL PRIMARY KEY, order_no TEXT NOT NULL, mould_no TEXT NOT NULL, mould_name TEXT, item_code TEXT,
        item_name TEXT, client_name TEXT, qty NUMERIC NOT NULL, colour_details JSONB DEFAULT '[]'::jsonb,
        from_factory_id INT NOT NULL, to_factory_id INT NOT NULL, status TEXT NOT NULL DEFAULT 'WAITING', note TEXT,
        reject_reason TEXT, requested_by TEXT, requested_at TIMESTAMPTZ DEFAULT NOW(), decided_by TEXT,
        decided_at TIMESTAMPTZ, plan_id TEXT, plan_row_id INT, planned_machine TEXT, planned_by TEXT,
        planned_at TIMESTAMPTZ, cancelled_by TEXT, cancelled_at TIMESTAMPTZ, updated_at TIMESTAMPTZ DEFAULT NOW(),
        plan_removed_at TIMESTAMPTZ, plan_removed_note TEXT, parent_transfer_id INT, mould_missing BOOLEAN DEFAULT false);`);
    app = express();
    app.use(express.json());
    // Stands in for the session middleware: a verified login.
    app.use((req, _res, next) => {
      const u = req.headers['x-test-user'];
      if (u) { req.auth = { username: u }; req.headers['x-user-name'] = u; }
      next();
    });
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

  beforeEach(async () => {
    await pool.query(`
      TRUNCATE labour_parties, plan_audit_logs, mould_planning_report, job_card_label_print_log, or_jr_report, factories, roles, users, user_factories, machines, moulds, mould_planning_summary, orders,
               planning_drops, dpr_hourly, plan_board, plan_transfers RESTART IDENTITY;
      INSERT INTO factories (id, name) VALUES (1, 'Unit 1'), (2, 'Shivani'), (3, 'Premier');
      INSERT INTO roles VALUES ('ppc_manager', 'PPC Manager'), ('operator', 'Operator');
      INSERT INTO users (username, role_code) VALUES ('ppc1', 'ppc_manager'), ('ppc3', 'ppc_manager'), ('op1', 'operator');
      INSERT INTO user_factories VALUES (1, 1), (2, 3), (3, 1);
      INSERT INTO machines (machine, line, factory_id) VALUES ('A-1', '1', 1), ('C-2', '1', 3), ('C-1', '1', 3);
      INSERT INTO moulds (mould_number, mould_name, primary_machine, factory_id) VALUES
        ('M-1', 'Cap', 'A-1', 1), ('M-1', 'Cap', 'C-1', 3), ('M-1', 'Cap', 'X-9', 2), ('M-2', 'Lid', 'C-2', 3);
      INSERT INTO mould_planning_summary (or_jr_no, item_code, mould_no, mould_name, mould_item_qty, product_name, factory_id) VALUES
        ('OR-1', 'IC-1', 'M-1', 'Cap', 1000, 'Bottle', 1);
      INSERT INTO orders (order_no, item_name, client_name, factory_id) VALUES ('OR-1', 'Bottle', 'Acme', 1);`);
  });

  const as = (method, url, user, factory) => {
    const r = request(app)[method](url);
    if (user) r.set('x-test-user', user);
    if (factory) r.set('x-factory-id', String(factory));
    return r;
  };
  const balance = async () => {
    const res = await as('get', '/api/planning/orders/OR-1/details', 'ppc1', 1);
    return res.body.data.find((m) => m.mould_no === 'M-1').remainingQty;
  };
  const send = (qty, to = 3, user = 'ppc1') =>
    as('post', '/api/plan-transfers', user, 1).send({ orderNo: 'OR-1', mouldNo: 'M-1', toFactoryId: to, qty });

  it('shows the other factories that have the mould', async () => {
    const res = await as('get', '/api/plan-transfers/order/OR-1', 'ppc1', 1);
    expect(res.body.ok).toBe(true);
    expect(res.body.can_send).toBe(true);
    expect(res.body.locations['M-1'].map((f) => f.factoryName).sort()).toEqual(['Premier', 'Shivani']);
  });

  it('Factory Transfers page lists open-order moulds another factory has, by family, with the qty sent', async () => {
    await pool.query(`
      INSERT INTO or_jr_report (or_jr_no, job_card_no) VALUES ('OR-1', 'JC-1'), ('OR-2', 'JC-2'), ('OR-9', 'JC-9');
      UPDATE or_jr_report SET mld_status = 'Completed' WHERE or_jr_no = 'OR-9';
      INSERT INTO orders (order_no, item_name, client_name, factory_id, priority) VALUES
        ('OR-2', 'Jar', 'Beta', 1, 'Urgent'), ('OR-9', 'Old', 'Gamma', 1, 'Normal');
      INSERT INTO moulds (mould_number, mould_name, factory_id) VALUES ('1542 - Body 2', 'Body', 3), ('M-7', 'Only here', 1);
      INSERT INTO mould_planning_summary (or_jr_no, mould_no, mould_name, mould_item_qty, product_name, factory_id) VALUES
        ('OR-2', '1542 - Body', 'Body', 500, 'Jar', 1),
        ('OR-2', 'M-7', 'Only here', 200, 'Jar', 1),
        ('OR-9', 'M-1', 'Cap', 300, 'Old', 1);`);
    expect((await send(400)).body.ok).toBe(true);

    const res = await as('get', '/api/plan-transfers/moulds', 'ppc1', 1);
    expect(res.body).toEqual(expect.objectContaining({ ok: true, can_send: true }));
    const rows = res.body.data;
    // urgent order first; M-7 (nowhere else) and the completed order OR-9 are left out
    expect(rows.map((r) => `${r.order_no}/${r.mould_no}`)).toEqual(['OR-2/1542 - Body', 'OR-1/M-1']);
    expect(rows[0].also_in).toEqual([{ factoryId: 3, factoryName: 'Premier', mouldNumber: '1542 - Body 2' }]);
    expect(rows[1].also_in.map((f) => f.factoryName)).toEqual(['Premier', 'Shivani']);
    expect(Number(rows[1].sent_qty)).toBe(400);
    expect(Number(rows[1].open_count)).toBe(1);
    expect(Number(rows[1].mould_qty)).toBe(1000);

    // the other factory does not see Unit 1's orders
    expect((await as('get', '/api/plan-transfers/moulds', 'ppc3', 3)).body.data).toEqual([]);
    // an operator can look but not send
    expect((await as('get', '/api/plan-transfers/moulds', 'op1', 1)).body.can_send).toBe(false);
  });

  it('send -> accept -> assign machine creates a tagged plan on the receiving factory', async () => {
    expect(await balance()).toBe(1000);
    const sent = await send(400);
    expect(sent.body).toEqual(expect.objectContaining({ ok: true, toFactoryName: 'Premier' }));
    expect(await balance()).toBe(600); // held back while waiting

    const incoming = await as('get', '/api/plan-transfers?box=incoming', 'ppc3', 3);
    expect(incoming.body.waiting_incoming).toBe(1);
    const id = incoming.body.data[0].id;
    expect(incoming.body.data[0].from_factory_name).toBe('Unit 1');

    // the sending factory cannot accept its own transfer
    expect((await as('post', `/api/plan-transfers/${id}/accept`, 'ppc1', 1)).status).toBe(403);
    expect((await as('post', `/api/plan-transfers/${id}/accept`, 'ppc3', 3)).body.ok).toBe(true);

    const machines = await as('get', `/api/plan-transfers/${id}/machines`, 'ppc3', 3);
    expect(machines.body.machines.map((m) => m.machine)).toEqual(['C-1', 'C-2']);
    expect(machines.body.mould.primary_machine).toBe('C-1');

    const created = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: id, plant: 'PREMIER', machine: 'C-1', orderNo: 'OR-1', itemCode: 'IC-1', mouldName: 'Cap',
      mouldCode: 'M-1', planQty: 400, startDate: new Date().toISOString()
    }]);
    expect(created.body).toEqual(expect.objectContaining({ ok: true, count: 1 }));

    const plan = (await pool.query('SELECT * FROM plan_board')).rows[0];
    expect(plan).toEqual(expect.objectContaining({ factory_id: 3, source_factory_id: 1, transfer_id: id, machine: 'C-1' }));
    const t = (await pool.query('SELECT * FROM plan_transfers WHERE id = $1', [id])).rows[0];
    expect(t).toEqual(expect.objectContaining({ status: 'PLANNED', plan_id: plan.plan_id, planned_machine: 'C-1' }));
    expect(await balance()).toBe(600); // now the plan counts, not the reservation

    const board = await as('get', '/api/planning/board', 'ppc3', 3);
    expect(board.body.ok).toBe(true);
    const card = board.body.data.plans.find((p) => p.planId === plan.plan_id);
    expect(card.transferFromFactory).toBe('Unit 1');

    // a second machine cannot be assigned to the same transfer
    const again = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: id, plant: 'PREMIER', machine: 'C-2', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1', planQty: 10
    }]);
    expect(again.body.ok).toBe(false);
  });

  it('cannot send more than the balance, to a factory without the mould, or as a non-planner', async () => {
    expect((await send(1001)).body.error).toMatch(/more than the balance/);
    await pool.query("DELETE FROM moulds WHERE factory_id = 3");
    expect((await send(10)).body.error).toMatch(/does not have this mould/);
    expect((await send(10, 2, 'op1')).status).toBe(403);
    expect((await as('post', '/api/plan-transfers', null, 1).send({})).status).toBe(401);
  });

  // WIP button in Create Plan: pieces already in WIP stock come off the machine plan.
  const createPlan = async (over, user = 'ppc1') => {
    await pool.query("UPDATE moulds SET moulding_sqn = '1'");
    return as('post', '/api/planning/create', user, 1).send([{
      plant: 'DUNGRA', machine: 'A-1', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1',
      planQty: 1000, jobQty: 1000, mouldItemQty: 1000, wipQty: 200,
      colourDetails: [{ colourName: 'RED', planQty: 600, wipQty: 200 }, { colourName: 'BLUE', planQty: 400 }], ...over
    }]);
  };

  it('a plan of 1000 with 200 from WIP goes on the machine for 800 and covers the full 1000', async () => {
    expect((await createPlan()).body).toEqual(expect.objectContaining({ ok: true }));
    const { rows } = await pool.query('SELECT * FROM plan_board');
    expect(rows).toHaveLength(1);
    expect([+rows[0].plan_qty, +rows[0].bal_qty, +rows[0].plan_wip_qty, rows[0].status]).toEqual([800, 800, 200, 'PLANNED']);
    expect(rows[0].colour_details.map((c) => [c.colourName, c.planQty, c.wipQty || 0])).toEqual([['RED', 400, 200], ['BLUE', 400, 0]]);
    expect(await balance()).toBe(0);
    expect((await send(1)).body.ok).toBe(false); // nothing is left to plan or send
  });

  it('a plan fully from WIP is saved as completed with nothing to make', async () => {
    expect((await createPlan({ wipQty: 1000, colourDetails: [{ colourName: 'RED', planQty: 1000, wipQty: 1000 }] })).body.ok).toBe(true);
    const { rows: [p] } = await pool.query('SELECT * FROM plan_board');
    expect([+p.plan_qty, +p.plan_wip_qty, p.status]).toEqual([0, 1000, 'COMPLETED']);
    expect(p.remarks).toMatch(/WIP stock: 1000 pcs/);
    expect(await balance()).toBe(0);
  });

  it('refuses WIP above the plan, or a total that does not match the colours', async () => {
    expect((await createPlan({ wipQty: 700, colourDetails: [{ colourName: 'RED', planQty: 600, wipQty: 700 }] })).body.ok).toBe(false);
    expect((await createPlan({ wipQty: 150 })).body.ok).toBe(false);
    expect((await pool.query('SELECT 1 FROM plan_board')).rows).toHaveLength(0);
  });

  it('a plan without WIP is saved as before', async () => {
    expect((await createPlan({ wipQty: undefined, colourDetails: [{ colourName: 'RED', planQty: 1000 }] })).body.ok).toBe(true);
    const { rows: [p] } = await pool.query('SELECT * FROM plan_board');
    expect([+p.plan_qty, +(p.plan_wip_qty || 0), p.status]).toEqual([1000, 0, 'PLANNED']);
  });

  it('two sends share one balance', async () => {
    expect((await send(700)).body.ok).toBe(true);
    expect((await send(400, 2)).body.error).toMatch(/balance 300/);
    expect((await send(300, 2)).body.ok).toBe(true);
    expect(await balance()).toBe(0);
  });

  it('reject needs a reason and frees the qty; cancel frees it too', async () => {
    const a = (await send(300)).body.id;
    const b = (await send(200)).body.id;
    expect(await balance()).toBe(500);
    expect((await as('post', `/api/plan-transfers/${a}/reject`, 'ppc3', 3).send({})).body.error).toMatch(/reason/);
    expect((await as('post', `/api/plan-transfers/${a}/reject`, 'ppc3', 3).send({ reason: 'No machine free' })).body.ok).toBe(true);
    expect((await as('post', `/api/plan-transfers/${b}/cancel`, 'ppc3', 3)).status).toBe(403);
    expect((await as('post', `/api/plan-transfers/${b}/cancel`, 'ppc1', 1)).body.ok).toBe(true);
    expect(await balance()).toBe(1000);
    const sent = await as('get', '/api/plan-transfers?box=sent', 'ppc1', 1);
    expect(sent.body.data.find((t) => t.id === a).reject_reason).toBe('No machine free');
  });

  /* send with a colour split -> accept -> assign: the plan gets the colours */
  const sendAcceptAssign = async ({ qty, colourDetails, planQty }) => {
    const sent = await as('post', '/api/plan-transfers', 'ppc1', 1)
      .send({ orderNo: 'OR-1', mouldNo: 'M-1', toFactoryId: 3, qty, colourDetails });
    expect(sent.body.ok).toBe(true);
    const id = sent.body.id;
    expect((await as('post', `/api/plan-transfers/${id}/accept`, 'ppc3', 3)).body.ok).toBe(true);
    const created = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: id, plant: 'PREMIER', machine: 'C-1', orderNo: 'OR-1', itemCode: 'IC-1', mouldName: 'Cap',
      mouldCode: 'M-1', planQty: planQty || qty, colourDetails: [], startDate: new Date().toISOString()
    }]);
    expect(created.body.ok).toBe(true);
    return (await pool.query('SELECT * FROM plan_board WHERE transfer_id = $1', [id])).rows[0];
  };

  it('Pending Plan Approval finds the Job Card of a transfer plan in the sending factory', async () => {
    const plan = await sendAcceptAssign({ qty: 400 });
    // The Job Card is issued in Unit 1 (the order's factory) with the plan's id in the remarks.
    await pool.query(
      `INSERT INTO or_jr_report (or_jr_no, job_card_no, job_card_date, remarks_all, factory_id, client_name, product_name)
       VALUES ('OR-1', 'JC-77', '2026-12-01', $1, 1, 'Acme', 'Bottle')`, [`Made at Premier ${plan.plan_id}`]);

    const list = await as('get', '/api/planning/job-card-approvals', 'ppc3', 3);
    expect(list.body.ok).toBe(true);
    const row = list.body.data.find((r) => r.id === plan.id);
    expect(row).toEqual(expect.objectContaining({
      job_card_no: 'JC-77', jc_linked: true, transfer_from: 'Unit 1', client_name: 'Acme', product_name: 'Bottle'
    }));

    const detail = await as('get', `/api/planning/job-card-approvals/${plan.id}`, 'ppc3', 3);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).toContain('JC-77');

    // A Job Card in the receiving factory is used only when the sending factory has none.
    await pool.query(`DELETE FROM or_jr_report`);
    await pool.query(
      `INSERT INTO or_jr_report (or_jr_no, job_card_no, remarks_all, factory_id) VALUES ('OR-1', 'JC-P3', $1, 3)`, [plan.plan_id]);
    const again = (await as('get', '/api/planning/job-card-approvals', 'ppc3', 3)).body.data.find((r) => r.id === plan.id);
    expect(again.job_card_no).toBe('JC-P3');
  });

  it('the colour split goes with the transfer onto the plan', async () => {
    const bad = await as('post', '/api/plan-transfers', 'ppc1', 1).send({
      orderNo: 'OR-1', mouldNo: 'M-1', toFactoryId: 3, qty: 400,
      colourDetails: [{ colourName: 'Red', planQty: 300 }, { colourName: 'Blue', planQty: 50 }]
    });
    expect(bad.body.error).toMatch(/add up to 350/);
    const plan = await sendAcceptAssign({
      qty: 400, colourDetails: [{ colourName: 'Red', planQty: 300 }, { colourName: 'Blue', planQty: 100 }, { colourName: 'Green', planQty: 0 }]
    });
    expect(plan.colour_details.map((c) => [c.colourName, c.planQty])).toEqual([['Red', 300], ['Blue', 100]]);
    const t = (await as('get', '/api/plan-transfers?box=sent', 'ppc1', 1)).body.data[0];
    expect(t.colour_details).toHaveLength(2);
  });

  it('a part plan shares the colours in the same ratio', async () => {
    const plan = await sendAcceptAssign({
      qty: 400, planQty: 200, colourDetails: [{ colourName: 'Red', planQty: 300 }, { colourName: 'Blue', planQty: 100 }]
    });
    expect(plan.colour_details.map((c) => [c.colourName, c.planQty])).toEqual([['Red', 150], ['Blue', 50]]);
  });

  it("the sending factory's order detail and history count the transfer plan and its production", async () => {
    const plan = await sendAcceptAssign({ qty: 400 });
    // made at Premier on the transfer plan, plus a Shivani plan that reuses the same plan id
    await pool.query(`INSERT INTO dpr_hourly (plan_id, factory_id, good_qty, order_no, dpr_date) VALUES
      ($1, 3, 120, 'OR-1', CURRENT_DATE), ($1, 3, 80, 'OR-1', CURRENT_DATE), ($1, 2, 999, 'OR-1', CURRENT_DATE)`, [plan.plan_id]);
    const detail = await as('get', '/api/orders/detail?order_no=OR-1', 'ppc1', 1);
    expect(detail.body.ok).toBe(true);
    const row = detail.body.plans.find((p) => p.plan_id === plan.plan_id);
    expect(row).toEqual(expect.objectContaining({ transfer_from: 'Unit 1', factory_name: 'Premier' }));
    expect(Number(row.good_qty)).toBe(200); // not the other factory's 999

    await pool.query(`UPDATE plan_board SET status = 'COMPLETED', completed_at = NOW() WHERE id = $1`, [plan.id]);
    const hist = await as('get', '/api/planning/orders/OR-1/history', 'ppc1', 1);
    const done = hist.body.completed.find((c) => c.plan_id === plan.plan_id);
    expect(done).toEqual(expect.objectContaining({ transfer_at: 'Premier' }));
    expect(Number(done.produced_qty)).toBe(200);
  });

  it('a deleted transfer plan sends the transfer back to Accepted, still held, and it can be assigned again', async () => {
    const plan = await sendAcceptAssign({ qty: 400 });
    expect(await balance()).toBe(600);
    const del = await as('post', '/api/planning/delete', 'ppc3', 3).send({ rowId: plan.id });
    expect(del.body.ok).toBe(true);
    const t = (await pool.query('SELECT * FROM plan_transfers WHERE id = $1', [plan.transfer_id])).rows[0];
    expect(t).toEqual(expect.objectContaining({ status: 'ACCEPTED', plan_id: null, planned_machine: null }));
    expect(t.plan_removed_note).toMatch(/was removed/);
    expect(await balance()).toBe(600); // still held for Premier, not back with Unit 1

    const again = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: plan.transfer_id, plant: 'PREMIER', machine: 'C-2', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1', planQty: 400
    }]);
    expect(again.body.ok).toBe(true);
    expect((await pool.query('SELECT status FROM plan_transfers WHERE id = $1', [plan.transfer_id])).rows[0].status).toBe('PLANNED');
  });

  it('a plan cancelled on the board (not deleted) also frees the transfer; the factory can give it back', async () => {
    const plan = await sendAcceptAssign({ qty: 300 });
    await pool.query(`UPDATE plan_board SET status = 'CANCELLED' WHERE id = $1`, [plan.id]);
    const incoming = await as('get', '/api/plan-transfers?box=incoming', 'ppc3', 3);
    expect(incoming.body.data.find((x) => x.id === plan.transfer_id).status).toBe('ACCEPTED');
    const back = await as('post', `/api/plan-transfers/${plan.transfer_id}/reject`, 'ppc3', 3).send({ reason: 'Machine broke down' });
    expect(back.body.ok).toBe(true);
    expect(await balance()).toBe(1000);
  });

  it('a part plan splits the transfer: the rest stays held for the receiving factory', async () => {
    const plan = await sendAcceptAssign({
      qty: 400, planQty: 150, colourDetails: [{ colourName: 'Red', planQty: 300 }, { colourName: 'Blue', planQty: 100 }]
    });
    const id = plan.transfer_id;
    const first = (await pool.query('SELECT * FROM plan_transfers WHERE id = $1', [id])).rows[0];
    expect(first.status).toBe('PLANNED');
    expect(Number(first.qty)).toBe(150);
    expect(first.colour_details.map((c) => c.planQty)).toEqual([113, 37]);

    const rest = (await pool.query('SELECT * FROM plan_transfers WHERE parent_transfer_id = $1', [id])).rows[0];
    expect(rest).toEqual(expect.objectContaining({ status: 'ACCEPTED', from_factory_id: 1, to_factory_id: 3, order_no: 'OR-1' }));
    expect(Number(rest.qty)).toBe(250);
    expect(rest.colour_details.map((c) => [c.colourName, c.planQty])).toEqual([['Red', 187], ['Blue', 63]]);
    expect(rest.note).toMatch(new RegExp(`Rest of transfer #${id}: 150 planned on C-1`));
    // 150 on the plan + 250 still held: nothing goes back to Unit 1 silently
    expect(await balance()).toBe(600);

    // the rest goes on a second machine
    const second = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: rest.id, plant: 'PREMIER', machine: 'C-2', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1', planQty: 250
    }]);
    expect(second.body.ok).toBe(true);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM plan_transfers')).rows[0].n).toBe(2);
    expect(await balance()).toBe(600);

    // or, had it not been planned, given back
    const third = await sendAcceptAssign({ qty: 100, planQty: 40 });
    const rest2 = (await pool.query('SELECT id FROM plan_transfers WHERE parent_transfer_id = $1', [third.transfer_id])).rows[0];
    expect((await as('post', `/api/plan-transfers/${rest2.id}/reject`, 'ppc3', 3).send({ reason: 'Only one machine' })).body.ok).toBe(true);
    expect(await balance()).toBe(1000 - 400 - 40);
  });

  it('with the "Send any job to any factory" right a mould can go to a factory without it', async () => {
    await pool.query("DELETE FROM moulds WHERE factory_id = 3");
    await pool.query("INSERT INTO factories (id, name, is_active) VALUES (4, 'Closed unit', false)");
    // without the right: refused, and no extra factories offered
    expect((await send(100)).body.error).toMatch(/does not have this mould/);
    const plain = await as('get', '/api/plan-transfers/order/OR-1', 'ppc1', 1);
    expect(plain.body).toEqual(expect.objectContaining({ can_send_any: false, all_factories: [] }));

    await pool.query(`UPDATE users SET permissions = '{"transfer_any": {"edit": true}}' WHERE username = 'ppc1'`);
    const order = await as('get', '/api/plan-transfers/order/OR-1', 'ppc1', 1);
    expect(order.body.can_send_any).toBe(true);
    expect(order.body.all_factories.map((f) => f.factoryName)).toEqual(['Premier', 'Shivani']); // active, not Unit 1

    expect((await send(100, 4)).body.error).toMatch(/not active/);
    const sent = await send(100);
    expect(sent.body).toEqual(expect.objectContaining({ ok: true, toFactoryName: 'Premier', mouldMissing: true }));
    expect(await balance()).toBe(900);

    const incoming = await as('get', '/api/plan-transfers?box=incoming', 'ppc3', 3);
    expect(incoming.body.data[0].mould_missing).toBe(true);
    expect((await as('post', `/api/plan-transfers/${sent.body.id}/accept`, 'ppc3', 3)).body.ok).toBe(true);
    const machines = await as('get', `/api/plan-transfers/${sent.body.id}/machines`, 'ppc3', 3);
    expect(machines.body).toEqual(expect.objectContaining({ mould: null, mould_missing: true }));
    const created = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: sent.body.id, plant: 'PREMIER', machine: 'C-1', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1', planQty: 100
    }]);
    expect(created.body.ok).toBe(true);

    // the moulds page lists every open-order mould only when asked, and only with the right
    await pool.query(`
      INSERT INTO or_jr_report (or_jr_no, job_card_no) VALUES ('OR-1', 'JC-1');
      INSERT INTO moulds (mould_number, mould_name, factory_id) VALUES ('M-7', 'Only here', 1);
      INSERT INTO mould_planning_summary (or_jr_no, mould_no, mould_name, mould_item_qty, product_name, factory_id) VALUES
        ('OR-1', 'M-7', 'Only here', 200, 'Bottle', 1);`);
    const normal = await as('get', '/api/plan-transfers/moulds', 'ppc1', 1);
    expect(normal.body.data.map((r) => r.mould_no)).toEqual(['M-1']); // Shivani still has M-1
    const all = await as('get', '/api/plan-transfers/moulds?all=1', 'ppc1', 1);
    expect(all.body).toEqual(expect.objectContaining({ can_send_any: true, all: true }));
    expect(all.body.data.map((r) => r.mould_no)).toEqual(['M-1', 'M-7']);
    expect(all.body.data[1].also_in).toEqual([]);
    const noRight = await as('get', '/api/plan-transfers/moulds?all=1', 'ppc3', 3);
    expect(noRight.body.all).toBe(false);
  });

  it("a transfer plan without the mould in the receiving factory's master uses the sending factory's figures", async () => {
    await pool.query(`
      ALTER TABLE dpr_hourly ADD COLUMN IF NOT EXISTS machine TEXT, ADD COLUMN IF NOT EXISTS shift TEXT,
        ADD COLUMN IF NOT EXISTS hour_slot TEXT, ADD COLUMN IF NOT EXISTS mould_no TEXT, ADD COLUMN IF NOT EXISTS shots NUMERIC;
      ALTER TABLE machines ADD COLUMN IF NOT EXISTS mould_load_time NUMERIC, ADD COLUMN IF NOT EXISTS mould_unload_time NUMERIC;
      ALTER TABLE moulds ADD COLUMN IF NOT EXISTS runner_weight NUMERIC;
      ALTER TABLE moulds ADD COLUMN IF NOT EXISTS manpower NUMERIC, ADD COLUMN IF NOT EXISTS material TEXT,
        ADD COLUMN IF NOT EXISTS operator_activities TEXT, ADD COLUMN IF NOT EXISTS sfg_bag_size TEXT,
        ADD COLUMN IF NOT EXISTS sfg_bag_type TEXT, ADD COLUMN IF NOT EXISTS sfg_label_print TEXT, ADD COLUMN IF NOT EXISTS sfg_std_packing NUMERIC,
        ADD COLUMN IF NOT EXISTS std_volume_cap NUMERIC, ADD COLUMN IF NOT EXISTS target_pcs_day NUMERIC;
      CREATE TABLE IF NOT EXISTS jc_details (id SERIAL PRIMARY KEY, data JSONB);
      ALTER TABLE or_jr_report ADD COLUMN IF NOT EXISTS std_pack NUMERIC, ADD COLUMN IF NOT EXISTS item_code TEXT;
      CREATE TABLE IF NOT EXISTS std_actual (id SERIAL PRIMARY KEY, plan_id TEXT, article_act NUMERIC);
      CREATE TABLE IF NOT EXISTS qc_job_setup (id SERIAL PRIMARY KEY, job_card_no TEXT, machine TEXT, dpr_date DATE,
        shift TEXT, factory_id INT, setup_period INT, setup_at TIMESTAMPTZ);
      DELETE FROM moulds WHERE factory_id = 3;
      UPDATE moulds SET std_wt_kg = 0.05, cycle_time = 20, no_of_cav = 4, pcs_per_hour = 720 WHERE factory_id = 1;
      UPDATE moulds SET std_wt_kg = 9, no_of_cav = 99 WHERE factory_id = 2;`);
    await pool.query(`UPDATE users SET permissions = '{"transfer_any": {"edit": true}}' WHERE username = 'ppc1'`);
    const plan = await sendAcceptAssign({ qty: 400 });
    await pool.query(`INSERT INTO dpr_hourly (plan_id, factory_id, good_qty, order_no, dpr_date, machine, shift, hour_slot, mould_no, shots)
      VALUES ($1, 3, 100, 'OR-1', CURRENT_DATE, 'C-1', 'Day', '08-09', 'M-1', 25)`, [plan.plan_id]);

    // QC job setup on Premier: cavity / cycle time from Unit 1 (the sender), not Shivani
    const qc = await as('get', '/api/qc/job-setup?mould_name=Cap&machine=C-1&shift=Day&date=2026-12-15', 'ppc3', 3);
    expect(qc.body.ok).toBe(true);
    expect(Number(qc.body.std.std_cavity)).toBe(4);
    expect(Number(qc.body.std.std_cycle_time)).toBe(20);

    // DPR daily report on Premier: 100 pcs x 0.05 kg from Unit 1's master
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const { rows: [{ d }] } = await pool.query(`SELECT CURRENT_DATE::text AS d`);
    const rep = await as('get', `/api/reports/dpr-daily?date=${d || today}`, 'ppc3', 3);
    expect(rep.body.ok).toBe(true);
    expect(rep.body.machines.find((m) => m.machine === 'C-1').good_production).toBe(5);

    // Job Card print on Premier: the mould block comes from Unit 1's master
    await pool.query(
      `INSERT INTO or_jr_report (or_jr_no, job_card_no, job_card_date, remarks_all, factory_id, client_name, product_name)
       VALUES ('OR-1', 'JC-77', '2026-12-01', $1, 1, 'Acme', 'Bottle')`, [plan.plan_id]);
    await pool.query(`UPDATE plan_board SET jc_approval_status = 'APPROVED' WHERE id = $1`, [plan.id]);
    const jc = await as('get', `/api/planning/job-card-print?or_jr_no=OR-1&plan_id=${plan.plan_id}`, 'ppc3', 3);
    expect(jc.status).toBe(200);
    expect(JSON.stringify(jc.body)).toMatch(/"cycle_time":"?20/);

    // a normal plan of Premier with no master row still gets nothing from other factories
    await pool.query(`UPDATE plan_board SET source_factory_id = NULL WHERE id = $1`, [plan.id]);
    const rep2 = await as('get', `/api/reports/dpr-daily?date=${d || today}`, 'ppc3', 3);
    expect(rep2.body.machines.find((m) => m.machine === 'C-1').good_production).toBe(0);
  });

  it('assigning before accepting is refused', async () => {
    const id = (await send(100)).body.id;
    const res = await as('post', '/api/planning/create', 'ppc3', 3).send([{
      transferId: id, plant: 'PREMIER', machine: 'C-1', orderNo: 'OR-1', mouldName: 'Cap', mouldCode: 'M-1', planQty: 100
    }]);
    expect(res.body.error).toMatch(/Accept the transfer/);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM plan_board')).rows[0].n).toBe(0);
  });
});
