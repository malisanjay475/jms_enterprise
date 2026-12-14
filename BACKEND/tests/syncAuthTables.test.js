'use strict';

// Logins and roles are authored on MAIN only. MAIN must refuse them from the sync API even
// with a valid sync key: every factory server holds that key.

const express = require('express');
const request = require('supertest');
const sync = require('../services/sync.service');
const { safeKeyEqual } = require('../src/utils/safeKeyEqual');
const { findGuard } = require('../src/app/routeGuards');

function mainApp() {
  const client = { query: jest.fn().mockResolvedValue({ rows: [] }), release: jest.fn() };
  const pool = { query: jest.fn().mockResolvedValue({ rows: [] }), connect: jest.fn().mockResolvedValue(client) };
  sync.__test.setRuntimeForTests({
    pool, SERVER_TYPE: 'MAIN', MAIN_SERVER_URL: '', LOCAL_FACTORY_ID: null, API_KEY: 'test-key'
  });
  return { app: express().use(express.json()).use(sync.router), pool, client };
}

describe('sync API never writes identity tables on MAIN', () => {
  it.each(['users', 'roles', 'vendor_users'])('ignores a %s push without touching the database', async (table) => {
    const { app, pool, client } = mainApp();
    const res = await request(app).post('/push').send({
      apiKey: 'test-key', factoryId: 2, table,
      data: [{ id: 1, username: 'superadmin', password: '$2a$12$attacker', role_code: 'superadmin' }]
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, ignored: true, stats: { created: 0, updated: 0, failed: 0 } });
    expect(pool.query).not.toHaveBeenCalled();
    expect(pool.connect).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  it('drops identity-table deletions and applies nothing for them', async () => {
    const { app, pool, client } = mainApp();
    const res = await request(app).post('/push-deletions').send({
      apiKey: 'test-key',
      deletions: [{ table: 'users', id: 1 }, { table: 'roles', id: 'admin' }, { table: 'vendor_users', id: 3 }]
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, rows: 0 });
    expect(pool.query).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  it('still rejects a wrong or missing key', async () => {
    const { app } = mainApp();
    await request(app).post('/push').send({ apiKey: 'test-kez', table: 'users', data: [] }).expect(403);
    await request(app).post('/push').send({ table: 'users', data: [] }).expect(403);
  });
});

describe('safeKeyEqual', () => {
  it('matches only the exact key', () => {
    expect(safeKeyEqual('abc123', 'abc123')).toBe(true);
    expect(safeKeyEqual('abc124', 'abc123')).toBe(false);
    expect(safeKeyEqual('abc1234', 'abc123')).toBe(false);
  });
  it('never authenticates against an unset key or a non-string value', () => {
    expect(safeKeyEqual('', '')).toBe(false);
    expect(safeKeyEqual('x', undefined)).toBe(false);
    expect(safeKeyEqual(undefined, 'abc')).toBe(false);
    expect(safeKeyEqual(['abc'], 'abc')).toBe(false);
  });
});

describe('debug routes need an admin', () => {
  it.each([
    '/api/debug/or-status', '/api/debug/ids', '/API/Debug/jc-keys', '/api/dpr/debug', '/api/planning/debug-jc-link'
  ])('%s is guarded', (path) => {
    expect(findGuard('GET', path)).toMatchObject({ need: 'admin' });
    expect(findGuard('HEAD', path)).toMatchObject({ need: 'admin' });
  });
});
