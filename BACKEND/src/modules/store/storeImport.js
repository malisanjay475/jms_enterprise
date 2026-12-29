'use strict';

/**
 * Reads the Corrugated Master Excel. The file is BOM-wise: one row per product, so the same box
 * is on many rows. One item is made per RMItemCode, with the products that use it and the
 * monthly need added up. Rows without a code get one item per name (a temporary STK- code).
 */

const XLSX = require('xlsx');
const { bad, clean, codeOf, nameKey, round3 } = require('./storeCore');

const COLS = {
  code: ['rmitemcode', 'itemcode'],
  name: ['rmitemnameprocess', 'rmitemname', 'itemname'],
  category: ['rmitemtype', 'category'],
  uom: ['rmitemuom', 'uom'],
  l: ['length'], w: ['width'], h: ['height'],
  unit: ['sizeunitifwritten', 'sizeunit'],
  weight: ['weight'], bf: ['bf'], bs: ['bs'], spec: ['specification'],
  vendor1: ['vendor1primary', 'vendor1'], vendor2: ['vendor2backup', 'vendor2'],
  deckle: ['deckleinch', 'deckle'], machine: ['machineeligibility'],
  monthly: ['monthlyrmboxes'],
  pcode: ['bomitemcode'], pname: ['bomitemname'], customer: ['bomtype'], pack: ['bomquantity'], per: ['rmitemquantity']
};
const MAX_ROWS = 50000;
const plain = (v) => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]/g, '');
const numOrNull = (v) => {
  if (v == null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? round3(n) : null;
};

function boxType(name) {
  const m = /\b(outer|inner|liner|partition|tray|plate|sheet|pad)\b/i.exec(name);
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : 'Box';
}
function plyOf(name) {
  const m = /(\d)\s*ply\b/i.exec(name);
  return m ? Number(m[1]) : null;
}
/** The sheet leaves the unit blank for most rows: a side over 70 cannot be inches. */
function unitOf(written, dims) {
  const u = plain(written);
  if (u.startsWith('mm')) return 'mm';
  if (u.startsWith('cm')) return 'cm';
  if (u.startsWith('in')) return 'inch';
  return Math.max(...dims.map((d) => d || 0)) > 70 ? 'mm' : 'inch';
}

/** rows (array of arrays, header first) -> { items, notes, rows, blank } */
function readRows(table) {
  const at = table.findIndex((r) => (r || []).some((c) => COLS.name.includes(plain(c))));
  if (at < 0 || at > 20) throw bad('This is not the Corrugated Master: the column "RMItemName/Process" was not found.');
  const head = table[at].map(plain);
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
  if (col.code < 0) throw bad('The column "RMItemCode" was not found.');
  const body = table.slice(at + 1);
  if (body.length > MAX_ROWS) throw bad(`The file has more than ${MAX_ROWS} rows.`);

  const groups = new Map();
  const notes = [];
  let used = 0;
  body.forEach((r, i) => {
    const get = (k) => (col[k] < 0 ? null : r[col[k]]);
    const name = clean(get('name'), 300);
    const code = codeOf(get('code'));
    if (!name && !code) return;
    if (!code && /^total\b/i.test(name)) return;
    if (!name) { notes.push(`Row ${at + i + 2}: ${code} has no name, skipped.`); return; }
    used += 1;
    const key = code ? `C:${code}` : `N:${nameKey(name)}`;
    let g = groups.get(key);
    if (!g) {
      g = { item_code: code || null, name, rows: [], seen: new Set(), products: [], monthly_qty: 0, weights: new Set() };
      groups.set(key, g);
    }
    g.rows.push(get);
    const w = numOrNull(get('weight'));
    if (w) g.weights.add(w);
    const p = {
      code: clean(get('pcode'), 60), name: clean(get('pname'), 200), customer: clean(get('customer'), 120),
      pack: numOrNull(get('pack')), per: numOrNull(get('per')), monthly: numOrNull(get('monthly')) || 0
    };
    if (!p.code && !p.name) return;
    const same = JSON.stringify(p);
    if (g.seen.has(same)) return; // the same row twice in the sheet
    g.seen.add(same);
    g.products.push(p);
    g.monthly_qty = round3(g.monthly_qty + p.monthly);
  });

  const items = [...groups.values()].map((g) => {
    // First row that has a value: later rows of a code are often left half empty
    const first = (k, read) => { for (const get of g.rows) { const v = read(get(k)); if (v) return v; } return read(null); };
    const text = (k, max) => first(k, (v) => clean(v, max));
    const dims = ['l', 'w', 'h'].map((k) => first(k, numOrNull));
    if (g.weights.size > 1) notes.push(`${g.item_code || g.name}: different weights in the sheet (${[...g.weights].join(', ')} kg), the first is used.`);
    return {
      item_code: g.item_code, name: g.name, category: text('category', 80), box_type: boxType(g.name), ply: plyOf(g.name),
      uom: (text('uom', 15) || 'pcs').toLowerCase(), size_l: dims[0], size_w: dims[1], size_h: dims[2],
      size_unit: unitOf(text('unit', 10), dims), weight_kg: first('weight', numOrNull) || null,
      bf: text('bf', 20), bs: text('bs', 20), spec: text('spec', 300), vendor1: text('vendor1', 80), vendor2: text('vendor2', 80),
      deckle: first('deckle', numOrNull), machine_note: text('machine', 120), monthly_qty: g.monthly_qty, products: g.products
    };
  });
  return { items, notes, rows: used };
}

function readWorkbook(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', dense: true }); } catch (_) { throw bad('The file could not be read. Send an Excel file (.xlsx).'); }
  let error = bad('The Excel file is empty.');
  for (const n of wb.SheetNames) {
    const table = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null });
    if (!table.length) continue;
    try { return readRows(table); } catch (e) { error = e; }
  }
  throw error;
}

