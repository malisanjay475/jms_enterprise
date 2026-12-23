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
    return tries.find(gstinOk) || null;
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
  function validDate(y, mo, d) {
    const x = new Date(Date.UTC(y, (mo || 0) - 1, d));
    if (!mo || y < 2015 || y > 2099 || x.getUTCDate() !== d || x.getUTCMonth() !== mo - 1) return null;
    return x.toISOString().slice(0, 10);
  }
  /** First real date in the text (day first, the Indian way) as YYYY-MM-DD.
   *  'SP/26-27/0417 21-Dec-26' has a date-like invoice number first, so every match is tried. */
  function parseDate(s) {
    const re = /(?:^|\D)(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\s*[-\/. ]\s*(\d{1,2}|[A-Za-z]{3,9})\s*[-\/., ]\s*(\d{4}|\d{2}))(?!\d)/g;
    let m;
    while ((m = re.exec(String(s)))) {
      const y = m[1] ? +m[1] : +m[6] < 100 ? +m[6] + 2000 : +m[6];
      const got = m[1] ? validDate(y, +m[2], +m[3]) : validDate(y, /^\d/.test(m[5]) ? +m[5] : MONTHS[m[5].slice(0, 3).toLowerCase()], +m[4]);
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
    const c = canvas(bmp.width * s, bmp.height * s);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const blob = await toBlob(c);
    const name = String(file.name || 'photo').replace(/\.\w+$/, '') + '.jpg';
    return { name, file: new File([blob], name, { type: 'image/jpeg' }), pages: [c], text: '', pdf: false, blurred: sharpness(c) < 60 };
  }

  /** Look for the e-invoice QR on the whole page, then on parts of it (a small QR on a big photo). */
  async function findQr(c) {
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

  async function ocr(pages, onProgress) {
    await script(VENDOR + 'ocr/tesseract.min.js');
    const abs = (p) => new URL(VENDOR + p, location.href).href;
    let page = 0;
    const worker = await root.Tesseract.createWorker('eng', 1, {
      workerPath: abs('ocr/worker.min.js'), corePath: abs('ocr/core'), langPath: abs('ocr/lang'), gzip: true,
      workerBlobURL: false, // a blob: worker is blocked by the app CSP
      logger: (m) => { if (m.status === 'recognizing text') onProgress((page + (m.progress || 0)) / pages.length); }
    });
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      const out = [];
      for (; page < pages.length; page++) out.push((await worker.recognize(pages[page])).data.text);
      return out.join('\n');
    } finally { worker.terminate(); }
  }

  async function read(docs, opts) {
    const o = Object.assign({ own: [], onStage: () => {}, onProgress: () => {} }, opts);
    const pages = docs.reduce((l, d) => l.concat(d.pages), []).slice(0, 5);
    o.onStage('Looking for the GST QR code…');
    let qr = null;
    for (const c of pages) { qr = await findQr(c).catch(() => null); if (qr) break; }
    let text = docs.map((d) => d.text).filter(Boolean).join('\n');
    const scanned = docs.filter((d) => !d.text).reduce((l, d) => l.concat(d.pages), []).slice(0, 5);
    if (scanned.length) {
      o.onStage('Reading the text…');
      try { text = [text, await ocr(scanned, o.onProgress)].filter(Boolean).join('\n'); } catch (e) { if (!qr && !text) throw e; }
    }
    const p = parseText(text, o.own);
    const fields = Object.assign({}, p.fields, qr ? qr.fields : {});
    // the QR is exact; everything read as text must be looked at
    const unsure = Object.keys(fields).filter((k) => !(qr && k in qr.fields));
    return { fields, unsure, items: p.items, itemCount: qr ? qr.itemCount : null, readBy: qr ? 'qr' : Object.keys(p.fields).length ? 'text' : 'typed', text };
  }

  return { gstinOk, fixGstin, gstins, parseDate, parseText, parseItems, parseQr, prepare, read, pdfPages };
});
