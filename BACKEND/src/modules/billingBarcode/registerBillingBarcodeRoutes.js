'use strict';

/**
 * Billing Barcode - carton labels (150 x 100 mm, landscape) for customer billing, printed
 * on a TSC label printer.
 *
 * Pages (Purchase menu):
 *   billing_barcode.html         enter a Barcode No, the label data comes from
 *                                the master; enter No. of Cartons and print
 *                                1/N, 2/N ... N/N. Print history + reprint.
 *   billing_barcode_master.html  "Billing Printing Master": the master rows
 *                                (same columns as the customer sheet) and the
 *                                optional PRN template.
 *
 * Tables (no factory_id; sync MAIN <-> every LOCAL, see services/sync.service.js):
 *   billing_barcode_master    one row per Barcode No + PO No
 *   billing_barcode_prints    print history (a copy of the label data, so the
 *                             history stays right after the master changes)
 *   billing_barcode_settings  key/value: prn_template
 *
 * PRN: TSPL commands for a TSC printer. The built-in layout is used unless a
 * PRN template is saved; the template may use {CLIENT} {VENDOR} {PO_NO}
 * {ASN_NO} {ITEM} {BARCODE} {MRP} {PACK_QTY} {CARTON_NO} {TOTAL_CARTONS}
 * {CARTON} (= "1/136") and is repeated once per carton.
 */

const { getRequestUsername } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');

const FIELDS = ['client_name', 'vendor_name', 'po_no', 'asn_no', 'item_name', 'barcode_no', 'mrp', 'pack_qty'];
const MAX_CARTONS = 5000;

const clean = (v, max = 300) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const barcodeKey = v => clean(v, 100).toUpperCase();

