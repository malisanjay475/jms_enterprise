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
 *
 * Party format (v1.270.0): a master row with a party_name prints the party
 * label (Consignor / Consignee / Invoice No / Invoice Date / PO_NO / ARTICLE /
 * EAN_NO / ARTICLE_DESC / CASE LOT / INNER_PACK / COLORS / MRP, carton x/N and
 * total). Consignor + consignee come from billing_barcode_parties (fixed per
 * party); the article fields from the master row; Invoice No, Invoice Date and
 * PO No are typed on the print page. In a party row item_name = ARTICLE,
 * barcode_no = EAN_NO and pack_qty = CASE LOT. The party label always uses the
 * built-in layout (the PRN template is for the old format only).
 *   billing_barcode_parties   one row per party_name (synced by party_name)
 *
 * IN-DIY format (v1.279.0): a party with label_format 'indiy' (DUA Lima) prints the
 * IN-DIY carton label instead (100 x 150 mm): the party's fixed heading (IN-DIY), the
 * article name, the EAN No digit by digit, PO No, Quantity, "INNER <inner>/<quantity>",
 * Total CTN, CTN No x/N and the EAN barcode with its number under it. Name, EAN and inner
 * come from the master row; PO No, Quantity and the cartons are typed at print time.
 */

const { getRequestUsername } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');

const FIELDS = ['client_name', 'vendor_name', 'po_no', 'asn_no', 'item_name', 'barcode_no', 'mrp', 'pack_qty'];
const ARTICLE_FIELDS = ['party_name', 'article_desc', 'inner_pack', 'colors'];
const ROW_FIELDS = [...FIELDS, ...ARTICLE_FIELDS];
const PARTY_FIELDS = ['party_name', 'consignor_name', 'consignor_address', 'consignee_name', 'consignee_address', 'label_format', 'label_heading'];
/* Party label formats: '' = consignor / consignee (Baazar), 'indiy' = IN-DIY (DUA Lima) */
const LABEL_FORMATS = ['', 'indiy'];
/* Everything a print keeps a copy of, so a reprint is the same label */
const LABEL_FIELDS = [...ROW_FIELDS, 'consignor_name', 'consignor_address', 'consignee_name', 'consignee_address', 'invoice_no', 'invoice_date',
  'label_format', 'label_heading', 'quantity'];
const MAX_CARTONS = 5000;

