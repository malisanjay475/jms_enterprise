'use strict';

// ESP32 table scanners: presence, table assignment, LOCAL -> MAIN push, offline alerts.
const express = require('express');
const request = require('supertest');
const { splitTableLine } = require('../src/modules/packing/registerPackingTableRoutes');
const registerAssemblyDevices = require('../src/modules/packing/assemblyDevices');
const { alertWindow } = registerAssemblyDevices;
const { isPublicApi } = require('../src/app/sessionPolicy');

const MAC = '8C:94:DF:7C:3D:E8';
const B9 = 'Assembly Station - B1/B9';

function fakePool() {
  const db = { devices: new Map(), alerts: new Set(), notes: [], snaps: new Map() };
  const pool = {
    db,
    async query(sql, p = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('CREATE') || s.startsWith('ALTER')) return { rows: [] };
      if (s.startsWith('SELECT table_id, name FROM assembly_devices WHERE mac')) { const r = db.devices.get(p[0]); return { rows: r ? [r] : [] }; }
      if (s.startsWith('SELECT mac, factory_id, table_id, name FROM assembly_devices')) return { rows: [...db.devices.values()] };
      if (s.startsWith('SELECT mac, table_id, name FROM assembly_devices WHERE factory_id')) return { rows: [...db.devices.values()].filter((d) => d.factory_id === p[0]) };
      if (s.startsWith('SELECT id, name FROM factories')) return { rows: [{ id: 1, name: 'Unit 1' }] };
      if (s.startsWith('UPDATE assembly_devices SET table_id = NULL')) { for (const d of db.devices.values()) if (d.table_id === p[0] && d.mac !== p[1]) d.table_id = null; return { rows: [] }; }
      if (s.startsWith('INSERT INTO assembly_devices (mac, factory_id, table_id')) { const o = db.devices.get(p[0]) || {}; db.devices.set(p[0], { mac: p[0], factory_id: p[1] ?? o.factory_id, table_id: p[2], name: p[3] }); return { rows: [] }; }
      if (s.startsWith('INSERT INTO assembly_devices (mac, factory_id) VALUES')) { if (!db.devices.has(p[0])) db.devices.set(p[0], { mac: p[0], factory_id: p[1], table_id: null, name: '' }); return { rows: [] }; }
      if (s.startsWith('SELECT mac, alerted_at FROM assembly_device_alerts')) return { rows: [...db.alerts].map((m) => ({ mac: m })) };
      if (s.startsWith('INSERT INTO assembly_device_alerts')) { if (db.alerts.has(p[0])) return { rows: [], rowCount: 0 }; db.alerts.add(p[0]); return { rows: [{ mac: p[0] }], rowCount: 1 }; }
      if (s.startsWith('DELETE FROM assembly_device_alerts')) { const had = db.alerts.delete(p[0]); return { rows: had ? [{ mac: p[0] }] : [], rowCount: had ? 1 : 0 }; }
      if (s.startsWith('INSERT INTO assembly_device_snapshots')) { const o = db.snaps.get(p[0]); if (!o || p[1] >= o.received_ms) db.snaps.set(p[0], { factory_id: p[0], received_ms: p[1], devices: JSON.parse(p[2]) }); return { rows: [] }; }
      if (s.startsWith('SELECT factory_id, received_ms, devices FROM assembly_device_snapshots')) return { rows: [...db.snaps.values()] };
      if (s.startsWith('SELECT username FROM users')) return { rows: [{ username: 'owner' }] };
      if (s.startsWith('INSERT INTO notifications')) { db.notes.push(`${p[1]} | ${p[2]}`); return { rows: [] }; }
      if (s.includes('to_regclass')) return { rows: [{ ok: false }] };
      throw new Error(`unexpected SQL: ${s.slice(0, 90)}`);
    }
  };
  return pool;
}

// A factory's last push is shared through the DB (MAIN runs several workers).
function age(pool, dev, ms) { pool.db.snaps.get(1).received_ms -= ms; dev._remote.get(1).received_at -= ms; }
function fresh(pool, dev) { pool.db.snaps.get(1).received_ms = Date.now(); dev._remote.get(1).received_at = Date.now(); }

