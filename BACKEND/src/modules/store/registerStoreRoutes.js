'use strict';

/**
 * Store Stock: /api/store/* behind PUBLIC/store_stock.html. Tables and rules: storeCore.js.
 * Every request needs a verified session (routeGuards.js) and one of the store.* rights; a
 * person sees only the factories they have. The item master is changed on MAIN only.
 */

const multer = require('multer');
const core = require('./storeCore');
const importer = require('./storeImport');
const orders = require('./storeOrders');
const printer = require('./storePrinter');
const places = require('./storeLocations');
const access = require('../access/accessEngine');
const { FACTORY_IDS_SQL } = require('../invoices/invoiceNotify');
const { sendServerError } = require('../../app/httpErrors');

const { HttpError, bad, forbidden, clean, codeOf, TYPES } = core;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 200;
const MAX_LABELS = 200;
const PAGE = 200;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 } });

const n = (v) => (v == null ? null : Number(v));
// An OR often gets its job card days later: an entry saved without one shows it as soon as there is exactly one
const JC_NOW = `(CASE WHEN m.job_card_no <> '' OR m.or_jr_no = '' THEN m.job_card_no ELSE COALESCE((SELECT MAX(TRIM(r.job_card_no)) FROM or_jr_report r
  WHERE TRIM(r.or_jr_no) = m.or_jr_no AND COALESCE(r.is_deleted, FALSE) = FALSE AND TRIM(COALESCE(r.job_card_no, '')) <> ''
  HAVING COUNT(DISTINCT TRIM(r.job_card_no)) = 1), '') END)`;
const MOVE_COLS = `m.id, m.slip_no, m.factory_id, m.item_id, m.move_type, m.qty::float8 AS qty, m.counted_qty::float8 AS counted_qty,
  to_char(m.move_date, 'YYYY-MM-DD') AS move_date, m.party, m.ref_no, m.order_no, m.person, m.note, m.scanned,
  m.or_jr_no, ${JC_NOW} AS job_card_no, m.product_code, m.product_name, m.client_name, m.label_no,
  m.location_id, COALESCE((SELECT x.name FROM store_locations x WHERE x.sync_id = m.location_id), '') AS location, m.slip_no LIKE 'SM-%' AS transfer,
  (SELECT COUNT(*) FROM store_labels l WHERE l.move_sync_id = m.sync_id)::int AS labels,
  m.voided_at, m.voided_by, m.void_reason, m.created_by, m.created_at`;
const ITEM_COLS = `i.id, i.item_code, i.alt_codes, i.temp_code, i.name, i.category, i.box_type, i.ply, i.uom, i.size_l::float8 AS size_l,
  i.size_w::float8 AS size_w, i.size_h::float8 AS size_h, i.size_unit, i.weight_kg::float8 AS weight_kg, i.vendor1, i.vendor2,
  i.monthly_qty::float8 AS monthly_qty, i.active`;