const clean = (v, max = 300) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
/* Addresses keep their line breaks */
const cleanLines = (v, max = 600) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').split('\n')
  .map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, max);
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
    CREATE TABLE IF NOT EXISTS billing_barcode_parties (
      id SERIAL PRIMARY KEY,
      party_name TEXT NOT NULL,
      consignor_name TEXT NOT NULL DEFAULT '',
      consignor_address TEXT NOT NULL DEFAULT '',
      consignee_name TEXT NOT NULL DEFAULT '',
      consignee_address TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_barcode_parties_name ON billing_barcode_parties(party_name);
    ALTER TABLE billing_barcode_master ADD COLUMN IF NOT EXISTS party_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_master ADD COLUMN IF NOT EXISTS article_desc TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_master ADD COLUMN IF NOT EXISTS inner_pack TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_master ADD COLUMN IF NOT EXISTS colors TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS party_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS article_desc TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS inner_pack TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS colors TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS consignor_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS consignor_address TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS consignee_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS consignee_address TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS invoice_no TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS invoice_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_parties ADD COLUMN IF NOT EXISTS label_format TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_parties ADD COLUMN IF NOT EXISTS label_heading TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS label_format TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS label_heading TEXT NOT NULL DEFAULT '';
    ALTER TABLE billing_barcode_prints ADD COLUMN IF NOT EXISTS quantity TEXT NOT NULL DEFAULT '';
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

/* Party label, 150 x 100 mm landscape (1200 x 800 dots, 8 dots per mm). A copy of the
   customer's sample (Baazar Style Retail): box 4 mm in from the sides, 3.7 mm from the
   top and 9 mm from the bottom; consignor and consignee blocks with the carton no left
   blank ("/4", written by hand) and the total on the right; the invoice row with no line
   between "Invoice No." and its number; then one row per field (value in the right column). */
function partyTsplLabel(d, cartonNo, total) {
  const t = k => tsplText(d[k]);
  const addr = k => tsplText(String(d[k] || '').replace(/\s*,?\s*\n+\s*/g, ', '));
  const X0 = 32; const X1 = 1168; const XR = 722; const XL = X0 + 14; const XV = XR + 14;
  const yTop = 30; const yTop2 = 180; const yInv = 332; const yRows = 369; const rowH = 44;
  const rows = [
    ['PO_NO', 'po_no'], ['ARTICLE', 'item_name'], ['EAN_NO', 'barcode_no'], ['ARTICLE_DESC', 'article_desc'],
    ['CASE LOT', 'pack_qty'], ['INNER_PACK', 'inner_pack'], ['COLORS', 'colors'], ['MRP', 'mrp'],
  ];
  const yEnd = yRows + rowH * rows.length;
  const lines = [
    'SIZE 150 mm, 100 mm',
    'GAP 3 mm, 0 mm',
    'DIRECTION 1',
    'REFERENCE 0,0',
    'CLS',
    `BOX ${X0},${yTop},${X1},${yEnd},2`,
    `BAR ${XR},${yTop},2,${yEnd - yTop}`,
  ];
  [['CONSIGNOR', 'consignor_name', 'consignor_address', yTop, ['CARTOON NO', 'BOX NO:'], `${cartonNo}/${total}`, XR + 250],
    ['CONSIGNEE', 'consignee_name', 'consignee_address', yTop2, ['TOTAL NO OF', 'CARTOON'], String(total), XR + 232]]
    .forEach(([cap, nameKey, addrKey, y, right, big, bigX]) => {
      if (y > yTop) lines.push(`BAR ${X0},${y},${X1 - X0},2`);
      lines.push(`TEXT ${XL},${y + 8},"1",0,1,1,"${cap}"`);
      lines.push(`TEXT ${XL},${y + 26},"3",0,1,1,"${t(nameKey)}"`);
      lines.push(`BLOCK ${XL},${y + 60},${XR - XL - 14},84,"2",0,1,1,6,0,"${addr(addrKey)}"`);
      lines.push(`TEXT ${XV},${y + 50},"3",0,1,1,"${right[0]}"`);
      lines.push(`TEXT ${XV},${y + 80},"3",0,1,1,"${right[1]}"`);
      lines.push(`TEXT ${bigX},${y + 50},"5",0,1,1,"${big}"`);
    });
  lines.push(`BAR ${X0},${yInv},${X1 - X0},2`);
  lines.push(`TEXT ${XL},${yInv + 9},"2",0,1,1,"Invoice No."`);
  lines.push(`TEXT ${X0 + 304},${yInv + 9},"2",0,1,1,"${t('invoice_no')}"`);
  lines.push(`TEXT ${XV},${yInv + 9},"2",0,1,1,"INVOICE DATE"`);
  lines.push(`TEXT ${XR + 232},${yInv + 9},"2",0,1,1,"${t('invoice_date')}"`);
  rows.forEach(([name, key], i) => {
    const y = yRows + rowH * i;
    lines.push(`BAR ${X0},${y},${X1 - X0},2`);
    lines.push(`TEXT ${XL},${y + 11},"3",0,1,1,"${name}"`);
    // long article names: the smaller font fits ~35 letters in the value column
    lines.push(`TEXT ${XV},${y + 11},"${String(d[key] || '').length > 26 ? '2' : '3'}",0,1,1,"${t(key)}"`);
  });
  lines.push('PRINT 1,1');
  return rotateTsplPortrait(lines).join('\r\n') + '\r\n';
}

/* Barcode for an EAN No: 13 digits = EAN-13, 8 digits = EAN-8, anything else Code 128.
   Returns the TSPL type, the data to send and the width in modules (to centre it). */
function eanBarcode(code) {
  const c = String(code || '').trim();
  if (/^\d{13}$/.test(c)) return { type: 'EAN13', data: c.slice(0, 12), modules: 95 };
  if (/^\d{8}$/.test(c)) return { type: 'EAN8', data: c.slice(0, 7), modules: 67 };
  // Code 128: digits go two per symbol (set C), an odd one costs a set switch
  const digits = /^\d+$/.test(c) && c.length >= 4;
  const data = digits ? (c.length % 2 ? 22 + 11 * ((c.length - 1) / 2) : 11 * (c.length / 2)) : 11 * c.length;
  return { type: '128', data: c, modules: 35 + data };
}

/* IN-DIY label (DUA Lima), drawn 150 x 100 landscape like the customer's sample and then
   turned for the 100 x 150 mm roll (rotateTsplPortrait). Rows: heading, article name,
   EAN digits one per box, PO NO., QUANTITY | qty | INNER inner/qty, Total CTN | CTN No. | barcode.
   v1.280.1: big, heavy fonts ("5" = 32 x 48 dots for values, "3" for captions); a value
   that does not fit drops to the next smaller font; the name takes one or two lines and
   the biggest font that fits. */
const TSPL_FONT = { 2: [12, 20], 3: [16, 24], 4: [24, 32], 5: [32, 48] }; // [width, height] in dots
function indiyTsplLabel(d, cartonNo, total) {
  const t = k => tsplText(d[k]);
  const X0 = 32; const X1 = 1168; const W = X1 - X0;
  const XA = 332; const XS = 172; const XM = 566;
  const yH = 30; const yN = 143; const yD = 214; const yP = 345; const yQ = 428; const yB = 561; const yE = 768;
  const block = (x, w, y, h, font, text, mul = 1, space = 0) => `BLOCK ${x},${y},${w},${h},"${font}",0,${mul},${mul},${space},2,"${text}"`;
  /* one value centred in its cell (x..x+w, y..y+h): the biggest font from the list that fits */
  const fit = (x, w, y, h, text, fonts = [5, 4, 3, 2]) => {
    const s = String(text == null ? '' : text);
    const f = fonts.find(n => s.length * TSPL_FONT[n][0] <= w - 16) || fonts[fonts.length - 1];
    const fh = TSPL_FONT[f][1];
    return block(x, w, y + Math.max(0, Math.round((h - fh) / 2)), fh + 4, f, tsplText(s));
  };
  const ean = String(d.barcode_no || '').trim();
  const name = String(d.item_name || '').trim();
  const inner = String(d.inner_pack || '').trim();
  const qty = String(d.quantity || '').trim();
  const lines = [
    'SIZE 150 mm, 100 mm',
    'GAP 3 mm, 0 mm',
    'DIRECTION 1',
    'REFERENCE 0,0',
    'CLS',
    `BOX ${X0},${yH},${X1},${yE},3`,
    block(X0, W, yH + 8, 100, '5', tsplText(d.label_heading || 'IN-DIY'), 2),
    `BAR ${X0},${yN},${W},3`,
  ];
  // Name: one line in the biggest font that fits, else two lines (word wrap)
  const nh = yD - yN;
  const one = [5, 4].find(n => name.length * TSPL_FONT[n][0] <= W - 24);
  if (one) {
    lines.push(block(X0, W, yN + Math.round((nh - TSPL_FONT[one][1]) / 2), TSPL_FONT[one][1] + 4, one, t('item_name')));
  } else {
    // two lines: allow ~10% for word wrap
    const two = [4, 3].find(n => name.length * TSPL_FONT[n][0] <= (W - 24) * 1.8) || 2;
    const lh = TSPL_FONT[two][1];
    lines.push(block(X0 + 8, W - 16, yN + Math.max(1, Math.round((nh - lh * 2 - 3) / 2)), lh * 2 + 6, two, t('item_name'), 1, 3));
  }
  lines.push(`BAR ${X0},${yD},${W},3`);
  // EAN No: one digit per box across the whole width, double-size digits when the boxes allow
  const chars = ean.split('');
  const cw = W / Math.max(1, chars.length);
  const big = cw >= 70;
  chars.forEach((ch, i) => {
    const x = Math.round(X0 + cw * i);
    if (i > 0) lines.push(`BAR ${x},${yD},3,${yP - yD}`);
    lines.push(big
      ? block(x, Math.round(cw), yD + Math.round((yP - yD - 64) / 2), 68, '4', tsplText(ch), 2)
      : block(x, Math.round(cw), yD + Math.round((yP - yD - 48) / 2), 52, '5', tsplText(ch)));
  });
  lines.push(`BAR ${X0},${yP},${W},3`);
  lines.push(fit(X0, XA - X0, yP, yQ - yP, 'PO NO.', [3, 2]));
  lines.push(fit(XA, X1 - XA, yP, yQ - yP, d.po_no));
  lines.push(`BAR ${X0},${yQ},${W},3`);
  lines.push(fit(X0, XA - X0, yQ, yB - yQ, 'QUANTITY', [3, 2]));
  lines.push(fit(XA, XM - XA, yQ, yB - yQ, qty));
  lines.push(fit(XM, X1 - XM, yQ, yB - yQ, `INNER ${inner}${qty ? '/' + qty : ''}`));
  lines.push(`BAR ${X0},${yB},${W},3`);
  lines.push(block(X0, XS - X0, yB + 75, 28, '3', 'Total'));
  lines.push(block(X0, XS - X0, yB + 105, 28, '3', 'CTN'));
  lines.push(fit(XS, XA - XS, yB, yE - yB, String(total)));
  lines.push(block(XA, XM - XA, yB + 52, 28, '3', 'CTN No.'));
  lines.push(fit(XA, XM - XA, yB + 40, yE - yB - 60, `${cartonNo}/${total}`));
  // the barcode, centred in the right cell, with the EAN No under it
  if (ean) {
    const bc = eanBarcode(ean);
    let narrow = 3;
    while (narrow > 1 && bc.modules * narrow > X1 - XM - 40) narrow--;
    const bx = Math.max(XM + 10, Math.round(XM + (X1 - XM - bc.modules * narrow) / 2));
    lines.push(`BARCODE ${bx},${yB + 20},"${bc.type}",122,0,0,${narrow},${narrow},"${tsplText(bc.data)}"`);
    lines.push(block(XM, X1 - XM, yB + 150, 36, '4', tsplText(ean)));
  }
  lines.push(`BAR ${XA},${yP},3,${yE - yP}`);
  lines.push(`BAR ${XM},${yQ},3,${yE - yQ}`);
  lines.push(`BAR ${XS},${yB},3,${yE - yB}`);
  lines.push('PRINT 1,1');
  return rotateTsplPortrait(lines).join('\r\n') + '\r\n';
}

/* Baazar labels go on a 100 x 150 mm roll (800 x 1200 dots): the 150 x 100 layout above is
   turned 90 degrees clockwise. A landscape point (x, y) lands at (800 - y, x); text and
   blocks get rotation 90, boxes and bars swap their width and height. */
function rotateTsplPortrait(lines) {
  const H = 800;
  return lines.map(l => {
    let m;
    if (l.startsWith('SIZE ')) return 'SIZE 100 mm, 150 mm';
    if ((m = l.match(/^BOX (\d+),(\d+),(\d+),(\d+),(\d+)$/))) {
      const [x0, y0, x1, y1, t] = m.slice(1).map(Number);
      return `BOX ${H - y1},${x0},${H - y0},${x1},${t}`;
    }
    if ((m = l.match(/^BAR (\d+),(\d+),(\d+),(\d+)$/))) {
      const [x, y, w, h] = m.slice(1).map(Number);
      return `BAR ${H - y - h},${x},${h},${w}`;
    }
    if ((m = l.match(/^(TEXT|BLOCK) (\d+),(\d+),(.*)$/))) {
      const x = Number(m[2]); const y = Number(m[3]);
      const rest = m[1] === 'TEXT'
        ? m[4].replace(/^("[^"]*"),0,/, '$1,90,')
        : m[4].replace(/^(\d+,\d+,"[^"]*"),0,/, '$1,90,');
      return `${m[1]} ${H - y},${x},${rest}`;
    }
    if ((m = l.match(/^BARCODE (\d+),(\d+),("[^"]*",\d+,\d+),0,(.*)$/))) {
      return `BARCODE ${H - Number(m[2])},${m[1]},${m[3]},90,${m[4]}`;
    }
    return l;
  });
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
    if (d.party_name && d.label_format === 'indiy') {
      parts.push(indiyTsplLabel(d, n, total));
    } else if (d.party_name) {
      parts.push(partyTsplLabel(d, n, total));
    } else if (template && template.trim()) {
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
    ROW_FIELDS.forEach(f => { r[f] = clean(body && body[f]); });
    r.barcode_no = barcodeKey(r.barcode_no);
    // Party rows: client / vendor / ASN are not on the label and PO No is typed at print time
    if (r.party_name) { r.client_name = ''; r.vendor_name = ''; r.asn_no = ''; r.po_no = ''; }
    return r;
  };
  const getTemplate = async () => {
    const r = await pool.query(`SELECT value FROM billing_barcode_settings WHERE key = 'prn_template'`);
    return r.rows[0] ? r.rows[0].value : '';
  };
  /* Exact party name as saved (matched without case), or null */
  const findParty = async (db, name) => {
    if (!name) return null;
    const r = await db.query(`SELECT * FROM billing_barcode_parties WHERE active AND LOWER(party_name) = LOWER($1) LIMIT 1`, [name]);
    return r.rows[0] || null;
  };
  const MASTER_COLS = ROW_FIELDS.join(', ');
  const MASTER_VALS = ROW_FIELDS.map((_, i) => '$' + (i + 1)).join(',');
  const MASTER_UPSERT = `INSERT INTO billing_barcode_master (${MASTER_COLS}, created_by, updated_by)
     VALUES (${MASTER_VALS}, $${ROW_FIELDS.length + 1}, $${ROW_FIELDS.length + 1})
     ON CONFLICT (barcode_no, po_no) DO UPDATE SET
       ${ROW_FIELDS.filter(f => f !== 'barcode_no' && f !== 'po_no').map(f => `${f}=EXCLUDED.${f}`).join(', ')},
       active=TRUE, updated_by=EXCLUDED.updated_by, updated_at=NOW()
     RETURNING *`;

  /* Master list (search by any text) */
  app.get('/api/billing-barcode/master', async (req, res) => {
    try {
      await ensure();
      const q = clean(req.query.q, 100);
      const params = [];
      let where = 'WHERE active';
      if (q) {
        params.push(`%${q}%`);
        where += ` AND (barcode_no ILIKE $1 OR item_name ILIKE $1 OR po_no ILIKE $1 OR client_name ILIKE $1 OR vendor_name ILIKE $1
                   OR asn_no ILIKE $1 OR party_name ILIKE $1 OR article_desc ILIKE $1)`;
      }
      const r = await pool.query(`SELECT * FROM billing_barcode_master ${where} ORDER BY updated_at DESC, id DESC LIMIT 5000`, params);
      res.json({ ok: true, data: r.rows });
    } catch (e) { sendServerError(res, e); }
  });

  /* Lookup by Barcode No / EAN No - every row that carries it, newest first.
     Party rows come with the party's consignor / consignee and the Invoice No,
     Invoice Date and PO No of that party's last print today (one invoice often
     has several articles, so the next article starts with the same values). */
  app.get('/api/billing-barcode/lookup', async (req, res) => {
    try {
      await ensure();
      const code = barcodeKey(req.query.barcode);
      if (!code) return res.status(400).json({ ok: false, error: 'Enter a Barcode No' });
      const r = await pool.query(
        `SELECT m.*, COALESCE(p.consignor_name, '') AS consignor_name, COALESCE(p.consignor_address, '') AS consignor_address,
                COALESCE(p.consignee_name, '') AS consignee_name, COALESCE(p.consignee_address, '') AS consignee_address, COALESCE(p.label_format, '') AS label_format, COALESCE(p.label_heading, '') AS label_heading,
                lp.invoice_no AS last_invoice_no, lp.invoice_date AS last_invoice_date, lp.po_no AS last_po_no
           FROM billing_barcode_master m
           LEFT JOIN billing_barcode_parties p ON m.party_name <> '' AND p.party_name = m.party_name
           LEFT JOIN LATERAL (
             SELECT bp.invoice_no, bp.invoice_date, bp.po_no FROM billing_barcode_prints bp
              WHERE m.party_name <> '' AND bp.party_name = m.party_name
                AND bp.printed_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
              ORDER BY bp.printed_at DESC LIMIT 1) lp ON TRUE
          WHERE m.active AND UPPER(m.barcode_no) = $1
          ORDER BY m.updated_at DESC, m.id DESC`, [code]);
      res.json({ ok: true, data: r.rows });
    } catch (e) { sendServerError(res, e); }
  });

  /* Add or edit one row (id given = edit) */
  app.post('/api/billing-barcode/master', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const r = pickRow(req.body);
      if (!r.barcode_no) return res.status(400).json({ ok: false, error: r.party_name ? 'EAN No is required' : 'Barcode No is required' });
      if (r.party_name) {
        const party = await findParty(pool, r.party_name);
        if (!party) return res.status(400).json({ ok: false, error: `Party "${r.party_name}" is not in the party list` });
        r.party_name = party.party_name;
      }
      const id = parseInt(req.body && req.body.id, 10);
      // A party row has no PO No, so one EAN can belong to one party only
      const clash = await pool.query(
        `SELECT party_name, client_name FROM billing_barcode_master WHERE active AND barcode_no = $1 AND po_no = $2 AND id <> $3 LIMIT 1`,
        [r.barcode_no, r.po_no, id > 0 ? id : 0]);
      if (clash.rows[0] && (r.party_name || clash.rows[0].party_name) && clash.rows[0].party_name !== r.party_name) {
        const c = clash.rows[0];
        return res.status(409).json({ ok: false, error: `${r.barcode_no} is already in the master for ${c.party_name || c.client_name || 'another row'}` });
      }
      let out;
      if (id > 0) {
        out = await pool.query(
          `UPDATE billing_barcode_master SET ${ROW_FIELDS.map((f, i) => `${f}=$${i + 1}`).join(', ')},
                  active=TRUE, updated_by=$${ROW_FIELDS.length + 1}, updated_at=NOW()
            WHERE id=$${ROW_FIELDS.length + 2} RETURNING *`,
          [...ROW_FIELDS.map(f => r[f]), user, id]);
        if (!out.rows[0]) return res.status(404).json({ ok: false, error: 'Row not found' });
      } else {
        out = await pool.query(MASTER_UPSERT, [...ROW_FIELDS.map(f => r[f]), user]);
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
      const unknown = new Set();
      const parties = new Map((await client.query(`SELECT party_name FROM billing_barcode_parties WHERE active`)).rows
        .map(p => [p.party_name.toLowerCase(), p.party_name]));
      for (const raw of rows) {
        const r = pickRow(raw);
        if (!r.barcode_no) { skipped++; continue; }
        if (r.party_name) {
          const name = parties.get(r.party_name.toLowerCase());
          if (!name) { unknown.add(r.party_name); skipped++; continue; }
          r.party_name = name;
        }
        await client.query(MASTER_UPSERT, [...ROW_FIELDS.map(f => r[f]), user]);
        saved++;
      }
      await client.query('COMMIT');
      res.json({ ok: true, saved, skipped, unknown_parties: [...unknown] });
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

  /* Parties: consignor + consignee, fixed for every label of that party */
  app.get('/api/billing-barcode/parties', async (req, res) => {
    try {
      await ensure();
      const r = await pool.query(
        `SELECT p.*, (SELECT COUNT(*)::int FROM billing_barcode_master m WHERE m.active AND m.party_name = p.party_name) AS articles
           FROM billing_barcode_parties p WHERE p.active ORDER BY p.party_name`);
      res.json({ ok: true, data: r.rows });
    } catch (e) { sendServerError(res, e); }
  });
  /* Add or edit (the name is the key that the master rows and the other servers use, so it cannot be renamed) */
  app.post('/api/billing-barcode/parties', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const b = req.body || {};
      const p = {
        party_name: clean(b.party_name, 150),
        consignor_name: clean(b.consignor_name), consignor_address: cleanLines(b.consignor_address),
        consignee_name: clean(b.consignee_name), consignee_address: cleanLines(b.consignee_address),
        label_format: LABEL_FORMATS.includes(b.label_format) ? b.label_format : '',
        label_heading: clean(b.label_heading, 60),
      };
      if (p.label_format === 'indiy' && !p.label_heading) p.label_heading = 'IN-DIY';
      if (!p.party_name) return res.status(400).json({ ok: false, error: 'Party Name is required' });
      if (!p.label_format && !p.consignee_name) return res.status(400).json({ ok: false, error: 'Consignee name is required' });
      const existing = await pool.query(`SELECT party_name FROM billing_barcode_parties WHERE LOWER(party_name) = LOWER($1) LIMIT 1`, [p.party_name]);
      if (existing.rows[0]) p.party_name = existing.rows[0].party_name;
      const out = await pool.query(
        `INSERT INTO billing_barcode_parties (${PARTY_FIELDS.join(', ')}, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
         ON CONFLICT (party_name) DO UPDATE SET consignor_name=EXCLUDED.consignor_name, consignor_address=EXCLUDED.consignor_address,
           consignee_name=EXCLUDED.consignee_name, consignee_address=EXCLUDED.consignee_address,
           label_format=EXCLUDED.label_format, label_heading=EXCLUDED.label_heading,
           active=TRUE, updated_by=EXCLUDED.updated_by, updated_at=NOW()
         RETURNING *`,
        [...PARTY_FIELDS.map(f => p[f]), user]);
      res.json({ ok: true, data: out.rows[0] });
    } catch (e) { sendServerError(res, e); }
  });
  app.post('/api/billing-barcode/parties/delete', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const name = clean(req.body && req.body.party_name, 150);
      if (!name) return res.status(400).json({ ok: false, error: 'party_name required' });
      const used = await pool.query(`SELECT COUNT(*)::int AS n FROM billing_barcode_master WHERE active AND party_name = $1`, [name]);
      if (used.rows[0].n > 0) return res.status(409).json({ ok: false, error: `Remove this party's ${used.rows[0].n} article(s) from the master first` });
      await pool.query(`UPDATE billing_barcode_parties SET active=FALSE, updated_by=$1, updated_at=NOW() WHERE party_name=$2`, [user, name]);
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
     body: { master_id, total_cartons, from_carton?, to_carton?, po_no?, invoice_no?, invoice_date?, quantity?,
             method: 'print'|'prn'|'direct' }
     or { reprint_id, from_carton?, to_carton?, method } to print again from history. */
  app.post('/api/billing-barcode/print', async (req, res) => {
    const user = requireUser(req, res); if (!user) return;
    try {
      await ensure();
      const b = req.body || {};
      let d;
      let masterId = null;
      let total;
      let reprint = false;
      if (parseInt(b.reprint_id, 10) > 0) {
        const r = await pool.query(`SELECT * FROM billing_barcode_prints WHERE id=$1`, [parseInt(b.reprint_id, 10)]);
        if (!r.rows[0]) return res.status(404).json({ ok: false, error: 'Print history row not found' });
        d = r.rows[0]; masterId = d.master_id; total = d.total_cartons; reprint = true;
      } else {
        const r = await pool.query(
          `SELECT m.*, COALESCE(p.consignor_name, '') AS consignor_name, COALESCE(p.consignor_address, '') AS consignor_address,
                  COALESCE(p.consignee_name, '') AS consignee_name, COALESCE(p.consignee_address, '') AS consignee_address, COALESCE(p.label_format, '') AS label_format, COALESCE(p.label_heading, '') AS label_heading
             FROM billing_barcode_master m
             LEFT JOIN billing_barcode_parties p ON m.party_name <> '' AND p.party_name = m.party_name
            WHERE m.id=$1 AND m.active`, [parseInt(b.master_id, 10) || 0]);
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
      LABEL_FIELDS.forEach(f => { label[f] = d[f] || ''; });
      if (!reprint) {
        // PO No can be changed on the print page for this print (the master stays as it is);
        // a party label also takes its Invoice No and Invoice Date from the print page.
        if (typeof b.po_no === 'string') label.po_no = clean(b.po_no);
        if (label.party_name && label.label_format === 'indiy') {
          label.quantity = clean(b.quantity, 30);
        } else if (label.party_name) {
          label.invoice_no = clean(b.invoice_no, 100);
          label.invoice_date = clean(b.invoice_date, 20);
        }
      }
      const ins = await pool.query(
        `INSERT INTO billing_barcode_prints (master_id, ${LABEL_FIELDS.join(', ')}, total_cartons, from_carton, to_carton, method, printed_by)
         VALUES (${Array.from({ length: LABEL_FIELDS.length + 6 }, (_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
        [masterId, ...LABEL_FIELDS.map(f => label[f]), total, from, to, method, user]);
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
      if (q) {
        params.push(`%${q}%`);
        where = `WHERE barcode_no ILIKE $1 OR item_name ILIKE $1 OR po_no ILIKE $1 OR printed_by ILIKE $1 OR invoice_no ILIKE $1 OR party_name ILIKE $1`;
      }
      const r = await pool.query(`SELECT * FROM billing_barcode_prints ${where} ORDER BY printed_at DESC, id DESC LIMIT 500`, params);
      res.json({ ok: true, data: r.rows, who: who(req) });
    } catch (e) { sendServerError(res, e); }
  });
}

module.exports = { registerBillingBarcodeRoutes, ensureBillingBarcodeSchema, buildPrn, defaultTsplLabel, partyTsplLabel, indiyTsplLabel, eanBarcode, fillTemplate };
