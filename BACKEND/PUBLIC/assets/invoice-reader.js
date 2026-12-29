/*
 * Invoice reader for Invoice Monitoring. Everything runs in this browser: photos and PDFs are
 * never sent to an outside service.
 *
 *   1. GST e-invoice QR code (exact: GSTINs, number, date, total, IRN)  - jsQR
 *   2. text of a digital PDF (exact text, no reading needed)            - pdf.js
 *   3. OCR of a photo or scanned PDF                                    - tesseract.js
 *
 * InvoiceReader.prepare(file)        -> { name, pages: [canvas], file: Blob to upload, text }
 * InvoiceReader.read(docs, opts)     -> { fields, unsure: [field], items, readBy, text }
 * The parse* functions are plain text rules (tested in tests/invoiceReader.test.js).
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.InvoiceReader = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // ---------------- text rules ----------------
  const C36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function gstinOk(s) {
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(s)) return false;
    let sum = 0;
    for (let i = 0; i < 14; i++) { const p = C36.indexOf(s[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
    return C36[(36 - (sum % 36)) % 36] === s[14];
  }
  /** Put letters / digits back where OCR mixed them up (O-0, I-1, S-5, B-8, Z-2), then check the check digit. */
  function fixGstin(raw) {
    const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.length !== 15) return null;
    const toD = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6', T: '7' };
    const toL = { 0: 'O', 1: 'I', 5: 'S', 8: 'B', 2: 'Z', 6: 'G' };
    const kind = 'DDLLLLLDDDDLXZX';
    let out = '';
    for (let i = 0; i < 15; i++) {
      const c = s[i];
      out += kind[i] === 'D' ? (toD[c] || c) : kind[i] === 'L' ? (toL[c] || c) : kind[i] === 'Z' ? 'Z' : c;
    }
    const tries = [out];
    // the two free places can be either: try the look-alike too
    [12, 14].forEach((i) => tries.slice().forEach((t) => {
      const alt = toD[t[i]] || toL[t[i]];
      if (alt) tries.push(t.slice(0, i) + alt + t.slice(i + 1));
    }));
    const ok = tries.find(gstinOk);
    if (ok) return ok;
    // B, G and S can each be more than one digit: try one other digit, the check digit decides
    const other = { B: '638', G: '96', S: '58', Z: '7', A: '4', E: '6' };
    const more = [];
    [0, 1, 7, 8, 9, 10].forEach((i) => [...(other[s[i]] || '')].forEach((d) => { const t = out.slice(0, i) + d + out.slice(i + 1); if (gstinOk(t)) more.push(t); }));
    return more.length === 1 ? more[0] : null; // two that fit would be a guess
  }
  function gstins(text) {
    const out = [];
    const re = /(?:^|[^A-Z0-9])([0-9OQDILSBZ]{2} ?[A-Z0-9]{5} ?[A-Z0-9]{4} ?[A-Z0-9] ?[A-Z0-9] ?[Z2] ?[A-Z0-9])(?![A-Z0-9])/gi;
    String(text).split('\n').forEach((line, i) => {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(line))) {
        const g = fixGstin(m[1]);
        if (g && !out.some((x) => x.gstin === g)) out.push({ gstin: g, line: i });
        re.lastIndex = m.index + 1;
      }
    });
    return out;
  }

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  /** 'Doc', 'De¢' and '0ec' are December: one wrong letter is allowed when only one month fits. */
  function monthOf(s) {
    const k = s.slice(0, 3).toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l');
    if (MONTHS[k]) return MONTHS[k];
    const hit = Object.keys(MONTHS).filter((m) => [0, 1, 2].filter((i) => m[i] !== k[i]).length === 1);
    return hit.length === 1 ? MONTHS[hit[0]] : null;
  }
  function validDate(y, mo, d) {
    const x = new Date(Date.UTC(y, (mo || 0) - 1, d));
    if (!mo || y < 2015 || y > 2099 || x.getUTCDate() !== d || x.getUTCMonth() !== mo - 1) return null;
    return x.toISOString().slice(0, 10);
  }
  /** First real date in the text (day first, the Indian way) as YYYY-MM-DD.
   *  'SP/26-27/0417 21-Dec-26' has a date-like invoice number first, so every match is tried. */
  function parseDate(s) {
    const re = /(?:^|\D)(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\s*[-\/. ]\s*(\d{1,2}|[A-Za-z0¢]{3,9})\s*[-\/., ]\s*(\d{4}|\d{2}))(?!\d)/g;
    let m;
    while ((m = re.exec(String(s)))) {
      const y = m[1] ? +m[1] : +m[6] < 100 ? +m[6] + 2000 : +m[6];
      const got = m[1] ? validDate(y, +m[2], +m[3]) : validDate(y, /^\d+$/.test(m[5]) ? +m[5] : monthOf(m[5]), +m[4]);
      if (got) return got;
      re.lastIndex = m.index + 1;
    }
    return null;
  }

  /** Money values on a line, in order. '1,23,456.50' '1 23,456.50' '₹ 500' */
  function moneys(line) {
    return (String(line).match(/\d[\d,]*(?:\.\d{1,3})?/g) || [])
      .map((x) => ({ raw: x, v: Number(x.replace(/,/g, '')) })).filter((x) => Number.isFinite(x.v));
  }
  const lastMoney = (line) => {
    const list = moneys(String(line).replace(/\d+(?:\.\d+)?\s*%/g, ' '));
    const dec = list.filter((x) => /\.\d{2}$/.test(x.raw));
    const x = (dec.length ? dec : list).pop();
    return x ? x.v : null;
  };

  const NOT_NAME = /invoice|original|duplicate|triplicate|recipient|transporter|supplier|gst|irn|ack\b|e-?way|dated|^\W*$|phone|mobile|e-?mail|www\.|page \d|bill of supply|challan|subject to/i;
  const COMPANY = /\b(pvt|private|ltd|limited|llp|industries|enterprises?|polymers?|plast(?:ics?|o)?|traders?|trading|packaging|corporation|company|works|agenc(?:y|ies)|engineering|chemicals?|sons|udyog|products?|& co)\b/i;

  /** Everything the text rules can find. own = our own GSTINs, so the buyer is not taken for the vendor. */
  function parseText(text, own) {
    const raw = String(text || '').split(/\r?\n/);
    const lines = raw.map((l) => l.replace(/\s+/g, ' ').trim());
    // wide gaps are columns: vendor on the left, invoice number and date on the right
    const cols = raw.map((l) => l.trim().split(/\s{3,}/).map((c) => c.trim()).filter(Boolean));
    const f = {};
    const ours = (own || []).map((x) => x.toUpperCase());

    const g = gstins(lines.join('\n'));
    const vendor = g.find((x) => !ours.includes(x.gstin));
    const buyer = g.find((x) => ours.includes(x.gstin)) || (vendor ? g.find((x) => x !== vendor) : null);
    if (vendor) f.vendor_gstin = vendor.gstin;
    if (buyer) f.buyer_gstin = buyer.gstin;

    // vendor name: a company-looking line above the vendor's GSTIN, nearest the top
    const top = cols.slice(0, vendor ? vendor.line + 1 : 12).map((c) => c[0] || '').filter((l) => l.length > 3 && !NOT_NAME.test(l) && /[A-Za-z]{3}/.test(l));
    const name = top.find((l) => COMPANY.test(l)) || (vendor ? top[0] : null);
    if (name) f.vendor_name = name.replace(/^\W+|[^\w).]+$/g, '').replace(/^M\/s\.?\s*/i, '').slice(0, 160);

    /** Value after a label on the same line, else at the start of the next lines (Tally prints it below). */
    const after = (label, value) => {
      for (let i = 0; i < lines.length; i++) {
        const m = label.exec(lines[i]);
        if (!m) continue;
        const rest = lines[i].slice(m.index + m[0].length).replace(/^[\s:.\-#|]+/, '');
        const here = value(rest);
        if (here) return here;
        // a label in the right column has its value in the right column of the lines below
        const right = cols[i].length > 1 && !label.test(cols[i][0]);
        for (let k = 1; k <= 2 && lines[i + k] !== undefined; k++) {
          const c = cols[i + k];
          const v = right && c.length > 1 ? value(c[c.length - 1]) : value(lines[i + k]) || (c.length > 1 ? value(c[c.length - 1]) : null);
          if (v) return v;
        }
      }
      return null;
    };
    const code = (s) => {
      const m = /^[^A-Za-z0-9]*([A-Za-z0-9][A-Za-z0-9\/\-_.]{0,30})/.exec(s);
      const v = m && m[1].replace(/[.\-_\/]+$/, '');
      return v && /\d/.test(v) && !parseDateOnly(v) ? v : null;
    };
    const parseDateOnly = (v) => /^\d{1,2}[-\/.](\d{1,2}|[A-Za-z]{3,9})[-\/.]\d{2,4}$/.test(v);

    const invNo = after(/\b(?:tax\s+)?(?:invoice|inv|bill)\s*(?:no|number|num|#)\b\.?/i, code);
    if (invNo) f.invoice_no = invNo;
    const date = after(/\b(?:invoice|inv|bill)\s*(?:date|dt)\b\.?/i, parseDate) || after(/\bdated?\b/i, parseDate) || parseDate(lines.join('\n'));
    if (date) f.invoice_date = date;
    const po = after(/\b(?:p\.?\s?o\.?|purchase order|buyer'?s order)\s*(?:no|number|ref)?\b\.?/i, code);
    if (po) f.po_no = po;

    const flat = lines.join(' ');
    const irn = /\b[0-9a-f]{64}\b/i.exec(flat.replace(/([0-9a-f]{20,})-?\s+(?=[0-9a-f]{8,})/gi, '$1'));
    if (irn) f.irn = irn[0].toLowerCase();
    const eway = /e-?\s?way\s*bill\D{0,20}(\d{4}\s?\d{4}\s?\d{4})(?!\d)/i.exec(flat);
    if (eway) f.eway_no = eway[1].replace(/\s/g, '');
    const veh = /\b([A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{4})\b/.exec(flat);
    if (veh) f.vehicle_no = veh[1].replace(/[ -]/g, '');

    // money: the last amount on the line that carries the label
    const onLine = (re, not) => {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!re.test(lines[i]) || (not && not.test(lines[i]))) continue;
        const v = lastMoney(lines[i].replace(re, ' '));
        if (v != null) return v;
      }
      return null;
    };
    const set = (k, v) => { if (v != null) f[k] = v; };
    set('total', onLine(/\b(?:grand total|invoice (?:value|total)|total (?:invoice )?(?:amount|value)(?: payable)?|amount payable|net (?:amount|payable))\b/i, /before|words|tax amount|taxable/i));
    if (f.total == null) set('total', onLine(/^\W*total\b/i, /tax|qty|quantity|before/i));
    set('taxable', onLine(/\b(?:taxable (?:value|amount|amt)|sub\s?-?total|total before tax)\b/i));
    ['cgst', 'sgst', 'igst'].forEach((k) => set(k, onLine(new RegExp(`\\b(?:(?:output|input) )?${k}\\b`, 'i'), /cgst.*sgst|igst.*cgst/i)));
    set('freight', onLine(/\b(?:freight|transport(?:ation)? charges?)\b/i));
    const ro = onLine(/\bround(?:ed|ing)?[ -]?off\b/i);
    if (ro != null && ro < 1) f.round_off = /round(?:ed|ing)?[ -]?off\D*(?:-|\(-?\))\s*\d/i.test(flat) ? -ro : ro;

    return { fields: f, items: parseItems(lines) };
  }

  /** Item rows: description, HSN (4-8 digits), then quantity, rate and amount. Best effort; people check them. */
  function parseItems(lines) {
    const out = [];
    for (const line of lines) {
      const m = /^(?:\d{1,3}[\s.)|]+)?(.*?[A-Za-z]{2}.*?)[\s|]+(\d{4}|\d{6}|\d{8})[\s|]+(.*\d.*)$/.exec(line);
      if (!m || /total|gstin|invoice|phone|pin\b|a\/c|account|ifsc/i.test(line)) continue;
      const rest = m[3];
      const pct = /(\d{1,2}(?:\.\d+)?)\s*%/.exec(rest);
      const nums = moneys(rest.replace(/\d{1,2}(?:\.\d+)?\s*%/g, ' '));
      if (nums.length < 2) continue;
      const amount = nums[nums.length - 1].v;
      const unit = /\b(kgs?|nos?|pcs|mtrs?|mt|ltrs?|box(?:es)?|bags?|sets?|rolls?|ton(?:ne)?s?|gms?|dozen|pkts?)\b/i.exec(rest);
      const it = { description: m[1].replace(/[|\s]+$/, '').slice(0, 300), hsn: m[2], amount };
      if (pct) it.tax_pct = Number(pct[1]);
      if (unit) it.unit = unit[1].toUpperCase();
      // quantity x rate = amount tells which numbers are which
      for (let i = 0; i < nums.length - 1 && it.qty == null; i++) {
        for (let k = i + 1; k < nums.length - 1; k++) {
          if (Math.abs(nums[i].v * nums[k].v - amount) <= Math.max(1, amount * 0.005)) { it.qty = nums[i].v; it.rate = nums[k].v; break; }
        }
      }
      if (it.qty == null) {
        // an address with a PIN code looks like a row too: without qty x rate, the amount must have paise
        if (!/\.\d{2}$/.test(nums[nums.length - 1].raw)) continue;
        it.qty = nums[0].v;
      }
      out.push(it);
    }
    return out.slice(0, 100);
  }

  // ---------------- words with their place on the page ----------------
  // A word: { t: text, x0, y0, x1, y1, c: confidence 0-100 }. In a photo a value mostly stands under its
  // label, so the place says more than the order of the text.
  const near = (a, b) => { // edit distance, only useful for short words
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let k = 1; k <= b.length; k++) d[0][k] = k;
    for (let i = 1; i <= a.length; i++) for (let k = 1; k <= b.length; k++) d[i][k] = Math.min(d[i - 1][k] + 1, d[i][k - 1] + 1, d[i - 1][k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const median = (l) => (l.length ? l.slice().sort((a, b) => a - b)[l.length >> 1] : 0);

  const VOCAB = ['invoice', 'vehicle', 'delivery', 'dispatch', 'dispatched', 'quantity', 'description', 'destination', 'reference', 'chargeable', 'consignee', 'taxable', 'purchase'];
  /** 'irvosce' is 'Invoice': label words with one or two wrong letters are put right, so the labels are found. */
  const label = (t) => {
    const k = t.toLowerCase().replace(/[^a-z]/g, '');
    if (k.length < 6 || VOCAB.includes(k)) return t;
    const hit = VOCAB.find((v) => Math.abs(v.length - k.length) < 3 && near(v, k) <= 2);
    return hit ? hit[0].toUpperCase() + hit.slice(1) : t;
  };

  /** Words to rows of cells. A cell is words close together; a wide gap starts the next cell. */
  function layout(words) {
    const ws = (words || []).filter((w) => w.t && w.t.trim() && !/^[|_\-—–~.,'"`:;=\\\/\[\](){}]+$/.test(w.t)).map((w) => ({ ...w, t: label(w.t) }));
    const h = median(ws.filter((w) => /[A-Za-z0-9]{3}/.test(w.t)).map((w) => w.y1 - w.y0)) || 1;
    const mid = (w) => (w.y0 + w.y1) / 2;
    const rows = [];
    ws.filter((w) => w.y1 - w.y0 < h * 2.6).sort((a, b) => a.x0 - b.x0).forEach((w) => {
      // compare with the nearest word on the left in each row: rows may still bend a little
      let best = null, gap = h * 0.55;
      rows.forEach((r) => {
        const l = r[r.length - 1];
        const d = Math.abs(mid(l) - mid(w));
        if (d < gap && w.x0 > l.x0 + (l.x1 - l.x0) * 0.5) { best = r; gap = d; }
      });
      if (best) best.push(w); else rows.push([w]);
    });
    const out = rows.map((r) => {
      const cells = [];
      r.forEach((w) => {
        const c = cells[cells.length - 1];
        if (c && w.x0 - c.x1 < h * 1.3 && !(/^date[do]$/i.test(w.t) && /no\W*$/i.test(c.words[c.words.length - 1].t))) { c.words.push(w); c.x1 = Math.max(c.x1, w.x1); c.y0 = Math.min(c.y0, w.y0); c.y1 = Math.max(c.y1, w.y1); } else cells.push({ words: [w], x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 });
      });
      cells.forEach((c) => { c.t = c.words.map((w) => w.t).join(' '); });
      return { y: median(r.map(mid)), cells, words: r, t: cells.map((c) => c.t).join('    ') };
    }).sort((a, b) => a.y - b.y);
    return { h, rows: out, text: out.map((r) => r.t).join('\n') };
  }

  const LABELS = {
    invoice_no: /\b(?:tax\s+)?(?:invoice|inv|bill)\s*(?:no|number|num|#)(?![a-z])/i,
    invoice_date: /\b(?:invoice|inv|bill)\s*(?:date|dt)\b|^\W*date[do]?\b|\bdated\b/i,
    po_no: /\b(?:(?:buyer|customer|purchase|your)\W{0,2}s?\W*order|p\.?\s?o\.?)\s*(?:no|number|ref)\b/i,
    vehicle_no: /\b(?:motor\s*)?vehicle\s*(?:no|number)\b/i,
    eway_no: /\be-?\s?way\s*bill\b/i
  };
  const ANY_LABEL = /\b(?:no|number|dated?|note|terms|through|destination|order|references?|delivery|dispatch(?:ed)?|lading|code)\b[\s.:]*$/i;
  const PLACE = /^[A-Z]{2}$/;
  const STATES = 'AN AP AR AS BR CG CH DD DL DN GA GJ HP HR JH JK KA KL LA LD MH ML MN MP MZ NL OD OR PB PY RJ SK TG TN TR TS UK UP UT WB'.split(' ');
  /** An Indian vehicle number, with look-alike letters and digits put right. null when it is not one. */
  function vehicleNo(raw) {
    const s = String(raw).toUpperCase().replace(/^\W*([GO])\s?[)}\]|!]/, 'GJ').replace(/[^A-Z0-9]/g, '');
    const toD = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6', T: '7' };
    const toL = { 0: 'O', 1: 'I', 5: 'S', 8: 'B', 2: 'Z', 6: 'G' };
    for (const series of [2, 1, 3]) {
      for (const rto of [2, 1]) {
        if (s.length !== 6 + series + rto || (rto === 1 && !/^DL/.test(s))) continue; // only Delhi writes one digit
        const fix = (t, map) => [...t].map((c) => map[c] || c).join('');
        const st = fix(s.slice(0, 2), toL), r = fix(s.slice(2, 2 + rto), toD), a = fix(s.slice(2 + rto, 2 + rto + series), toL), n = fix(s.slice(-4), toD);
        if (PLACE.test(st) && STATES.includes(st) && /^\d+$/.test(r) && /^[A-Z]+$/.test(a) && /^\d{4}$/.test(n)) return st + r + a + n;
      }
    }
    return null;
  }
  const findVehicle = (t) => {
    const re = /(?:[A-Za-z0-9]{2}|[GO] ?[)}\]|!])[ .\-]*[A-Za-z0-9]{1,2}[ .\-]?[A-Za-z0-9]{1,3}[ .\-]?[A-Za-z0-9]{4}(?![A-Za-z0-9])/g;
    let m;
    while ((m = re.exec(String(t)))) { const v = vehicleNo(m[0]); if (v) return v; re.lastIndex = m.index + 1; }
    return null;
  };
  /** One or more document numbers: '290', 'SP/26-27/0417', '3125, 3135'. */
  function docNo(raw, many) {
    const list = String(raw).split(many ? /\s*[,&]\s*|\s{2,}/ : /\s+/).map((x) => x.trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(Boolean);
    const good = list.filter((v) => /\d/.test(v) && /^[A-Za-z0-9][A-Za-z0-9\/\-_. ]{0,24}$/.test(v) && !/^\d{1,2}[-\/.](\d{1,2}|[A-Za-z]{3,9})[-\/.]\d{2,4}$/.test(v) && !/ [A-Za-z]{3,}/.test(v));
    if (!good.length || !/^\W*[A-Za-z]{0,6}[\W\s]?\d|^\W*[A-Za-z0-9\/\-]*\d/.test(String(raw))) return null;
    return many ? good.join(', ') : good[0];
  }
  const VALUE = {
    invoice_no: (t) => docNo(t), po_no: (t) => docNo(t, true), vehicle_no: findVehicle, invoice_date: (t) => parseDate(t),
    eway_no: (t) => { const m = /(?:^|\D)(\d{4}\s?\d{4}\s?\d{4})(?!\d)/.exec(t); return m ? m[1].replace(/\s/g, '') : null; }
  };

  /** Where the value of each label stands: right after it, or under it. { key: { x0, y0, x1, y1, text, value } } */
  function boxes(lay) {
    const out = {};
    const { h } = lay;
    let { rows } = lay;
    // the usual box: 'Invoice No.' left of the first 'Dated'. When a crease spoils the word Invoice, the place still tells.
    if (!rows.some((r) => LABELS.invoice_no.test(r.t))) {
      const i = rows.findIndex((r) => r.cells.some((c, n) => n && /^\W*dated\b/i.test(c.t)));
      const n = i < 0 ? -1 : rows[i].cells.findIndex((c) => /^\W*dated\b/i.test(c.t)) - 1;
      const c = n >= 0 ? rows[i].cells[n] : null;
      const last = c && c.words[c.words.length - 1];
      if (last && /^no\W*$/i.test(last.t) && c.words.length < 4 && !/order|doc|note|ack|way|ref|bill/i.test(c.t)) {
        const w = [{ ...last, t: 'Invoice', x0: last.x0 - h * 4 }, last]; // the word stands left of 'No'
        rows = rows.map((r, q) => (q === i ? { ...r, cells: r.cells.map((x) => (x === c ? { ...c, words: w, t: 'Invoice No', guess: true } : x)) } : r));
      }
    }
    const labelAt = (c) => ANY_LABEL.test(c.t) || Object.values(LABELS).some((re) => re.test(c.t));
    Object.entries(LABELS).forEach(([key, re]) => {
      const found = [];
      rows.forEach((r, ri) => r.cells.forEach((c, ci) => {
        const m = re.exec(c.t);
        if (!m || /bank|a\/c|ack\b/i.test(c.t)) return;
        if (key === 'invoice_date' && /^\W*date/i.test(m[0]) && /ack|order/i.test((r.cells[ci - 1] || {}).t || '')) return;
        // the first word of the label gives the left edge of its column
        let n = 0, k = 0;
        for (; k < c.words.length; k++) { if (n + c.words[k].t.length >= m.index + 1) break; n += c.words[k].t.length + 1; }
        const w = c.words[Math.min(k, c.words.length - 1)];
        const next = r.cells[ci + 1];
        const right = c.t.slice(m.index + m[0].length).replace(/^[\s:.\-#|]+/, '');
        const box = { guess: !!c.guess, x0: w.x0 - h * 0.6, x1: Math.max(c.x1 + h * 4, w.x0 + h * 9), y0: c.y0, y1: c.y1 + h * 2.2, below: c.y1, row: ri };
        if (next && next.x0 > w.x0 + h * 3) box.x1 = Math.min(box.x1, next.x0 - h * 0.3);
        let v = right && !/^(?:e-?way|dated?|&)/i.test(right) ? VALUE[key](right) : null;
        let text = v ? right : '';
        if (v) { box.y1 = c.y1 + h * 0.4; box.x1 = c.x1 + h * 0.6; box.below = null; }
        if (!v && next && !labelAt(next) && next.x0 - c.x1 < h * 14 && /^\W*[A-Za-z0-9]/.test(next.t) && VALUE[key](next.t)) {
          v = VALUE[key](next.t); text = next.t; Object.assign(box, { x0: next.x0 - h * 0.5, x1: next.x1 + h * 0.5, y1: Math.max(c.y1, next.y1) + h * 0.4, y0: next.y0 - h * 0.3, below: null });
        }
        for (let q = ri + 1; !v && q < rows.length && rows[q].y - r.y < h * 3.1; q++) {
          // words under the label, up to the next column
          const under = rows[q].words.filter((x) => x.x1 > box.x0 && x.x0 < box.x1 && x.x0 > box.x0 - h);
          const t = under.map((x) => x.t).join(' ');
          if (!t || (Object.values(LABELS).some((l) => l.test(t)) || ANY_LABEL.test(t))) { if (t) break; continue; }
          v = VALUE[key](t); text = t;
        }
        found.push(Object.assign(box, { text, value: v || null }));
      }));
      const best = found.find((x) => x.value) || found[0];
      if (best) out[key] = key === 'invoice_date' ? found[0] : best;
      // the date beside the invoice number is the invoice date, also when it could not be read
      if (key === 'invoice_date' && out.invoice_no && found.length > 1) out[key] = found.slice().sort((a, b) => Math.abs(a.row - out.invoice_no.row) - Math.abs(b.row - out.invoice_no.row))[0];
    });
    return out;
  }

  const BUYER_HEAD = /\b(?:buyer|consignee|bill(?:ed)?\s*to|ship(?:ped)?\s*to|customer|receiver|party)\b/i;
  /** Places of the GSTINs: the seller's stands before any 'Buyer' or 'Consignee' heading. */
  function gstinBoxes(lay) {
    const out = [], heads = [];
    const isGst = (x) => /\bGST\s*[I1l]?\s*N?\b|GSTIN|UIN\b/i.test(x.t) && !/total|rate|amount/i.test(x.t);
    lay.rows.forEach((r) => {
      r.cells.forEach((c) => { if (BUYER_HEAD.test(c.t) && !/order/i.test(c.t)) heads.push(c); });
      // seller and buyer can stand side by side: every cell counts
      r.cells.forEach((c, i) => {
        if (!isGst(c)) return;
        const next = r.cells[i + 1];
        const value = next && !isGst(next) && next.x0 - c.x1 < lay.h * 12 && /[A-Z0-9]{5}/i.test(next.t) ? next : null;
        const other = r.cells.slice(i + 1).find((x) => x !== value);
        let x1 = Math.max(value ? value.x1 : c.x1, c.x0 + lay.h * 17) + lay.h;
        if (other) x1 = Math.max(value ? value.x1 : c.x1, Math.min(x1, other.x0 - lay.h * 0.3));
        out.push({ x0: c.x0 - lay.h * 0.5, x1, y0: c.y0 - lay.h * 0.35, y1: c.y1 + lay.h * 0.35, text: c.t + ' ' + (value ? value.t : ''), buyer: heads.some((q) => Math.abs(q.x0 - c.x0) < lay.h * 12) });
      });
    });
    return out;
  }

  const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, crore: 1e7, crores: 1e7 };
  const NUM_KEYS = Object.keys(NUM);
  /** 'Twenty Two Thousand Eight Hundred Ninety Two Only' -> 22892. Paise and small reading mistakes are allowed. */
  function wordsToNumber(text) {
    let sum = 0, cur = 0, seen = 0, paise = false, p = 0;
    // 'and Fifty Paise' and 'Paise Fifty' both to the second form
    const plain = String(text).toLowerCase().replace(/[^a-z]+/g, ' ').trim().replace(/ and ((?:[a-z]+ ){1,2})pais[a-z]*/, ' paise $1');
    for (const raw of plain.split(' ')) {
      if (/^only$/.test(raw)) break;
      if (/^pais/.test(raw)) { paise = true; continue; }
      let k = raw in NUM ? raw : null;
      if (!k && raw.length >= 5) { const c = NUM_KEYS.filter((x) => Math.abs(x.length - raw.length) < 3 && near(x, raw) <= (raw.length > 6 ? 2 : 1)); if (c.length === 1) k = c[0]; }
      if (!k) continue;
      const v = NUM[k]; seen++;
      if (paise) p += v < 100 ? v : 0;
      else if (v === 100) cur = (cur || 1) * 100;
      else if (v >= 1000) { sum += (cur || 1) * v; cur = 0; } else cur += v;
    }
    return seen > 1 || sum ? Math.round((sum + cur + p / 100) * 100) / 100 : null;
  }

  const RATES = [5, 18, 12, 28, 40, 3, 0.25, 1.5, 6, 7.5];
  const same = (a, b, tol) => Math.abs(a - b) <= tol;
  /** Amounts that prove each other: taxable + GST at a real rate = total. Also finds them without any label. */
  function provenTotals(lay, words, itemSum) {
    const all = itemSum ? [itemSum] : [];
    const alt = []; // the rupee sign is often read as a digit: 298,943.00 can be 98,943.00
    lay.rows.forEach((r) => moneys(r.t.replace(/(\d)\s+(?=[,.]\d)/g, '$1')).forEach((m) => {
      if (/\.\d{2}$/.test(m.raw)) { all.push(m.v); if (/^\d\d+[\d,]*\./.test(m.raw)) alt.push(Number(m.raw.slice(1).replace(/,/g, ''))); }
      // a lost decimal point: 1,74600 or 1940000
      else if (/^\d[\d,]{4,}$/.test(m.raw) && m.v < 1e10) all.push(m.v / 100);
    }));
    const set = [...new Set(all.filter((v) => v > 0))].sort((a, b) => b - a).slice(0, 80);
    const igst = lay.rows.some((r) => /\b[I1l]GST\b/i.test(r.t) && /\d/.test(r.t)) && !lay.rows.some((r) => /\bCGST\b/i.test(r.t));
    let best = null;
    const totals = words ? [words].concat(set.filter((v) => same(v, words, 1))) : set.concat(alt.filter((v) => v > 0 && !set.includes(v)));
    for (const total of totals) {
      for (const base of set) {
        if (base >= total) continue;
        const tax = total - base;
        for (const rate of RATES) {
          if (!same(tax, base * rate / 100, 1.02)) continue;
          const exact = Math.round(base * rate) / 100;
          const half = Math.round(base * rate / 2) / 100;
          const one = set.find((v) => same(v, exact, 0.02)), two = set.find((v) => same(v, half, 0.02));
          const got = igst ? one : two != null ? two : one;
          if (got == null) continue;
          const f = { total, taxable: base };
          if (!igst && two != null) { f.cgst = two; f.sgst = two; } else f.igst = one;
          const off = Math.round((total - base - (f.igst || f.cgst + f.sgst)) * 100) / 100;
          if (off) f.round_off = off;
          const score = (words ? 4 : 0) + all.filter((v) => v === total).length + all.filter((v) => v === base).length + (off ? 0 : 1);
          if (!best || score > best.score || (score === best.score && total > best.f.total)) best = { f, score };
        }
      }
    }
    return best ? best.f : null;
  }

  /** Quantity x rate = amount, also when OCR lost a decimal point (2.00 read as 200, 0.65 as 065). */
  function qtyRate(nums, amountRaw) {
    const whole = (m) => !/\./.test(m.raw);
    // [value, how unlikely]: a rate loses its point more often than a quantity
    const rates = (m) => (whole(m) ? [[m.v, /^0/.test(m.raw) ? 9 : 0], [m.v / 100, 1], [m.v / 10, 4], [m.v / 1000, 5]] : [[m.v, 0]]);
    const qtys = (m) => (whole(m) ? [[m.v, 0], [m.v / 1000, 3], [m.v / 100, 3]] : [[m.v, 0]]);
    const amounts = whole(amountRaw) ? [[amountRaw.v / 100, 1], [amountRaw.v, 2]] : [[amountRaw.v, 0]];
    let best = null;
    for (const [amount, ca] of amounts) {
      for (let i = 0; i < nums.length; i++) {
        for (let k = i + 1; k < nums.length; k++) {
          for (const [rate, cr] of rates(nums[k])) {
            for (const [qty, cq] of qtys(nums[i])) {
              const cost = ca + cr + cq;
              if (qty > 0 && rate > 0 && Math.abs(qty * rate - amount) <= Math.max(0.6, amount * 0.0005) && (!best || cost < best.cost)) best = { qty, rate, amount, cost };
            }
          }
        }
      }
    }
    return best;
  }
  const UNIT = /\b(kgs?|nos?|pcs|pes|mtrs?|mt|ltrs?|box(?:es)?|bags?|sets?|rolls?|ton(?:ne)?s?|gms?|dozen|pkts?|bdl|pairs?)\b/i;
  /** Item rows by place: the HSN column splits the description from the numbers. */
  function layoutItems(lay, again) {
    const { rows, h } = lay;
    const out = [];
    const stop = rows.findIndex((r) => /chargeable|in words|tax amount|bank details/i.test(r.t));
    const head = rows.findIndex((r) => /description|particulars/i.test(r.t) && /hsn|sac|quantity|qty|rate|amount/i.test(r.t));
    const body = rows.slice(head >= 0 && (stop < 0 || head < stop) ? head + 1 : 0, stop > 0 ? stop : rows.length);
    let last = null;
    body.forEach((r) => {
      const at = r.words.findIndex((w, i) => i > 0 && /^\W?(\d{4}|\d{6}|\d{8})\W?$/.test(w.t) && r.words.slice(0, i).some((x) => /[A-Za-z]{2}/.test(x.t)) && r.words.length - i > 2);
      const right = at > 0 ? r.words.slice(at + 1).map((w) => w.t).join(' ') : '';
      const nums = moneys(right.replace(/\d{1,2}(?:\.\d+)?\s*%/g, ' '));
      if (at > 0 && nums.length > 1 && !/gstin|phone|pin\b|a\/c|ifsc|state name/i.test(r.t)) {
        let left = r.words.slice(0, at);
        const hsn = r.words[at].t.replace(/\D/g, '');
        // serial number and packages columns before the description
        while (left.length > 1 && /^\W*\d{1,3}\W*$/.test(left[0].t) && left[1].x0 - left[0].x1 > h * 0.35) left = left.slice(1);
        const description = left.map((w) => w.t).join(' ').replace(/^\d{1,2}[\s.)|\/]+(?=[A-Z])/, '').replace(/^\W+|[|\s]+$/g, '');
        const pct = /(\d{1,2}(?:\.\d+)?)\s*%/.exec(right);
        const unit = UNIT.exec(right);
        let proven = qtyRate(nums.slice(0, -1), nums[nums.length - 1]);
        const box = { x0: r.words[at].x0 - h * 0.4, x1: r.words[r.words.length - 1].x1 + h * 0.6, y0: r.y - h * 1.05, y1: r.y + h * 1.05 };
        // the numbers do not prove each other: use the closer looks at this row
        ((again && again[out.length]) || []).forEach((t) => {
          if (proven) return;
          const n = moneys(t.replace(/^\W*\d{6,8}/, ' ').replace(/\d{1,2}(?:\.\d+)?\s*%/g, ' '));
          if (n.length > 2) proven = qtyRate(n.slice(0, -1), n[n.length - 1]);
        });
        const it = { description: description.slice(0, 300), hsn, amount: proven ? proven.amount : nums[nums.length - 1].v };
        // without proof the quantity stays empty: Store types it from the paper
        if (proven) { it.qty = proven.qty; it.rate = proven.rate; } else if (/\.\d{2}$/.test(nums[nums.length - 1].raw)) it.box = box; else return;
        if (pct) it.tax_pct = Number(pct[1]);
        if (unit) it.unit = unit[1].toUpperCase().replace('PES', 'PCS');
        out.push(it);
        last = { it, y: r.y, x0: left[0].x0, x1: r.words[at].x0, more: 0 };
        return;
      }
      // a second line of the description, right under the first
      if (!last || last.more >= 2 || r.y - last.y > h * 2.1) { if (last && r.y - last.y > h * 2.1) last = null; return; }
      const t = r.words.filter((w) => w.x0 > last.x0 - h && w.x1 < last.x1 + h * 0.5 && w.c > 45);
      if (!t.length || /gst|total|round|freight/i.test(r.t)) return;
      last.it.description = (last.it.description + ' ' + t.map((w) => w.t).join(' ')).slice(0, 300);
      last.y = r.y; last.more++;
    });
    return out.slice(0, 100);
  }

  /** Everything from the words of one page. again = second looks at one box: { key: [text] }, gstin: [[text]] */
  function parseWords(words, own, again) {
    const lay = layout(words);
    const more = again || {};
    const base = parseText(lay.text, own);
    const f = base.fields;
    const bx = boxes(lay);
    const doubt = [];
    /** The reading that most looks agree on; the first look decides a tie. No clear majority = a doubtful field. */
    const vote = (list, key) => {
      const n = {};
      list.filter(Boolean).forEach((v) => { n[v] = (n[v] || 0) + 1; });
      const best = Object.keys(n).sort((a, b) => n[b] - n[a] || list.indexOf(a) - list.indexOf(b))[0] || null;
      if (best && key && list.length > 1 && n[best] < 0.6 * list.filter(Boolean).length) doubt.push(key);
      return best;
    };
    Object.keys(LABELS).forEach((k) => {
      if (!bx[k]) return;
      const v = vote([bx[k].value].concat((more[k] || []).map((t) => VALUE[k](t))), k);
      // the label is on the paper: an empty box is better than a value from somewhere else
      if (v) f[k] = v; else delete f[k];
      if (v && bx[k].guess && !doubt.includes(k)) doubt.push(k);
    });
    if (f.po_no && !bx.po_no) delete f.po_no;
    if (!f.vehicle_no) { const v = findVehicle(lay.rows.filter((r) => /vehicle|truck|lorry/i.test(r.t)).map((r) => r.t).join('\n')); if (v) f.vehicle_no = v; }

    const ours = (own || []).map((x) => x.toUpperCase());
    const places = gstinBoxes(lay).map((b, i) => ({ buyer: b.buyer, gstin: vote([b.text].concat((more.gstin || [])[i] || []).map((t) => (gstins(t)[0] || {}).gstin)) }));
    if (places.length) {
      delete f.vendor_gstin; delete f.buyer_gstin;
      const seller = places.find((p) => p.gstin && !p.buyer && !ours.includes(p.gstin));
      const buyer = places.find((p) => p.gstin && (ours.includes(p.gstin) || p.buyer)) || (seller && places.find((p) => p.gstin && p.gstin !== seller.gstin));
      if (seller) f.vendor_gstin = seller.gstin;
      if (buyer) f.buyer_gstin = buyer.gstin;
    }
    if (f.vendor_name) f.vendor_name = f.vendor_name.replace(/\b(?!ltd|co|pvt|inc)(\w+)\.$/i, '$1');

    // the amount in words is the best proof of the grand total
    let words1 = null;
    lay.rows.forEach((r, i) => {
      if (words1 || !/\b(?:rupees|INR|Rs)\b|\bonly\b/i.test(r.t) || /tax amount/i.test(r.t) || (lay.rows[i - 1] && /tax amount/i.test(lay.rows[i - 1].t))) return;
      const c = r.cells.find((x) => wordsToNumber(x.t) != null);
      if (!c) return;
      const under = /only/i.test(c.t) || !lay.rows[i + 1] ? '' : (lay.rows[i + 1].cells.find((x) => Math.abs(x.x0 - c.x0) < lay.h * 3) || { t: '' }).t;
      words1 = wordsToNumber(c.t + ' ' + under);
    });
    // words that no printed amount confirms were not read completely
    const printed = moneys(lay.text).some((m) => words1 && (same(m.v, words1, 0.99) || same(m.v / 100, words1, 0.99)));
    const items = layoutItems(lay, more.items);
    const itemSum = items.length && items.every((i) => i.qty != null) ? Math.round(items.reduce((t, i) => t + i.amount, 0) * 100) / 100 : 0;
    const SUMS = ['total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off'];
    let proven = words1 && provenTotals(lay, words1, itemSum);
    if (!proven) {
      const sub = provenTotals(lay, null, itemSum);
      const labelled = f.total;
      // freight, other charges or two tax rates: what adds up is then only a subtotal of a larger printed total.
      // (298,943 for 98,943 is a rupee sign read as a digit, 118000 for 1,180.00 a lost decimal point: not larger totals.)
      const rest = labelled ? Number(String(labelled).slice(1)) : 0;
      const misread = sub && labelled && [rest, labelled / 100, rest / 100].some((v) => Math.abs(v - sub.total) < 0.02);
      const larger = words1 && printed ? words1 : sub && labelled > sub.total + 1 && !misread ? labelled : null;
      if (larger && !(sub && same(sub.total, larger, 1))) {
        // two tax rates: the printed taxable value and taxes cover more than the one group that adds up
        const parts = (f.taxable || 0) + (f.cgst || 0) + (f.sgst || 0) + (f.igst || 0);
        const keep = sub && f.taxable && parts >= sub.total - 1 && parts <= larger + 1;
        if (sub && sub.total < larger && !keep) { SUMS.forEach((k) => { delete f[k]; }); Object.assign(f, sub); delete f.round_off; }
        f.total = larger;
        SUMS.forEach((k) => { if (f[k] != null && !(k === 'total' && words1 && printed)) doubt.push(k); });
      } else proven = sub;
    }
    if (proven) { SUMS.forEach((k) => { delete f[k]; }); Object.assign(f, proven); } else if (!doubt.includes('taxable') && !(words1 && printed)) SUMS.forEach((k) => { if (f[k] != null && !doubt.includes(k)) doubt.push(k); }); // nothing confirms them
    items.forEach((i) => { if (!again) return; delete i.box; });
    return { fields: f, doubt, items: items.length ? items : base.items, proven: !!proven, layout: lay };
  }

  /** The signed GST e-invoice QR: a JWT whose payload carries the invoice. null when it is another QR. */
  function parseQr(data) {
    try {
      const part = String(data).trim().split('.')[1];
      if (!part) return null;
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('latin1');
      let p = JSON.parse(bin);
      if (typeof p.data === 'string') p = JSON.parse(p.data);
      if (!p.SellerGstin || !p.DocNo) return null;
      const f = {
        vendor_gstin: String(p.SellerGstin).toUpperCase(), buyer_gstin: String(p.BuyerGstin || '').toUpperCase(),
        invoice_no: String(p.DocNo), invoice_date: parseDate(p.DocDt) || '', total: Number(p.TotInvVal), irn: String(p.Irn || '')
      };
      if (!Number.isFinite(f.total)) delete f.total;
      Object.keys(f).forEach((k) => { if (f[k] === '') delete f[k]; });
      return { fields: f, itemCount: Number(p.ItemCnt) || null };
    } catch (_) { return null; }
  }

  // ---------------- browser part ----------------
  const VENDOR = '/assets/vendor/pdf-tools/';
  const loaded = {};
  const script = (src) => (loaded[src] = loaded[src] || new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok;
    s.onerror = () => { delete loaded[src]; no(new Error('The invoice reader could not be loaded. Check the internet and try again.')); };
    document.head.appendChild(s);
  }));
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h); return c; };
  const toBlob = (c) => new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));

  async function openPdf(data) {
    await script(VENDOR + 'pdf.min.js');
    root.pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.js';
    return root.pdfjsLib.getDocument({ data, cMapUrl: VENDOR + 'cmaps/', cMapPacked: true, standardFontDataUrl: VENDOR + 'standard_fonts/' }).promise;
  }
  async function pdfPages(data, max, width) {
    const doc = await openPdf(data);
    const pages = [], texts = [];
    for (let n = 1; n <= Math.min(doc.numPages, max); n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const c = canvas(vp.width, vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      pages.push(c);
      // words back into lines: the same height on the page is one line
      const rows = [];
      (await page.getTextContent()).items.forEach((it) => {
        if (!it.str.trim()) return;
        const x = it.transform[4], y = it.transform[5];
        let r = rows.find((q) => Math.abs(q.y - y) < 3);
        if (!r) rows.push(r = { y, w: [] });
        r.w.push({ x, end: x + (it.width || 0), s: it.str });
      });
      texts.push(rows.sort((a, b) => b.y - a.y).map((r) => r.w.sort((a, b) => a.x - b.x)
        .map((w, i, l) => (i ? (w.x - l[i - 1].end > 18 ? '    ' : ' ') : '') + w.s).join('')).join('\n'));
    }
    const count = doc.numPages;
    doc.destroy();
    return { pages, text: texts.join('\n'), count };
  }

  /** Low value = blurred. Variance of the Laplacian on a small grey copy. */
  function sharpness(c) {
    const s = Math.min(1, 900 / Math.max(c.width, c.height));
    const k = canvas(c.width * s, c.height * s);
    const g = k.getContext('2d', { willReadFrequently: true });
    g.drawImage(c, 0, 0, k.width, k.height);
    const d = g.getImageData(0, 0, k.width, k.height).data, w = k.width;
    const at = (i) => d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    let n = 0, sum = 0, sq = 0;
    for (let y = 1; y < k.height - 1; y += 1) {
      for (let x = 1; x < w - 1; x += 1) {
        const i = (y * w + x) * 4;
        const v = 4 * at(i) - at(i - 4) - at(i + 4) - at(i - w * 4) - at(i + w * 4);
        n++; sum += v; sq += v * v;
      }
    }
    return n ? sq / n - (sum / n) ** 2 : 0;
  }

  /** A photo is turned upright and made smaller (max 2400 px); a PDF is kept as it is. */
  async function prepare(file) {
    if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) {
      if (file.size > 10 * 1024 * 1024) throw new Error('The PDF is larger than 10 MB.');
      let r;
      try { r = await pdfPages(new Uint8Array(await file.arrayBuffer()), 5, 1700); } catch (e) {
        throw new Error(e && e.name === 'PasswordException' ? 'This PDF has a password. Take a photo of the paper instead.' : 'This PDF could not be opened.');
      }
      return { name: file.name, file, pages: r.pages, text: r.text.replace(/\s/g, '').length > 80 ? r.text : '', pdf: true, blurred: false };
    }
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { throw new Error('This photo could not be opened. Use JPEG, PNG or WebP.'); }
    const s = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    let qr = null;
    if (s < 0.95) { // the small dots of the QR code need the full photo, before it is made smaller
      const q = Math.min(1, 4200 / Math.max(bmp.width, bmp.height));
      const big = canvas(bmp.width * q, bmp.height * q);
      big.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, big.width, big.height);
      qr = await findQr(big).catch(() => null);
      big.width = big.height = 0; // give the memory back at once
    }
    const c = canvas(bmp.width * s, bmp.height * s);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const blob = await toBlob(c);
    const name = String(file.name || 'photo').replace(/\.\w+$/, '') + '.jpg';
    return { name, file: new File([blob], name, { type: 'image/jpeg' }), pages: [c], qr, text: '', pdf: false, blurred: sharpness(c) < 60 };
  }

  /** Look for the e-invoice QR on the whole page, then on parts of it (a small QR on a big photo). */
  async function findQr(c) {
    // phones have a much stronger reader built in
    if (root.BarcodeDetector) {
      try {
        const list = await new root.BarcodeDetector({ formats: ['qr_code'] }).detect(c);
        for (const x of list) { const q = parseQr(x.rawValue); if (q) return q; }
      } catch (_) { /* not on this device */ }
    }
    await script('/assets/vendor/jsqr/jsQR.js');
    const parts = [[0, 0, 1, 1]];
    [[0.45, 0], [0, 0], [0.225, 0], [0.45, 0.5], [0, 0.5]].forEach(([x, y]) => parts.push([x, y, 0.55, 0.5]));
    for (const [x, y, w, h] of parts) {
      const pw = c.width * w, ph = c.height * h;
      const s = Math.min(1.5, 1500 / Math.max(pw, ph));
      const k = canvas(pw * s, ph * s);
      const g = k.getContext('2d', { willReadFrequently: true });
      g.drawImage(c, c.width * x, c.height * y, pw, ph, 0, 0, k.width, k.height);
      const hit = root.jsQR(g.getImageData(0, 0, k.width, k.height).data, k.width, k.height, { inversionAttempts: 'dontInvert' });
      const q = hit && parseQr(hit.data);
      if (q) return q;
      await new Promise((ok) => setTimeout(ok, 0)); // let the page breathe
    }
    return null;
  }

  // ---------------- cleaning a photo ----------------
  /** Slope of the text lines at many places, by trying which slant makes the rows of ink sharpest. */
  function slopes(ink, w, h) {
    const out = [];
    const tw = Math.round(w / 4), th = Math.round(h / 12);
    for (let ty = 0; ty + th <= h; ty += th >> 1) {
      for (let tx = 0; tx + tw <= w + 2; tx += tw >> 1) {
        const px = [];
        for (let y = ty; y < ty + th; y++) for (let x = tx; x < Math.min(w, tx + tw); x++) if (ink[y * w + x]) px.push(x - tx - tw / 2, y - ty);
        const n = px.length / 2;
        if (n < tw * th * 0.01 || n > tw * th * 0.35) continue; // empty, or not paper
        let best = 0, at = 0, sum = 0, tries = 0;
        for (let k = -30; k <= 30; k++) {
          const m = k * 0.005, row = new Int32Array(th * 2);
          for (let i = 0; i < px.length; i += 2) row[Math.round(px[i + 1] - m * px[i]) + (th >> 1)]++;
          let v = 0;
          for (let i = 1; i < row.length; i++) v += (row[i] - row[i - 1]) ** 2;
          sum += v; tries++;
          if (v > best) { best = v; at = m; }
        }
        out.push({ x: tx + tw / 2, y: ty + th / 2, m: at, w: Math.max(0, best / (sum / tries) - 1.15) });
      }
    }
    return out;
  }
  /** Smooth slope over the page: m = k0 + k1*y + k2*x + k3*x*y + k4*y*y (x, y from -1 to 1). A sheet that lies
   *  a little bent has another slope at every corner. Tiles that disagree (keyboard, stamp, sign) are dropped. */
  function fitSlope(tiles, w, h) {
    const N = 5;
    const basis = (t) => [1, t.y, t.x, t.x * t.y, t.y * t.y];
    const at = (k, t) => basis(t).reduce((v, q, i) => v + q * k[i], 0);
    let use = tiles.filter((t) => t.w > 0).map((t) => ({ x: (t.x / w) * 2 - 1, y: (t.y / h) * 2 - 1, m: t.m, w: Math.min(2, t.w) }));
    let k = [0, 0, 0, 0, 0];
    if (use.length < 6) return k;
    const mid = median(use.map((t) => t.m));
    use = use.filter((t) => Math.abs(t.m - mid) < 0.09);
    const all = use;
    for (let round = 0; round < 6 && use.length >= 6; round++) {
      // weighted least squares with a little pull towards a plain rotation
      const A = Array.from({ length: N }, (_, i) => Array.from({ length: N + 1 }, (_x, q) => (i === q ? (i ? 0.25 : 1e-6) : 0)));
      use.forEach((t) => { const v = basis(t); for (let i = 0; i < N; i++) { for (let q = 0; q < N; q++) A[i][q] += t.w * v[i] * v[q]; A[i][N] += t.w * v[i] * t.m; } });
      for (let i = 0; i < N; i++) { const d = A[i][i] || 1; for (let q = i; q <= N; q++) A[i][q] /= d; for (let r = 0; r < N; r++) if (r !== i) { const g = A[r][i]; for (let q = i; q <= N; q++) A[r][q] -= g * A[i][q]; } }
      k = A.map((r) => r[N]);
      const kept = all.filter((t) => Math.abs(at(k, t) - t.m) < Math.max(0.012, 0.045 - round * 0.008));
      if (kept.length < 6) break;
      use = kept;
    }
    return k;
  }
  /** Usual height of a letter in px (0: too few letters to say). ink: 1 = dark. */
  function letterHeight(ink, w, h) {
    const seen = new Uint8Array(ink.length), stack = [], sizes = [];
    for (let i = 0; i < ink.length; i++) {
      if (!ink[i] || seen[i]) continue;
      let x0 = w, x1 = 0, y0 = h, y1 = 0, n = 0;
      seen[i] = 1; stack.push(i);
      while (stack.length) {
        const q = stack.pop(), x = q % w, y = (q / w) | 0;
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) { const r = b * w + a; if (ink[r] && !seen[r]) { seen[r] = 1; stack.push(r); } }
      }
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
      if (ch >= 5 && ch < h / 12 && cw < ch * 2 && cw > ch * 0.15 && n > ch) sizes.push(ch);
    }
    return sizes.length < 40 ? 0 : median(sizes);
  }
  /** Table lines out: they stick to letters and are read as 1 or |. A line is much longer than a letter is high. */
  function dropLines(f, w, h, letter) {
    const tall = Math.round(Math.max(h / 58, letter * 2.4)), wide = Math.round(Math.max(w / 24, letter * 5)), kill = new Uint8Array(f.length);
    const run = (from, step, n, min) => {
      let start = -1;
      for (let i = 0; i <= n; i++) {
        const dark = i < n && f[from + i * step] < 150;
        if (dark && start < 0) start = i;
        if (!dark && start >= 0) { if (i - start >= min) for (let q = start; q < i; q++) kill[from + q * step] = 1; start = -1; }
      }
    };
    for (let x = 0; x < w; x++) run(x, w, h, tall);
    for (let y = 0; y < h; y++) run(y * w, 1, w, wide);
    for (let i = 0; i < f.length; i++) if (kill[i]) f[i] = 255;
  }
  /** Brightness 0-1 of the picture against the paper around it: shadows go, letters stay. */
  function flatten(gray, w, h, block) {
    const bw = Math.max(2, Math.ceil(w / block)), bh = Math.max(2, Math.ceil(h / block));
    const paper = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const n = new Uint32Array(256); let count = 0;
        for (let j = Math.min(h - 1, y * block); j < Math.min(h, (y + 1) * block); j += 2) for (let i = Math.min(w - 1, x * block); i < Math.min(w, (x + 1) * block); i += 2) { n[gray[j * w + i]]++; count++; }
        let left = count * 0.15, v = 255;
        while (v > 1 && (left -= n[v]) > 0) v--;
        paper[y * bw + x] = v;
      }
    }
    const out = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(bh - 1.001, y / block - 0.5)), y0 = fy | 0, v = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.max(0, Math.min(bw - 1.001, x / block - 0.5)), x0 = fx | 0, u = fx - x0, q = y0 * bw + x0;
        const bg = (paper[q] * (1 - u) + paper[q + 1] * u) * (1 - v) + (paper[q + bw] * (1 - u) + paper[q + bw + 1] * u) * v;
        out[y * w + x] = ((gray[y * w + x] / bg - 0.35) / 0.55) * 255;
      }
    }
    return out;
  }
  function grayOf(c) {
    const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    const g = new Uint8ClampedArray(c.width * c.height);
    for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    return g;
  }
  const LONG = 3200; // px on the long side: a letter of an A4 page is then about 25 px high
  /** The page with straight text lines, even light and letters large enough to read. */
  function clean(page) {
    const small = Math.min(1, 1300 / Math.max(page.width, page.height));
    const k = canvas(page.width * small, page.height * small);
    k.getContext('2d', { willReadFrequently: true }).drawImage(page, 0, 0, k.width, k.height);
    const flat = flatten(grayOf(k), k.width, k.height, 16);
    const ink = new Uint8Array(flat.length);
    for (let i = 0; i < ink.length; i++) ink[i] = flat[i] < 128 ? 1 : 0;
    const m = fitSlope(slopes(ink, k.width, k.height), k.width, k.height);
    const letter = letterHeight(ink, k.width, k.height) * (page.width / k.width); // px on the photo

    const s = Math.min(2.6, LONG / Math.max(page.width, page.height));
    const w = Math.round(page.width * s), h = Math.round(page.height * s);
    const src = grayOf(page), sw = page.width, sh = page.height;
    const g = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      const ny = (y / h) * 2 - 1;
      const one = m[0] + m[1] * ny + m[4] * ny * ny, two = (m[2] + m[3] * ny) / 2;
      for (let x = 0; x < w; x++) {
        const nx = (x / w) * 2 - 1;
        const sy = (y + (one * nx + two * nx * nx) * (w / 2)) / s, sx = x / s;
        const x0 = Math.min(sw - 2, sx | 0), y0 = Math.floor(sy);
        if (y0 < 0 || y0 > sh - 2) { g[y * w + x] = 255; continue; }
        const u = sx - x0, v = sy - y0, q = y0 * sw + x0;
        g[y * w + x] = (src[q] * (1 - u) + src[q + 1] * u) * (1 - v) + (src[q + sw] * (1 - u) + src[q + sw + 1] * u) * v;
      }
    }
    const out = canvas(w, h);
    const ctx = out.getContext('2d', { willReadFrequently: true });
    const im = ctx.createImageData(w, h), f = flatten(g, w, h, Math.round(16 * Math.max(1, w / 960)));
    dropLines(f, w, h, letter * s);
    for (let i = 0; i < f.length; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = f[i]; im.data[i * 4 + 3] = 255; }
    ctx.putImageData(im, 0, 0);
    return out;
  }
  /** One box of the page, enlarged, with a white border. */
  function cut(c, b, scale, soft) {
    const x = Math.max(0, b.x0), y = Math.max(0, b.y0), w = Math.min(c.width, b.x1) - x, h = Math.min(c.height, b.y1) - y;
    if (w < 8 || h < 8) return null;
    const o = canvas(w * scale + 40, h * scale + 40);
    const g = o.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height);
    g.imageSmoothingQuality = 'high';
    if (soft) g.filter = `blur(${soft}px)`;
    g.drawImage(c, x, y, w, h, 20, 20, w * scale, h * scale);
    return o;
  }
  const turned = (c, deg) => {
    const o = deg === 180 ? canvas(c.width, c.height) : canvas(c.height, c.width);
    const g = o.getContext('2d');
    g.translate(o.width / 2, o.height / 2); g.rotate((deg * Math.PI) / 180); g.drawImage(c, -c.width / 2, -c.height / 2);
    return o;
  };

  /** Read photos: every page once as a whole, then the important boxes again from close by. */
  async function readPhotos(pages, own, onProgress) {
    await script(VENDOR + 'ocr/tesseract.min.js');
    const abs = (p) => new URL(VENDOR + p, location.href).href;
    let step = () => {};
    const worker = await root.Tesseract.createWorker('eng', 1, {
      workerPath: abs('ocr/worker.min.js'), corePath: abs('ocr/core'), langPath: abs('ocr/lang'), gzip: true,
      workerBlobURL: false, // a blob: worker is blocked by the app CSP
      logger: (m) => { if (m.status === 'recognizing text') step(m.progress || 0); }
    });
    const psm = (n) => worker.setParameters({ tessedit_pageseg_mode: String(n), preserve_interword_spaces: '1' });
    const look = async (c, mode) => {
      await psm(mode || 11); // 11: find every bit of text, wherever it stands
      const { data } = await worker.recognize(c, {}, { blocks: true, text: true });
      const words = [];
      const list = data.words || (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
      list.forEach((w) => { if (w.confidence > 20) words.push({ t: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, c: w.confidence }); });
      return words;
    };
    const sense = (words) => words.filter((w) => w.c > 60 && /^\W*(?:invoice|gstin|gst|total|amount|date|dated|quantity|rate|buyer|no|name|state|tax|description|goods)\b/i.test(w.t)).length;
    try {
      const out = [];
      for (let p = 0; p < pages.length; p++) {
        step = (v) => onProgress((p + v * 0.6) / pages.length);
        let page = clean(pages[p]), words = await look(page);
        if (sense(words) < 4) { // a photo taken sideways or upside down
          for (const deg of [90, 270, 180]) {
            const c = clean(turned(pages[p], deg)), w = await look(c);
            if (sense(w) > sense(words)) { page = c; words = w; if (sense(w) >= 4) break; }
          }
        }
        // the head of the invoice a second time, as one block: this finds short values that stand alone
        const first = layout(words);
        const sure = words.filter((w) => w.c > 70 && /[A-Za-z0-9]{3}/.test(w.t));
        const table = first.rows.find((r) => /description|particulars|hsn/i.test(r.t));
        if (sure.length > 10) {
          const xs = sure.map((w) => w.x0).sort((q, r) => q - r), ys = sure.map((w) => w.y0).sort((q, r) => q - r), xe = sure.map((w) => w.x1).sort((q, r) => q - r);
          const b = { x0: Math.max(0, xs[Math.floor(xs.length * 0.03)] - first.h * 2), x1: Math.min(page.width, xe[Math.floor(xe.length * 0.97)] + first.h * 3), y0: Math.max(0, ys[Math.floor(ys.length * 0.03)] - first.h * 3) };
          b.y1 = table && table.y > b.y0 + first.h * 6 ? table.y : page.height * 0.55;
          step = (v) => onProgress((p + 0.6 + v * 0.15) / pages.length);
          // the left and right half apart: their rows are not at the same height
          const mid = (b.x0 + b.x1) / 2;
          for (const half of [{ ...b, x1: mid + first.h }, { ...b, x0: mid - first.h }]) {
            const c = cut(page, half, 1);
            if (!c) continue;
            (await look(c, 6)).forEach((w) => {
              const n = { ...w, x0: w.x0 + half.x0 - 20, x1: w.x1 + half.x0 - 20, y0: w.y0 + half.y0 - 20, y1: w.y1 + half.y0 - 20 };
              const over = words.some((o) => Math.min(o.x1, n.x1) - Math.max(o.x0, n.x0) > 0.2 * Math.min(o.x1 - o.x0, n.x1 - n.x0) && Math.min(o.y1, n.y1) - Math.max(o.y0, n.y0) > 0.3 * Math.min(o.y1 - o.y0, n.y1 - n.y0));
              if (!over && w.c > 40) words.push(n);
            });
          }
        }
        const lay = layout(words);
        const again = { gstin: [], items: [] };
        // several sizes, sharp and soft: a small 5 and 6 only look alike in some of them
        const LOOKS = [[1.4, 0], [0.6, 0], [0.8, 0.8], [1.4, 2.8], [2, 0]];
        const reread = async (b, looks) => {
          const texts = [];
          for (const [scale, soft] of looks || LOOKS) {
            const c = cut(page, b, scale, soft);
            if (c) texts.push((await worker.recognize(c)).data.text.replace(/\s*\n\s*/g, '\n').trim());
          }
          return texts;
        };
        step = () => {};
        await psm(6);
        const bx = boxes(lay);
        const keys = Object.keys(bx);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i], b = bx[k];
          again[k] = (await reread(b.below ? { ...b, y0: b.below - lay.h * 0.1 } : b)).flatMap((t) => t.split('\n').filter((l) => VALUE[k](l)).slice(0, 1));
          onProgress((p + 0.75 + (0.15 * i) / keys.length) / pages.length);
        }
        for (const b of gstinBoxes(lay)) again.gstin.push(await reread(b, LOOKS.slice(0, 4)));
        const rows = layoutItems(lay);
        for (let i = 0; i < Math.min(rows.length, 15); i++) if (rows[i].box) again.items[i] = await reread(rows[i].box, [[1.4, 0], [1, 1], [0.8, 0]]);
        out.push(parseWords(words, own, again));
        onProgress((p + 1) / pages.length);
      }
      return out;
    } finally { worker.terminate(); }
  }

  async function read(docs, opts) {
    const o = Object.assign({ own: [], onStage: () => {}, onProgress: () => {} }, opts);
    const pages = docs.reduce((l, d) => l.concat(d.pages), []).slice(0, 5);
    o.onStage('Looking for the GST QR code…');
    let qr = (docs.find((d) => d.qr) || {}).qr || null;
    for (const c of qr ? [] : pages) { qr = await findQr(c).catch(() => null); if (qr) break; }
    let text = docs.map((d) => d.text).filter(Boolean).join('\n');
    let photos = [];
    const scanned = docs.filter((d) => !d.text).reduce((l, d) => l.concat(d.pages), []).slice(0, 5);
    if (scanned.length) {
      o.onStage('Reading the text…');
      try { photos = await readPhotos(scanned, o.own, o.onProgress); } catch (e) { if (!qr && !text) throw e; }
    }
    // the first page that has a value wins; a digital PDF is exact and goes first. The total stands on the last page.
    const parts = (text ? [parseText(text, o.own)] : []).concat(photos);
    const p = { fields: Object.assign({}, ...parts.map((x) => x.fields).reverse()), items: parts.flatMap((x) => x.items) };
    const sums = parts.find((x) => x.proven) || parts.slice().reverse().find((x) => x.fields.total != null);
    if (sums) ['total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off'].forEach((k) => { if (sums.fields[k] != null) p.fields[k] = sums.fields[k]; else delete p.fields[k]; });
    text = [text].concat(photos.map((x) => x.layout.text)).filter(Boolean).join('\n');
    const fields = Object.assign({}, p.fields, qr ? qr.fields : {});
    // the QR is exact; everything read as text must be looked at
    const unsure = Object.keys(fields).filter((k) => !(qr && k in qr.fields));
    const doubt = [...new Set(photos.flatMap((x) => x.doubt || []))].filter((k) => unsure.includes(k));
    return { fields, unsure, doubt, items: p.items, itemCount: qr ? qr.itemCount : null, readBy: qr ? 'qr' : Object.keys(p.fields).length ? 'text' : 'typed', text };
  }

  return { gstinOk, fixGstin, gstins, parseDate, parseText, parseItems, parseQr, parseWords, layout, vehicleNo, wordsToNumber, letterHeight, dropLines, prepare, read, pdfPages };
});
