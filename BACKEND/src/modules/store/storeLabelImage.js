'use strict';

/**
 * The 150 x 100 mm store label, drawn on the server in printer dots for direct printing.
 * Same label as PUBLIC/assets/store-label.js (browser printing) and the phone app: when one
 * changes, change the others.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PT = 25.4 / 72; // mm
const FONT_FILE = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'arialbd.ttf');
const FONT = process.platform === 'win32' && fs.existsSync(FONT_FILE)
  ? { name: 'Arial Bold', fontfile: FONT_FILE } : { name: 'Arial, Liberation Sans, DejaVu Sans, sans-serif Bold' };

// ---- QR code: the library the page uses, run without a browser ----
let QRCode = null;
function qrLibrary() {
  if (QRCode) return QRCode;
  const node = () => ({ setAttribute() {}, setAttributeNS() {}, appendChild() {}, removeChild() {}, hasChildNodes: () => false, style: {} });
  const box = { document: { documentElement: { tagName: 'svg' }, createElementNS: node, createElement: node }, navigator: { userAgent: '' } };
  const file = path.join(__dirname, '../../../PUBLIC/assets/vendor/cdnjs/qrcodejs/1.0.0/qrcode.min.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), box);
  QRCode = (text) => {
    const el = node();
    const q = new box.QRCode(el, { text, width: 64, height: 64, correctLevel: box.QRCode.CorrectLevel.M })._oQRCode;
    return { size: q.getModuleCount(), dark: (r, c) => q.isDark(r, c) };
  };
  return QRCode;
}
const qrText = (x) => (x.label_no ? `${x.item_code} ${x.label_no}` : x.item_code);

// ---- text ----
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const oneLine = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

/** Text as a mask: 255 = ink. */
async function textMask(text, size, width) {
  const sharp = require('sharp'); // only servers that print need it
  const { data, info } = await sharp({
    text: { text: xml(text), font: `${FONT.name} ${size.toFixed(1)}`, ...(FONT.fontfile ? { fontfile: FONT.fontfile } : {}), dpi: 72, width, wrap: 'word-char' }
  }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** The largest text up to `max` that fits w x h dots; a word is broken only at the smallest size. */
async function fitText(text, w, h, max, min) {
  const words = text.split(' ').sort((a, b) => b.length - a.length).slice(0, 3);
  let size = max;
  for (;;) {
    const m = await textMask(text, size, w);
    let over = Math.max(m.w / w, Math.sqrt(m.h / h));
    if (over <= 1 && size > min) {
      for (const t of words) over = Math.max(over, (await textMask(t, size, w * 4)).w / w);
    }
    if (over <= 1 || size <= min) return m;
    size = Math.max(min, Math.min(size * 0.95, (size / over) * 1.02));
  }
}

const day = (s) => (s ? String(s).split('-').reverse().join('-') : '');
function stamp(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

/** One label -> greyscale page { data, w, h }, 0 = black. k = dots per mm; cache: texts of the same job. */
async function drawLabel(x, k, cache = new Map()) {
  const w = 150 * k; const h = 100 * k;
  const data = Buffer.alloc(w * h, 255);
  const rect = (x0, y0, x1, y1) => {
    const a = Math.round(x0 * k); const b = Math.round(x1 * k);
    for (let y = Math.round(y0 * k); y < Math.round(y1 * k); y++) data.fill(0, y * w + a, y * w + b);
  };
  const hline = (x0, x1, y, t = 0.3) => rect(x0, y - t / 2, x1, y + t / 2);
  const vline = (at, y0, y1, t = 0.3) => rect(at - t / 2, y0, at + t / 2, y1);
  async function text(value, left, top, width, height, max, min, center) {
    const t = oneLine(value);
    if (!t) return;
    const bw = Math.floor(width * k); const bh = Math.floor(height * k);
    const key = [t, bw, bh, max].join('|');
    let m = cache.get(key);
    if (!m) { m = await fitText(t, bw, bh, max * PT * k, min * PT * k); cache.set(key, m); }
    const x0 = Math.round(left * k) + (center ? Math.max(0, Math.round((bw - m.w) / 2)) : 0); const y0 = Math.round(top * k);
    for (let r = 0; r < Math.min(m.h, bh); r++) for (let c = 0; c < Math.min(m.w, bw); c++) if (m.data[r * m.w + c] > 110) data[(y0 + r) * w + x0 + c] = 0;
  }
  const cell = async (label, value, l, t, r, b, max, min) => {
    await text(label, l + 2, t + 1, r - l - 3, 2.6, 7, 6);
    if (!value && label === 'Vendor') return; // a transfer: the box stays empty
    await text(value || '-', l + 2, t + 4.2, r - l - 3.6, b - t - 4.8, max, min);
  };

  const [L, T, R, B, Q, y1, y2, y3, y4, y5] = [3, 3, 147, 96.5, 43, 15.6, 33.3, 51, 64.5, 82.5];
  const qr = qrLibrary()(qrText(x));
  const s = Math.floor((37 * k) / (qr.size + 4)); // whole dots per square: a sharp code
  const qx = Math.round(23 * k - (s * qr.size) / 2); const qy = Math.round(23.5 * k - (s * qr.size) / 2);
  for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.dark(r, c)) for (let i = 0; i < s; i++) data.fill(0, (qy + r * s + i) * w + qx + c * s, (qy + r * s + i) * w + qx + (c + 1) * s);
  await text(x.label_no || 'New number', 4, 44, 38, 5.5, 12.5, 8, true);

  await cell('Item code', x.item_code, Q, T, R, y1, 25, 12);
  await cell('Item name', x.name, Q, y1, R, y2, 16, 7);
  await cell('Specification', x.spec, Q, y2, R, y3, 13, 6);
  await cell('OR number | JC number', [x.or_jr_no, x.job_card_no].filter(Boolean).join(' | '), L, y3, 115, y4, 17, 8);
  await cell('JC date', day(x.jc_date), 115, y3, R, y4, 15, 9);
  await cell('Product name', x.product_name, L, y4, 99, y5, 15, 7);
  await cell('Party type', x.party_type, 99, y4, R, y5, 15, 7);
  await cell('Vendor', x.vendor, L, y5, 64, B, 14, 7);
  await cell('Inward date', day(x.inward_date), 64, y5, 96, B, 14, 8);
  await cell('Printed', stamp(x.printed_at), 96, y5, R, B, 12.5, 8);

  [T, y3, y4, y5, B].forEach((y) => hline(L - 0.2, R + 0.2, y, 0.4));
  vline(L, T, B, 0.4); vline(R, T, B, 0.4); vline(Q, T, y3);
  hline(Q, R, y1); hline(Q, R, y2);
  vline(115, y3, y4); vline(99, y4, y5); vline(64, y5, B); vline(96, y5, B);
  return { data, w, h };
}

module.exports = { drawLabel, qrText };