const FIELDS = ['name', 'category', 'box_type', 'ply', 'uom', 'size_l', 'size_w', 'size_h', 'size_unit', 'weight_kg', 'bf', 'bs', 'spec',
  'vendor1', 'vendor2', 'deckle', 'machine_note', 'monthly_qty', 'products'];
const NUMERIC = new Set(['ply', 'size_l', 'size_w', 'size_h', 'weight_kg', 'deckle', 'monthly_qty']);
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const val = (f, v) => (f === 'products' ? JSON.stringify(canon(v || [])) : NUMERIC.has(f) ? (v == null ? null : Number(v)) : String(v == null ? '' : v));
const changed = (old, it) => FIELDS.filter((f) => val(f, old[f]) !== val(f, it[f]));

/**
 * What the file would do to the items already in JMS.
 * existing: store_items rows. Returns { add, update, same, coded }.
 * coded: an item kept under a temporary code whose real code is now in the sheet.
 */
function plan(items, existing) {
  const byCode = new Map();
  const temps = new Map();
  existing.forEach((x) => {
    (x.alt_codes || []).forEach((c) => { if (!byCode.has(c)) byCode.set(c, x); });
    if (x.temp_code) temps.set(nameKey(x.name), x);
  });
  existing.forEach((x) => byCode.set(x.item_code, x));
  const taken = new Set(items.map((i) => i.item_code && byCode.get(i.item_code)).filter(Boolean).map((x) => x.id));
  const out = { add: [], update: [], same: 0, coded: 0 };
  let n = Math.max(0, ...existing.flatMap((x) => [x.item_code, ...(x.alt_codes || [])]).map((c) => Number((/^STK-(\d+)$/.exec(c) || [])[1] || 0)));
  items.forEach((it) => {
    let old = it.item_code ? byCode.get(it.item_code) : null;
    if (!old) {
      const t = temps.get(nameKey(it.name));
      if (t && !taken.has(t.id)) { old = t; taken.add(t.id); }
    }
    if (!old) {
      out.add.push(it.item_code ? { ...it, temp_code: false } : { ...it, item_code: `STK-${String(n += 1).padStart(4, '0')}`, temp_code: true });
      return;
    }
    const fields = changed(old, it);
    const newCode = old.temp_code && it.item_code && it.item_code !== old.item_code ? it.item_code : null;
    if (newCode) out.coded += 1;
    if (fields.length || newCode) out.update.push({ old, item: it, fields, newCode }); else out.same += 1;
  });
  return out;
}

module.exports = { readRows, readWorkbook, plan, FIELDS, boxType, plyOf, unitOf };
