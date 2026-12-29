'use strict';

/**
 * The 50 x 50 mm QC label and the NEXT MACHINE separator, drawn on the server in printer
 * dots (for printing without a label PC). Same look as PUBLIC/assets/job-label.js: when
 * one changes, change the other.
 *
 * Lines and boxes are filled straight into a greyscale page (0 = black); text comes from
 * sharp as a mask, shrunk until it fits its cell.
 */

const fs = require('fs');
const path = require('path');

const PX = 25.4 / 96; // CSS px in mm: job-label.js gives text sizes in px
const FONT_FILE = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'ariblk.ttf');
const hasArialBlack = process.platform === 'win32' && fs.existsSync(FONT_FILE);
const FONT = hasArialBlack ? { font: 'Arial Black', fontfile: FONT_FILE } : { font: 'Arial Black, Arial, Liberation Sans, DejaVu Sans, sans-serif Heavy' };

const STATUS = {
  'QC OK': { mm: 7.4 },
  'QC HOLD': { mm: 6.6, black: true },
  'QC REWORK': { mm: 5.6, frame: true },
  'QC REJECT': { mm: 5.6, black: true },
  'QC PENDING': { mm: 5 }
};

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const oneLine = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

/** Text as a mask { data, w, h }: 255 = ink. size in dots; width wraps the text. */
async function textMask(text, size, width) {
  const sharp = require('sharp'); // only servers that print need it
  const { data, info } = await sharp({
    text: { text: xml(text), ...FONT, font: `${FONT.font} ${Math.max(4, size).toFixed(1)}`, dpi: 72, ...(width ? { width: Math.max(1, Math.floor(width)), wrap: 'word-char' } : {}) }
  }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** Largest text up to `size` that fits w x h (dots). */
async function fitText(text, size, w, h, wrap) {
  let s = size;
  for (let i = 0; ; i++) {
    const m = await textMask(text, s, wrap ? w : 0);
    const over = Math.max(m.w / w, wrap ? Math.sqrt(m.h / h) : m.h / h);
    if (over <= 1 || i >= 8 || s <= 9) return m;
    s = Math.max(9, Math.min(s * 0.97, s / over));
  }
}

class Page {
  constructor(set) {
    this.w = Math.round(set.widthMm * set.dpmm);
    this.h = Math.round(set.heightMm * set.dpmm);
    this.k = set.dpmm * (set.scalePct / 100); // dots per design mm
    this.data = Buffer.alloc(this.w * this.h, 255);
    this.cache = set.cache;
  }

  rect(x, y, w, h, color = 0) {
    const x0 = Math.max(0, Math.round(x * this.k)); const x1 = Math.min(this.w, Math.round((x + w) * this.k));
    const y0 = Math.max(0, Math.round(y * this.k)); const y1 = Math.min(this.h, Math.round((y + h) * this.k));
    for (let r = y0; r < y1 && x1 > x0; r++) this.data.fill(color, r * this.w + x0, r * this.w + x1);
  }

  hline(x, y, w, t = PX) { this.rect(x, y, w, t); }
  vline(x, y, h, t = PX) { this.rect(x, y, t, h); }

  /** Text in the box x,y,w,h (mm), `mm` high letters; centred up-down, left or centred across. */
  async text(value, x, y, w, h, mm, { center = false, white = false, wrap = false } = {}) {
    const text = oneLine(value);
    if (!text) return;
    const boxW = Math.max(1, Math.floor(w * this.k)); const boxH = Math.max(1, Math.floor(h * this.k));
    const key = [text, mm, boxW, boxH, wrap].join('|');
    let mask = this.cache.get(key);
    if (!mask) { mask = await fitText(text, mm * this.k, boxW, boxH, wrap); this.cache.set(key, mask); }
    const left = Math.round(x * this.k) + (center ? Math.max(0, Math.round((boxW - mask.w) / 2)) : 0);
    const top = Math.round(y * this.k) + Math.max(0, Math.round((boxH - mask.h) / 2));
    for (let r = 0; r < Math.min(mask.h, boxH); r++) {
      for (let c = 0; c < Math.min(mask.w, boxW); c++) {
        if (mask.data[r * mask.w + c] > 110 && top + r < this.h && left + c < this.w) this.data[(top + r) * this.w + left + c] = white ? 255 : 0;
      }
    }
  }
}

function frame(p) {
  const t = 1.3 * PX;
  p.hline(1, 1, 48, t); p.hline(1, 49 - t, 48, t); p.vline(1, 1, 48, t); p.vline(49 - t, 1, 48, t);
}

async function drawSeparator(p, l) {
  const n = Number(l.labels) || 0;
  p.rect(1, 1, 48, 8);
  await p.text('NEXT MACHINE', 2, 1.5, 46, 7, 3.6, { center: true, white: true });
  await p.text(l.line || '-', 2, 9.5, 46, 13, 9, { center: true });
  p.hline(1, 23, 48);
  await p.text(l.machine_name, 2, 23.5, 46, 12, 6, { center: true });
  p.hline(1, 36, 48);
  await p.text(`${n} LABEL${n === 1 ? '' : 'S'}`, 2, 36.5, 46, 12, 5, { center: true });
  frame(p);
}

async function drawCard(p, l) {
  const rows = [
    ['M/C No:-', l.machine_name, 6.6, 15, 8.4],
    ['Job No:-', l.jc_no || l.plan_id, 4.2, 9, 7.4],
    ['Item Name', l.item_name, 6.8, 8.6, 7.4, true],
    ['Mould Name', l.mould_name, 4.2, 9, 7.4],
    ['Mould :-', l.mould_no || l.mould_name, 3.2, 7, 6.2],
    ['Color :-', l.colour, 4.2, 9, 7.4]
  ];
  let y = 1;
  for (const [k, v, h, size, ksize, wrap] of rows) {
    await p.text(k, 1.6, y + 0.3, 13.8, h - 0.6, ksize * PX);
    await p.text(v, 16.4, y + 0.3, 32, h - 0.6, size * PX, { wrap });
    y += h;
    p.hline(1, y - PX, 48);
  }
  p.vline(15.8 - PX, 1, y - 1);

  // Qty (new + carried pieces, or a part box), date + shift and label number. Without a
  // date (Planning Board labels: nothing made yet) the row is lower.
  const infoH = l.label_date ? 9 : 7;
  const top = (infoH - 7) / 2;
  const carry = Number(l.carry_in) || 0;
  const qty = Number(l.label_qty) || 0;
  let q = ['SFG std', l.sfg_std_packing, 11];
  if (carry > 0 && qty > carry) q = [`Qty${l.part_box ? ' (part)' : ''}`, `${qty - carry}+${carry}`, 8.6];
  else if (l.part_box) q = ['Qty (part)', qty, 11];
  const cells = [[1, 14.77, ...q], [15.77, 18.46, 'Shift', l.shift_text, 8.6], [34.23, 14.77, 'Label', `${l.label_no}/${l.total_labels}`, 11]];
  for (const [x, w, k, v, size] of cells) {
    if (x > 1) p.vline(x - PX, y, infoH);
    if (k === 'Shift' && l.label_date) {
      await p.text('Date / Shift', x + 0.5, y + 0.5, w - 1, 1.9, 6.6 * PX, { center: true });
      await p.text(l.label_date, x + 0.5, y + 2.7, w - 1, 2.9, 10.5 * PX, { center: true });
      await p.text(v, x + 0.5, y + 5.8, w - 1, 2.8, size * PX, { center: true });
      continue;
    }
    await p.text(k, x + 0.5, y + top + 0.6, w - 1, 2, 6.6 * PX, { center: true });
    await p.text(v, x + 0.5, y + top + 2.8, w - 1, 3.6, size * PX, { center: true });
  }
  y += infoH;
  p.hline(1, y - PX, 48);

  // JMS entry person, QC person and print time (QC labels only), shared out by text length.
  const named = !!l.print_time;
  if (named) {
    const cells2 = [`JMS: ${l.entry_by}`, `QC: ${l.qc_by}`, `Print ${l.print_time}`];
    const sum = cells2.reduce((n, t) => n + t.length + 2, 0);
    let x = 1;
    for (const t of cells2) {
      const w = 48 * (t.length + 2) / sum;
      if (x > 1) p.vline(x - PX, y, 3.2);
      await p.text(t, x + 0.4, y + 0.3, w - 0.8, 2.6, 8.6 * PX, { center: true });
      x += w;
    }
    y += 3.2;
    p.hline(1, y - PX, 48);
  }

  const status = String(l.qc_status || 'QC PENDING').toUpperCase();
  const st = STATUS[status] || STATUS['QC PENDING'];
  if (st.black) p.rect(1, y, 48, 49 - y);
  if (st.frame && named) {
    p.rect(1.6, y + 0.4, 46.8, 48.2 - y); p.rect(2.1, y + 0.9, 45.8, 47.2 - y, 255);
  } else if (st.frame) {
    p.rect(1.7, y + 0.7, 46.6, 47.6 - y); p.rect(2.07, y + 1.07, 45.86, 46.86 - y, 255);
    p.rect(2.43, y + 1.43, 45.14, 46.14 - y); p.rect(2.8, y + 1.8, 44.4, 45.4 - y, 255);
  }
  await p.text(status, 3, y + 1, 44, 47 - y, named && st.frame ? 4.8 : st.mm, { center: true, white: !!st.black });
  frame(p);
}

/** Labels (from issueJobLabels, or { separator: true, ... }) -> greyscale pages { data, w, h }. */
async function renderLabels(labels, set) {
  const cache = new Map();
  const out = [];
  for (const l of labels) {
    const p = new Page({ ...set, cache });
    if (l.separator) await drawSeparator(p, l); else await drawCard(p, l);
    out.push({ data: p.data, w: p.w, h: p.h });
  }
  return out;
}

module.exports = { renderLabels };
