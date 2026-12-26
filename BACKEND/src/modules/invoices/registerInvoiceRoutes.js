'use strict';

/**
 * Invoice Monitoring: /api/invoices/* behind PUBLIC/invoice_monitoring.html.
 * Rules and tables: invoiceCore.js. Messages: invoiceNotify.js.
 *
 * MAIN only (a LOCAL answers 409). Every request needs a verified session (routeGuards.js)
 * and one of the invoice.* rights; a person sees only the factories they have.
 *
 * Photos and PDFs are kept in PUBLIC/uploads/invoices, which is never served as static files
 * (uploadSafety.js): GET /api/invoices/files/:id checks the person first. Nothing here, and
 * nothing in the page's reader, sends an invoice to an outside service.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const core = require('./invoiceCore');
const notify = require('./invoiceNotify');
const access = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');

const { HttpError, bad, forbidden, clean, num, STATUSES, DEPTS, OPEN } = core;
const UPLOAD_DIR = process.env.INVOICE_UPLOAD_DIR || path.join(__dirname, '../../../PUBLIC/uploads/invoices');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MB = 1024 * 1024;
const MAX_TOTAL = 11 * MB; // nginx takes 12 MB a request

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * MB, files: 10, fields: 5, fieldSize: MB } });

const RIGHT_KEYS = { ...Object.fromEntries(Object.entries(DEPTS).map(([k, d]) => [k, d.right])), view_all: 'invoice.view_all', admin: 'invoice.admin' };

// SQL twin of core.holderOf()
const DEPT_SQL = `CASE i.status ${OPEN.map((s) => `WHEN '${s}' THEN '${STATUSES[s].dept}'`).join(' ')} END`;
const HOLDER_SQL = `CASE WHEN i.status IN ('completed', 'cancelled') THEN NULL WHEN i.received THEN ${DEPT_SQL} ELSE i.holder END`;
const LIST_COLS = `i.id, i.inv_no, i.factory_id, i.doc_type, i.status, i.received, ${HOLDER_SQL} AS holder_dept, ${DEPT_SQL} AS next_dept,
  i.holder, i.status_since, i.due_at, (i.due_at IS NOT NULL AND i.due_at < NOW() AND i.status = ANY('{${OPEN.join(',')}}')) AS late,
  i.returned, i.return_reason, i.returned_by, i.vendor_id, i.vendor_name, i.vendor_gstin, i.invoice_no, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date,
  i.po_no, i.total, i.vehicle_no, i.dock_id, d.name AS dock_name, i.count_result, i.shortage, i.grn_nos, i.authorised_at,
  i.time_in, i.time_out, i.completed_at, i.created_at, i.created_by`;
const LIST_FROM = 'FROM im_invoices i LEFT JOIN im_docks d ON d.id = i.dock_id';

const TEXT_FIELDS = {
  vendor_name: ['Vendor name', 160], vendor_gstin: ['Vendor GSTIN', 15], vendor_address: ['Vendor address', 400], vendor_state: ['State', 60],
  vendor_phone: ['Vendor phone', 40], invoice_no: ['Invoice number', 40], invoice_date: ['Invoice date', 10], po_no: ['PO number', 60],
  eway_no: ['E-way bill', 20], irn: ['IRN', 80], buyer_name: ['Buyer', 160], buyer_gstin: ['Buyer GSTIN', 15], delivery_address: ['Delivery address', 400]
};
const MONEY_FIELDS = { taxable: 'Taxable value', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', freight: 'Freight', round_off: 'Round-off', total: 'Grand total' };
const GATE_FIELDS = { gate: ['Gate', 40], vehicle_no: ['Vehicle number', 20], driver_name: ['Driver', 80], driver_mobile: ['Driver mobile', 15] };
const ITEM_TEXT = { description: 300, item_code: 60, hsn: 12, unit: 15, remark: 300 };
const ITEM_NUM = ['qty', 'rate', 'discount', 'tax_pct', 'amount'];

function registerInvoiceRoutes(app, pool) {
  if (!core.isLocal()) {
    core.ensureSchema(pool).catch((err) => console.warn('[invoices] schema:', err.message));
    notify.start(pool);
  }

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
    if (core.isLocal()) throw new HttpError(409, 'Invoice Monitoring works on the main JMS server. Open JMS from the main address.');
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await core.ensureSchema(pool);
    const { rows: [u] } = await pool.query(
      `SELECT u.username, u.role_code, u.permissions, ${notify.FACTORY_IDS_SQL} AS factory_ids
         FROM users u WHERE LOWER(u.username) = LOWER($1) AND COALESCE(u.is_active, TRUE) LIMIT 1`, [username]
    );
    if (!u) throw new HttpError(401, 'Please sign in again');
    const rights = {};
    Object.entries(RIGHT_KEYS).forEach(([k, key]) => { rights[k] = access.hasRight(u, key); });
    const a = { username: u.username, factory_ids: u.factory_ids, rights };
    if (!core.mayOpen(a)) throw forbidden('You have no Invoice Monitoring right yet. Ask the administrator to give it in User Management.');
    return a;
  }

  const route = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      const out = await fn(req, a, res);
      if (out !== undefined) { res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true, ...out }); }
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof HttpError) { res.status(err.status).json({ ok: false, error: err.message, ...(err.extra || {}) }); return; }
      if (err.code === '23505' && /uq_im_invoices_vendor_invoice/.test(err.constraint || '')) {
        res.status(409).json({ ok: false, error: 'This invoice is already in JMS.' });
        return;
      }
      sendServerError(res, err);
    }
  };
  /** multer first, with its errors in plain words */
  const files = (req, res, next) => upload.array('files', 10)(req, res, (err) => {
    if (!err) return next();
    const m = { LIMIT_FILE_SIZE: 'A file is larger than 10 MB.', LIMIT_FILE_COUNT: 'At most 10 files at a time.' }[err.code] || 'The files could not be uploaded.';
    return res.status(400).json({ ok: false, error: m });
  });

  function factoryFor(a, v) {
    const id = Number(v || (a.factory_ids.length === 1 ? a.factory_ids[0] : 0));
    if (!id) throw bad('Choose the factory.');
    if (!a.factory_ids.includes(id)) throw forbidden('This factory is not in your access.');
    return id;
  }
  /** WHERE part for what the person may see. params is appended to. */
  function scope(a, factory, params) {
    params.push(factory ? [factoryFor(a, factory)] : a.factory_ids);
    let sql = `i.factory_id = ANY($${params.length})`;
    if (!core.maySee(a, { factory_id: a.factory_ids[0], status: 'new' })) sql += " AND i.status IN ('ho', 'completed')";
    return sql;
  }

  const event = (db, id, kind, by, { from = null, to = null, note = null } = {}) => db.query(
    'INSERT INTO im_events (invoice_id, kind, from_value, to_value, note, by_user) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, kind, from, to, note || null, by]
  );

  async function find(db, a, ref, lock = false) {
    const r = String(ref || '').trim();
    const byId = /^\d{1,9}$/.test(r);
    const { rows: [inv] } = await db.query(
      `SELECT i.*, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date FROM im_invoices i
        WHERE ${byId ? 'i.id = $1' : 'i.inv_no = UPPER($1)'} ${lock ? 'FOR UPDATE' : ''}`, [byId ? Number(r) : r]
    );
    // the same answer for "not there" and "not yours", so numbers of other factories do not leak
    if (!inv || !core.maySee(a, inv)) throw new HttpError(404, 'Invoice not found.');
    return inv;
  }
  const itemsOf = async (db, id) => (await db.query('SELECT * FROM im_items WHERE invoice_id = $1 ORDER BY line_no, id', [id])).rows;

  // ---------------- files ----------------
  function checkFiles(list) {
    const out = (list || []).map((f) => {
      const t = core.sniff(f.buffer);
      if (!t) throw bad(`${clean(f.originalname, 80) || 'The file'} is not a photo (JPEG, PNG, WebP) or a PDF.`);
      return { ...t, buffer: f.buffer, name: clean(path.basename(String(f.originalname || 'file')), 120) || 'file' };
    });
    if (out.reduce((s, f) => s + f.buffer.length, 0) > MAX_TOTAL) throw bad('The files are larger than 11 MB together. Send fewer at a time.');
    return out;
  }
  /** Save to disk, then the row. `written` collects the paths, so a failed save can be cleaned up. */
  async function saveFiles(db, id, kind, list, by, written) {
    await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
    for (const f of list) {
      const storage = crypto.randomUUID() + f.ext;
      const full = path.join(UPLOAD_DIR, storage);
      written.push(full);
      await fs.promises.writeFile(full, f.buffer);
      await db.query(
        'INSERT INTO im_files (invoice_id, kind, storage_name, file_name, mime, size_bytes, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, kind, storage, f.name, f.mime, f.buffer.length, by]
      );
    }
    if (list.length) await event(db, id, 'file', by, { to: kind, note: `${list.length} file${list.length > 1 ? 's' : ''}` });
  }
  async function withFiles(fn) {
    const written = [];
    try { return await inTx((db) => fn(db, written)); } catch (err) {
      await Promise.all(written.map((p) => fs.promises.unlink(p).catch(() => {})));
      throw err;
    }
  }

  // ---------------- reading the form ----------------
  function readHeader(b) {
    const o = {};
    Object.entries(TEXT_FIELDS).forEach(([k, [, max]]) => { if (b[k] !== undefined) o[k] = clean(b[k], max); });
    Object.entries(MONEY_FIELDS).forEach(([k, label]) => { if (b[k] !== undefined) o[k] = num(b[k], label); });
    ['vendor_gstin', 'buyer_gstin'].forEach((k) => {
      if (!o[k]) return;
      o[k] = core.alnum(o[k]);
      if (!core.gstinOk(o[k])) throw bad(`${TEXT_FIELDS[k][0]} ${o[k]} is not correct. Check it against the paper, or leave it blank.`);
    });
    if (o.vendor_name !== undefined && o.vendor_name.length < 2) throw bad('Enter the vendor name.');
    if (o.invoice_no !== undefined && !core.invoiceKey(o.invoice_no)) throw bad('Enter the invoice number.');
    if (o.invoice_date !== undefined) {
      if (!core.isDay(o.invoice_date)) throw bad('Enter the invoice date.');
      if (o.invoice_date > core.istToday()) throw bad('The invoice date is in the future.');
      if (o.invoice_date < '2015-01-01') throw bad('The invoice date is too old. Check the year.');
    }
    if (o.total !== undefined && !(o.total >= 0)) throw bad('Enter the invoice total.');
    return o;
  }
  function readGate(b) {
    const o = {};
    Object.entries(GATE_FIELDS).forEach(([k, [, max]]) => { if (b[k] !== undefined) o[k] = clean(b[k], max); });
    if (o.vehicle_no !== undefined) {
      o.vehicle_no = core.alnum(o.vehicle_no);
      if (o.vehicle_no.length < 4) throw bad('Enter the vehicle number.');
    }
    if (o.driver_mobile) {
      o.driver_mobile = o.driver_mobile.replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(o.driver_mobile)) throw bad('The driver mobile must have 10 digits.');
    }
    return o;
  }
  function readItem(x, i) {
    const o = { id: Number(x.id) || null, line_no: i + 1 };
    Object.entries(ITEM_TEXT).forEach(([k, max]) => { o[k] = clean(x[k], max); });
    ITEM_NUM.forEach((k) => { o[k] = num(x[k], `Item ${i + 1} ${k.replace('_', ' ')}`); });
    o.received_qty = num(x.received_qty, `Item ${i + 1} received quantity`);
    if (o.received_qty != null && o.received_qty < 0) throw bad(`Item ${i + 1}: the received quantity cannot be negative.`);
    if (!o.description && !o.item_code) throw bad(`Item ${i + 1}: enter the description.`);
    return o;
  }
  const readItems = (list) => {
    if (!Array.isArray(list)) return [];
    if (list.length > 200) throw bad('At most 200 items.');
    return list.map(readItem);
  };

  async function vendorMatch(db, gstin, name) {
    const g = core.alnum(gstin);
    // no catch here: inside a transaction a hidden SQL error makes every later query fail
    // v.*: the phone column is "mobile" on the live database and "phone" on a new install
    const { rows: all } = await db.query('SELECT v.* FROM vendors v WHERE COALESCE(v.is_active, TRUE) ORDER BY v.id');
    // only these fields: the row also has PAN and bank details, which the page must not get
    const rows = all.map((v) => ({ id: v.id, vendor_name: v.vendor_name, gst_no: v.gst_no, address: v.address, phone: v.mobile || v.phone || '' }));
    const k = core.nameKey(name);
    return (g && rows.find((v) => core.alnum(v.gst_no) === g))
      || (k && rows.find((v) => core.nameKey(v.vendor_name) === k && (!g || !core.alnum(v.gst_no)))) || null;
  }

  /** The same vendor + number + financial year. A missing GSTIN on either side falls back to the name. */
  async function duplicateOf(db, x, exceptId = 0) {
    const { rows } = await db.query(
      `SELECT id, inv_no, factory_id, status, vendor_name, vendor_gstin FROM im_invoices
        WHERE invoice_key = $1 AND fin_year = $2 AND doc_type = $3 AND status <> 'cancelled' AND id <> $4`,
      [core.invoiceKey(x.invoice_no), core.finYear(x.invoice_date), x.doc_type || 'invoice', exceptId]
    );
    return rows.find((r) => (x.vendor_gstin && r.vendor_gstin ? r.vendor_gstin === x.vendor_gstin
      : core.nameKey(r.vendor_name) === core.nameKey(x.vendor_name))) || null;
  }
  function duplicateError(a, d) {
    const mine = core.maySee(a, d);
    return new HttpError(409, mine ? `This invoice is already in JMS as ${d.inv_no} (${STATUSES[d.status].label}).`
      : 'This invoice is already in JMS at another factory.', { duplicate: mine ? { id: d.id, inv_no: d.inv_no } : null });
  }

  // ================= reads =================
  app.get('/api/invoices/me', route(async (req, a) => {
    const { rows: factories } = await pool.query('SELECT id, name FROM factories WHERE id = ANY($1) ORDER BY id', [a.factory_ids]);
    const settings = {};
    for (const f of a.factory_ids) settings[f] = await core.settingsOf(pool, f);
    return {
      me: { username: a.username, rights: a.rights }, factories, settings, today: core.istToday(),
      depts: Object.fromEntries(Object.entries(DEPTS).map(([k, d]) => [k, d.label])),
      statuses: Object.fromEntries(Object.entries(STATUSES).map(([k, s]) => [k, { label: s.label, dept: s.dept, limit: s.limit }])),
      count_results: core.COUNT_RESULTS, file_kinds: core.FILE_KINDS
    };
  }));

  app.get('/api/invoices/dashboard', route(async (req, a) => {
    const p = [];
    const where = scope(a, req.query.factory, p);
    p.push(OPEN);
    const { rows: depts } = await pool.query(
      `SELECT ${HOLDER_SQL} AS dept, COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount, MIN(i.status_since) AS oldest,
              COUNT(*) FILTER (WHERE i.due_at < NOW())::int AS late, COUNT(*) FILTER (WHERE NOT i.received)::int AS on_way,
              COUNT(*) FILTER (WHERE i.returned)::int AS returned
         ${LIST_FROM} WHERE ${where} AND i.status = ANY($${p.length}) GROUP BY 1`, p
    );
    const { rows: stages } = await pool.query(
      `SELECT i.status, COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount ${LIST_FROM} WHERE ${where} AND i.status = ANY($${p.length}) GROUP BY 1`, p
    );
    // Home shows the person's own late invoices in the queue, so they must not use up the 15 places here.
    p.push(req.query.elsewhere === '1' ? core.queueDepts(a) : []);
    const { rows: late } = await pool.query(
      `SELECT ${LIST_COLS} ${LIST_FROM} WHERE ${where} AND i.status = ANY($${p.length - 1}) AND NOT (${DEPT_SQL} = ANY($${p.length}::text[])) AND i.due_at < NOW() ORDER BY i.due_at LIMIT 15`, p
    );
    const p2 = [];
    const w2 = scope(a, req.query.factory, p2);
    p2.push(core.istToday());
    const { rows: [today] } = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE (i.created_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date AND i.status <> 'cancelled')::int AS came_in,
              COUNT(*) FILTER (WHERE (i.completed_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date)::int AS completed,
              COUNT(*) FILTER (WHERE i.completed_at >= date_trunc('month', $2::date)::timestamp AT TIME ZONE 'Asia/Kolkata')::int AS completed_month
         ${LIST_FROM} WHERE ${w2}`, p2
    );
    return { depts, stages, late, today };
  }));

  /** My queue: everything a department the person works for must do, or still holds. */
  app.get('/api/invoices/queue', route(async (req, a) => {
    const mine = core.queueDepts(a);
    const p = [];
    const where = scope(a, req.query.factory, p);
    p.push(OPEN, mine);
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS} ${LIST_FROM}
        WHERE ${where} AND i.status = ANY($${p.length - 1}) AND ${DEPT_SQL} = ANY($${p.length})
        ORDER BY i.returned DESC, i.due_at NULLS LAST, i.id LIMIT 500`, p
    );
    return { rows, depts: mine };
  }));

  function listQuery(req, a) {
    const q = req.query;
    const p = [];
    const w = [scope(a, q.factory, p)];
    const add = (sql, v) => { p.push(v); w.push(sql.replace(/\?/g, `$${p.length}`)); };
    if (core.isDay(q.from)) add("i.created_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kolkata'", q.from);
    if (core.isDay(q.to)) add("i.created_at < (?::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'", q.to);
    if (q.status === 'open') add('i.status = ANY(?)', OPEN);
    else if (q.status === 'valid') add('i.status <> ?', 'cancelled'); // what the dashboard and the reports count
    else if (STATUSES[q.status]) add('i.status = ?', q.status);
    if (q.vendor) add('i.vendor_key = ?', clean(q.vendor)); // one vendor, as the reports group them
    if (DEPTS[q.dept]) add(`(${HOLDER_SQL}) = ?`, q.dept);
    if (q.only === 'late') add('(i.due_at < NOW() AND i.status = ANY(?))', OPEN);
    if (q.only === 'returned') w.push('i.returned');
    if (q.only === 'shortage') w.push('i.shortage');
    if (q.only === 'challan') w.push("i.doc_type = 'challan'");
    const text = clean(q.q, 60);
    if (text) {
      add(`(i.inv_no ILIKE ? OR i.vendor_name ILIKE ? OR i.invoice_no ILIKE ? OR i.vendor_gstin ILIKE ? OR i.vehicle_no ILIKE ? OR i.po_no ILIKE ? OR i.grn_nos ILIKE ?)`,
        `%${text.replace(/[\\%_]/g, '\\$&')}%`);
    }
    return { where: w.join(' AND '), p };
  }
  app.get('/api/invoices/list', route(async (req, a) => {
    const { where, p } = listQuery(req, a);
    const { rows: [sum] } = await pool.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount ${LIST_FROM} WHERE ${where}`, p);
    const { rows } = await pool.query(`SELECT ${LIST_COLS} ${LIST_FROM} WHERE ${where} ORDER BY i.id DESC LIMIT 300`, p);
    return { rows, sum };
  }));

  app.get('/api/invoices/export.xlsx', route(async (req, a, res) => {
    const { where, p } = listQuery(req, a);
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS}, i.po_reason, i.taxable, i.cgst, i.sgst, i.igst, i.freight, i.round_off, i.driver_name, i.count_note, i.sent_with, i.cancel_reason, f.name AS factory_name
         ${LIST_FROM} LEFT JOIN factories f ON f.id = i.factory_id WHERE ${where} ORDER BY i.id DESC LIMIT 20000`, p
    );
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Invoices', { views: [{ state: 'frozen', ySplit: 1 }] });
    // Excel dates have no time zone: shift to IST so the sheet shows factory time
    const t = (d) => (d ? new Date(new Date(d).getTime() + 330 * 60000) : null);
    const n = (v) => (v == null ? null : Number(v));
    const COLS = [
      ['JMS No', 15, (r) => r.inv_no], ['Factory', 18, (r) => r.factory_name], ['Type', 9, (r) => (r.doc_type === 'challan' ? 'Challan' : 'Invoice')],
      ['Vendor', 32, (r) => r.vendor_name], ['Vendor GSTIN', 18, (r) => r.vendor_gstin], ['Invoice No', 18, (r) => r.invoice_no],
      ['Invoice Date', 12, (r) => new Date(`${r.invoice_date}T00:00:00Z`), 'dd-mm-yyyy'],
      ['Taxable', 13, (r) => n(r.taxable), '#,##0.00'], ['CGST', 11, (r) => n(r.cgst), '#,##0.00'], ['SGST', 11, (r) => n(r.sgst), '#,##0.00'],
      ['IGST', 11, (r) => n(r.igst), '#,##0.00'], ['Total', 14, (r) => n(r.total), '#,##0.00'],
      ['Status', 17, (r) => STATUSES[r.status].label], ['Held by', 12, (r) => (r.holder_dept ? DEPTS[r.holder_dept].label : '')],
      ['Since', 17, (r) => t(r.status_since), 'dd-mm-yyyy hh:mm'], ['Late', 7, (r) => (r.late ? 'Late' : '')], ['Returned', 24, (r) => (r.returned ? r.return_reason : '')],
      ['Vehicle', 13, (r) => r.vehicle_no], ['Driver', 16, (r) => r.driver_name], ['Time in', 17, (r) => t(r.time_in), 'dd-mm-yyyy hh:mm'],
      ['Time out', 17, (r) => t(r.time_out), 'dd-mm-yyyy hh:mm'], ['Dock', 10, (r) => r.dock_name], ['Count', 16, (r) => core.COUNT_RESULTS[r.count_result] || ''],
      ['Count remark', 26, (r) => r.count_note], ['PO No', 16, (r) => r.po_no || r.po_reason], ['GRN No', 18, (r) => r.grn_nos],
      ['Sent with', 18, (r) => r.sent_with], ['Completed', 17, (r) => t(r.completed_at), 'dd-mm-yyyy hh:mm'], ['Cancel reason', 24, (r) => r.cancel_reason]
    ];
    ws.columns = COLS.map(([header, width, , numFmt]) => ({ header, width, style: numFmt ? { numFmt } : {} }));
    rows.forEach((r) => ws.addRow(COLS.map(([, , get]) => get(r))));
    ws.getRow(1).font = { bold: true };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } };
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Invoices_${core.istToday()}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  }));

  app.get('/api/invoices/docks', route(async (req, a) => {
    const f = req.query.factory ? [factoryFor(a, req.query.factory)] : a.factory_ids;
    const { rows: docks } = await pool.query('SELECT id, factory_id, name, active FROM im_docks WHERE factory_id = ANY($1) ORDER BY factory_id, name', [f]);
    const p = [];
    const where = scope(a, req.query.factory, p);
    const { rows: trucks } = await pool.query(
      `SELECT ${LIST_COLS} ${LIST_FROM} WHERE ${where} AND i.status IN ('new', 'at_dock') ORDER BY i.time_in`, p
    );
    return { docks, trucks };
  }));

  app.get('/api/invoices/vendor-match', route(async (req) => {
    const v = await vendorMatch(pool, req.query.gstin, req.query.name);
    return { vendor: v };
  }));

  app.get('/api/invoices/duplicate', route(async (req, a) => {
    const q = req.query;
    if (!core.invoiceKey(q.invoice_no) || !core.isDay(q.invoice_date)) return { duplicate: null };
    const d = await duplicateOf(pool, { ...q, vendor_gstin: core.alnum(q.vendor_gstin) });
    if (!d) return { duplicate: null };
    const e = duplicateError(a, d);
    return { duplicate: { message: e.message, ...(e.extra.duplicate || {}) } };
  }));

  app.get('/api/invoices/reports', route(async (req, a) => {
    if (!a.rights.view_all && !a.rights.admin) throw forbidden('Reports need the "View all" right.');
    const day = (v, other) => (typeof v === 'string' && core.isDay(v) ? v : other);
    const to = day(req.query.to, core.istToday());
    const from = day(req.query.from, `${to.slice(0, 7)}-01`);
    const p = [];
    const where = scope(a, req.query.factory, p);
    p.push(from, to);
    const range = `${where} AND i.status <> 'cancelled' AND i.created_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
      AND i.created_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
    // hours spent in each status, from the history (an open invoice counts up to now)
    const { rows: stages } = await pool.query(
      `WITH m AS (
         SELECT e.invoice_id, e.to_value AS status, e.created_at AS t0,
                LEAD(e.created_at) OVER (PARTITION BY e.invoice_id ORDER BY e.id) AS t1
           FROM im_events e JOIN im_invoices i ON i.id = e.invoice_id
          WHERE e.kind IN ('created', 'moved', 'returned') AND ${range})
       SELECT status, COUNT(DISTINCT invoice_id)::int AS n,
              AVG(EXTRACT(EPOCH FROM COALESCE(t1, NOW()) - t0)) / 3600 AS avg_h,
              MAX(EXTRACT(EPOCH FROM COALESCE(t1, NOW()) - t0)) / 3600 AS max_h
         FROM m WHERE status = ANY('{${OPEN.join(',')}}') GROUP BY status`, p
    );
    const { rows: vendors } = await pool.query(
      `SELECT MAX(i.vendor_name) AS vendor_name, i.vendor_key, i.vendor_gstin, COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount,
              COUNT(*) FILTER (WHERE i.shortage)::int AS shortage, COUNT(*) FILTER (WHERE i.status = 'completed')::int AS completed
         FROM im_invoices i WHERE ${range} GROUP BY i.vendor_key, i.vendor_gstin ORDER BY amount DESC LIMIT 100`, p
    );
    const { rows: shortages } = await pool.query(
      `SELECT ${LIST_COLS}, i.count_note, (SELECT string_agg(x.description || ': ' || x.remark, '; ') FROM im_items x WHERE x.invoice_id = i.id AND x.remark <> '') AS item_notes
         ${LIST_FROM} WHERE ${range} AND i.shortage ORDER BY i.id DESC LIMIT 200`, p
    );
    const { rows: [sum] } = await pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount, COUNT(*) FILTER (WHERE i.status = 'completed')::int AS completed,
              COUNT(*) FILTER (WHERE i.shortage)::int AS shortage,
              COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM im_events e WHERE e.invoice_id = i.id AND e.kind = 'returned'))::int AS returned,
              AVG(EXTRACT(EPOCH FROM i.completed_at - i.created_at)) / 86400 AS avg_days
         FROM im_invoices i WHERE ${range}`, p
    );
    return { from, to, stages, vendors, shortages, sum };
  }));

  /** Figures behind the charts of the dashboard. What is open now comes from /dashboard, the stages and vendors from /reports. */
  app.get('/api/invoices/charts', route(async (req, a) => {
    if (!a.rights.view_all && !a.rights.admin) throw forbidden('The dashboard needs the "View all" right.');
    const c = core.chartPeriod(req.query.from, req.query.to);
    const p = [];
    const where = `${scope(a, req.query.factory, p)} AND i.status <> 'cancelled'`;
    const open = [...p, OPEN];
    const day = (col) => `(i.${col} AT TIME ZONE 'Asia/Kolkata')::date`;
    const between = (col, x, y) => `i.${col} >= ($${x}::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AND i.${col} < ($${y}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
    const totals = async (from, to) => (await pool.query(
      `SELECT COUNT(*) FILTER (WHERE ${between('created_at', 2, 3)})::int AS came_in,
              COALESCE(SUM(i.total) FILTER (WHERE ${between('created_at', 2, 3)}), 0) AS amount,
              COUNT(*) FILTER (WHERE ${between('completed_at', 2, 3)})::int AS completed,
              AVG(EXTRACT(EPOCH FROM i.completed_at - i.created_at)) FILTER (WHERE ${between('completed_at', 2, 3)}) / 86400 AS avg_days
         FROM im_invoices i WHERE ${where}`, [...p, from, to]
    )).rows[0];
    const [now, before, { rows: trend }, { rows: age }, { rows: counts }, { rows: factories }] = await Promise.all([
      totals(c.from, c.to), totals(c.prev_from, c.prev_to),
      pool.query(
        `WITH b AS (SELECT generate_series(date_trunc($4::text, $2::date::timestamp), $3::date::timestamp, ('1 ' || $4::text)::interval)::date AS d),
              ci AS (SELECT date_trunc($4::text, ${day('created_at')}::timestamp)::date AS d, COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount FROM im_invoices i WHERE ${where} AND ${between('created_at', 2, 3)} GROUP BY 1),
              co AS (SELECT date_trunc($4::text, ${day('completed_at')}::timestamp)::date AS d, COUNT(*)::int AS n FROM im_invoices i WHERE ${where} AND ${between('completed_at', 2, 3)} GROUP BY 1)
         SELECT to_char(b.d, 'YYYY-MM-DD') AS d, COALESCE(ci.n, 0) AS came_in, COALESCE(ci.amount, 0) AS amount, COALESCE(co.n, 0) AS completed
           FROM b LEFT JOIN ci USING (d) LEFT JOIN co USING (d) ORDER BY b.d`, [...p, c.from, c.to, c.step]
      ),
      pool.query(
        `SELECT CASE WHEN h < 24 THEN 0 WHEN h < 72 THEN 1 WHEN h < 168 THEN 2 ELSE 3 END AS k, COUNT(*)::int AS n, COALESCE(SUM(total), 0) AS amount
           FROM (SELECT i.total, EXTRACT(EPOCH FROM NOW() - i.created_at) / 3600 AS h FROM im_invoices i WHERE ${where} AND i.status = ANY($2)) x GROUP BY 1`, open
      ),
      pool.query(`SELECT i.count_result AS k, COUNT(*)::int AS n FROM im_invoices i WHERE ${where} AND i.count_result <> '' AND ${between('created_at', 2, 3)} GROUP BY 1`, [...p, c.from, c.to]),
      pool.query(
        `SELECT i.factory_id, COUNT(*)::int AS n, COALESCE(SUM(i.total), 0) AS amount, COUNT(*) FILTER (WHERE i.due_at < NOW())::int AS late
           FROM im_invoices i WHERE ${where} AND i.status = ANY($2) GROUP BY 1 ORDER BY 1`, open
      )
    ]);
    return { ...c, now, before, trend, age, counts, factories };
  }));

  app.get('/api/invoices/files/:id', route(async (req, a, res) => {
    if (!UUID_RE.test(String(req.params.id))) throw bad('Bad file id.');
    const { rows: [f] } = await pool.query('SELECT * FROM im_files WHERE id = $1', [req.params.id]);
    if (!f) throw new HttpError(404, 'File not found.');
    await find(pool, a, f.invoice_id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (f.mime !== 'application/pdf') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.file_name)}`);
    res.sendFile(f.storage_name, { root: path.resolve(UPLOAD_DIR), headers: { 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=86400' } }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, error: 'File not found.' });
    });
  }));

  async function detail(a, ref) {
    const inv = await find(pool, a, ref);
    const [items, { rows: fl }, { rows: events }, { rows: [dock] }] = await Promise.all([
      itemsOf(pool, inv.id),
      pool.query('SELECT id, kind, file_name, mime, size_bytes, added_by, created_at FROM im_files WHERE invoice_id = $1 ORDER BY created_at, id', [inv.id]),
      pool.query('SELECT kind, from_value, to_value, note, by_user, created_at FROM im_events WHERE invoice_id = $1 ORDER BY id DESC LIMIT 400', [inv.id]),
      pool.query('SELECT name FROM im_docks WHERE id = $1', [inv.dock_id])
    ]);
    const { vendor_key: _vk, invoice_key: _ik, ...pub } = inv;
    return {
      invoice: {
        ...pub, dock_name: dock ? dock.name : '', holder_dept: core.holderOf(inv), next_dept: STATUSES[inv.status].dept,
        late: !!inv.due_at && OPEN.includes(inv.status) && new Date(inv.due_at) < new Date()
      },
      items, files: fl, events, can: core.allowed(a, inv), totals: core.totalsCheck(inv, items)
    };
  }

  // ================= changes =================
  /** Put the invoice in a status: new clock, history row. */
  async function moveTo(db, inv, status, by, { holder, received = false, kind = 'moved', note = null, set = {} } = {}) {
    const s = await core.settingsOf(db, inv.factory_id);
    const now = new Date();
    const v = {
      status, holder, received, status_since: now, due_at: core.dueAt(status, now, s), due2_at: core.dueAt(status, now, s, 2), late_level: 0,
      returned: false, return_reason: null, returned_by: null, ...set
    };
    await update(db, inv.id, v);
    await event(db, inv.id, kind, by, { from: inv.status, to: status, note });
    Object.assign(inv, v);
  }
  // keys come from this file only, never from the request
  const update = (db, id, v) => {
    const k = Object.keys(v);
    return db.query(`UPDATE im_invoices SET ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`, [id, ...k.map((x) => v[x])]);
  };

  app.post('/api/invoices/inward', files, route(async (req, a) => {
    if (!a.rights.gate && !a.rights.admin) throw forbidden('New inward needs the "Gate inward" right.');
    let b;
    try { b = JSON.parse(req.body.data); } catch (_) { throw bad('The form could not be read.'); }
    if (!b || typeof b !== 'object') throw bad('The form could not be read.');
    const factory = factoryFor(a, b.factory_id);
    const list = checkFiles(req.files);
    if (!list.length) throw bad('Take a photo of the invoice, or add its PDF.');
    const docType = b.doc_type === 'challan' ? 'challan' : 'invoice';
    const h = { vendor_name: '', invoice_no: '', invoice_date: '', ...readHeader({ vendor_name: '', invoice_no: '', invoice_date: '', ...b }), ...readGate({ vehicle_no: '', ...b }) };
    if (h.total == null && docType === 'invoice') throw bad('Enter the invoice total.');
    const items = readItems(b.items);

    const out = await withFiles(async (db, written) => {
      // one lock for number + duplicate check, so two gates cannot save the same invoice together
      await db.query("SELECT pg_advisory_xact_lock(hashtext('im_inward'))");
      const dup = await duplicateOf(db, { ...h, doc_type: docType });
      if (dup) throw duplicateError(a, dup);
      const prefix = `INW-${factory}-`;
      const { rows: [n] } = await db.query('SELECT COALESCE(MAX(substr(inv_no, $2)::int), 0) + 1 AS n FROM im_invoices WHERE factory_id = $1', [factory, prefix.length + 1]);
      const vendor = await vendorMatch(db, h.vendor_gstin, h.vendor_name);
      const s = await core.settingsOf(db, factory);
      const now = new Date();
      const row = {
        ...h, inv_no: prefix + String(n.n).padStart(5, '0'), factory_id: factory, doc_type: docType,
        vendor_id: vendor ? vendor.id : null, vendor_key: h.vendor_gstin || core.nameKey(h.vendor_name),
        invoice_key: core.invoiceKey(h.invoice_no), fin_year: core.finYear(h.invoice_date),
        status_since: now, due_at: core.dueAt('new', now, s), due2_at: core.dueAt('new', now, s, 2),
        read_by: ['qr', 'text', 'typed'].includes(b.read_by) ? b.read_by : 'typed', read_text: String(b.read_text || '').replace(/\0/g, '').slice(0, 20000),
        created_by: a.username
      };
      const k = Object.keys(row);
      const { rows: [inv] } = await db.query(
        `INSERT INTO im_invoices (${k.join(', ')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, inv_no`, k.map((x) => row[x])
      );
      for (const it of items) await insertItem(db, inv.id, { ...it, received_qty: null });
      await event(db, inv.id, 'created', a.username, { to: 'new' });
      await saveFiles(db, inv.id, 'invoice', list, a.username, written);
      return inv;
    });
    return out;
  }));

  const ITEM_COLS = ['line_no', ...Object.keys(ITEM_TEXT), ...ITEM_NUM, 'received_qty'];
  const insertItem = (db, id, it) => db.query(
    `INSERT INTO im_items (invoice_id, ${ITEM_COLS.join(', ')}) VALUES ($1, ${ITEM_COLS.map((_, i) => `$${i + 2}`).join(', ')})`,
    [id, ...ITEM_COLS.map((c) => it[c])]
  );
  const same = (col, x, y) => (col in ITEM_TEXT ? String(x || '') === String(y || '')
    : (x == null ? null : Number(x)) === (y == null ? null : Number(y)));
  const show = (v) => (v == null || v === '' ? '(blank)' : String(v));

  /** Correct header, gate details or items. Every changed value is kept in the history. */
  app.post('/api/invoices/:id/edit', route(async (req, a) => {
    const b = req.body || {};
    await inTx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('im_inward'))");
      const inv = await find(db, a, req.params.id, true);
      const can = core.allowed(a, inv);
      const head = readHeader(b);
      const gate = readGate(b);
      if (Object.keys(head).length && !can.edit) throw forbidden('The invoice details can be corrected only by the department that holds it.');
      if (Object.keys(gate).length && !can.edit_gate) throw forbidden('The gate details are locked once the invoice reaches Store.');
      const v = {};
      const log = async (label, x, y) => event(db, inv.id, 'changed', a.username, { from: `${label}: ${show(x)}`, to: show(y) });
      if (b.doc_type === 'invoice' && inv.doc_type === 'challan') {
        if (!can.edit) throw forbidden('Only the department that holds the paper can add the invoice.');
        v.doc_type = 'invoice'; v.challan_no = inv.invoice_no;
        await log('Challan replaced by invoice', inv.invoice_no, head.invoice_no || inv.invoice_no);
      }
      for (const [k, y] of Object.entries({ ...head, ...gate })) {
        const money = MONEY_FIELDS[k];
        const eq = money ? (inv[k] == null ? null : Number(inv[k])) === y : String(inv[k] == null ? '' : inv[k]) === String(y);
        if (eq) continue;
        v[k] = y;
        await log(money || (TEXT_FIELDS[k] || GATE_FIELDS[k])[0], inv[k], y);
      }
      if (Object.keys(v).length) {
        const next = { ...inv, ...v };
        if (['vendor_name', 'vendor_gstin', 'invoice_no', 'invoice_date', 'doc_type'].some((k) => k in v)) {
          const dup = await duplicateOf(db, next, inv.id);
          if (dup) throw duplicateError(a, dup);
          const vendor = await vendorMatch(db, next.vendor_gstin, next.vendor_name);
          Object.assign(v, {
            vendor_id: vendor ? vendor.id : null, vendor_key: next.vendor_gstin || core.nameKey(next.vendor_name),
            invoice_key: core.invoiceKey(next.invoice_no), fin_year: core.finYear(next.invoice_date)
          });
        }
        await update(db, inv.id, v);
      }
      if (Array.isArray(b.items)) {
        if (!can.edit && !can.edit_received) throw forbidden('The items can be corrected only by the department that holds the invoice.');
        const old = new Map((await itemsOf(db, inv.id)).map((x) => [x.id, x]));
        const list = readItems(b.items);
        const LABEL = { description: 'description', item_code: 'code', hsn: 'HSN', unit: 'unit', remark: 'remark', qty: 'quantity', rate: 'rate', discount: 'discount', tax_pct: 'tax %', amount: 'amount', received_qty: 'received quantity' };
        for (const it of list) {
          const was = it.id ? old.get(it.id) : null;
          if (it.id && !was) throw new HttpError(409, 'The items were changed by someone else. Open the invoice again.');
          if (!can.edit_received) it.received_qty = was ? was.received_qty : null;
          if (!was) {
            await insertItem(db, inv.id, it);
            await event(db, inv.id, 'changed', a.username, { from: `Item ${it.line_no} added`, to: it.description || it.item_code });
            continue;
          }
          old.delete(it.id);
          for (const c of Object.keys(LABEL)) if (!same(c, was[c], it[c])) await log(`Item ${it.line_no} ${LABEL[c]}`, was[c], it[c]);
          await db.query(`UPDATE im_items SET ${ITEM_COLS.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [it.id, ...ITEM_COLS.map((c) => it[c])]);
        }
        for (const gone of old.values()) {
          await db.query('DELETE FROM im_items WHERE id = $1', [gone.id]);
          await event(db, inv.id, 'changed', a.username, { from: `Item ${gone.line_no} removed`, to: gone.description || gone.item_code });
        }
      }
    });
    return detail(a, req.params.id);
  }));

  app.post('/api/invoices/:id/files', files, route(async (req, a) => {
    const kind = String(req.body.kind || '');
    if (!core.FILE_KINDS[kind]) throw bad('Choose what the file is.');
    const list = checkFiles(req.files);
    if (!list.length) throw bad('Choose a photo or PDF.');
    await withFiles(async (db, written) => {
      const inv = await find(db, a, req.params.id, true);
      if (!core.allowed(a, inv).add_file) throw forbidden('Files can be added only by the department that must act on the invoice.');
      await saveFiles(db, inv.id, kind, list, a.username, written);
    });
    return detail(a, req.params.id);
  }));

  const hasFile = async (db, id, kind) => (await db.query('SELECT 1 FROM im_files WHERE invoice_id = $1 AND kind = $2 LIMIT 1', [id, kind])).rows.length > 0;

  /** One entry per button. Each checks its own conditions, then moves the invoice. */
  const ACTIONS = {
    async send_dock(db, inv, b, by) {
      if (!b.stamped) throw bad('Put the inward stamp on the paper and write the JMS number on it, then tick the box.');
      // lock the dock, so two gates cannot send different trucks to it together
      const { rows: [d] } = await db.query('SELECT * FROM im_docks WHERE id = $1 AND factory_id = $2 AND active FOR UPDATE', [Number(b.dock_id) || 0, inv.factory_id]);
      if (!d) throw bad('Choose a dock.');
      const { rows: [busy] } = await db.query("SELECT inv_no, vehicle_no FROM im_invoices WHERE dock_id = $1 AND status = 'at_dock' AND vehicle_no <> $2 LIMIT 1", [d.id, inv.vehicle_no]);
      if (busy) throw new HttpError(409, `${d.name} is busy with vehicle ${busy.vehicle_no} (${busy.inv_no}).`);
      await moveTo(db, inv, 'at_dock', by, { holder: 'gate', set: { dock_id: d.id }, note: d.name });
    },
    async receive(db, inv, b, by) {
      await update(db, inv.id, { received: true });
      inv.received = true;
      await event(db, inv.id, 'received', by, { from: inv.holder, to: STATUSES[inv.status].dept });
      return { quiet: true };
    },
    async unload(db, inv, b, by) {
      if (!core.COUNT_RESULTS[b.count_result]) throw bad('Choose the count result.');
      const note = clean(b.count_note, 500);
      if (b.count_result !== 'ok' && !note) throw bad('Write what is short, excess or damaged.');
      if (!b.signed) throw bad('Sign the invoice, give the driver the receiving copy, then tick the box.');
      const wrong = b.count_result !== 'ok';
      await moveTo(db, inv, 'unloaded', by, { holder: 'dock', set: { count_result: b.count_result, count_note: note, shortage: wrong }, note: `${core.COUNT_RESULTS[b.count_result]}${note ? `: ${note}` : ''}` });
      return { shortage: wrong };
    },
    async pass_store(db, inv, b, by) {
      if (!(await hasFile(db, inv.id, 'signed'))) throw bad('Add a photo of the invoice signed by the dock first.');
      await moveTo(db, inv, 'store', by, { holder: 'gate', set: { time_out: new Date() } });
    },
    async pass_purchase(db, inv, b, by) {
      const items = await itemsOf(db, inv.id);
      const p = core.storeProblems(items);
      if (p) throw bad(p);
      const differs = items.some((i) => i.qty != null && Number(i.qty) !== Number(i.received_qty));
      await moveTo(db, inv, 'purchase', by, { holder: 'store', set: { shortage: inv.shortage || differs }, note: clean(b.note, 500) });
      return { shortage: differs };
    },
    async pass_commercial(db, inv, b, by) {
      if (!b.checked) throw bad('Check the rate, tax and terms against the purchase order, then tick the box.');
      const po = clean(b.po_no, 60);
      const why = clean(b.po_reason, 300);
      if (!po && !why) throw bad('Enter the PO number, or the reason why there is none.');
      await moveTo(db, inv, 'commercial', by, { holder: 'purchase', set: { po_no: po, po_reason: po ? '' : why }, note: clean(b.note, 500) });
    },
    async authorise(db, inv, b, by) {
      const grn = clean(b.grn_nos, 200);
      if (!grn) throw bad('Enter the GRN number from the ERP.');
      if (!(await hasFile(db, inv.id, 'grn'))) throw bad('Upload the GRN copy first.');
      await update(db, inv.id, { grn_nos: grn, authorised_by: by, authorised_at: new Date() });
      await event(db, inv.id, 'authorised', by, { to: grn });
      return { quiet: true };
    },
    async send_ho(db, inv, b, by) {
      const w = clean(b.sent_with, 100);
      if (!w) throw bad('Enter the courier or the person carrying it.');
      await moveTo(db, inv, 'ho', by, { holder: 'commercial', set: { sent_with: w }, note: `With ${w}` });
    },
    async accept(db, inv, b, by) {
      if (!b.in_hand) throw bad('Check that the signed invoice and the GRN copy are in your hand, then tick the box.');
      await moveTo(db, inv, 'completed', by, { holder: 'ho', received: true, set: { completed_at: new Date() } });
    },
    async return(db, inv, b, by) {
      const reason = clean(b.reason, 500);
      if (reason.length < 3) throw bad('Write the reason for returning it.');
      const from = STATUSES[inv.status].dept;
      const to = core.RETURN_TO[inv.status];
      await moveTo(db, inv, to, by, {
        holder: from, kind: 'returned', note: reason,
        // whoever gets it back must verify again, so an earlier authorisation no longer counts
        set: { returned: true, return_reason: reason, returned_by: by, authorised_by: null, authorised_at: null }
      });
      return { returned: true, reason };
    },
    async cancel(db, inv, b, by) {
      const reason = clean(b.reason, 500);
      if (reason.length < 3) throw bad('Write the reason for cancelling it.');
      await moveTo(db, inv, 'cancelled', by, { holder: inv.holder, received: inv.received, kind: 'cancelled', note: reason, set: { cancel_reason: reason } });
      return { quiet: true };
    },
    async remark(db, inv, b, by) {
      const note = clean(b.note, 500);
      if (!note) throw bad('Write the remark.');
      await event(db, inv.id, 'remark', by, { note });
      return { quiet: true };
    }
  };

  app.post('/api/invoices/:id/action', route(async (req, a) => {
    const b = req.body || {};
    const name = String(b.action || '');
    const act = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
    if (typeof act !== 'function') throw bad('Unknown action.');
    let result;
    const inv = await inTx(async (db) => {
      const x = await find(db, a, req.params.id, true);
      if (b.from && b.from !== x.status) throw new HttpError(409, `${x.inv_no} is already ${STATUSES[x.status].label}. The page was refreshed.`, { changed: true });
      if (!core.allowed(a, x)[name]) throw forbidden(`You cannot do this now: ${x.inv_no} is ${STATUSES[x.status].label}${x.received ? '' : ' and not received yet'}.`);
      result = (await act(db, x, b, a.username)) || {};
      return x;
    });
    if (!result.quiet) notify.onMove(pool, inv, { by: a.username, ...result });
    // H.O. alone may no longer open an invoice it has just returned: the action is done, only say so
    const { rows: [now] } = await pool.query('SELECT inv_no, factory_id, status FROM im_invoices WHERE id = $1', [inv.id]);
    if (!core.maySee(a, now)) return { closed: true, invoice: { inv_no: now.inv_no, status: now.status } };
    return detail(a, inv.id);
  }));

  // ---------------- settings ----------------
  app.post('/api/invoices/settings', route(async (req, a) => {
    if (!a.rights.admin) throw forbidden('Settings need the "Invoice admin" right.');
    const b = req.body || {};
    const f = factoryFor(a, b.factory_id);
    if (core.hm(b.work_start, -1) < 0 || core.hm(b.work_end, -1) < 0 || core.hm(b.work_end, 0) - core.hm(b.work_start, 0) < 60) throw bad('Working hours must be a start and a later end time, at least one hour apart.');
    const off = Number(b.weekly_off);
    if (!Number.isInteger(off) || off < -1 || off > 6) throw bad('Choose the weekly off.');
    const limits = {};
    for (const s of OPEN) {
      const l = (b.limits || {})[s];
      if (!l) continue;
      const n = Number(l.n);
      if (!(n >= 0 && n <= 10000) || !core.UNITS.includes(l.unit)) throw bad(`Check the time limit of ${STATUSES[s].label}.`);
      limits[s] = { n, unit: l.unit };
    }
    const gst = (Array.isArray(b.own_gstins) ? b.own_gstins : []).map(core.alnum).filter(Boolean).slice(0, 20);
    const wrong = gst.find((g) => !core.gstinOk(g));
    if (wrong) throw bad(`${wrong} is not a correct GSTIN.`);
    await pool.query(
      `INSERT INTO im_settings (factory_id, limits, work_start, work_end, weekly_off, own_gstins, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (factory_id) DO UPDATE SET limits = $2, work_start = $3, work_end = $4, weekly_off = $5, own_gstins = $6, updated_by = $7, updated_at = NOW()`,
      [f, JSON.stringify(limits), b.work_start, b.work_end, off, gst, a.username]
    );
    return { settings: await core.settingsOf(pool, f) };
  }));

  app.post('/api/invoices/docks', route(async (req, a) => {
    if (!a.rights.admin) throw forbidden('Docks need the "Invoice admin" right.');
    const b = req.body || {};
    const f = factoryFor(a, b.factory_id);
    const name = clean(b.name, 40);
    if (!name) throw bad('Enter the dock name.');
    try {
      if (b.id) {
        const active = b.active !== false;
        if (!active) {
          const { rows: [busy] } = await pool.query("SELECT inv_no FROM im_invoices WHERE dock_id = $1 AND status = 'at_dock' LIMIT 1", [Number(b.id)]);
          if (busy) throw bad(`${busy.inv_no} is on this dock now.`);
        }
        const { rowCount } = await pool.query('UPDATE im_docks SET name = $1, active = $2 WHERE id = $3 AND factory_id = $4', [name, active, Number(b.id), f]);
        if (!rowCount) throw new HttpError(404, 'Dock not found.');
      } else await pool.query('INSERT INTO im_docks (factory_id, name, created_by) VALUES ($1, $2, $3)', [f, name, a.username]);
    } catch (err) {
      if (err.code === '23505') throw bad('This factory already has a dock with that name.');
      throw err;
    }
    return {};
  }));

  // last: anything above has a fixed name
  app.get('/api/invoices/:id', route((req, a) => detail(a, req.params.id)));
}

module.exports = { registerInvoiceRoutes };
