'use strict';

/**
 * TSPL for TSC label printers, sent raw over the network (port 9100).
 * Same commands as LABEL_PRINTER_APP/tspl-label.js, which prints on the label PC.
 */

const DPMM = { 203: 8, 300: 12, 600: 24 }; // TSC dots per mm

const num = (v, def, lo, hi) => {
  const n = v === null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

/** Safe settings. Defaults: TSC MH341, roll with 2 labels of 50 x 50 mm across (ruler test 19-Dec-2026). */
function cleanSettings(s) {
  const o = s || {};
  const dpi = DPMM[Number(o.dpi)] ? Number(o.dpi) : 300;
  return {
    dpi,
    dpmm: DPMM[dpi],
    widthMm: 50,
    heightMm: 50,
    gapMm: num(o.gapMm, 2, 0, 10), // 0 = the gap the printer measured (Calibrate)
    across: Number(o.across ?? 2) === 1 ? 1 : 2,
    colGapMm: num(o.colGapMm, 0, 0, 10),
    scalePct: Math.round(num(o.scalePct, 93, 80, 100)),
    offsetXmm: num(o.offsetXmm, 0, -5, 5),
    offsetYmm: num(o.offsetYmm, 0, -5, 5),
    density: Math.round(num(o.density, 10, 0, 15)),
    speed: Math.round(num(o.speed, 3, 2, 6)),
    flip: o.flip === true
  };
}

/** Greyscale page -> rows of dots, 8 per byte: bit 0 = print (black), 1 = white. */
function toBits(page, cutLeft) {
  const outW = page.w - cutLeft;
  const wb = Math.ceil(outW / 8);
  const data = Buffer.alloc(wb * page.h, 0xff);
  for (let y = 0; y < page.h; y++) {
    for (let x = 0; x < outW; x++) {
      if (page.data[y * page.w + x + cutLeft] < 128) data[y * wb + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return { wb, data };
}

function setupCommands(set) {
  const width = Math.round((set.across * set.widthMm + (set.across - 1) * set.colGapMm) * 100) / 100;
  return [
    `SIZE ${width} mm,${set.heightMm} mm`,
    ...(set.gapMm > 0 ? [`GAP ${set.gapMm} mm,0 mm`] : []),
    `DIRECTION ${set.flip ? 0 : 1},0`,
    'REFERENCE 0,0',
    'OFFSET 0 mm',
    `SHIFT ${Math.round(set.offsetYmm * set.dpmm)}`,
    `DENSITY ${set.density}`,
    `SPEED ${set.speed}`,
    'SET TEAR ON',
    'SET CUTTER OFF'
  ].join('\r\n') + '\r\n';
}

/** One job. Labels fill left, then right; an odd last label leaves the right one blank. */
function buildJob(pages, set) {
  const offX = Math.round(set.offsetXmm * set.dpmm);
  const parts = [Buffer.from(setupCommands(set), 'latin1')];
  for (let i = 0; i < pages.length; i += set.across) {
    parts.push(Buffer.from('CLS\r\n', 'latin1'));
    pages.slice(i, i + set.across).forEach((page, c) => {
      const left = c * (page.w + Math.round(set.colGapMm * set.dpmm)) + offX;
      const bits = toBits(page, left < 0 ? -left : 0);
      parts.push(Buffer.from(`BITMAP ${Math.max(0, left)},0,${bits.wb},${page.h},0,`, 'latin1'), bits.data, Buffer.from('\r\n', 'latin1'));
    });
    parts.push(Buffer.from('PRINT 1,1\r\n', 'latin1'));
  }
  return Buffer.concat(parts);
}

const calibrateJob = (set) => Buffer.from(setupCommands(set) + 'GAPDETECT\r\n', 'latin1');

/** The printer's one-byte answer to <ESC>!? . ok = it can take a job now. */
function readStatus(byte) {
  if (byte === 0) return { ok: true, text: 'Ready' };
  const t = [];
  if (byte & 0x04) t.push('Out of labels');
  if (byte & 0x08) t.push('Out of ribbon');
  if (byte & 0x01) t.push('Printer head is open');
  if (byte & 0x02) t.push('Labels are jammed');
  if (byte & 0x10) t.push('Printer is paused');
  if (byte & 0x80) t.push('Printer error');
  if (t.length) return { ok: false, text: t.join(', ') };
  return { ok: false, busy: true, text: 'Printing' };
}

module.exports = { cleanSettings, buildJob, calibrateJob, setupCommands, toBits, readStatus };