async function ensureBillingBarcodeSchema(pool) {
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('billing_barcode_schema'));
    CREATE TABLE IF NOT EXISTS billing_barcode_master (
      id SERIAL PRIMARY KEY,
      client_name TEXT NOT NULL DEFAULT '',
      vendor_name TEXT NOT NULL DEFAULT '',
      po_no TEXT NOT NULL DEFAULT '',
      asn_no TEXT NOT NULL DEFAULT '',
      item_name TEXT NOT NULL DEFAULT '',
      barcode_no TEXT NOT NULL,
      mrp TEXT NOT NULL DEFAULT '',
      pack_qty TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_barcode_master_key ON billing_barcode_master(barcode_no, po_no);
    CREATE TABLE IF NOT EXISTS billing_barcode_prints (
      id SERIAL PRIMARY KEY,
      master_id INTEGER,
      client_name TEXT NOT NULL DEFAULT '',
      vendor_name TEXT NOT NULL DEFAULT '',
      po_no TEXT NOT NULL DEFAULT '',
      asn_no TEXT NOT NULL DEFAULT '',
      item_name TEXT NOT NULL DEFAULT '',
      barcode_no TEXT NOT NULL DEFAULT '',
      mrp TEXT NOT NULL DEFAULT '',
      pack_qty TEXT NOT NULL DEFAULT '',
      total_cartons INTEGER NOT NULL,
      from_carton INTEGER NOT NULL,
      to_carton INTEGER NOT NULL,
      method TEXT NOT NULL DEFAULT 'print',
      printed_by TEXT,
      printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS ix_billing_barcode_prints_at ON billing_barcode_prints(printed_at DESC);
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS sync_id UUID DEFAULT gen_random_uuid();
    UPDATE billing_barcode_prints SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_billing_barcode_prints ON billing_barcode_prints(sync_id);
    CREATE TABLE IF NOT EXISTS billing_barcode_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

/* TSPL text is wrapped in double quotes; a double quote inside it would end the
   string early, so it becomes a single quote. */
const tsplText = v => String(v == null ? '' : v).replace(/"/g, "'").replace(/[\r\n]+/g, ' ');

/* Built-in 150 x 100 mm landscape layout (TSC at 203 dpi = 8 dots per mm). */
function defaultTsplLabel(d, cartonNo, total) {
  const t = k => tsplText(d[k]);
  /* Same as the label the customer uses: 150 wide x 100 high, client name as
     the heading, then a two-column table, carton "3/136" in the last row. */
  const X0 = 16; const X1 = 1184; const XC = 440;
  const top = 130; const rowH = 81; // 8 rows: 130 .. 778
  const rows = [
    ['VENDOR NAME', t('vendor_name')], ['PO No.', t('po_no')], ['ASN No.', t('asn_no')],
    ['ITEM NAME', t('item_name')], ['BARCODE No.', t('barcode_no')], ['MRP', t('mrp')],
    ['PACK QTY.', t('pack_qty')], ['No. OF CARTON', null],
  ];
  const lines = [
    'SIZE 150 mm, 100 mm',
    'GAP 3 mm, 0 mm',
    'DIRECTION 1',
    'REFERENCE 0,0',
    'CLS',
    `BOX ${X0},16,${X1},${top + rowH * 8},3`,
    `BLOCK 24,40,1152,80,"5",0,1,1,0,2,"${t('client_name')}"`,
  ];
  rows.forEach(([name, val], i) => {
    const y = top + rowH * i;
    lines.push(`BAR ${X0},${y},${X1 - X0},3`);
    lines.push(`TEXT 32,${y + 24},"4",0,1,1,"${name}"`);
    if (val != null) {
      // Item names are long: smaller font so they fit like on the old label
      lines.push(i === 3 ? `TEXT ${XC + 16},${y + 20},"3",0,1,2,"${val}"` : `TEXT ${XC + 16},${y + 24},"4",0,1,1,"${val}"`);
    }
  });
  const yc = top + rowH * 7;
  lines.push(`BAR ${XC},${top},3,${rowH * 8}`);
  // Carton as one value "1/136" (no line in between)
  lines.push(`TEXT ${XC + 16},${yc + 16},"5",0,1,1,"${cartonNo}/${total}"`);
  lines.push('PRINT 1,1');
  return lines.join('\r\n') + '\r\n';
}

function fillTemplate(tpl, d, cartonNo, total) {
  const map = {
    CLIENT: d.client_name, VENDOR: d.vendor_name, PO_NO: d.po_no, ASN_NO: d.asn_no,
    ITEM: d.item_name, BARCODE: d.barcode_no, MRP: d.mrp, PACK_QTY: d.pack_qty,
    CARTON_NO: cartonNo, TOTAL_CARTONS: total, CARTON: `${cartonNo}/${total}`,
  };
  return tpl.replace(/\{([A-Z_]+)\}/g, (m, k) => (k in map ? tsplText(map[k]) : m));
}

function buildPrn(d, from, to, total, template) {
  const parts = [];
  for (let n = from; n <= to; n++) {
    if (template && template.trim()) {
      let s = fillTemplate(template, d, n, total).replace(/\r?\n/g, '\r\n');
      if (!s.endsWith('\r\n')) s += '\r\n';
      parts.push(s);
    } else {
      parts.push(defaultTsplLabel(d, n, total));
    }
  }
  return parts.join('');
}

function registerBillingBarcodeRoutes(app, pool) {
  let ready = null;
  const ensure = () => {
    if (!ready) ready = ensureBillingBarcodeSchema(pool).catch(err => { ready = null; throw err; });
    return ready;
  };
  const who = req => (req.auth && req.auth.username) || getRequestUsername(req) || null;
  const requireUser = (req, res) => {
    const u = req.auth && req.auth.username;
    if (!u) { res.status(401).json({ ok: false, error: 'Please sign in again' }); return null; }
    return u;
  };
  const pickRow = body => {
    const r = {};
    FIELDS.forEach(f => { r[f] = clean(body && body[f]); });
    r.barcode_no = barcodeKey(r.barcode_no);
    return r;
  };
  const getTemplate = async () => {
    const r = await pool.query(`SELECT value FROM billing_barcode_settings WHERE key = 'prn_template'`);
    return r.rows[0] ? r.rows[0].value : '';
  };

  /* Master list (search by any text) */
  app.get('/api/billing-barcode/master', async (req, res) => {
    try {
      await ensure();
      const q = clean(req.query.q, 100);
      const params = [];
      let where = 'WHERE active';
      if (q) {
        params.push(`%${q}%`);
        where += ` AND (barcode_no ILIKE $1 OR item_name ILIKE $1 OR po_no ILIKE $1 OR client_name ILIKE $1 OR vendor_name ILIKE $1 OR asn_no ILIKE $1)`;
      }
      const r = await pool.query(`SELECT * FROM billing_barcode_master ${where} ORDER BY updated_at DESC, id DESC LIMIT 5000`, params);
      res.json({ ok: true, data: r.rows });
    } catch (e) { sendServerError(res, e); }
  });

  /* Lookup by Barcode No - every PO that carries it, newest first */
  app.get('/api/billing-barcode/lookup', async (req, res) => {
    try {
      await ensure();
      const code = barcodeKey(req.query.barcode);
      if (!code) return res.status(400).json({ ok: false, error: 'Enter a Barcode No' });
      const r = await pool.query(
        `SELECT * FROM billing_barcode_master WHERE active AND UPPER(barcode_no) = $1 ORDER BY updated_at DESC, id DESC`, [code]);
      res.json({ ok: true, data: r.rows });
    } catch (e) { sendServerError(res, e); }
  });

  /* Add or edit one row (id given = edit) */
  app.post('/api/billing-barcode/master', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const r = pickRow(req.body);
      if (!r.barcode_no) return res.status(400).json({ ok: false, error: 'Barcode No is required' });
      const id = parseInt(req.body && req.body.id, 10);
      let out;
      if (id > 0) {
        out = await pool.query(
          `UPDATE billing_barcode_master SET client_name=$1, vendor_name=$2, po_no=$3, asn_no=$4, item_name=$5,
                  barcode_no=$6, mrp=$7, pack_qty=$8, active=TRUE, updated_by=$9, updated_at=NOW()
            WHERE id=$10 RETURNING *`,
          [...FIELDS.map(f => r[f]), user, id]);
        if (!out.rows[0]) return res.status(404).json({ ok: false, error: 'Row not found' });
      } else {
        out = await pool.query(
          `INSERT INTO billing_barcode_master (client_name, vendor_name, po_no, asn_no, item_name, barcode_no, mrp, pack_qty, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
           ON CONFLICT (barcode_no, po_no) DO UPDATE SET client_name=EXCLUDED.client_name, vendor_name=EXCLUDED.vendor_name,
             asn_no=EXCLUDED.asn_no, item_name=EXCLUDED.item_name, mrp=EXCLUDED.mrp, pack_qty=EXCLUDED.pack_qty,
             active=TRUE, updated_by=EXCLUDED.updated_by, updated_at=NOW()
           RETURNING *`,
          [...FIELDS.map(f => r[f]), user]);
      }
      res.json({ ok: true, data: out.rows[0] });
    } catch (e) {
      if (e && e.code === '23505') return res.status(409).json({ ok: false, error: 'This Barcode No + PO No is already in the master' });
      sendServerError(res, e);
    }
  });

  /* Excel upload: rows already read from the sheet in the browser */
  app.post('/api/billing-barcode/master/import', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.slice(0, 10000) : [];
    if (!rows.length) return res.status(400).json({ ok: false, error: 'No rows to import' });
    const client = await pool.connect();
    try {
      await ensure();
      await client.query('BEGIN');
      let saved = 0; let skipped = 0;
      for (const raw of rows) {
        const r = pickRow(raw);
        if (!r.barcode_no) { skipped++; continue; }
        await client.query(
          `INSERT INTO billing_barcode_master (client_name, vendor_name, po_no, asn_no, item_name, barcode_no, mrp, pack_qty, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
           ON CONFLICT (barcode_no, po_no) DO UPDATE SET client_name=EXCLUDED.client_name, vendor_name=EXCLUDED.vendor_name,
             asn_no=EXCLUDED.asn_no, item_name=EXCLUDED.item_name, mrp=EXCLUDED.mrp, pack_qty=EXCLUDED.pack_qty,
             active=TRUE, updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
          [...FIELDS.map(f => r[f]), user]);
        saved++;
      }
      await client.query('COMMIT');
      res.json({ ok: true, saved, skipped });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      sendServerError(res, e);
    } finally { client.release(); }
  });

  /* Remove = hide (print history keeps its own copy of the data) */
  app.post('/api/billing-barcode/master/delete', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const id = parseInt(req.body && req.body.id, 10);
      if (!(id > 0)) return res.status(400).json({ ok: false, error: 'id required' });
      await pool.query(`UPDATE billing_barcode_master SET active=FALSE, updated_by=$1, updated_at=NOW() WHERE id=$2`, [user, id]);
      res.json({ ok: true });
    } catch (e) { sendServerError(res, e); }
  });

  /* PRN template */
  app.get('/api/billing-barcode/settings', async (req, res) => {
    try {
      await ensure();
      const tpl = await getTemplate();
      res.json({ ok: true, data: { prn_template: tpl, default_sample: defaultTsplLabel({
        client_name: '{CLIENT}', vendor_name: '{VENDOR}', po_no: '{PO_NO}', asn_no: '{ASN_NO}', item_name: '{ITEM}',
        barcode_no: '{BARCODE}', mrp: '{MRP}', pack_qty: '{PACK_QTY}' }, '{CARTON_NO}', '{TOTAL_CARTONS}') } });
    } catch (e) { sendServerError(res, e); }
  });
  app.post('/api/billing-barcode/settings', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const tpl = String((req.body && req.body.prn_template) || '').slice(0, 200000);
      await pool.query(
        `INSERT INTO billing_barcode_settings (key, value, updated_by, updated_at) VALUES ('prn_template', $1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`, [tpl, user]);
      res.json({ ok: true });
    } catch (e) { sendServerError(res, e); }
  });

  /* Print: saves history and returns the PRN text for cartons from..to of total.
     body: { master_id, total_cartons, from_carton?, to_carton?, po_no?, method: 'print'|'prn'|'direct' }
     or { reprint_id, from_carton?, to_carton?, method } to print again from history. */
  app.post('/api/billing-barcode/print', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const b = req.body || {};
      let d;
      let masterId = null;
      let total;
      if (parseInt(b.reprint_id, 10) > 0) {
        const r = await pool.query(`SELECT * FROM billing_barcode_prints WHERE id=$1`, [parseInt(b.reprint_id, 10)]);
        if (!r.rows[0]) return res.status(404).json({ ok: false, error: 'Print history row not found' });
        d = r.rows[0]; masterId = d.master_id; total = d.total_cartons;
      } else {
        const r = await pool.query(`SELECT * FROM billing_barcode_master WHERE id=$1 AND active`, [parseInt(b.master_id, 10) || 0]);
        if (!r.rows[0]) return res.status(404).json({ ok: false, error: 'Barcode not found in the master' });
        d = r.rows[0]; masterId = d.id;
        total = parseInt(b.total_cartons, 10);
      }
      if (!(total >= 1 && total <= MAX_CARTONS)) return res.status(400).json({ ok: false, error: `No. of Cartons must be 1 to ${MAX_CARTONS}` });
      const from = parseInt(b.from_carton, 10) || 1;
      const to = parseInt(b.to_carton, 10) || total;
      if (from < 1 || to > total || from > to) return res.status(400).json({ ok: false, error: `Carton range must be within 1 to ${total}` });
      const method = ['prn', 'direct'].includes(b.method) ? b.method : 'print';
      const label = {};
      FIELDS.forEach(f => { label[f] = d[f] || ''; });
      // PO No can be changed on the print page for this print (the master stays as it is)
      if (typeof b.po_no === 'string') label.po_no = clean(b.po_no);
      const ins = await pool.query(
        `INSERT INTO billing_barcode_prints (master_id, client_name, vendor_name, po_no, asn_no, item_name, barcode_no, mrp, pack_qty,
            total_cartons, from_carton, to_carton, method, printed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [masterId, ...FIELDS.map(f => label[f]), total, from, to, method, user]);
      const prn = buildPrn(label, from, to, total, await getTemplate());
      res.json({ ok: true, data: { history: ins.rows[0], label, from, to, total, prn } });
    } catch (e) { sendServerError(res, e); }
  });

  app.get('/api/billing-barcode/history', async (req, res) => {
    try {
      await ensure();
      const q = clean(req.query.q, 100);
      const params = [];
      let where = '';
      if (q) { params.push(`%${q}%`); where = `WHERE barcode_no ILIKE $1 OR item_name ILIKE $1 OR po_no ILIKE $1 OR printed_by ILIKE $1`; }
      const r = await pool.query(`SELECT * FROM billing_barcode_prints ${where} ORDER BY printed_at DESC, id DESC LIMIT 500`, params);
      res.json({ ok: true, data: r.rows, who: who(req) });
    } catch (e) { sendServerError(res, e); }
  });
}

module.exports = { registerBillingBarcodeRoutes, ensureBillingBarcodeSchema, buildPrn, defaultTsplLabel, fillTemplate };
