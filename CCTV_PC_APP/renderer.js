'use strict';
/* Window side of JMS CCTV Viewer. Each tile reads an MJPEG stream from the app's own
 * local server (see main.js), cuts it into JPEG frames and paints them on a canvas.
 * A tile that gets no frame for 12 s reconnects by itself, waiting a little longer
 * each time (2 s, 4 s ... 15 s), like the TV app. */

const $ = sel => document.querySelector(sel);
const enc = new TextEncoder();
const dec = new TextDecoder();
const HEADER_END = enc.encode('\r\n\r\n');
const STALL_MS = 12000;

let cfg = null; // { settings, streamBases, version }
let page = 0;
let focusIdx = 0;
let rotateTimer = null;
let gridTiles = [];
let single = null; // { tile, index, hd }

/* ---------- helpers ---------- */
function channelList() {
  const s = cfg.settings;
  return Array.from({ length: Math.max(1, s.channels) }, (_, i) => s.startChannel + i);
}
function cameraName(index, ch) {
  const names = String(cfg.settings.names || '').split(/\r?\n/);
  const n = (names[index] || '').trim();
  return n || `Camera ${ch}`;
}
function pageCount() { return Math.max(1, Math.ceil(channelList().length / cfg.settings.layout)); }

function indexOf(hay, needle, from = 0) {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
function concat(a, b) {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/* ---------- one camera view ---------- */
class Tile {
  constructor(el) {
    this.el = el;
    this.el.innerHTML = '<canvas></canvas><div class="name"></div><div class="status"></div>';
    this.canvas = el.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.nameEl = el.querySelector('.name');
    this.statusEl = el.querySelector('.status');
    this.ctrl = null;
    this.retries = 0;
    this.retryTimer = null;
    this.lastFrame = 0;
    this.decoding = false;
    this.watch = setInterval(() => this.checkStall(), 3000);
  }

  play(ch, name, hd) {
    this.stop();
    this.ch = ch;
    this.hd = hd;
    this.nameEl.textContent = name;
    this.retries = 0;
    this.clear();
    this.connect();
  }

  status(text) { this.statusEl.textContent = text || ''; }

  clear() {
    const c = this.canvas;
    this.ctx.clearRect(0, 0, c.width, c.height);
  }

  streamUrl() {
    const r = this.el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    // Grid tiles: sub-stream, sized to the tile. Full view: main stream (HD) at screen size.
    const w = Math.round(Math.max(320, r.width * dpr));
    const fps = this.hd ? 15 : 10;
    return `${cfg.streamBases[this.ch % cfg.streamBases.length]}&ch=${this.ch}&hd=${this.hd ? 1 : 0}&w=${w}&fps=${fps}`;
  }

  async connect() {
    if (this.ch === undefined) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.status(this.retries ? `Reconnecting… (${this.retries})` : 'Connecting…');
    this.lastFrame = Date.now();
    let message = '';
    try {
      const res = await fetch(this.streamUrl(), { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
      const reader = res.body.getReader();
      let buf = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf = concat(buf, value);
        for (;;) {
          const he = indexOf(buf, HEADER_END);
          if (he < 0) break;
          const m = /content-length:\s*(\d+)/i.exec(dec.decode(buf.subarray(0, he)));
          if (!m) { buf = buf.slice(he + 4); continue; }
          const start = he + 4;
          const len = parseInt(m[1], 10);
          if (buf.length < start + len) break;
          const jpeg = buf.slice(start, start + len);
          buf = buf.slice(start + len);
          this.frame(jpeg);
        }
      }
      message = 'Stream ended';
    } catch (e) {
      if (ctrl.signal.aborted) return; // stopped on purpose
      message = String(e.message || e);
    }
    if (this.ctrl !== ctrl) return;
    if (/Hikvision login error (1|153)\b|requires the standalone installer/.test(message)) {
      this.abort();
      this.status(message + ' — check Settings');
      return;
    }
    this.scheduleRetry(message);
  }

  async frame(jpeg) {
    this.lastFrame = Date.now();
    if (this.retries || this.statusEl.textContent) { this.retries = 0; this.status(''); }
    if (this.decoding) return; // drop frames rather than fall behind
    this.decoding = true;
    try {
      const bmp = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
      const c = this.canvas;
      const r = this.el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(1, Math.round(r.width * dpr));
      const H = Math.max(1, Math.round(r.height * dpr));
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const scale = Math.min(W / bmp.width, H / bmp.height);
      const dw = bmp.width * scale;
      const dh = bmp.height * scale;
      this.ctx.fillStyle = '#000';
      this.ctx.fillRect(0, 0, W, H);
      this.ctx.drawImage(bmp, (W - dw) / 2, (H - dh) / 2, dw, dh);
      bmp.close();
    } catch (_) { /* a broken frame: skip it */ }
    this.decoding = false;
  }

  scheduleRetry(message) {
    this.abort();
    this.retries++;
    const wait = Math.min(15000, 2000 * this.retries);
    const reason = message && message !== 'Stream ended' ? `\n${message.split('\n').slice(-2).join(' ').slice(0, 160)}` : '';
    this.status(`Reconnecting… (${this.retries})${reason}`);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), wait);
  }

  checkStall() {
    if (!this.ctrl) return; // not connected, or waiting to retry
    if (Date.now() - this.lastFrame > STALL_MS) this.scheduleRetry('No picture for 12 s');
  }

  abort() {
    if (this.ctrl) { const c = this.ctrl; this.ctrl = null; c.abort(); }
  }

  stop() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.abort();
    this.status('');
  }

  destroy() {
    this.stop();
    clearInterval(this.watch);
  }
}

