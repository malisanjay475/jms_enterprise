'use strict';

/**
 * Store Stock locations: the racks, shelves and floor places of one factory.
 *
 * Every entry says where the material went to or was taken from (store_moves.location_id =
 * store_locations.sync_id). Entries made before a factory had locations have none; their stock
 * shows as "No location" until it is moved. A factory without any location works as before.
 *
 * Moving stock is one slip (SM-...) of two count rows, minus at one place and plus at the other:
 * the total never changes, and servers that do not know locations yet still add up correctly.
 */

const core = require('./storeCore');

const { HttpError, bad, clean } = core;
const NONE = 'No location';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLS = 'sync_id AS id, factory_id, name, active';
const list = async (db, ids) => (await db.query(`SELECT ${COLS} FROM store_locations WHERE factory_id = ANY($1) ORDER BY factory_id, name`, [ids])).rows
  // Rack 2 before Rack 10
  .sort((a, b) => a.factory_id - b.factory_id || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));

/** The names typed in one box: "Rack A-1, Rack A-2". */
function readNames(v) {
  const seen = new Set();
  const names = String(v == null ? '' : v).split(/[,;\n]/).map((s) => clean(s, 60)).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  if (!names.length) throw bad('Enter the name of the location.');
  if (names.length > 100) throw bad('At most 100 locations at one time.');
  names.forEach((s) => {
    if (s.length > 30) throw bad(`${s.slice(0, 30)}: at most 30 letters.`);
    if (s.toLowerCase() === NONE.toLowerCase()) throw bad(`Choose another name than "${NONE}".`);
  });
  return names;
}

/** The locations of one factory, for checking an entry. */
async function book(db, factory) {
  const rows = await list(db, [factory]);
  const byId = new Map(rows.map((l) => [l.id, l]));
  return {
    used: rows.some((l) => l.active),
    name: (id) => (id ? (byId.get(id) || {}).name || 'Unknown location' : NONE),
    /** undefined = the page or app does not know locations; null = "No location". */
    read(v) {
      if (v === undefined || v === null) return undefined;
      const id = String(v).trim().toLowerCase();
      if (!id) return null;
      if (!UUID_RE.test(id) || !byId.has(id)) throw bad('The location was not found. Refresh and choose it again.');
      return id;
    },
    active: (id) => !!(byId.get(id) || {}).active
  };
}

/**
 * Saving stock holds the locations of the factory as they are; switching one off waits for every
 * save that has begun, and the saves after it see it switched off. Take it before the item locks.
 */
const holdKey = (factory) => [`store_locations:${factory}`];
const hold = (db, factory) => db.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', holdKey(factory));
const holdAlone = (db, factory) => db.query('SELECT pg_advisory_xact_lock(hashtext($1))', holdKey(factory));

/** Stock of one item in a factory: all of it, and what lies in one place (null = no location). */
async function stockAt(db, factory, item, place) {
  const { rows: [r] } = await db.query(
    `SELECT COALESCE(SUM(qty), 0) AS total, COALESCE(SUM(qty) FILTER (WHERE location_id IS NOT DISTINCT FROM $3::uuid), 0) AS here
       FROM store_moves WHERE factory_id = $1 AND item_id = $2 AND voided_at IS NULL`, [factory, item, place || null]);
  return { total: Number(r.total), here: Number(r.here) };
}

/**
 * Where a line of a new entry goes. Returns { place, stock }: stock is what an outward may take
 * and what a count is compared with.
 */
async function placeOf(db, b, factory, type, line, code) {
  if (!b.used) return { place: null, stock: (await stockAt(db, factory, line.item_id, null)).total };
  const miss = () => bad(`${code}: choose the location.${line.place === undefined ? ' If you can not see it, refresh the page or update the JMS Store app.' : ''}`);
  if (line.place === undefined) throw miss();
  if (type !== 'OUT' && line.place && !b.active(line.place)) throw bad(`${b.name(line.place)} is switched off. Choose another location.`);
  const s = await stockAt(db, factory, line.item_id, line.place);
  // material without a location can be issued, counted or moved until it is gone, never added
  if (!line.place && (type === 'IN' || s.here === 0)) throw miss();
  return { place: line.place, stock: type === 'OUT' ? core.round3(Math.min(s.here, s.total)) : s.here };
}

