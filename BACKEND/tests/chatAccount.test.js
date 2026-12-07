'use strict';

const bcrypt = require('bcryptjs');

jest.mock('../src/modules/chat/chatSync', () => ({ isLocal: () => false }));
jest.mock('../src/modules/chat/chatSecure', () => ({ signOutAll: jest.fn(async () => 2) }));
jest.mock('../src/modules/chat/chatProfiles', () => ({
  createProfileOps: () => ({ removePhoto: jest.fn(async () => ({})) })
}));
jest.mock('../src/app/loginLockout', () => ({
  checkBruteForce: () => null, recordLoginFailure: jest.fn(), clearLoginFailures: jest.fn()
}));

const chatSecure = require('../src/modules/chat/chatSecure');
const { registerAccountRoutes } = require('../src/modules/chat/chatAccount');

function setup(user) {
  const sql = [];
  const query = jest.fn(async (text, params) => {
    sql.push({ text: String(text).replace(/\s+/g, ' ').trim(), params });
    if (/FROM users\s+WHERE LOWER\(username\) = LOWER\(\$1\) AND COALESCE\(is_active/.test(text)) return { rows: user ? [user] : [] };
    if (/SELECT username FROM users/.test(text)) return { rows: [{ username: 'boss' }, { username: user ? user.username : 'x' }] };
    if (/UPDATE chat_messages/.test(text)) return { rows: [], rowCount: 7 };
    return { rows: [], rowCount: 0 };
  });
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const routes = {};
  const app = { post: (p, h) => { routes[p] = h; } };
  const notice = jest.fn(async () => {});
  registerAccountRoutes(app, pool, { ready: async () => true, fail: (res, err) => { throw err; }, notice, uploadRoot: '/tmp' });
  const call = async (body) => {
    const res = { code: 200, json(b) { this.body = b; return this; }, status(c) { this.code = c; return this; } };
    await routes['/api/chat/account/delete']({ auth: { username: user ? user.username : 'nobody' }, body, ip: '1.2.3.4' }, res);
    return res;
  };
  return { call, sql, notice };
}

describe('chat: delete my account', () => {
  let hash;
  beforeAll(async () => { hash = await bcrypt.hash('secret1', 4); });

  test('wrong or missing password changes nothing', async () => {
    const { call, sql } = setup({ id: 5, username: 'Ravi', password: hash, role_code: 'chat_user' });
    expect((await call({})).code).toBe(400);
    expect((await call({ password: 'nope' })).code).toBe(401);
    expect(sql.some((q) => /^UPDATE/.test(q.text))).toBe(false);
  });

  test('a chat-only account is deleted: user off, messages emptied, phones signed out', async () => {
    const { call, sql, notice } = setup({ id: 5, username: 'Ravi', password: hash, role_code: 'chat_user' });
    const res = await call({ password: 'secret1' });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ ok: true, deleted: true });
    const texts = sql.map((q) => q.text);
    expect(texts.some((t) => /UPDATE users SET is_active = FALSE, password = NULL/.test(t))).toBe(true);
    expect(texts.some((t) => /UPDATE chat_messages SET body = '', meta = NULL, purged_at = NOW\(\)/.test(t))).toBe(true);
    expect(texts.some((t) => /UPDATE chat_signups SET name = '\(deleted\)'/.test(t))).toBe(true);
    expect(texts.some((t) => /DELETE FROM chat_fcm_devices/.test(t))).toBe(true);
    const log = sql.find((q) => /INSERT INTO chat_account_deletions/.test(q.text));
    expect(log.params).toEqual(['Ravi', 'chat_user', 7]);
    expect(chatSecure.signOutAll).toHaveBeenCalledWith(expect.anything(), 'Ravi');
    expect(notice).not.toHaveBeenCalled();
  });

  test('a JMS work login is not deleted: admins get a request', async () => {
    const { call, sql, notice } = setup({ id: 9, username: 'Supervisor1', password: hash, role_code: 'supervisor' });
    const res = await call({ password: 'secret1' });
    expect(res.body).toMatchObject({ ok: true, requested: true });
    expect(sql.some((q) => /UPDATE users|UPDATE chat_messages/.test(q.text))).toBe(false);
    expect(sql.find((q) => /INSERT INTO chat_account_deletions/.test(q.text)).text).toMatch(/'requested'/);
    expect(notice).toHaveBeenCalledWith(['boss'], expect.objectContaining({ kind: 'account_delete' }));
  });
});
