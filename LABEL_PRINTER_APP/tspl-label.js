'use strict';

/**
 * QC identification labels as TSPL for TSC printers (since 1.5.0).
 *
 * The label page is drawn at the printer's own resolution, turned into black/white
 * dots and sent as one TSPL BITMAP per label. Every job also sets the label size,
 * gap, darkness, speed and offset, so the print does not depend on the Windows
 * driver's paper settings. No Electron here: main.js renders, this file builds bytes.
 */

const DPMM = { 203: 8, 300: 12, 600: 24 }; // TSC dots per mm

/** Dots per inch for a printer: the saved choice, else a guess from its name. */
function dpiFor(printerName, saved) {
  const n = Number(saved);
  if (DPMM[n]) return n;
  // TSC 300 dpi models: MH341, TE310, TTP-344, TX300, ML340, T300 ...
  return /MH3\d\d|MH6\d\d|TE3\d\d|TTP-?3\d\d|TX3\d\d|ML3\d\d|T-?300|300\s*dpi/i.test(String(printerName || '')) ? 300 : 203;
}

const num = (v, def, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

/** Settings with safe ranges (mm, TSC darkness 0-15, speed 2-6 ips). */
function cleanSettings(s, printerName) {
  const o = s || {};
  return {
    dpi: dpiFor(printerName, o.dpi),
    widthMm: num(o.widthMm, 50, 10, 120),
    heightMm: num(o.heightMm, 50, 10, 200),
    gapMm: num(o.gapMm, 2, 0, 10),
    offsetXmm: num(o.offsetXmm, 0, -5, 5),
    offsetYmm: num(o.offsetYmm, 0, -5, 5),
    density: Math.round(num(o.density, 10, 0, 15)),
    speed: Math.round(num(o.speed, 3, 2, 6)),
    flip: !!o.flip,
    threshold: Math.round(num(o.threshold, 150, 60, 230)),
  };
}

/** Pixel size of a label at the printer resolution. */
function dotsFor(set) {
  const d = DPMM[set.dpi] || 8;
  return { dpmm: d, w: Math.round(set.widthMm * d), h: Math.round(set.heightMm * d) };
}

/**
 * BGRA pixels (NativeImage.toBitmap) -> TSPL bitmap rows: 1 bit per dot, MSB first,
 * bit 1 = no print (white), 0 = print (black). Columns cut off on the left when the
 * label is moved left (negative X offset).
 */
function toTsplBits(bgra, w, h, threshold, cropLeft) {
  const cut = Math.max(0, Math.min(w - 8, cropLeft || 0));
  const outW = w - cut;
  const wb = Math.ceil(outW / 8);
  const out = Buffer.alloc(wb * h, 0xff);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < outW; x++) {
      const i = (y * w + x + cut) * 4;
      // luminance from B, G, R
      const lum = 0.114 * bgra[i] + 0.587 * bgra[i + 1] + 0.299 * bgra[i + 2];
      if (lum < threshold) out[y * wb + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return { wb, h, data: out };
}

/** Commands that set up the printer for this label stock (sent with every job). */
function setupCommands(set) {
  const { dpmm } = dotsFor(set);
  const shift = Math.round(set.offsetYmm * dpmm);
  return [
    `SIZE ${set.widthMm} mm,${set.heightMm} mm`,
    `GAP ${set.gapMm} mm,0 mm`,
    `DIRECTION ${set.flip ? 0 : 1},0`,
    'REFERENCE 0,0',
    'OFFSET 0 mm',
    `SHIFT ${shift}`,
    `DENSITY ${set.density}`,
    `SPEED ${set.speed}`,
    'SET TEAR ON',
    'SET CUTTER OFF',
    'CODEPAGE 1252',
  ].join('\r\n') + '\r\n';
}

/**
 * One print job: setup + for each label CLS, BITMAP, PRINT 1. `labels` are
 * { bgra, w, h } at dotsFor(set) size.
 */
function buildJob(labels, set) {
  const { dpmm } = dotsFor(set);
  const offX = Math.round(set.offsetXmm * dpmm);
  const parts = [Buffer.from(setupCommands(set), 'latin1')];
  for (const l of labels) {
    const bits = toTsplBits(l.bgra, l.w, l.h, set.threshold, offX < 0 ? -offX : 0);
    const x = offX > 0 ? offX : 0;
    parts.push(Buffer.from(`CLS\r\nBITMAP ${x},0,${bits.wb},${bits.h},0,`, 'latin1'));
    parts.push(bits.data);
    parts.push(Buffer.from('\r\nPRINT 1,1\r\n', 'latin1'));
  }
  return Buffer.concat(parts);
}

/** Ask the printer to measure the label and gap by itself (feeds a few labels). */
function calibrateJob(set) {
  return Buffer.from(setupCommands(set) + 'GAPDETECT\r\n', 'latin1');
}

module.exports = { DPMM, dpiFor, cleanSettings, dotsFor, toTsplBits, setupCommands, buildJob, calibrateJob };