function makeApp({ local = false } = {}) {
  const pool = fakePool();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.get('x-test-user')) req.auth = { username: 'owner' }; next(); });
  const dev = registerAssemblyDevices({
    app, pool,
    isLocalServer: () => local,
    getRequestUsername: (req) => (req.auth ? 'owner' : null),
    sendServerError: (res, e) => res.status(500).json({ ok: false, error: e.message }),
    normalizeFactoryId: (v) => (Number(v) > 0 ? Number(v) : null),
    splitTableLine
  });
  return { app, pool, dev };
}

beforeAll(() => { process.env.SYNC_API_KEY = 'sync-k'; process.env.ASSEMBLY_ALERT_HOURS = '0-24'; });
afterEach(() => { delete process.env.ASSEMBLY_DEVICE_KEY; delete process.env.ASSEMBLY_DEVICE_ALERT_USERS; });

describe('assembly scanner devices', () => {
  it('keeps device endpoints public (device key) and people endpoints behind a session', () => {
    expect(isPublicApi('/api/assembly/device-heartbeat')).toBe(true);
    expect(isPublicApi('/api/assembly/device-config')).toBe(true);
    expect(isPublicApi('/api/assembly/devices')).toBe(false);
    expect(isPublicApi('/api/assembly/devices/assign')).toBe(false);
  });

  it('checks the device key when the server has one', async () => {
    const { app } = makeApp();
    process.env.ASSEMBLY_DEVICE_KEY = 'dk';
    await request(app).post('/api/assembly/device-heartbeat').send({ mac: MAC }).expect(401);
    await request(app).post('/api/assembly/device-heartbeat').set('x-device-key', 'dk').send({ mac: MAC }).expect(200);
  });

  it('lists a board by MAC and lets MAIN assign its table', async () => {
    const { app } = makeApp();
    await request(app).post('/api/assembly/device-heartbeat').send({ mac: '8c94df7c3de8', table_id: B9, rssi: -45, fw: 7, queue: 2 }).expect(200);
    await request(app).get('/api/assembly/devices').expect(401);
    let r = await request(app).get('/api/assembly/devices').set('x-test-user', '1').expect(200);
    expect(r.body.devices[0]).toMatchObject({ mac: MAC, code: 'B9', station: 'Assembly Station - B1', online: true, assigned: false, queue: 2 });

    await request(app).post('/api/assembly/devices/assign').set('x-test-user', '1').send({ mac: MAC, table_id: 'nonsense' }).expect(400);
    await request(app).post('/api/assembly/devices/assign').set('x-test-user', '1')
      .send({ mac: MAC, factory_id: 1, table_id: 'Assembly Station - B1/B10', name: 'spare' }).expect(200);
    r = await request(app).post('/api/assembly/device-config').send({ mac: MAC }).expect(200);
    expect(r.body.table_id).toBe('Assembly Station - B1/B10');
    r = await request(app).get('/api/assembly/devices').set('x-test-user', '1').expect(200);
    expect(r.body.devices[0]).toMatchObject({ code: 'B10', assigned: true, name: 'spare', factory_name: 'Unit 1' });
  });

  it('refuses table changes on a LOCAL server', async () => {
    const { app } = makeApp({ local: true });
    await request(app).post('/api/assembly/devices/assign').set('x-test-user', '1').send({ mac: MAC, table_id: B9 }).expect(403);
  });

  it('does not blame scanners when only the factory server goes quiet; sends one factory alert after 15 min', async () => {
    const { app, pool, dev } = makeApp();
    await request(app).post('/api/sync/assembly-devices').set('x-sync-key', 'wrong').send({ factory_id: 1 }).expect(401);
    const r = await request(app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, rssi: -50, fw: 7, seen_ago_s: 2 }] }).expect(200);
    expect(r.body.mappings[0].mac).toBe(MAC);

    age(pool, dev, 6 * 60 * 1000);       // factory silent 6 min (e.g. a deploy)
    const list = await request(app).get('/api/assembly/devices').set('x-test-user', '1').expect(200);
    expect(list.body.devices[0]).toMatchObject({ online: false, alert: false, factory_silent: true, offline_reason: 'factory server not reporting' });
    await dev.watch();
    expect(pool.db.notes).toHaveLength(0);

    age(pool, dev, 10 * 60 * 1000);      // now 16 min
    await dev.watch(); await dev.watch();
    expect(pool.db.notes).toHaveLength(1);
    expect(pool.db.notes[0]).toMatch(/^Factory server not reporting: Unit 1/);

    fresh(pool, dev);
    await dev.watch();
    expect(pool.db.notes).toHaveLength(2);
    expect(pool.db.notes[1]).toMatch(/^Factory server reporting again: Unit 1/);
  });

  it('alerts once when the board itself goes silent, then back online', async () => {
    const { app, pool, dev } = makeApp();
    await request(app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, seen_ago_s: 400 }] }).expect(200);
    await dev.watch(); await dev.watch();
    expect(pool.db.notes).toHaveLength(1);
    expect(pool.db.notes[0]).toMatch(/^Scanner OFFLINE: Table B9 · Assembly Station - B1 · Unit 1/);
    await request(app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, seen_ago_s: 3 }] }).expect(200);
    await dev.watch();
    expect(pool.db.notes[1]).toMatch(/^Scanner back ONLINE: Table B9/);
  });

  it('sends alerts to ASSEMBLY_DEVICE_ALERT_USERS when set', async () => {
    const { app, pool, dev } = makeApp();
    process.env.ASSEMBLY_DEVICE_ALERT_USERS = 'ppc1, ppc2';
    await request(app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, seen_ago_s: 400 }] }).expect(200);
    await dev.watch();
    expect(pool.db.notes).toHaveLength(2);
  });

  it('only alerts between 09:00 and 17:00 factory time', () => {
    const at = (h, m) => Date.UTC(2026, 11, 14, h, m) - 330 * 60 * 1000; // IST wall time
    const prev = process.env.ASSEMBLY_ALERT_HOURS;
    delete process.env.ASSEMBLY_ALERT_HOURS;
    try {
      expect(alertWindow(at(8, 59)).open).toBe(false);
      expect(alertWindow(at(9, 0))).toEqual({ open: true, sinceOpenS: 0 });
      expect(alertWindow(at(16, 59)).open).toBe(true);
      expect(alertWindow(at(17, 0)).open).toBe(false);
      expect(alertWindow(at(23, 30)).open).toBe(false);
    } finally { process.env.ASSEMBLY_ALERT_HOURS = prev; }
  });

  it('all MAIN workers see the same factory push (no OFFLINE/ONLINE flapping)', async () => {
    const pool = fakePool();
    const mk = () => {
      const app = express(); app.use(express.json());
      const dev = registerAssemblyDevices({ app, pool, isLocalServer: () => false, getRequestUsername: () => 'owner',
        sendServerError: (res, e) => res.status(500).json({ error: e.message }),
        normalizeFactoryId: (v) => (Number(v) > 0 ? Number(v) : null), splitTableLine });
      return { app, dev };
    };
    const w1 = mk(), w2 = mk();                       // two worker processes, one DB
    await request(w2.app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')   // old push on worker 2
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, seen_ago_s: 2 }] }).expect(200);
    pool.db.snaps.get(1).received_ms -= 20 * 60 * 1000; w2.dev._remote.get(1).received_at -= 20 * 60 * 1000;
    await request(w1.app).post('/api/sync/assembly-devices').set('x-sync-key', 'sync-k')
      .send({ factory_id: 1, devices: [{ mac: MAC, table_id: B9, seen_ago_s: 2 }] }).expect(200);
    await w2.dev.watch(); await w1.dev.watch(); await w2.dev.watch();
    expect(pool.db.notes).toHaveLength(0);           // worker 2 never got the push, but reads it from the DB
  });
});