function register(app, pool, { route, need, factoryFor, inTx, itemOf, idOf, lock }) {
  /** Add ({ name } can hold several, with commas) or change ({ id, name, active }). */
  app.post('/api/store/locations', route(async (req, a) => {
    need(a, 'location');
    const b = req.body || {};
    const factory = factoryFor(a, b.factory_id);
    const names = readNames(b.name);
    if (b.id && names.length > 1) throw bad('A comma is not allowed in the name.');
    return inTx(async (db) => {
      await holdAlone(db, factory);
      const have = await list(db, [factory]);
      const same = (n) => have.find((l) => l.name.toLowerCase() === n.toLowerCase() && l.id !== String(b.id || '').toLowerCase());
      const twin = names.map(same).find(Boolean);
      if (twin) throw new HttpError(409, `${twin.name} is already there${twin.active ? '' : ', switched off. Switch it on instead'}.`);
      if (!b.id) {
        for (const n of names) {
          // the same name added on the main and on the factory server while offline becomes one location
          await db.query(
            `INSERT INTO store_locations (sync_id, factory_id, name, created_by, updated_by)
               SELECT CASE WHEN EXISTS (SELECT 1 FROM store_locations WHERE sync_id = k.id) THEN gen_random_uuid() ELSE k.id END, $1, $2, $3, $3
                 FROM (SELECT md5('store_location|' || $1::int || '|' || LOWER($2::text))::uuid AS id) k`, [factory, n, a.username]);
        }
        return { added: names.length };
      }
      const old = have.find((l) => l.id === String(b.id).toLowerCase());
      if (!old) throw new HttpError(404, 'Location not found.');
      const active = b.active !== false;
      if (old.active && !active) {
        const { rows } = await db.query(
          `SELECT i.item_code, SUM(m.qty)::float8 AS qty, i.uom FROM store_moves m JOIN store_items i ON i.id = m.item_id
            WHERE m.factory_id = $1 AND m.location_id = $2 AND m.voided_at IS NULL GROUP BY i.id HAVING SUM(m.qty) <> 0 ORDER BY i.item_code`, [factory, old.id]);
        if (rows.length) throw new HttpError(409, `${old.name} still has stock: ${rows.slice(0, 3).map((r) => `${r.item_code} ${r.qty} ${r.uom}`).join(', ')}${rows.length > 3 ? ` and ${rows.length - 3} more items` : ''}. Move it first.`);
      }
      await db.query('UPDATE store_locations SET name = $2, active = $3, updated_by = $4, updated_at = NOW() WHERE sync_id = $1', [old.id, names[0], active, a.username]);
      return { changed: 1 };
    });
  }));

  /** Move stock of one item to another location: { sync_id, factory_id, item_id, qty, from, to, note }; '' = no location. */
  app.post('/api/store/transfer', route(async (req, a) => {
    need(a, 'inward', 'outward', 'adjust');
    const b = req.body || {};
    const factory = factoryFor(a, b.factory_id);
    if (!UUID_RE.test(String(b.sync_id))) throw bad('Refresh the page and try again.');
    const qty = core.readQty(b.qty);
    const item = idOf(b.item_id);
    return inTx(async (db) => {
      await hold(db, factory);
      await lock(db, factory, item);
      const { rows: [done] } = await db.query('SELECT slip_no FROM store_moves WHERE sync_id = $1', [b.sync_id]);
      if (done) return { slip_no: done.slip_no, already: true };
      const x = await itemOf(db, item);
      const bk = await book(db, factory);
      const from = bk.read(b.from), to = bk.read(b.to);
      if (from === undefined) throw bad('Choose where it is now.');
      if (!to) throw bad('Choose where it goes.');
      if (from === to) throw bad('Choose two different locations.');
      if (!bk.active(to)) throw bad(`${bk.name(to)} is switched off. Choose another location.`);
      const s = await stockAt(db, factory, item, from);
      if (qty > s.here) throw new HttpError(409, `${x.item_code}: only ${Math.max(0, s.here)} ${x.uom} in ${bk.name(from)}, ${qty} asked.`);
      const slip = await core.nextSlip(db, 'MOVE');
      await db.query(
        `INSERT INTO store_moves (sync_id, slip_no, factory_id, item_id, move_type, qty, move_date, party, note, created_by, location_id)
         VALUES ($1::uuid, $2, $3, $4, 'COUNT', -($5::numeric), $6, $7, $9, $10, $11::uuid), (md5($1::text || ':to')::uuid, $2, $3, $4, 'COUNT', $5::numeric, $6, $8, $9, $10, $12::uuid)`,
        [String(b.sync_id).toLowerCase(), slip, factory, item, qty, core.istToday(), `Moved to ${bk.name(to)}`, `Moved from ${bk.name(from)}`, clean(b.note, 300), a.username, from, to]);
      return { slip_no: slip };
    });
  }));
}

module.exports = { NONE, list, book, hold, stockAt, placeOf, readNames, register };
