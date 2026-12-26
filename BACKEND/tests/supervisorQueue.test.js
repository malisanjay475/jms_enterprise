'use strict';

jest.mock('../src/modules/hrPerformance/registerHrPerformanceRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);

jest.mock('../src/modules/interviewPanel/registerInterviewPanelRoutes', () =>
  jest.fn(() => ({ ensureTables: jest.fn().mockResolvedValue(undefined) }))
);

const express = require('express');
const request = require('supertest');
const registerLegacyRoutes = require('../src/legacy/registerLegacyRoutes');

describe('Supervisor queue', () => {
  function createApp() {
    const app = express();
    app.use(express.json());
    const pool = {
      query: jest.fn().mockResolvedValue({ rows: [] })
    };
    pool.connect = async () => ({ query: pool.query, release() {} });
    const services = {
      aiService: { init: jest.fn() },
      syncService: { triggerSync: jest.fn() },
      updaterService: {}
    };

    registerLegacyRoutes({
      app,
      pool,
      config: { geminiApiKey: '' },
      services
    });

    return { app, pool, services };
  }

  it('loads queue using OR/JR remarks columns instead of missing orders.remarks', async () => {
    const { app, pool } = createApp();

    const res = await request(app)
      .get('/api/queue')
      .query({ line: 'Line 1' })
      .set('x-factory-id', '1');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, data: [] });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('COALESCE(NULLIF(r.or_remarks');
    expect(sql).toContain('as "Or Remarks"');
    expect(sql).not.toContain('o.remarks');
    expect(params).toEqual([['Line 1'], ['Line 1%'], 1]);
  });

  it('sends the FPA answer with the queue, and slim=1 leaves out the second copy of each row', async () => {
    const { app, pool } = createApp();
    pool.query.mockResolvedValue({ rows: [{ PlanID: 'PLN-1', status: 'RUNNING', qc_fpa_done: true }] });
    const get = (query) => request(app).get('/api/queue').query(query).set('x-factory-id', '1');

    const slim = await get({ machine: 'M-1', slim: 1 });
    expect(slim.body.data).toEqual([
      { PlanID: 'PLN-1', status: 'RUNNING', Status: 'RUNNING', qc_fpa_done: true }
    ]);
    expect(pool.query.mock.calls[0][0]).toContain('as qc_fpa_done');

    // The supervisor web page still reads _all.
    const full = await get({ machine: 'M-1' });
    expect(full.body.data[0]._all).toMatchObject({ PlanID: 'PLN-1' });
  });

  it('takes the SFG Qty STD from SFG STD PACKING, never from the volume column', async () => {
    const { app, pool } = createApp();
    let packing = ' 20 ';
    pool.query.mockImplementation((sql) => Promise.resolve({
      rows: String(sql).includes('m.no_of_cav, m.cycle_time')
        ? [{ no_of_cav: 1, cycle_time: 60, sfg_std_packing: packing, std_volume_cap: '15.38' }]
        : []
    }));
    const status = () => request(app)
      .get('/api/std-actual/status')
      .query({ planId: 'PLN-1', shift: 'Day', date: '2026-12-26', machine: 'M-1' })
      .set('x-factory-id', '1');

    expect((await status()).body.data.std.sfgqty_std).toBe('20');
    const stdSql = pool.query.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes('m.no_of_cav, m.cycle_time'));
    expect(stdSql).toContain('m.sfg_std_packing');
    expect(stdSql).not.toContain('std_volume_cap');

    // Not filled in Mould Master: no value, so the app shows blank and not 0.
    packing = '';
    expect((await status()).body.data.std.sfgqty_std).toBeNull();

    pool.query.mockClear();
    await request(app).get('/api/queue').query({ machine: 'M-1' }).set('x-factory-id', '1');
    const queueSql = pool.query.mock.calls[0][0];
    expect(queueSql).toContain(`NULLIF(TRIM(m.sfg_std_packing), '') as "STD SFG Qty"`);
    expect(queueSql).not.toContain('std_volume_cap');
  });

  it('saves DPR setup with factory id so compliance summary can find it', async () => {
    const { app, pool, services } = createApp();

    const res = await request(app)
      .post('/api/std-actual/save')
      .set('x-factory-id', '2')
      .send({
        session: { username: 'supervisor', line: 'Line 1' },
        payload: {
          PlanID: 'PLAN-1',
          Shift: 'Day',
          DprDate: '2026-05-23',
          Machine: 'Line 1>M-1',
          OrderNo: 'OR-1',
          MouldName: 'Mould A',
          ArticleActual: 1.2,
          RunnerActual: 0.1,
          CavityActual: 4,
          CycleActual: 30,
          PcsHrActual: 120,
          ManActual: 2,
          EnteredBy: 'supervisor',
          SfgQtyActual: 1,
          OperatorActivities: '{}'
        },
        geo: { lat: 20.1, lng: 72.9, accuracy: 15 }
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    // The cavity/weight validation guard queries the mould master first, so the
    // upsert is not necessarily call 0 — find it by shape instead of by index.
    const upsertCall = pool.query.mock.calls.find(([sql]) => sql.includes('WITH updated AS'));
    expect(upsertCall).toBeDefined();
    const [sql, params] = upsertCall;
    expect(sql).toContain('WITH updated AS');
    expect(sql).toContain('factory_id');
    expect(sql).toContain('factory_id          = COALESCE($19, factory_id)');
    expect(sql).not.toContain('ON CONFLICT');
    expect(params[18]).toBe(2);
    expect(services.syncService.triggerSync).toHaveBeenCalled();
  });

  it('submits DPR entries with supervisor fields and triggers sync', async () => {
    const { app, pool, services } = createApp();
    pool.query.mockImplementation((sql) => {
      // Date-entry access guard re-derives line access from the DB.
      if (String(sql).includes('FROM users WHERE username')) {
        return Promise.resolve({ rows: [{ line: 'Line 1', global_access: false }], rowCount: 1 });
      }
      if (String(sql).includes('INSERT INTO dpr_hourly') && String(sql).includes('RETURNING id')) {
        return Promise.resolve({ rows: [{ id: 123 }], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    });

    // A partial-line supervisor may only enter Today/Yesterday — use today's date.
    const _t = new Date();
    const todayIso = `${_t.getFullYear()}-${String(_t.getMonth() + 1).padStart(2, '0')}-${String(_t.getDate()).padStart(2, '0')}`;

    const res = await request(app)
      .post('/api/dpr/submit')
      .set('x-factory-id', '2')
      .send({
        session: { username: 'supervisor', line: 'Line 1' },
        entry: {
          Date: todayIso,
          Shift: 'Day',
          HourSlot: '08-09',
          Shots: 100,
          GoodQty: 95,
          RejectQty: 5,
          DowntimeMin: 0,
          Remarks: '',
          PlanID: 'PLAN-1',
          Machine: 'Line 1>M-1',
          OrderNo: 'OR-1',
          MouldNo: 'M-1',
          JobCardNo: 'JC-1',
          Colour: 'Blue',
          RejectBreakup: { A: 5 },
          DowntimeBreakup: {},
          EntryType: 'Main',
          Supervisor: 'Shift Lead'
        },
        geo: { lat: 20.1, lng: 72.9, accuracy: 15 }
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, id: 123 });

    const submitCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO dpr_hourly') && String(sql).includes('RETURNING id')
    );
    expect(submitCall).toBeDefined();
    expect(submitCall[0]).toContain('supervisor');
    expect(submitCall[0]).toContain('factory_id');
    expect(submitCall[1][22]).toBe('Shift Lead');
    expect(submitCall[1][23]).toBe(2);
    expect(services.syncService.triggerSync).toHaveBeenCalled();
  });

  it('filters recent DPR entries by job card, plan, and factory', async () => {
    const { app, pool } = createApp();

    const res = await request(app)
      .get('/api/dpr/recent')
      .query({
        machine: 'Line 1>M-1',
        jc_no: 'JC-1',
        planId: 'PLAN-1',
        date: '2026-05-23',
        shift: 'Day'
      })
      .set('x-factory-id', '2');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, data: { rows: [] } });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('jobcard_no =');
    expect(sql).toContain('plan_id =');
    expect(sql).toContain('factory_id =');
    expect(params).toEqual(['Line 1>M-1', 'PLAN-1', 'JC-1', '2026-05-23', 'Day', 2, 50]);
  });

  it('marks alternate mould variants complete when one variant covers the full family qty', async () => {
    const { app, pool } = createApp();
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          or_jr_no: 'OR-1',
          item_code: 'ITEM-1',
          mould_no: 'MOULD 1',
          mould_name: 'MOULD 1',
          mould_family: 'MOULD',
          plan_qty: 100,
          existing_planned_qty: 100,
          existing_plan_count: 1,
          existing_plan_id: 'PLN-1',
          existing_plan_status: 'PLANNED',
          mouldingSqn: '1'
        },
        {
          or_jr_no: 'OR-1',
          item_code: 'ITEM-1',
          mould_no: 'MOULD 2',
          mould_name: 'MOULD 2',
          mould_family: 'MOULD',
          plan_qty: 100,
          existing_planned_qty: 0,
          existing_plan_count: 0,
          mouldingSqn: '1'
        }
      ]
    });

    const res = await request(app)
      .get('/api/planning/orders/OR-1/details')
      .set('x-factory-id', '1');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]).toMatchObject({
      mould_no: 'MOULD 1',
      familyTargetQty: 100,
      familyPlannedQty: 100,
      familyRemainingQty: 0,
      isFamilyFullyPlanned: true,
      isAlreadyPlanned: true
    });
    expect(res.body.data[1]).toMatchObject({
      mould_no: 'MOULD 2',
      familyTargetQty: 100,
      familyPlannedQty: 100,
      familyRemainingQty: 0,
      isFamilyFullyPlanned: true,
      isAlreadyPlanned: true
    });
    expect(res.body.sequenceMeta.nextRequiredSqn).toBeNull();
    expect(res.body.sequenceMeta.requiredRows).toEqual([]);
  });

  it('keeps alternate mould variants pending when the family qty is only partially planned', async () => {
    const { app, pool } = createApp();
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          or_jr_no: 'OR-1',
          item_code: 'ITEM-1',
          mould_no: 'MOULD 1',
          mould_name: 'MOULD 1',
          mould_family: 'MOULD',
          plan_qty: 100,
          existing_planned_qty: 40,
          existing_plan_count: 1,
          existing_plan_id: 'PLN-1',
          existing_plan_status: 'PLANNED',
          mouldingSqn: '1'
        },
        {
          or_jr_no: 'OR-1',
          item_code: 'ITEM-1',
          mould_no: 'MOULD 2',
          mould_name: 'MOULD 2',
          mould_family: 'MOULD',
          plan_qty: 100,
          existing_planned_qty: 0,
          existing_plan_count: 0,
          mouldingSqn: '1'
        }
      ]
    });

    const res = await request(app)
      .get('/api/planning/orders/OR-1/details')
      .set('x-factory-id', '1');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data[0]).toMatchObject({
      mould_no: 'MOULD 1',
      familyTargetQty: 100,
      familyPlannedQty: 40,
      familyRemainingQty: 60,
      hasFamilyPlan: true,
      isAlreadyPlanned: false
    });
    expect(res.body.data[1]).toMatchObject({
      mould_no: 'MOULD 2',
      familyTargetQty: 100,
      familyPlannedQty: 40,
      familyRemainingQty: 60,
      hasFamilyPlan: true,
      isAlreadyPlanned: false
    });
    expect(res.body.sequenceMeta.nextRequiredSqn).toBe(1);
    expect(res.body.sequenceMeta.requiredRows.map((row) => row.mouldNo)).toEqual(['MOULD 1', 'MOULD 2']);
  });
});