function registerStoreRoutes(app, pool) {
  core.ensureSchema(pool).catch((err) => console.warn('[store] schema:', err.message));

  async function inTx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally { client.release(); }
  }

  async function actorOf(req) {
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await core.ensureSchema(pool);
    const { rows: [u] } = await pool.query(
      `SELECT u.username, u.role_code, u.permissions, ${FACTORY_IDS_SQL} AS factory_ids
         FROM users u WHERE LOWER(u.username) = LOWER($1) AND COALESCE(u.is_active, TRUE) LIMIT 1`, [username]
    );
    if (!u) throw new HttpError(401, 'Please sign in again');
    const rights = {};
    Object.entries(core.RIGHTS).forEach(([k, key]) => { rights[k] = access.hasRight(u, key); });
    // A factory server holds its own factory only
    const ids = core.isLocal() ? u.factory_ids.filter((id) => id === core.localFactoryId()) : u.factory_ids;
    const a = { username: u.username, factory_ids: ids, rights };
    if (!core.mayOpen(a)) throw forbidden('You have no Store Stock right yet. Ask the administrator to give it in User Management.');
    return a;
  }
  const route = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      const out = await fn(req, a, res);
      if (out !== undefined) { res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true, ...out }); }
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof HttpError) { res.status(err.status).json({ ok: false, error: err.message }); return; }
      sendServerError(res, err);
    }
  };
  const need = (a, ...rights) => { if (!rights.some((r) => a.rights[r])) throw forbidden(); };
  const mainOnly = () => { if (core.isLocal()) throw new HttpError(409, 'Items are changed on the main JMS server. The change comes here with the next sync.'); };
  function factoryFor(a, v) {
    const id = Number(v || (a.factory_ids.length === 1 ? a.factory_ids[0] : 0));
    if (!id) throw bad('Choose the factory.');
    if (!a.factory_ids.includes(id)) throw forbidden('This factory is not in your access.');
    return id;
  }
  const scope = (a, v) => (v ? [factoryFor(a, v)] : a.factory_ids);
  const idOf = (v) => { if (!/^\d{1,9}$/.test(String(v))) throw bad('Wrong number.'); return Number(v); };
  function period(q, days = 30) {
    const to = q.to ? String(q.to) : core.istToday();
    const from = q.from ? String(q.from) : core.addDays(to, 1 - days);
    if (!core.isDay(from) || !core.isDay(to) || from > to) throw bad('The dates are not correct.');
    return { from, to };
  }
  async function itemOf(db, id) {
    const { rows: [x] } = await db.query('SELECT * FROM store_items WHERE id = $1', [idOf(id)]);
    if (!x) throw new HttpError(404, 'Item not found.');
    return x;
  }
  const lock = (db, factory, item) => db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`store:${factory}:${item}`]);
  places.register(app, pool, { route, need, factoryFor, inTx, itemOf, idOf, lock });

  // ---------------- reading ----------------
  app.get('/api/store/me', route(async (req, a) => {
    const { rows } = await pool.query('SELECT id, name FROM factories WHERE id = ANY($1) ORDER BY id', [a.factory_ids]);
    const pre = await orders.prefixes(pool, a.factory_ids);
    rows.forEach((f) => { f.or_prefix = (pre.get(f.id) || {}).prefix || ''; });
    return { me: { username: a.username, rights: a.rights }, factories: rows, local: core.isLocal(), direct: printer.here(), today: core.istToday(), back_days: core.BACK_DAYS };
  }));

  /** Changes with every entry, item, minimum and location, also when an older row comes in with the sync. */
  async function stampOf(ids) {
    const of = (t, more = '') => `(SELECT COUNT(*) || ':' || COALESCE(SUM(EXTRACT(EPOCH FROM updated_at)), 0)::text FROM ${t} ${more})`;
    const F = 'WHERE factory_id = ANY($1)';
    const { rows: [r] } = await pool.query(`SELECT md5(concat_ws('|', $1::int[]::text, $2::text, ${of('store_moves', F)}, ${of('store_places', F)}, ${of('store_locations', F)}, ${of('store_items')})) AS s`, [ids, core.istToday()]);
    return r.s;
  }
  /**
   * Every item with its stock: the page searches, filters and scans inside this list.
   * split: where it lies, [{ f: factory, l: location or null, q }].
   */
  async function stockRows(ids) {
    const { rows } = await pool.query(
      `SELECT ${ITEM_COLS}, COALESCE(s.stock, 0)::float8 AS stock, COALESCE(s.entries, 0)::int AS entries,
              COALESCE(s.used30, 0)::float8 AS used30, to_char(s.last_day, 'YYYY-MM-DD') AS last_day,
              COALESCE(pl.name, p.bin) AS bin, p.location_id AS place_id, p.min_qty::float8 AS min_qty, COALESCE(w.split, '[]'::json) AS split,
              ARRAY(SELECT DISTINCT TRIM(COALESCE(x->>'code', '') || ' ' || COALESCE(x->>'name', '')) FROM jsonb_array_elements(i.products) x) AS used_for
         FROM store_items i
         LEFT JOIN (SELECT item_id, SUM(qty) AS stock, COUNT(*) AS entries, MAX(move_date) AS last_day,
                           SUM(-qty) FILTER (WHERE move_type = 'OUT' AND move_date > $2::date - 30) AS used30
                      FROM store_moves WHERE factory_id = ANY($1) AND voided_at IS NULL GROUP BY item_id) s ON s.item_id = i.id
         LEFT JOIN (SELECT item_id, json_agg(json_build_object('f', factory_id, 'l', location_id, 'q', q) ORDER BY factory_id, q DESC) AS split
                      FROM (SELECT item_id, factory_id, location_id, SUM(qty)::float8 AS q FROM store_moves
                             WHERE factory_id = ANY($1) AND voided_at IS NULL GROUP BY 1, 2, 3 HAVING SUM(qty) <> 0) x GROUP BY item_id) w ON w.item_id = i.id
         LEFT JOIN store_places p ON p.item_id = i.id AND p.factory_id = $3
         LEFT JOIN store_locations pl ON pl.sync_id = p.location_id
        WHERE i.active OR COALESCE(s.stock, 0) <> 0
        ORDER BY i.item_code`, [ids, core.istToday(), ids.length === 1 ? ids[0] : 0]
    );
    return rows;
  }
  /** since: the stamp of the last answer. Screens that stay open ask every few seconds and get { same: true } when nothing changed. */
  app.get('/api/store/stock', route(async (req, a) => {
    const ids = scope(a, req.query.factory);
    const stamp = await stampOf(ids);
    if (req.query.since && req.query.since === stamp) return { same: true, stamp };
    const [rows, locations] = await Promise.all([stockRows(ids), places.list(pool, ids)]);
    return { rows, locations, stamp };
  }));

  app.get('/api/store/items/:id', route(async (req, a) => {
    const item = await itemOf(pool, req.params.id);
    const ids = scope(a, req.query.factory);
    const [{ rows: at }, { rows: moves }] = await Promise.all([
      pool.query(
        `SELECT f.id AS factory_id, f.name, COALESCE(l.name, p.bin, '') AS bin, p.location_id AS place_id,
                COALESCE((SELECT json_agg(json_build_object('l', w.l, 'name', w.name, 'q', w.q) ORDER BY w.q DESC) FROM
                  (SELECT m.location_id AS l, COALESCE(MAX(x.name), $3) AS name, SUM(m.qty)::float8 AS q FROM store_moves m LEFT JOIN store_locations x ON x.sync_id = m.location_id
                    WHERE m.factory_id = f.id AND m.item_id = $1 AND m.voided_at IS NULL GROUP BY m.location_id HAVING SUM(m.qty) <> 0) w), '[]'::json) AS split,
                p.min_qty::float8 AS min_qty,
                COALESCE((SELECT SUM(qty) FROM store_moves m WHERE m.factory_id = f.id AND m.item_id = $1 AND m.voided_at IS NULL), 0)::float8 AS stock
           FROM factories f LEFT JOIN store_places p ON p.factory_id = f.id AND p.item_id = $1
                LEFT JOIN store_locations l ON l.sync_id = p.location_id
          WHERE f.id = ANY($2) ORDER BY f.id`, [item.id, a.factory_ids, places.NONE]),
      // the balance after each entry, per factory, in the order the entries were made
      pool.query(
        `SELECT * FROM (
           SELECT ${MOVE_COLS}, SUM(CASE WHEN m.voided_at IS NULL THEN m.qty ELSE 0 END)
                    OVER (PARTITION BY m.factory_id ORDER BY m.created_at, m.id)::float8 AS balance
             FROM store_moves m WHERE m.item_id = $1 AND m.factory_id = ANY($2)) x
          ORDER BY created_at DESC, id DESC LIMIT 300`, [item.id, ids])
    ]);
    ['size_l', 'size_w', 'size_h', 'weight_kg', 'deckle', 'monthly_qty'].forEach((k) => { item[k] = n(item[k]); });
    return { item, places: at, moves: moves.map((m) => ({ ...m, can_void: core.mayVoid(a, m) })) };
  }));

  function moveQuery(req, a) {
    const q = req.query;
    const { from, to } = period(q);
    const p = [scope(a, q.factory), from, to];
    const where = ['m.factory_id = ANY($1)', 'm.move_date BETWEEN $2 AND $3'];
    const add = (sql, v) => { p.push(v); where.push(sql.replace(/\?/g, `$${p.length}`)); };
    if (q.type) { if (!TYPES[q.type]) throw bad('Wrong type.'); add('m.move_type = ?', q.type); }
    if (q.item) add('m.item_id = ?', idOf(q.item));
    if (q.q) {
      add(`(i.item_code ILIKE ? OR i.name ILIKE ? OR m.slip_no ILIKE ? OR m.party ILIKE ? OR m.ref_no ILIKE ? OR m.order_no ILIKE ?
        OR m.or_jr_no ILIKE ? OR m.job_card_no ILIKE ? OR m.product_name ILIKE ? OR m.label_no ILIKE ? OR (SELECT x.name FROM store_locations x WHERE x.sync_id = m.location_id) ILIKE ? OR m.person ILIKE ? OR m.created_by ILIKE ?)`, `%${clean(q.q, 80).replace(/[\\%_]/g, '\\$&')}%`);
    }
    return { where: where.join(' AND '), p, from, to };
  }
  const MOVE_FROM = 'FROM store_moves m JOIN store_items i ON i.id = m.item_id';

  app.get('/api/store/moves', route(async (req, a) => {
    const { where, p } = moveQuery(req, a);
    const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 1e6);
    const [{ rows }, { rows: [t] }] = await Promise.all([
      pool.query(`SELECT ${MOVE_COLS}, i.item_code, i.name, i.uom ${MOVE_FROM} WHERE ${where} ORDER BY m.id DESC LIMIT ${PAGE} OFFSET ${offset}`, p),
      pool.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(m.qty) FILTER (WHERE m.move_type = 'IN' AND m.voided_at IS NULL), 0)::float8 AS qty_in,
          COALESCE(SUM(-m.qty) FILTER (WHERE m.move_type = 'OUT' AND m.voided_at IS NULL), 0)::float8 AS qty_out ${MOVE_FROM} WHERE ${where}`, p)
    ]);
    return { rows: rows.map((m) => ({ ...m, can_void: core.mayVoid(a, m) })), total: t, page: PAGE };
  }));

  /** Day by day in and out, the most issued items and where they went. */
  app.get('/api/store/summary', route(async (req, a) => {
    const { from, to } = period(req.query);
    if (from < core.addDays(to, -366)) throw bad('Choose at most one year.');
    const p = [scope(a, req.query.factory), from, to];
    const W = 'm.factory_id = ANY($1) AND m.move_date BETWEEN $2 AND $3 AND m.voided_at IS NULL';
    const [days, top, party] = await Promise.all([
      pool.query(`SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(SUM(m.qty) FILTER (WHERE m.move_type = 'IN'), 0)::float8 AS qty_in,
          COALESCE(SUM(-m.qty) FILTER (WHERE m.move_type = 'OUT'), 0)::float8 AS qty_out
          FROM generate_series($2::date, $3::date, '1 day') d LEFT JOIN store_moves m ON m.move_date = d::date AND ${W} GROUP BY d ORDER BY d`, p),
      pool.query(`SELECT i.id, i.item_code, i.name, SUM(-m.qty)::float8 AS qty ${MOVE_FROM} WHERE ${W} AND m.move_type = 'OUT' GROUP BY i.id ORDER BY qty DESC LIMIT 10`, p),
      pool.query(`SELECT m.move_type, COALESCE(NULLIF(m.party, ''), 'Not written') AS party, SUM(ABS(m.qty))::float8 AS qty FROM store_moves m
          WHERE ${W} AND m.move_type <> 'COUNT' GROUP BY 1, 2 ORDER BY qty DESC`, p)
    ]);
    return { from, to, days: days.rows, top: top.rows, party: party.rows };
  }));

  /** Opening, inward, outward, corrections and closing stock per item. */
  async function statement(ids, from, to) {
    const { rows } = await pool.query(
      `SELECT i.id, i.item_code, i.name, i.uom, i.box_type, i.weight_kg::float8 AS weight_kg, s.opening::float8 AS opening, s.qty_in::float8 AS qty_in,
              s.qty_out::float8 AS qty_out, s.adj::float8 AS adj, s.closing::float8 AS closing
         FROM (SELECT item_id, COALESCE(SUM(qty) FILTER (WHERE move_date < $2), 0) AS opening,
                 COALESCE(SUM(qty) FILTER (WHERE move_date >= $2 AND move_type = 'IN'), 0) AS qty_in,
                 COALESCE(SUM(-qty) FILTER (WHERE move_date >= $2 AND move_type = 'OUT'), 0) AS qty_out,
                 COALESCE(SUM(qty) FILTER (WHERE move_date >= $2 AND move_type = 'COUNT'), 0) AS adj, SUM(qty) AS closing
                 FROM store_moves WHERE factory_id = ANY($1) AND move_date <= $3 AND voided_at IS NULL GROUP BY item_id) s
         JOIN store_items i ON i.id = s.item_id ORDER BY i.item_code`, [ids, from, to]
    );
    return rows;
  }
  app.get('/api/store/statement', route(async (req, a) => {
    const { from, to } = period(req.query);
    return { from, to, rows: await statement(scope(a, req.query.factory), from, to) };
  }));

  // ---------------- Excel ----------------
  async function sendSheet(res, title, cols, rows) {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map(([header, width, , numFmt]) => ({ header, width, style: numFmt ? { numFmt } : {} }));
    rows.forEach((r) => ws.addRow(cols.map(([, , get]) => get(r))));
    ws.getRow(1).font = { bold: true };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Store_${title.replace(/\s+/g, '_')}_${core.istToday()}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  }
  const Q = '#,##0.###';
  const dayCell = (s) => (s ? new Date(`${s}T00:00:00Z`) : null);
  const size = (r) => [r.size_l, r.size_w, r.size_h].filter((v) => v != null).join(' x ') + (r.size_l == null ? '' : ` ${r.size_unit}`);
  app.get('/api/store/export/:kind', route(async (req, a, res) => {
    const ids = scope(a, req.query.factory);
    if (req.params.kind === 'stock' || req.params.kind === 'locations') {
      const [rows, locs, { rows: facs }] = await Promise.all([stockRows(ids), places.list(pool, ids), pool.query('SELECT id, name FROM factories WHERE id = ANY($1)', [ids])]);
      const locName = new Map(locs.map((l) => [l.id, l.name])), facName = new Map(facs.map((f) => [f.id, f.name]));
      const at = (s) => (s.l ? locName.get(s.l) || 'Unknown location' : places.NONE);
      if (req.params.kind === 'locations') {
        return sendSheet(res, 'All Stock', [
          ['Item Code', 14, (r) => r.x.item_code], ['Item', 60, (r) => r.x.name], ['Factory', 18, (r) => facName.get(r.s.f)], ['Location', 18, (r) => at(r.s)], ['Stock', 11, (r) => r.s.q, Q], ['Unit', 7, (r) => r.x.uom],
          ['Total of the item', 15, (r) => r.x.stock, Q], ['Stock kg', 12, (r) => (r.x.weight_kg ? core.round3(r.x.weight_kg * r.s.q) : null), Q]
        ], rows.flatMap((x) => x.split.map((s) => ({ x, s }))));
      }
      return sendSheet(res, 'Stock', [
        ['Item Code', 14, (r) => r.item_code], ['Item', 60, (r) => r.name], ['Type', 11, (r) => r.box_type], ['Ply', 6, (r) => r.ply], ['Size', 24, size],
        ['Usual location', 14, (r) => r.bin || ''], ['Where it is', 40, (r) => r.split.map((s) => `${ids.length > 1 ? `${facName.get(s.f)}, ` : ''}${at(s)}: ${s.q}`).join('; ')], ['Stock', 11, (r) => r.stock, Q], ['Unit', 7, (r) => r.uom], ['Minimum', 11, (r) => r.min_qty, Q],
        ['Monthly need', 13, (r) => r.monthly_qty, Q], ['Issued 30 days', 14, (r) => r.used30, Q], ['Box weight kg', 13, (r) => r.weight_kg, Q],
        ['Stock kg', 12, (r) => (r.weight_kg ? core.round3(r.weight_kg * r.stock) : null), Q], ['Vendor 1', 14, (r) => r.vendor1], ['Vendor 2', 14, (r) => r.vendor2],
        ['Last entry', 12, (r) => dayCell(r.last_day), 'dd-mm-yyyy']
      ], rows);
    }
    if (req.params.kind === 'moves') {
      const { where, p } = moveQuery(req, a);
      const { rows } = await pool.query(`SELECT ${MOVE_COLS}, i.item_code, i.name, i.uom, f.name AS factory ${MOVE_FROM} LEFT JOIN factories f ON f.id = m.factory_id WHERE ${where} ORDER BY m.id DESC LIMIT 50000`, p);
      return sendSheet(res, 'Entries', [
        ['Date', 12, (r) => dayCell(r.move_date), 'dd-mm-yyyy'], ['Slip No', 14, (r) => r.slip_no], ['Factory', 16, (r) => r.factory], ['Entry', 12, (r) => (r.transfer ? 'Moved' : TYPES[r.move_type].label)], ['Location', 16, (r) => r.location],
        ['Item Code', 14, (r) => r.item_code], ['Item', 60, (r) => r.name], ['Quantity', 11, (r) => r.qty, Q], ['Counted', 11, (r) => r.counted_qty, Q], ['Unit', 7, (r) => r.uom],
        ['OR Number', 20, (r) => r.or_jr_no], ['JC Number', 20, (r) => r.job_card_no], ['Product', 40, (r) => r.product_name], ['Customer', 20, (r) => r.client_name],
        ['Vendor / Issued to', 22, (r) => r.party], ['Challan / Invoice', 18, (r) => r.ref_no], ['PO / Order', 18, (r) => r.order_no], ['Person', 16, (r) => r.person], ['Remark', 30, (r) => r.note],
        ['Label scanned', 14, (r) => r.label_no], ['Entered by', 16, (r) => r.created_by], ['Entered at', 17, (r) => new Date(new Date(r.created_at).getTime() + 330 * 60000), 'dd-mm-yyyy hh:mm'],
        ['Cancelled', 28, (r) => (r.voided_at ? `${r.voided_by}: ${r.void_reason}` : '')]
      ], rows);
    }
    if (req.params.kind === 'statement') {
      const { from, to } = period(req.query);
      return sendSheet(res, 'Statement', [
        ['Item Code', 14, (r) => r.item_code], ['Item', 60, (r) => r.name], ['Unit', 7, (r) => r.uom], ['Opening', 12, (r) => r.opening, Q], ['Inward', 12, (r) => r.qty_in, Q],
        ['Outward', 12, (r) => r.qty_out, Q], ['Correction', 12, (r) => r.adj, Q], ['Closing', 12, (r) => r.closing, Q]
      ], await statement(ids, from, to));
    }
    throw new HttpError(404, 'Unknown report.');
  }));

  // ---------------- OR number and labels ----------------
  const unitOf = async (factory) => (await orders.prefixes(pool, [factory])).get(factory) || { prefix: '', plants: [] };

  /** The OR a person typed for an item: product, job cards, boxes needed and already received. */
  app.get('/api/store/or', route(async (req, a) => {
    const factory = factoryFor(a, req.query.factory);
    const o = await orders.findOrder(pool, req.query.no, await unitOf(factory));
    if (!req.query.item) return { order: o };
    const item = await itemOf(pool, req.query.item);
    const { rows: [r] } = await pool.query(
      `SELECT COALESCE(SUM(qty), 0)::float8 AS got FROM store_moves WHERE item_id = $1 AND or_jr_no = $2 AND move_type = 'IN' AND party NOT LIKE 'Reinward from %' AND voided_at IS NULL`, [item.id, o.or_jr_no] // goods that come back were received before
    );
    return { order: { ...o, ...orders.boxNeed(item.products, o), received: r.got } };
  }));

  /** Add or correct the OR of an entry already saved. */
  app.post('/api/store/moves/:id/or', route(async (req, a) => {
    const id = idOf(req.params.id);
    const { rows: [m] } = await pool.query('SELECT * FROM store_moves WHERE id = $1', [id]);
    if (!m || !a.factory_ids.includes(m.factory_id)) throw new HttpError(404, 'Entry not found.');
    if (m.voided_at) throw new HttpError(409, 'This entry is cancelled.');
    if (m.move_type === 'COUNT') throw bad('A stock count has no OR number.');
    // Anyone who may make this entry can add a missing OR; correcting one follows the rule for cancelling
    if (!(m.or_jr_no === '' ? a.rights[TYPES[m.move_type].right] || a.rights.adjust : core.mayVoid(a, m))) throw forbidden('Ask a person with the "Count and correct" right to change this OR number.');
    const o = await orders.findOrder(pool, req.body.or_no, await unitOf(m.factory_id));
    const c = orders.orderColumns(o, req.body.job_card_no);
    const { rowCount } = await pool.query(
      `UPDATE store_moves SET or_jr_no = $2, job_card_no = $3, product_code = $4, product_name = $5, client_name = $6, updated_at = NOW()
        WHERE id = $1 AND voided_at IS NULL AND or_jr_no = $7`,
      [id, c.or_jr_no, c.job_card_no, c.product_code, c.product_name, c.client_name, m.or_jr_no]
    );
    if (!rowCount) throw new HttpError(409, 'This entry was changed by another person. Refresh the page.');
    return { or_jr_no: c.or_jr_no };
  }));

  /** What a scanned label stands for. */
  app.get('/api/store/labels/:no', route(async (req, a) => {
    const { rows: [l] } = await pool.query(
      `SELECT l.label_no, l.factory_id, l.item_id, l.printed_at, l.printed_by, COALESCE(m.slip_no, '') AS slip_no, COALESCE(m.or_jr_no, '') AS or_jr_no,
              COALESCE(${JC_NOW}, '') AS job_card_no, m.voided_at IS NOT NULL AS cancelled,
              m.location_id, COALESCE(x.name, '') AS location
         FROM store_labels l LEFT JOIN store_moves m ON m.sync_id = l.move_sync_id LEFT JOIN store_locations x ON x.sync_id = m.location_id WHERE l.label_no = $1`, [clean(req.params.no, 30).toUpperCase()]
    );
    if (!l || !a.factory_ids.includes(l.factory_id)) throw new HttpError(404, 'This label is not known here.');
    return { label: l };
  }));

  const jcDate = async (db, m) => (m.job_card_no ? (await db.query(
    `SELECT COALESCE(to_char(MAX(job_card_date), 'YYYY-MM-DD'), '') AS d FROM or_jr_report WHERE TRIM(or_jr_no) = $1 AND TRIM(job_card_no) = $2 AND COALESCE(is_deleted, FALSE) = FALSE`,
    [m.or_jr_no, m.job_card_no]
  )).rows[0].d : '');

  /** What is written on a label. party_type: the customer name of OR-JR Status (General Trade, Vishal Mega Mart ...) */
  const labelData = async (db, x, m, vendor) => ({
    item_code: x.item_code, name: x.name, spec: x.spec, or_jr_no: m ? m.or_jr_no : '', job_card_no: m ? m.job_card_no : '', jc_date: m ? await jcDate(db, m) : '',
    product_name: m ? m.product_name : '', party_type: m ? m.client_name : '', vendor: vendor != null ? vendor : m ? m.party : [x.vendor1, x.vendor2].filter(Boolean).join(' / '), inward_date: m ? m.move_date : ''
  });

  /**
   * Print labels: { factory_id, list: [{ item_id, move_id, count, vendor }], preview }. Every label gets its own number.
   * vendor: the party to write on the label, '' = blank (a transfer). Without it: the party of the inward, or the vendors of the item.
   * preview: the same answer with one label per line and no number, nothing is saved.
   */
  app.post('/api/store/labels', route(async (req, a) => {
    need(a, 'inward', 'adjust', 'master');
    const b = req.body || {};
    const factory = factoryFor(a, b.factory_id);
    const list = (Array.isArray(b.list) ? b.list : []).map((l) => {
      const count = Number(l && l.count);
      if (!Number.isInteger(count) || count < 0 || count > MAX_LABELS) throw bad(`Labels: enter 0 to ${MAX_LABELS}.`);
      return { item_id: idOf(l.item_id), move_id: l.move_id ? idOf(l.move_id) : null, count: b.preview ? 1 : count, vendor: l.vendor == null ? null : clean(l.vendor, 120) };
    }).filter((l) => l.count);
    const total = list.reduce((t, l) => t + l.count, 0);
    if (!total) throw bad('Enter how many labels to print.');
    if (total > MAX_LABELS) throw bad(`At most ${MAX_LABELS} labels at one time.`);
    return inTx(async (db) => {
      const out = [];
      for (const l of list) {
        const x = await itemOf(db, l.item_id);
        let m = null;
        if (l.move_id) {
          ({ rows: [m] } = await db.query(`SELECT m.sync_id, ${MOVE_COLS} FROM store_moves m WHERE m.id = $1 AND m.item_id = $2 AND m.factory_id = $3 AND m.move_type = 'IN'`, [l.move_id, x.id, factory]));
          if (!m) throw new HttpError(404, 'Inward entry not found.');
          if (m.voided_at) throw new HttpError(409, `${m.slip_no} is cancelled: no label.`);
        }
        const data = await labelData(db, x, m, l.vendor);
        if (b.preview) { out.push({ ...data, label_no: '', printed_at: new Date() }); continue; }
        const nos = await core.nextLabels(db, l.count);
        const { rows } = await db.query(
          `INSERT INTO store_labels (label_no, factory_id, item_id, move_sync_id, printed_by, vendor) SELECT no, $2, $3, $4, $5, $6 FROM unnest($1::text[]) no RETURNING label_no, printed_at`,
          [nos, factory, x.id, m ? m.sync_id : null, a.username, l.vendor]
        );
        rows.sort((p, q) => (p.label_no < q.label_no ? -1 : 1)).forEach((r) => out.push({ ...data, ...r }));
      }
      return { labels: out };
    });
  }));

  // ---------------- direct printing (factory server only) ----------------
  const mayPrint = (a) => need(a, 'inward', 'adjust', 'master');
  function printFactory(a, v) {
    if (!printer.here()) throw bad('The main server cannot reach a printer in the factory. Open JMS on the factory server to print directly.');
    return factoryFor(a, v);
  }
  app.get('/api/store/printer', route(async (req, a) => {
    mayPrint(a);
    const p = await printer.getPrinter(pool, printFactory(a, req.query.factory));
    return { printer: p, settings: printer.cleanSettings(p && p.settings), state: p ? await printer.stateOf(pool, p) : null };
  }));
  app.get('/api/store/printer/find', route(async (req, a) => {
    need(a, 'adjust', 'master');
    printFactory(a, req.query.factory);
    return { found: await printer.findPrinters() };
  }));
  /** { factory_id, host, port, settings, what }: saves; what 'test' prints a test label, 'measure' lets the printer measure its labels. */
  app.post('/api/store/printer', route(async (req, a) => {
    need(a, 'adjust', 'master');
    const b = req.body || {};
    const factory = printFactory(a, b.factory_id);
    const saved = await printer.savePrinter(pool, factory, b, a.username);
    if (saved.error) throw bad(saved.error);
    const p = await printer.getPrinter(pool, factory);
    if (b.what === 'measure') { await printer.measure(pool, p, factory, a.username).catch((e) => { throw new HttpError(502, e.message); }); return {}; }
    return b.what === 'test' ? startPrint(p, factory, [printer.testLabel(core.istToday())], a) : { state: saved.state };
  }));
  async function startPrint(p, factory, labels, a) {
    return { job: printer.view(await printer.start(pool, p, factory, labels, a.username)) };
  }
  /** Prints labels that have their number: { factory_id, label_nos }. The page asks for the job until it is done. */
  app.post('/api/store/print', route(async (req, a) => {
    mayPrint(a);
    const b = req.body || {};
    const factory = printFactory(a, b.factory_id);
    const nos = [...new Set((Array.isArray(b.label_nos) ? b.label_nos : []).map((v) => clean(v, 30).toUpperCase()))].filter(Boolean);
    if (!nos.length || nos.length > MAX_LABELS) throw bad(`Choose 1 to ${MAX_LABELS} labels.`);
    const p = await printer.getPrinter(pool, factory);
    if (!p) throw bad('Set the label printer first.');
    const { rows } = await pool.query('SELECT label_no, item_id, move_sync_id, printed_at, vendor FROM store_labels WHERE label_no = ANY($1) AND factory_id = $2 ORDER BY id', [nos, factory]);
    if (rows.length !== nos.length) throw new HttpError(404, 'A label was not found.');
    const known = new Map(); // labels of one entry differ only in number and time
    const labels = [];
    for (const l of rows) {
      const key = `${l.item_id}|${l.move_sync_id}|${JSON.stringify(l.vendor)}`;
      if (!known.has(key)) {
        const { rows: [m] } = l.move_sync_id ? await pool.query(`SELECT ${MOVE_COLS} FROM store_moves m WHERE m.sync_id = $1`, [l.move_sync_id]) : { rows: [] };
        if (m && m.voided_at) throw new HttpError(409, `${m.slip_no} is cancelled: no label.`);
        known.set(key, await labelData(pool, await itemOf(pool, l.item_id), m || null, l.vendor));
      }
      labels.push({ ...known.get(key), label_no: l.label_no, printed_at: l.printed_at });
    }
    return startPrint(p, factory, labels, a);
  }));
  const jobOf = async (req, a, stop) => {
    const j = await printer.jobOf(pool, req.params.id, a.factory_ids, stop);
    if (!j) throw new HttpError(404, 'The server was restarted while printing. Look which labels came out.');
    return { job: printer.view(j) };
  };
  app.get('/api/store/print/:id', route((req, a) => jobOf(req, a, false)));
  app.post('/api/store/print/:id/stop', route((req, a) => { mayPrint(a); return jobOf(req, a, true); }));

  // ---------------- entries ----------------
  /** Save a list of items as one slip: { type, factory_id, move_date, party, ..., lines: [{ sync_id, item_id, qty, scanned, or_no, job_card_no, label_no, location_id }] } */
  app.post('/api/store/moves', route(async (req, a) => {
    const b = req.body || {};
    const type = String(b.type || '');
    if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw bad('Choose Inward, Outward or Stock count.');
    need(a, TYPES[type].right);
    const factory = factoryFor(a, b.factory_id);
    // a count is what is on the rack now, so it always carries today's date
    const day = type === 'COUNT' ? core.istToday() : core.readDay(b.move_date);
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!lines.length) throw bad('Add at least one item.');
    if (lines.length > MAX_LINES) throw bad(`At most ${MAX_LINES} items on one slip.`);
    const list = lines.map((l, i) => {
      if (!UUID_RE.test(String(l && l.sync_id))) throw bad('Refresh the page and try again.');
      return { sync_id: String(l.sync_id).toLowerCase(), item_id: idOf(l.item_id), qty: core.readQty(l.qty, { zero: type === 'COUNT', label: `Quantity of item ${i + 1}` }), scanned: l.scanned === true,
        or_no: type === 'COUNT' ? '' : clean(l.or_no, 60), job_card_no: clean(l.job_card_no, 60), label_no: clean(l.label_no, 30).toUpperCase() };
    });
    const book = await places.book(pool, factory);
    lines.forEach((l, i) => { list[i].place = book.read(l.location_id); });
    const orOf = new Map();
    if (list.some((l) => l.or_no)) {
      const unit = await unitOf(factory);
      for (const l of list) {
        if (!l.or_no) continue;
        const key = l.or_no.toUpperCase();
        if (!orOf.has(key)) orOf.set(key, await orders.findOrder(pool, l.or_no, unit));
        l.order = orders.orderColumns(orOf.get(key), l.job_card_no);
      }
    }
    // one box can come for two orders or go to two locations on the same slip, but not twice for the same one
    if (new Set(list.map((l) => `${l.item_id}|${l.place || ''}|${l.order ? `${l.order.or_jr_no}|${l.order.job_card_no}` : ''}`)).size !== list.length) throw bad('The same item is on the list twice.');
    const head = {
      party: clean(b.party, 120), ref_no: clean(b.ref_no, 60), order_no: clean(b.order_no, 60), person: clean(b.person, 80), note: clean(b.note, 300)
    };
    // an inward without a party is a transfer
    if (type === 'OUT' && !head.party) throw bad('Enter who the material is issued to.');

    return inTx(async (db) => {
      // no location is switched off from here until this is saved; the list read before may be old
      await places.hold(db, factory);
      const now = await places.book(db, factory);
      // always in the same order, so two slips with the same items cannot block each other
      const sorted = [...list].sort((x, y) => x.item_id - y.item_id);
      for (const l of sorted) await lock(db, factory, l.item_id);
      const { rows: [done] } = await db.query('SELECT slip_no FROM store_moves WHERE sync_id = ANY($1::uuid[]) LIMIT 1', [list.map((l) => l.sync_id)]);
      if (done) return { slip_no: done.slip_no, already: true };
      const { rows: items } = await db.query('SELECT id, item_code, name, uom, active FROM store_items WHERE id = ANY($1)', [list.map((l) => l.item_id)]);
      const byId = new Map(items.map((x) => [x.id, x]));
      const slip = await core.nextSlip(db, type);
      for (const l of list) {
        const it = byId.get(l.item_id);
        if (!it) throw bad('An item was not found. Refresh the page.');
        if (!it.active && type === 'IN') throw bad(`${it.item_code} is switched off. Switch it on in the item first.`);
        const { place, stock } = await places.placeOf(db, now, factory, type, l, it.item_code);
        if (type === 'OUT' && l.qty > stock) {
          throw new HttpError(409, `${it.item_code}: only ${Math.max(0, stock)} ${it.uom} ${now.used ? `in ${now.name(place)}` : 'in stock'}, ${l.qty} asked. If more is on the rack, do a stock count first.`);
        }
        const qty = type === 'IN' ? l.qty : type === 'OUT' ? -l.qty : core.round3(l.qty - stock);
        await db.query(
          `INSERT INTO store_moves (sync_id, slip_no, factory_id, item_id, move_type, qty, counted_qty, move_date, party, ref_no, order_no, person, note, scanned, created_by,
             or_jr_no, job_card_no, product_code, product_name, client_name, label_no, location_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
          [l.sync_id, slip, factory, l.item_id, type, qty, type === 'COUNT' ? l.qty : null, day, head.party, head.ref_no, head.order_no, head.person, head.note, l.scanned, a.username,
            ...['or_jr_no', 'job_card_no', 'product_code', 'product_name', 'client_name'].map((k) => (l.order ? l.order[k] : '')), l.label_no, place]
        );
      }
      return { slip_no: slip, lines: list.length };
    });
  }));

  app.post('/api/store/moves/:id/void', route(async (req, a) => {
    const reason = clean(req.body && req.body.reason, 200);
    if (reason.length < 3) throw bad('Write why the entry is cancelled.');
    return inTx(async (db) => {
      const id = idOf(req.params.id);
      const { rows: [at] } = await db.query('SELECT factory_id, item_id FROM store_moves WHERE id = $1', [id]);
      if (!at || !a.factory_ids.includes(at.factory_id)) throw new HttpError(404, 'Entry not found.');
      await places.hold(db, at.factory_id);
      await lock(db, at.factory_id, at.item_id);
      const { rows: [m] } = await db.query('SELECT * FROM store_moves WHERE id = $1 FOR UPDATE', [id]);
      if (m.voided_at) throw new HttpError(409, 'This entry is already cancelled.');
      if (!core.mayVoid(a, m)) throw forbidden('You can cancel only your own entries of today. Ask a person with the "Count and correct" right.');
      // moved stock is two rows: both are cancelled together
      const { rows: all } = core.isTransfer(m)
        ? await db.query('SELECT id, qty, location_id FROM store_moves WHERE slip_no = $1 AND factory_id = $2 AND item_id = $3 AND voided_at IS NULL FOR UPDATE', [m.slip_no, m.factory_id, m.item_id])
        : { rows: [m] };
      // stock that goes back needs a location people can still choose
      const back = all.find((r) => Number(r.qty) < 0 && r.location_id);
      if (back) {
        const bk = await places.book(db, m.factory_id);
        if (!bk.active(back.location_id)) throw new HttpError(409, `The stock would go back to ${bk.name(back.location_id)}, which is switched off. Switch it on first.`);
      }
      const came = all.find((r) => Number(r.qty) > 0);
      let { total } = await places.stockAt(db, m.factory_id, m.item_id, null);
      total = core.round3(total - all.reduce((t, r) => t + Number(r.qty), 0));
      if (came) {
        const here = core.round3((await places.stockAt(db, m.factory_id, m.item_id, came.location_id)).here - Number(came.qty));
        if (total < 0) throw new HttpError(409, `This stock is already issued: cancelling would leave ${total}. Cancel the outward first.`);
        if (here < 0) throw new HttpError(409, `This stock is no longer in ${(await places.book(db, m.factory_id)).name(came.location_id)}: cancelling would leave ${here} there. Cancel the later entry or move first.`);
      }
      await db.query('UPDATE store_moves SET voided_at = NOW(), voided_by = $2, void_reason = $3, updated_at = NOW() WHERE id = ANY($1)', [all.map((r) => r.id), a.username, reason]);
      return { stock: total };
    });
  }));

  // ---------------- usual location and minimum ----------------
  app.post('/api/store/items/:id/place', route(async (req, a) => {
    need(a, 'inward', 'adjust', 'master');
    const factory = factoryFor(a, req.body.factory_id);
    const item = await itemOf(pool, req.params.id);
    const min = String(req.body.min_qty == null ? '' : req.body.min_qty).trim() === '' ? null : core.readQty(req.body.min_qty, { zero: true, label: 'Minimum stock' });
    // An app that does not know locations sends the bin as text: a location with that name is taken
    const bin = clean(req.body.bin, 30);
    const book = await places.book(pool, factory);
    const place = book.read(req.body.location_id);
    if (place && !book.active(place)) throw bad(`${book.name(place)} is switched off. Choose another location.`);
    const byName = bin ? (await places.list(pool, [factory])).find((l) => l.active && l.name.toLowerCase() === bin.toLowerCase()) : null;
    const loc = place === undefined ? (byName ? byName.id : null) : place;
    await pool.query(
      `INSERT INTO store_places (item_id, factory_id, bin, min_qty, updated_by, location_id) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (item_id, factory_id) DO UPDATE SET bin = EXCLUDED.bin, location_id = EXCLUDED.location_id, min_qty = EXCLUDED.min_qty, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [item.id, factory, loc ? book.name(loc) : bin.toUpperCase(), min, a.username, loc]
    );
    return {};
  }));
  /** Minimum for every item that has none: the need of so many days from the monthly projection. */
  app.post('/api/store/minimums', route(async (req, a) => {
    need(a, 'adjust', 'master');
    const factory = factoryFor(a, req.body.factory_id);
    const days = Number(req.body.days);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw bad('Enter 1 to 90 days.');
    const { rowCount } = await pool.query(
      `INSERT INTO store_places (item_id, factory_id, min_qty, updated_by)
         SELECT id, $1::int, CEIL(monthly_qty * $2::int / 30), $3 FROM store_items WHERE active AND monthly_qty > 0
       ON CONFLICT (item_id, factory_id) DO UPDATE SET min_qty = EXCLUDED.min_qty, updated_by = EXCLUDED.updated_by, updated_at = NOW()
        WHERE store_places.min_qty IS NULL`, [factory, days, a.username]
    );
    return { changed: rowCount };
  }));

  // ---------------- item master (MAIN) ----------------
  function readItem(b) {
    const num = (v, label) => (String(v == null ? '' : v).trim() === '' ? null : core.readQty(v, { zero: true, label }));
    const it = {
      item_code: codeOf(b.item_code), name: clean(b.name, 300), category: clean(b.category, 80), box_type: clean(b.box_type, 30), ply: num(b.ply, 'Ply'),
      uom: clean(b.uom, 15).toLowerCase() || 'pcs', size_l: num(b.size_l, 'Length'), size_w: num(b.size_w, 'Width'), size_h: num(b.size_h, 'Height'),
      size_unit: ['inch', 'mm', 'cm'].includes(b.size_unit) ? b.size_unit : 'inch', weight_kg: num(b.weight_kg, 'Weight'), bf: clean(b.bf, 20), bs: clean(b.bs, 20), spec: clean(b.spec, 300),
      vendor1: clean(b.vendor1, 80), vendor2: clean(b.vendor2, 80), monthly_qty: num(b.monthly_qty, 'Monthly need') || 0, active: b.active !== false
    };
    if (!/^[A-Z0-9][A-Z0-9._/-]{1,58}$/.test(it.item_code)) throw bad('The item code can have letters, numbers and - . / _ only, without spaces.');
    if (it.name.length < 3) throw bad('Enter the item name.');
    if (it.ply != null && !Number.isInteger(it.ply)) throw bad('Ply must be a whole number.');
    return it;
  }
  app.post('/api/store/items', route(async (req, a) => {
    need(a, 'master');
    mainOnly();
    const it = readItem(req.body || {});
    return inTx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('store_items'))");
      const old = req.body.id ? await itemOf(db, req.body.id) : null;
      const { rows: [clash] } = await db.query('SELECT item_code, name FROM store_items WHERE (item_code = $1 OR $1 = ANY(alt_codes)) AND id <> $2', [it.item_code, old ? old.id : 0]);
      if (clash) throw new HttpError(409, `${it.item_code} is already used by ${clash.item_code}: ${clash.name}`);
      const cols = Object.keys(it);
      const vals = cols.map((c) => it[c]);
      if (!old) {
        const { rows: [r] } = await db.query(
          `INSERT INTO store_items (${cols.join(', ')}, created_by, updated_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 1}) RETURNING id`, [...vals, a.username]
        );
        return { id: r.id };
      }
      const alt = new Set(old.alt_codes);
      if (old.item_code !== it.item_code) { alt.add(old.item_code); alt.delete(it.item_code); }
      await db.query(
        `UPDATE store_items SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')}, alt_codes = $${cols.length + 1}, temp_code = temp_code AND item_code = $1, updated_by = $${cols.length + 2}, updated_at = NOW()
          WHERE id = $${cols.length + 3}`, [...vals, [...alt], a.username, old.id]
      );
      return { id: old.id };
    });
  }));

  const oneFile = (req, res, next) => upload.single('file')(req, res, (err) => (err ? res.status(400).json({ ok: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB.' : 'The file could not be uploaded.' }) : next()));
  /** Read the master Excel. Without save=1 nothing is changed: it answers what would happen. */
  app.post('/api/store/import', oneFile, route(async (req, a) => {
    need(a, 'master');
    mainOnly();
    if (!req.file) throw bad('Choose the Excel file.');
    const file = importer.readWorkbook(req.file.buffer);
    return inTx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('store_items'))");
      const { rows: existing } = await db.query('SELECT * FROM store_items');
      const p = importer.plan(file.items, existing);
      const out = {
        rows: file.rows, items: file.items.length, add: p.add.length, update: p.update.length, same: p.same, coded: p.coded, notes: file.notes.slice(0, 50),
        temp: p.add.filter((x) => x.temp_code).map((x) => ({ item_code: x.item_code, name: x.name })),
        changes: p.update.slice(0, 50).map((u) => ({ item_code: u.newCode || u.old.item_code, name: u.item.name, fields: u.fields }))
      };
      if (String(req.body.save) !== '1') return { ...out, saved: false };
      const F = importer.FIELDS;
      const row = (it) => F.map((f) => (f === 'products' ? JSON.stringify(it.products) : it[f]));
      for (let i = 0; i < p.add.length; i += 200) {
        const part = p.add.slice(i, i + 200);
        const w = F.length + 3;
        await db.query(
          `INSERT INTO store_items (item_code, temp_code, created_by, ${F.join(', ')}) VALUES ${part.map((_, r) => `(${Array.from({ length: w }, (__, c) => `$${r * w + c + 1}`).join(', ')})`).join(', ')}`,
          part.flatMap((it) => [it.item_code, it.temp_code, a.username, ...row(it)])
        );
      }
      for (const u of p.update) {
        await db.query(
          `UPDATE store_items SET ${F.map((f, i) => `${f} = $${i + 1}`).join(', ')}, item_code = $${F.length + 1}, alt_codes = $${F.length + 2}, temp_code = $${F.length + 3}, updated_by = $${F.length + 4}, updated_at = NOW() WHERE id = $${F.length + 5}`,
          [...row(u.item), u.newCode || u.old.item_code, u.newCode ? [...new Set([...u.old.alt_codes, u.old.item_code])] : u.old.alt_codes, u.newCode ? false : u.old.temp_code, a.username, u.old.id]
        );
      }
      return { ...out, saved: true };
    });
  }));
}

module.exports = { registerStoreRoutes };
