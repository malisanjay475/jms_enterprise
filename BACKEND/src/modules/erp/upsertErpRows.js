'use strict';

/**
 * Save one ERP feed into its store table, touching only rows that really changed.
 *
 * The ERP re-sends ~20,900 JR detail rows on almost every call although only a few
 * hundred differ (25-Dec-2026). Stamping all of them updated_at = now() made every
 * LOCAL server pull the whole set again in every sync cycle, about 50 times an hour.
 *
 * tuples: [row_key, ...one value per column], row_key unique within the feed.
 * Runs on the caller's client, inside the caller's transaction.
 */
async function upsertErpRows(client, { table, columns, tuples }) {
  if (!tuples.length) return { inserted: 0, updated: 0, unchanged: 0 };
  const colList = columns.map((c) => `"${c}"`).join(', ');
  const updates = columns.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ');
  const stored = columns.map((c) => `${table}."${c}"`).join(', ');
  const incoming = columns.map((c) => `EXCLUDED."${c}"`).join(', ');
  const perRow = columns.length + 1; // +1 for row_key

  // Chunked multi-row INSERTs: Postgres caps a statement at 65535 bound params.
  const CHUNK = Math.max(1, Math.min(500, Math.floor(60000 / perRow)));
  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < tuples.length; i += CHUNK) {
    const slice = tuples.slice(i, i + CHUNK);
    const valuesSql = slice.map((_, rowIdx) => {
      const base = rowIdx * perRow;
      const ph = Array.from({ length: perRow }, (_v, j) => `$${base + j + 1}`);
      return `(${ph.join(', ')}, now(), now())`;
    }).join(', ');
    // Unchanged rows fail the WHERE, so they are neither written nor returned.
    const out = await client.query(`
      INSERT INTO ${table} (row_key, ${colList}, synced_at, updated_at)
      VALUES ${valuesSql}
      ON CONFLICT (row_key) DO UPDATE SET ${updates}, synced_at = now(), updated_at = now()
      WHERE (${stored}) IS DISTINCT FROM (${incoming})
      RETURNING (xmax = 0) AS inserted
    `, slice.flat());
    for (const row of out.rows) { if (row.inserted) inserted++; else updated++; }
  }

  // max(synced_at) is shown as "ERP data last fetched" (and warns after 24 h), on LOCAL
  // servers too. When nothing changed, stamp a single row so that time stays right.
  if (inserted + updated === 0) {
    await client.query(`UPDATE ${table} SET synced_at = now(), updated_at = now() WHERE row_key = $1`, [tuples[0][0]]);
  }
  return { inserted, updated, unchanged: tuples.length - inserted - updated };
}

module.exports = { upsertErpRows };