/* ---------- grid ---------- */
function buildGrid() {
  gridTiles.forEach(t => t.destroy());
  gridTiles = [];
  const grid = $('#grid');
  grid.innerHTML = '';
  const n = cfg.settings.layout;
  const side = Math.sqrt(n);
  grid.style.gridTemplateColumns = `repeat(${side}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${side}, 1fr)`;
  const chans = channelList();
  if (page >= pageCount()) page = 0;
  for (let i = 0; i < n; i++) {
    const idx = page * n + i;
    const el = document.createElement('div');
    el.className = 'tile';
    el.tabIndex = 0;
    grid.appendChild(el);
    const t = new Tile(el);
    gridTiles.push(t);
    if (idx < chans.length) {
      t.index = idx;
      el.addEventListener('dblclick', () => openSingle(idx));
      el.addEventListener('focus', () => { focusIdx = i; });
      // Layout 1 shows the main stream; bigger grids use the lighter sub-stream.
      requestAnimationFrame(() => t.play(chans[idx], cameraName(idx, chans[idx]), n === 1));
    } else {
      el.classList.add('empty');
      el.tabIndex = -1;
    }
  }
  $('#pageInfo').textContent = `Page ${page + 1} / ${pageCount()}`;
  document.querySelectorAll('.lay').forEach(b => b.classList.toggle('active', +b.dataset.layout === n));
  const f = gridTiles[Math.min(focusIdx, gridTiles.length - 1)];
  if (f && !f.el.classList.contains('empty')) f.el.focus();
  resetRotate();
}

function goPage(delta) {
  page = (page + delta + pageCount()) % pageCount();
  buildGrid();
}

function resetRotate() {
  clearInterval(rotateTimer);
  rotateTimer = null;
  const sec = cfg.settings.rotateSec;
  if (sec > 0 && pageCount() > 1) rotateTimer = setInterval(() => { if (!single && $('#settings').classList.contains('hidden')) goPage(1); }, sec * 1000);
}

function setLayout(n) {
  cfg.settings.layout = n;
  page = 0;
  focusIdx = 0;
  buildGrid();
  window.cctv.save({ ...cfg.settings, pass: null }).then(s => { cfg.settings = s; });
}

/* ---------- full view ---------- */
function openSingle(index) {
  gridTiles.forEach(t => t.stop());
  $('#grid').classList.add('hidden');
  $('#single').classList.remove('hidden');
  if (!single) single = { tile: new Tile($('#singleTile')), index, hd: true };
  single.index = index;
  playSingle();
}
function playSingle() {
  const chans = channelList();
  const ch = chans[single.index];
  const tag = $('#qualityTag');
  tag.textContent = single.hd ? 'HD' : 'SD';
  tag.classList.toggle('sd', !single.hd);
  requestAnimationFrame(() => single.tile.play(ch, cameraName(single.index, ch), single.hd));
}
function closeSingle() {
  if (!single) return;
  single.tile.stop();
  const idx = single.index;
  single.tile.destroy();
  single = null;
  $('#singleTile').innerHTML = '';
  $('#single').classList.add('hidden');
  $('#grid').classList.remove('hidden');
  // Return to the page that holds the camera we were watching.
  const n = cfg.settings.layout;
  page = Math.floor(idx / n);
  focusIdx = idx % n;
  buildGrid();
}

