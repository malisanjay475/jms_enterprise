'use strict';

jest.mock('../src/app/auth', () => ({ isAdminLike: (a) => Boolean(a && a.admin) }));

const safety = require('../src/modules/chat/chatSafety');

const MSG_ID = '11111111-1111-4111-8111-111111111111';
const CONV_ID = '22222222-2222-4222-8222-222222222222';

function setup({ blocks = [], convType = 'direct', member = true } = {}) {
  const sql = [];
  const query = jest.fn(async (text, params) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    sql.push({ text: t, params });
    if (/^SELECT LOWER\(blocker\) AS blocker FROM chat_blocks/.test(t)) {
      const [a, b] = params.map((x) => x.toLowerCase());
      return { rows: blocks.filter(([x, y]) => (x === a && y === b) || (x === b && y === a)).map(([x]) => ({ blocker: x })) };
    }
    if (/^SELECT type FROM chat_conversations/.test(t)) return { rows: [{ type: convType }] };
    if (/^SELECT username FROM chat_members/.test(t)) return { rows: [{ username: 'Ravi' }] };
    if (/^SELECT sync_id, conversation_sync_id, sender, body FROM chat_messages/.test(t)) {
      return { rows: [{ sync_id: MSG_ID, conversation_sync_id: CONV_ID, sender: 'Ravi', body: 'bad words' }] };
    }
    if (/^INSERT INTO chat_reports/.test(t)) return { rows: [{ id: '9' }] };
    if (/^SELECT username FROM users/.test(t)) return { rows: [{ username: 'boss' }, { username: 'Asha' }] };
    return { rows: [], rowCount: 1 };
  });
  const pool = { query };
  const routes = {};
  const app = {
    get: (p, h) => { routes['GET ' + p] = h; },
    post: (p, h) => { routes['POST ' + p] = h; },
    delete: (p, h) => { routes['DELETE ' + p] = h; }
  };
  const notice = jest.fn(async () => {});
  safety.registerSafetyRoutes(app, pool, {
    ready: async () => true,
    fail: (res, err) => { throw err; },
    notice,
    activeUser: async (_p, name) => (name ? name : null),
    membership: async () => (member ? { role: 'member' } : null)
  });
  const call = async (route, { body = {}, params = {}, query: q = {}, user = 'Asha', admin = false } = {}) => {
    const res = { code: 200, json(b) { this.body = b; return this; }, status(c) { this.code = c; return this; } };
    await routes[route]({ auth: { username: user, admin }, body, params, query: q }, res);
    return res;
  };
  return { pool, call, sql, notice };
}

describe('chat: block', () => {
  test('a block either way stops the one-to-one chat', async () => {
    const mine = setup({ blocks: [['asha', 'ravi']] });
    expect(await safety.blockError(mine.pool, CONV_ID, 'Asha')).toMatch(/You blocked Ravi/);
    const theirs = setup({ blocks: [['ravi', 'asha']] });
    expect(await safety.blockError(theirs.pool, CONV_ID, 'Asha')).toMatch(/cannot message or call/);
    const none = setup();
    expect(await safety.blockError(none.pool, CONV_ID, 'Asha')).toBeNull();
  });

  test('groups are never blocked', async () => {
    const { pool } = setup({ blocks: [['asha', 'ravi']], convType: 'group' });
    expect(await safety.blockError(pool, CONV_ID, 'Asha')).toBeNull();
  });

  test('block, list and unblock', async () => {
    const { call, sql } = setup();
    expect((await call('POST /api/chat/blocks', { body: { username: 'Asha' } })).code).toBe(400); // yourself
    const r = await call('POST /api/chat/blocks', { body: { username: 'Ravi' } });
    expect(r.body).toMatchObject({ ok: true, blocked: 'Ravi' });
    expect(sql.some((q) => /^INSERT INTO chat_blocks/.test(q.text) && q.params[0] === 'Asha' && q.params[1] === 'Ravi')).toBe(true);
    await call('DELETE /api/chat/blocks/:username', { params: { username: 'Ravi' } });
    expect(sql.some((q) => /^DELETE FROM chat_blocks/.test(q.text))).toBe(true);
  });
});

describe('chat: report', () => {
  test('a reported message is stored with its text, admins are told, and block is optional', async () => {
    const { call, sql, notice } = setup();
    const r = await call('POST /api/chat/report', { body: { message_sync_id: MSG_ID, reason: 'abuse', block: true } });
    expect(r.code).toBe(200);
    expect(r.body).toMatchObject({ ok: true, id: 9, blocked: true });
    const ins = sql.find((q) => /^INSERT INTO chat_reports/.test(q.text));
    expect(ins.params).toEqual(['Asha', 'Ravi', MSG_ID, CONV_ID, 'abuse', null, 'bad words']);
    expect(sql.some((q) => /^INSERT INTO chat_blocks/.test(q.text))).toBe(true);
    expect(notice).toHaveBeenCalledWith(['boss'], expect.objectContaining({ kind: 'chat_report' }));
  });

  test('needs a reason, and only messages from your own chats', async () => {
    const a = setup();
    expect((await a.call('POST /api/chat/report', { body: { username: 'Ravi', reason: 'x' } })).code).toBe(400);
    const b = setup({ member: false });
    expect((await b.call('POST /api/chat/report', { body: { message_sync_id: MSG_ID, reason: 'spam' } })).code).toBe(404);
    expect(b.sql.some((q) => /^INSERT INTO chat_reports/.test(q.text))).toBe(false);
  });

  test('only admins see and close reports', async () => {
    const { call } = setup();
    expect((await call('GET /api/chat/admin/reports')).code).toBe(403);
    expect((await call('GET /api/chat/admin/reports', { admin: true })).code).toBe(200);
    expect((await call('POST /api/chat/admin/reports/:id/close', { params: { id: '9' }, admin: true })).body).toMatchObject({ ok: true });
  });
});
