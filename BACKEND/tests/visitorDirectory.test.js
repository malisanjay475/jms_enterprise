'use strict';

const { directory } = require('../src/modules/visitors/visitorDirectory');

describe('All visitors directory', () => {
  function fixture(rows) {
    return { query: jest.fn().mockResolvedValue({ rows }) };
  }

  test('binds allowed factories, search and page offset separately from SQL', async () => {
    const counts = { total: 1001 };
    const pool = fixture([{ counts, id: 42 }]);
    const result = await directory(pool, {
      history: '1', page: '6', size: '200', q: "O'Brien", sort: 'name', dir: 'asc', factory: '9'
    }, [3, 7], 'v.id');
    const [sql, values] = pool.query.mock.calls[0];
    expect(values[0]).toEqual([3, 7]);
    expect(values).toContain("%O'Brien%");
    expect(values).toContain('9');
    expect(values.at(-1)).toBe(1000);
    expect(sql).toContain('v.factory_id = ANY($1::int[])');
    expect(sql).toContain('ORDER BY sort_value ASC NULLS LAST,id ASC LIMIT 200');
    expect(sql).not.toContain("O'Brien");
    expect(result).toEqual({ counts, page: 6, size: 200, rows: [{ id: 42 }] });
  });

  test('keeps counts for empty pages and restricts sort and size', async () => {
    const pool = fixture([{ counts: { total: 0 }, id: null }]);
    const result = await directory(pool, {
      page: '-1', size: '99999', sort: 'untrusted_column', dir: 'invalid', status: 'overdue'
    }, [], 'v.id');
    const [sql, values] = pool.query.mock.calls[0];
    expect(sql).not.toContain('untrusted_column');
    expect(sql).toContain('v.visit_date BETWEEN');
    expect(sql).toContain('WHERE overdue');
    expect(values[0]).toEqual([]);
    expect(result).toEqual({ counts: { total: 0 }, page: 1, size: 50, rows: [] });
  });
});
