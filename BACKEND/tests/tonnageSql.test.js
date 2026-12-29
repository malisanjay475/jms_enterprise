'use strict';

const { buildTonnagePerEntryCte } = require('../src/modules/dpr/tonnageSql');

const finalSelect = (sql) => sql.slice(sql.indexOf('per_entry AS'));

describe('tonnage report per-entry SQL', () => {
  const sql = buildTonnagePerEntryCte({
    truncUnit: 'day',
    split: true,
    factoryCond: ' AND (h.factory_id = $3 OR h.factory_id IS NULL)',
    shiftCond: ' AND h.shift = $4'
  });

  test('entries are never joined straight to plan_board or moulds', () => {
    expect(finalSelect(sql)).not.toMatch(/plan_board|JOIN moulds/);
  });

  test('both weight lookups give one row per key', () => {
    expect(sql).toMatch(/DISTINCT ON \(k\.fid, k\.mould_no\)/);
    expect(sql).toMatch(/DISTINCT ON \(p\.fid, p\.plan_id\)/);
  });

  test("another factory's plan with the same id is ignored", () => {
    expect(sql).toMatch(/p\.factory_id = p\.fid OR p\.factory_id IS NULL/);
  });

  test('keeps the factory and shift filters, and shift only when split', () => {
    expect(sql).toContain('h.factory_id = $3');
    expect(sql).toContain('h.shift = $4');
    expect(finalSelect(sql)).toContain('e.shift AS shift');
    expect(finalSelect(buildTonnagePerEntryCte({ truncUnit: 'month' }))).not.toContain('e.shift');
  });

  test('refuses an unknown period', () => {
    expect(() => buildTonnagePerEntryCte({ truncUnit: "day'; --" })).toThrow();
  });
});
