'use strict';

const core = require('../src/modules/connect/connectCore');
const accessEngine = require('../src/modules/access/accessEngine');

describe('JMS Connect meeting codes', () => {
  test('makeCode gives abc-defg-hij codes without the letter l', () => {
    for (let i = 0; i < 200; i++) {
      const c = core.makeCode();
      expect(c).toMatch(core.CODE_RE);
      expect(c).not.toMatch(/l/);
    }
  });

  test('normCode accepts typed codes, spaces, capitals and full links', () => {
    expect(core.normCode('abc-defg-hij')).toBe('abc-defg-hij');
    expect(core.normCode('ABC DEFG HIJ')).toBe('abc-defg-hij');
    expect(core.normCode('abcdefghij')).toBe('abc-defg-hij');
    expect(core.normCode('https://jmsocean.cloud/connect.html?m=abc-defg-hij')).toBe('abc-defg-hij');
    expect(core.normCode('abc-defg')).toBe('');
    expect(core.normCode('')).toBe('');
    expect(core.normCode(null)).toBe('');
  });

  test('clean drops control characters and trims', () => {
    expect(core.clean('  a\u0000b \n c  ')).toBe('a b c');
    expect(core.clean('x'.repeat(300), 10)).toHaveLength(10);
  });
});

describe('JMS Connect rights', () => {
  test('everyone may host by default; the log of all meetings is admin only', () => {
    const operator = { username: 'ravi', role: 'operator', permissions: {} };
    const admin = { username: 'asha', role: 'admin', permissions: {} };
    expect(accessEngine.hasRight(operator, 'connect.host')).toBe(true);
    expect(accessEngine.hasRight(operator, 'connect.view_all')).toBe(false);
    expect(accessEngine.hasRight(admin, 'connect.view_all')).toBe(true);
  });

  test('a person can be stopped from hosting in User Access Center', () => {
    const blocked = { username: 'meena', role: 'planner', permissions: { __rights: { 'connect.host': false } } };
    expect(accessEngine.hasRight(blocked, 'connect.host')).toBe(false);
  });
});

describe('JMS Connect join rules', () => {
  const pool = (invited) => ({ query: jest.fn().mockResolvedValue({ rows: invited ? [{ 1: 1 }] : [] }) });

  test('open meetings: anyone signed in with the link', async () => {
    expect(await core.mayJoin(pool(false), { id: 'm', host: 'ravi', access: 'jms' }, 'meena', false)).toBe(true);
  });

  test('invited-only meetings: host, invited people and log viewers', async () => {
    const m = { id: 'm', host: 'Ravi', access: 'invited' };
    expect(await core.mayJoin(pool(false), m, 'ravi', false)).toBe(true);
    expect(await core.mayJoin(pool(false), m, 'meena', false)).toBe(false);
    expect(await core.mayJoin(pool(true), m, 'asha', false)).toBe(true);
    expect(await core.mayJoin(pool(false), m, 'boss', true)).toBe(true);
  });
});
