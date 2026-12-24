'use strict';

const express = require('express');
const request = require('supertest');
const { registerSmartopsRoutes } = require('../src/modules/smartops/registerSmartopsRoutes');

const allowed = { id: 5, username: 'ravi k', role: 'planner', permissions: { __rights: { 'smartops.open': true } } };

function appWith({ auth, main = true, answer, configured = true } = {}) {
  const smartopsRequest = jest.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer || { ticket: 'T-1' };
  });
  const app = express();
  app.use((req, _res, next) => { req.auth = auth; next(); });
  registerSmartopsRoutes(app, {
    isMainServer: () => main,
    client: { baseUrl: () => 'https://smartops.test', isConfigured: () => configured, smartopsRequest }
  });
  return { get: () => request(app).get('/api/smartops/open'), smartopsRequest };
}

describe('GET /api/smartops/open', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  test('sends an allowed person to Smart Ops with a ticket for their own username', async () => {
    const t = appWith({ auth: allowed });
    const res = await t.get();
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://smartops.test/#jms=T-1');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(t.smartopsRequest.mock.calls[0][1].body).toEqual({ jms_username: 'ravi k' });
  });
  test('does not exist on a factory local server, even for superadmin', async () => {
    const t = appWith({ auth: { username: 'boss', role: 'superadmin' }, main: false });
    expect((await t.get()).status).toBe(404);
    expect(t.smartopsRequest).not.toHaveBeenCalled();
  });
  test('needs the right', async () => {
    const t = appWith({ auth: { username: 'x', role: 'planner', permissions: {} } });
    expect((await t.get()).status).toBe(403);
    expect(t.smartopsRequest).not.toHaveBeenCalled();
  });
  test('without a session goes to the JMS login page', async () => {
    expect((await appWith().get()).headers.location).toBe('/login.html');
  });
  test('says why when the person is not linked, or Smart Ops cannot be asked', async () => {
    const notLinked = Object.assign(new Error('x'), { code: 'NOT_LINKED' });
    expect((await appWith({ auth: allowed, answer: notLinked }).get()).headers.location).toBe('https://smartops.test/#jms_error=not_linked');
    expect((await appWith({ auth: allowed, answer: new Error('down') }).get()).headers.location).toBe('https://smartops.test/#jms_error=unavailable');
    expect((await appWith({ auth: allowed, configured: false }).get()).headers.location).toBe('https://smartops.test/#jms_error=unavailable');
  });
});

describe('Smart Ops client', () => {
  test('a "not allowed" answer never triggers another login; a bad token does, once', async () => {
    Object.assign(process.env, { SMARTOPS_URL: 'https://smartops.test', SMARTOPS_USER: 'u', SMARTOPS_PASS: 'p' });
    const { smartopsRequest } = require('../src/modules/erpMasters/smartopsSync');
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    let next = reply(403, { error: 'This account is limited to the integration APIs.' });
    const calls = [];
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
      calls.push(url);
      return url.endsWith('/login') ? reply(200, { token: 'tok' }) : next;
    });
    await expect(smartopsRequest('/a', { body: {} })).rejects.toThrow('403');
    expect(calls.filter((u) => u.endsWith('/login'))).toHaveLength(1);
    next = reply(403, { error: 'Invalid or expired token.' });
    await expect(smartopsRequest('/a')).rejects.toThrow('403');
    expect(calls.filter((u) => u.endsWith('/login'))).toHaveLength(2);
    spy.mockRestore();
  });
});
