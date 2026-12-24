'use strict';
/* One-off: draws the app icon (assets/icon.png + assets/icon.ico) from the SVG below.
 * Run with `npm run icon` (uses Electron to render). The results are committed, so
 * builds do not need this. */
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect x="8" y="8" width="240" height="240" rx="48" fill="#12324f"/>
  <g fill="none" stroke="#e6edf5" stroke-width="14" stroke-linecap="round" stroke-linejoin="round">
    <path d="M52 92 L170 68 L184 112 L66 136 Z" fill="#2f81f7"/>
    <path d="M184 100 L206 92 L212 112 L190 120"/>
    <path d="M110 128 L118 168 L72 178"/>
    <path d="M72 158 L72 198"/>
  </g>
  <circle cx="82" cy="108" r="10" fill="#e6edf5"/>
  <circle cx="196" cy="196" r="22" fill="#2ea043"/>
</svg>`;

/** ICO with PNG-compressed images (supported since Windows Vista). */
function buildIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...pngs.map(p => p.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent">${SVG}</body></html>`;
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise(r => setTimeout(r, 500));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const base = nativeImage.createFromBuffer(img.resize({ width: 256, height: 256 }).toPNG());
  const out = path.join(__dirname, '..', 'assets');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), base.toPNG());
  const sizes = [256, 64, 48, 32, 16];
  const pngs = sizes.map(size => ({ size, data: base.resize({ width: size, height: size, quality: 'best' }).toPNG() }));
  fs.writeFileSync(path.join(out, 'icon.ico'), buildIco(pngs));
  console.log('icon.png + icon.ico written');
  app.quit();
});