/* ---------- settings ---------- */
function openSettings() {
  const f = $('#setForm');
  const s = cfg.settings;
  for (const k of ['brand', 'ip', 'port', 'user', 'channels', 'startChannel', 'layout', 'rotateSec', 'names', 'customMain', 'customSub']) {
    f.elements[k].value = s[k];
  }
  f.elements.tcp.checked = !!s.tcp;
  f.elements.pass.value = '';
  f.elements.pass.placeholder = s.hasPass ? '•••••• (saved - leave blank to keep)' : '';
  $('#passHint').textContent = s.hasPass ? 'Saved encrypted on this PC.' : '';
  toggleCustom();
  $('#settings').classList.remove('hidden');
  f.elements.ip.focus();
}
function closeSettings() { $('#settings').classList.add('hidden'); }
function toggleCustom() { $('#customBox').classList.toggle('hidden', $('#setForm').elements.brand.value !== 'custom'); }

async function submitSettings(e) {
  e.preventDefault();
  const f = e.target;
  const data = {};
  for (const k of ['brand', 'ip', 'port', 'user', 'channels', 'startChannel', 'layout', 'rotateSec', 'names', 'customMain', 'customSub']) data[k] = f.elements[k].value;
  data.tcp = f.elements.tcp.checked;
  data.pass = f.elements.pass.value === '' ? null : f.elements.pass.value;
  try {
    cfg.settings = await window.cctv.save(data);
    f.elements.pass.value = "";
  } catch {
    alert("Cannot save settings. Check Windows password storage and folder permissions.");
    return;
  }
  closeSettings();
  if (single) closeSingle();
  page = 0;
  focusIdx = 0;
  buildGrid();
}

/* ---------- keyboard ---------- */
function moveFocus(dx, dy) {
  const side = Math.sqrt(cfg.settings.layout);
  let x = focusIdx % side;
  let y = Math.floor(focusIdx / side);
  x += dx; y += dy;
  if (x >= side) return goPage(1);
  if (x < 0) return goPage(-1);
  y = Math.max(0, Math.min(side - 1, y));
  const i = y * side + x;
  const t = gridTiles[i];
  if (t && !t.el.classList.contains('empty')) { focusIdx = i; t.el.focus(); }
}

document.addEventListener('keydown', e => {
  if (!$('#settings').classList.contains('hidden')) {
    if (e.key === 'Escape') closeSettings();
    return;
  }
  if (e.key === 'F11') { e.preventDefault(); toggleFs(); return; }
  if (single) {
    const count = channelList().length;
    if (e.key === 'Escape' || e.key === 'Backspace') closeSingle();
    else if (e.key === 'ArrowRight') { single.index = (single.index + 1) % count; playSingle(); }
    else if (e.key === 'ArrowLeft') { single.index = (single.index - 1 + count) % count; playSingle(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { single.hd = !single.hd; playSingle(); }
    else if (e.key === 'Enter') playSingle();
    return;
  }
  if (e.key === 'ArrowRight') moveFocus(1, 0);
  else if (e.key === 'ArrowLeft') moveFocus(-1, 0);
  else if (e.key === 'ArrowDown') moveFocus(0, 1);
  else if (e.key === 'ArrowUp') moveFocus(0, -1);
  else if (e.key === 'PageDown') goPage(1);
  else if (e.key === 'PageUp') goPage(-1);
  else if (e.key === 'Enter') { const t = gridTiles[focusIdx]; if (t && t.index !== undefined) openSingle(t.index); }
  else if (/^[1-9]$/.test(e.key)) { const t = gridTiles[+e.key - 1]; if (t && t.index !== undefined) openSingle(t.index); }
  else if (e.key === 's' || e.key === 'S') openSettings();
  else if (e.key === 'r' || e.key === 'R') buildGrid();
});

async function toggleFs() {
  const on = await window.cctv.toggleFullscreen();
  document.body.classList.toggle('fs', on);
}

/* ---------- start ---------- */
(async function init() {
  cfg = await window.cctv.config();
  $('#ver').textContent = `v${cfg.version}`;
  document.querySelectorAll('.lay').forEach(b => b.addEventListener('click', () => setLayout(+b.dataset.layout)));
  $('#prev').addEventListener('click', () => goPage(-1));
  $('#next').addEventListener('click', () => goPage(1));
  $('#reloadBtn').addEventListener('click', () => (single ? playSingle() : buildGrid()));
  $('#fsBtn').addEventListener('click', toggleFs);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#backBtn').addEventListener('click', closeSingle);
  $('#cancelBtn').addEventListener('click', closeSettings);
  $('#updateBtn').addEventListener('click', () => window.cctv.checkUpdate());
  $('#setForm').addEventListener('submit', submitSettings);
  $('#setForm').elements.brand.addEventListener('change', toggleCustom);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    // Leaving full screen with Esc happens outside our key handler.
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(async () => {
      const fs = window.innerHeight === screen.height;
      document.body.classList.toggle('fs', fs);
    }, 200);
  });
  if (!cfg.settings.ip || (cfg.settings.user && !cfg.settings.hasPass)) openSettings();
  else buildGrid();
})();
