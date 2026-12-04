#!/usr/bin/env node
/*
 * Writes PUBLIC/assets/vendor/pdf-tools/srgb.icc: an ICC v2 display profile for sRGB
 * (IEC 61966-2.1), built from the published sRGB numbers. PDF Tools > PDF to PDF/A puts it
 * in every PDF/A file as the OutputIntent colour profile.
 *
 *   node scripts/make-srgb-icc.js
 *
 * Contents: D50-adapted primaries (Bradford), D65 media white point, and the exact sRGB
 * tone curve as a 1024-entry table. Our own file, so there is no licence to carry.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const s15 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(Math.round(v * 65536)); return b; };
const xyzTag = (x, y, z) => Buffer.concat([Buffer.from('XYZ '), Buffer.alloc(4), s15(x), s15(y), s15(z)]);
function descTag(text) { // textDescriptionType (ICC v2)
  const ascii = Buffer.from(text + '\0', 'latin1');
  const head = Buffer.alloc(12); head.write('desc', 0, 'latin1'); head.writeUInt32BE(ascii.length, 8);
  // unicode part: code 0, count 0; scriptcode part: code 0, count 0, 67 bytes
  const tail = Buffer.alloc(4 + 4 + 2 + 1 + 67);
  return Buffer.concat([head, ascii, tail]);
}
const textTag = (text) => Buffer.concat([Buffer.from('text'), Buffer.alloc(4), Buffer.from(text + '\0', 'latin1')]);
function curvTag() {
  const n = 1024; const b = Buffer.alloc(12 + n * 2);
  b.write('curv', 0, 'latin1'); b.writeUInt32BE(n, 8);
  for (let i = 0; i < n; i++) {
    const v = i / (n - 1);
    const lin = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    b.writeUInt16BE(Math.round(lin * 65535), 12 + i * 2);
  }
  return b;
}
const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);

const trc = curvTag();
const tags = [
  ['desc', descTag('sRGB IEC61966-2.1')],
  ['cprt', textTag('No copyright, use freely')],
  ['wtpt', xyzTag(0.9505, 1.0, 1.0891)],
  ['rXYZ', xyzTag(0.4360747, 0.2225045, 0.0139322)],
  ['gXYZ', xyzTag(0.3850649, 0.7168786, 0.0971045)],
  ['bXYZ', xyzTag(0.1430804, 0.0606169, 0.7141733)],
  ['rTRC', trc], ['gTRC', trc], ['bTRC', trc] // same data: written once, pointed to three times
];

const header = Buffer.alloc(128);
const table = Buffer.alloc(4 + tags.length * 12);
table.writeUInt32BE(tags.length, 0);
let offset = 128 + table.length;
const blobs = []; const placed = new Map();
tags.forEach(([sig, data], i) => {
  let at = placed.get(data);
  if (at == null) { at = offset; placed.set(data, at); const p = pad4(data); blobs.push(p); offset += p.length; }
  table.write(sig, 4 + i * 12, 'latin1');
  table.writeUInt32BE(at, 8 + i * 12);
  table.writeUInt32BE(data.length, 12 + i * 12);
});
const size = offset;
header.writeUInt32BE(size, 0);
header.write('none', 4, 'latin1');          // preferred CMM: none
header.writeUInt32BE(0x02100000, 8);        // version 2.1.0
header.write('mntr', 12, 'latin1');         // display device
header.write('RGB ', 16, 'latin1');
header.write('XYZ ', 20, 'latin1');         // PCS
[2026, 1, 1, 0, 0, 0].forEach((v, i) => header.writeUInt16BE(v, 24 + i * 2));
header.write('acsp', 36, 'latin1');
header.writeUInt32BE(0, 64);                // rendering intent: perceptual
s15(0.9642).copy(header, 68); s15(1.0).copy(header, 72); s15(0.8249).copy(header, 76); // D50 illuminant

const out = Buffer.concat([header, table, ...blobs]);
if (out.length !== size) throw new Error('size mismatch');
const dest = path.join(__dirname, '..', 'PUBLIC', 'assets', 'vendor', 'pdf-tools', 'srgb.icc');
fs.writeFileSync(dest, out);
console.log('wrote', dest, out.length, 'bytes');
