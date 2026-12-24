'use strict';

/**
 * JMS Label Printer
 *
 * A window on the MAIN JMS server's Billing Barcode page (so the master data and
 * the page itself are always the live ones), plus what a browser cannot do:
 * send the PRN straight to the TSC printer as RAW, with no print dialog.
 *
 * Self-update: reads <server>/qc-app/labelprinter/version.json (published by
 * .github/workflows/build-label-printer.yml); when versionCode is higher than
 * ours it downloads the installer, runs it silently and restarts the app.
 */

const { app, BrowserWindow, ipcMain, Menu, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const pkg = require('./package.json');
const tspl = require('./tspl-label');
const { serverOriginOf, removeLabelZoomEntries } = require('./app-settings');

const DEFAULT_SERVER = 'https://jmsocean.cloud';
// Updates always come from MAIN, also when the app works on a factory LOCAL server
// (LOCAL servers do not carry the installer feed).
const UPDATE_SERVER = 'https://jmsocean.cloud';
const START_PAGE = '/billing_barcode.html';
const STATION_PAGE = '/qc_label_station.html';

// MAIN only lets people sign in from inside the factory (location check). Electron's
// own location lookup needs a Google key and fails; Windows' location service works.
app.commandLine.appendSwitch('enable-features', 'WinrtGeolocationImplementation');
// Page permissions the JMS pages may use; everything else is refused.
const ALLOWED_PERMISSIONS = new Set(['geolocation', 'notifications', 'clipboard-sanitized-write', 'fullscreen']);
const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;

let win = null;
let updating = false;

/* ---------- settings (server URL, chosen printer) ---------- */
const cfgPath = () => path.join(app.getPath('userData'), 'config.json');
function readCfg() {
  try { return JSON.parse(fs.readFileSync(cfgPath(), 'utf8')); } catch (_) { return {}; }
}
function writeCfg(patch) {
  const c = { ...readCfg(), ...patch };
  fs.mkdirSync(path.dirname(cfgPath()), { recursive: true });
  fs.writeFileSync(cfgPath(), JSON.stringify(c, null, 2));
  return c;
}
function serverUrl() {
  return serverOriginOf(readCfg().server) || DEFAULT_SERVER;
}
const serverOrigin = () => serverUrl();

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1300,
    height: 860,
    title: `JMS Label Printer ${pkg.version}`,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      partition: 'persist:jms', // stay signed in between starts
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.on('page-title-updated', e => e.preventDefault());

  // Location (for the MAIN sign-in check) and the other allowed permissions: only for
  // pages from the chosen JMS server, without asking each time.
  const ses = win.webContents.session;
  const okOrigin = url => { try { return new URL(url).origin === serverOrigin(); } catch (_) { return false; } };
  ses.setPermissionRequestHandler((wc, permission, cb, details) =>
    cb(ALLOWED_PERMISSIONS.has(permission) && okOrigin((details && details.requestingUrl) || wc.getURL())));
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    ALLOWED_PERMISSIONS.has(permission) && okOrigin(requestingOrigin || (wc && wc.getURL()) || ''));

  // Only the JMS server opens inside the app; any other link opens in the browser.
  const sameOrigin = url => { try { return new URL(url).origin === serverOrigin(); } catch (_) { return false; } };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) return { action: 'allow' };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return; // setup page
    if (!sameOrigin(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  // Open again on the page used last (Billing Barcode or the QC Label Print Station).
  win.webContents.on('did-navigate', (_e, url) => {
    try {
      const u = new URL(url);
      // Only the QC station must keep polling when minimised; every other page may rest.
      win.webContents.setBackgroundThrottling(!(u.origin === serverOrigin() && u.pathname === STATION_PAGE));
      if (u.origin !== serverOrigin()) return;
      if (u.pathname === STATION_PAGE || u.pathname === START_PAGE) writeCfg({ startPage: u.pathname });
    } catch (_) { /* ignore */ }
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3) return; // aborted by a redirect
    openSetup(`${desc} (${url})`);
  });

  // First start: choose MAIN or the factory server
  if (readCfg().server) openJms(); else openSetup();
  buildMenu();
}
function openSetup(error) {
  const query = { server: readCfg().server ? serverUrl() : '' };
  if (error) query.error = error;
  win.loadFile(path.join(__dirname, 'setup.html'), { query });
}
function openJms() {
  const p = readCfg().startPage === STATION_PAGE ? STATION_PAGE : START_PAGE;
  if (win) win.loadURL(serverUrl() + p);
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'App',
      submenu: [
        { label: 'Billing Barcode', click: () => win && win.loadURL(serverUrl() + START_PAGE) },
        { label: 'QC Label Print Station', click: () => win && win.loadURL(serverUrl() + STATION_PAGE) },
        {
          label: 'Start with Windows', type: 'checkbox',
          checked: app.getLoginItemSettings().openAtLogin,
          click: item => app.setLoginItemSettings({ openAtLogin: item.checked }),
        },
        { label: 'Reload', accelerator: 'F5', click: () => win && win.webContents.reload() },
        { label: 'Change server (Main / Factory)...', click: () => openSetup() },
        { label: 'Check for update', click: () => checkForUpdate(true) },
        { type: 'separator' },
        { label: 'Developer tools', accelerator: 'Ctrl+Shift+I', click: () => win && win.webContents.toggleDevTools() },
        { role: 'quit' },
      ],
    },
    { label: `Version ${pkg.version}`, enabled: false },
  ]));
}

/* ---------- printing (only for pages from the JMS server) ---------- */
function fromJms(event) {
  try { return new URL(event.senderFrame.url).origin === serverOrigin(); } catch (_) { return false; }
}
function rawPrintScript() {
  // electron-builder unpacks scripts/ next to app.asar (asarUnpack)
  return path.join(__dirname, 'scripts', 'raw-print.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}
function rawPrint(printer, text) {
  return new Promise((resolve, reject) => {
    const file = path.join(os.tmpdir(), `jms-label-${Date.now()}-${process.pid}.prn`);
    fs.writeFileSync(file, Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'latin1'));
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', rawPrintScript(), '-Printer', printer, '-Path', file], { windowsHide: true });
    let out = ''; let err = '';
    ps.stdout.on('data', d => { out += d; });
    ps.stderr.on('data', d => { err += d; });
    ps.on('error', e => { fs.unlink(file, () => {}); reject(e); });
    ps.on('close', code => {
      fs.unlink(file, () => {});
      if (code === 0 && /OK/.test(out)) resolve(true);
      else reject(new Error((err || out || `exit ${code}`).trim().split(/\r?\n/).slice(-3).join(' ')));
    });
  });
}

ipcMain.handle('lp:info', event => {
  if (!fromJms(event)) return null;
  const c = readCfg();
  return { version: pkg.version, printer: c.printer || '', qcPrinter: c.qcPrinter || '', server: serverUrl(), directPrint: true };
});
ipcMain.handle('lp:printers', async event => {
  if (!fromJms(event)) return [];
  const list = await event.sender.getPrintersAsync();
  return list.map(p => ({ name: p.name, isDefault: !!p.isDefault }));
});
ipcMain.handle('lp:setPrinter', (event, name) => {
  if (!fromJms(event)) return false;
  writeCfg({ printer: String(name || '') });
  return true;
});
ipcMain.handle('lp:printRaw', async (event, text) => {
  if (!fromJms(event)) throw new Error('Not allowed');
  const printer = readCfg().printer;
  if (!printer) throw new Error('Choose the TSC printer first');
  if (typeof text !== 'string' || !text.length || text.length > 20 * 1024 * 1024) throw new Error('Nothing to print');
  await rawPrint(printer, text);
  return true;
});
/* ---------- QC identification labels (qc_label_station.html, since 1.4.0) ----------
   The page sends ready label HTML (one 50 x 50 mm label per page). It is shown in a
   hidden window with scripts off and printed silently to the QC label printer. */
ipcMain.handle('lp:setQcPrinter', (event, name) => {
  if (!fromJms(event)) return false;
  writeCfg({ qcPrinter: String(name || '') });
  return true;
});
let htmlPrinting = Promise.resolve();
ipcMain.handle('lp:printHtml', (event, opts) => {
  if (!fromJms(event)) throw new Error('Not allowed');
  const o = opts || {};
  const html = String(o.html || '');
  if (!html || html.length > 10 * 1024 * 1024) throw new Error('Nothing to print');
  const c = readCfg();
  const printer = c.qcPrinter || c.printer;
  if (!printer) throw new Error('Choose the label printer first');
  const mm = v => Math.max(10, Math.min(300, Number(v) || 50)) * 1000; // microns
  const run = () => new Promise((resolve, reject) => {
    const pw = new BrowserWindow({
      show: false, width: 400, height: 400,
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const done = (err) => { if (!pw.isDestroyed()) pw.destroy(); if (err) reject(err); else resolve(true); };
    pw.webContents.once('did-fail-load', (_e, _c, desc) => done(new Error(desc || 'Label page did not load')));
    pw.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        pw.webContents.print({
          silent: true, deviceName: printer, printBackground: true,
          margins: { marginType: 'none' },
          pageSize: { width: mm(o.widthMm), height: mm(o.heightMm) },
        }, (ok, reason) => done(ok ? null : new Error(reason || 'Print failed')));
      }, 200);
    });
    pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  // one job at a time, in order
  const p = htmlPrinting.then(run, run);
  htmlPrinting = p.catch(() => {});
  return p;
});

/* ---------- QC labels straight to the TSC printer (since 1.5.0) ----------
   Each label page is drawn at the printer's own resolution (203 / 300 dpi) in a hidden
   window with scripts off, turned into dots and sent RAW as TSPL with the label size,
   gap, darkness and offset. No Windows driver scaling, so the print matches the label. */
const qcPrinterName = () => { const c = readCfg(); return c.qcPrinter || c.printer || ''; };
const qcSettings = () => tspl.cleanSettings(readCfg().qcLabel, qcPrinterName());

// Chromium remembers a zoom level per address. With the label itself as the address every
// label was kept for good, so all labels use one file, in a session that is not saved.
// Labels are drawn one at a time (queueQc), so the one file is enough.
const LABEL_SESSION = 'qc-label-render';
const labelFile = () => path.join(app.getPath('temp'), `jms-qc-label-${process.pid}.html`);

async function renderLabel(html, set) {
  const { w, h } = tspl.dotsFor(set);
  const zoom = w / (set.widthMm * 96 / 25.4);
  const pw = new BrowserWindow({
    show: false, width: w, height: h, useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { partition: LABEL_SESSION, offscreen: true, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, zoomFactor: zoom },
  });
  let painted = null;
  pw.webContents.on('paint', (_e, _dirty, image) => { painted = image; });
  const file = labelFile();
  try {
    fs.writeFileSync(file, '\ufeff' + html); // the BOM makes it UTF-8
    await pw.loadFile(file);
    pw.webContents.setZoomFactor(zoom);
    await pw.webContents.insertCSS('html,body{overflow:hidden !important}'
      + (set.scalePct < 100 ? `body{transform:scale(${set.scalePct / 100});transform-origin:0 0}` : ''));
    await new Promise(r => setTimeout(r, 300));
    let img = await pw.webContents.capturePage();
    if (!img || img.isEmpty()) img = painted;
    if (!img || img.isEmpty()) throw new Error('Label did not draw');
    const sz = img.getSize();
    if (sz.width !== w || sz.height !== h) img = img.resize({ width: w, height: h, quality: 'best' });
    return { bgra: img.toBitmap(), w, h };
  } finally {
    if (!pw.isDestroyed()) pw.destroy();
    // now, not later: the next label uses the same file
    try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
  }
}

let qcPrinting = Promise.resolve();
function queueQc(fn) { const p = qcPrinting.then(fn, fn); qcPrinting = p.catch(() => {}); return p; }

ipcMain.handle('lp:qcSettings', event => {
  if (!fromJms(event)) return null;
  return { ...qcSettings(), printer: qcPrinterName() };
});
ipcMain.handle('lp:setQcSettings', (event, s) => {
  if (!fromJms(event)) return null;
  writeCfg({ qcLabel: tspl.cleanSettings({ ...(readCfg().qcLabel || {}), ...(s || {}) }, qcPrinterName()) });
  return { ...qcSettings(), printer: qcPrinterName() };
});
ipcMain.handle('lp:printLabels', (event, opts) => {
  if (!fromJms(event)) throw new Error('Not allowed');
  const pages = Array.isArray(opts && opts.pages) ? opts.pages.map(String).filter(Boolean) : [];
  if (!pages.length || pages.length > 200 || pages.some(p => p.length > 2 * 1024 * 1024)) throw new Error('Nothing to print');
  const printer = qcPrinterName();
  if (!printer) throw new Error('Choose the label printer first');
  return queueQc(async () => {
    const set = qcSettings();
    const labels = [];
    for (const html of pages) labels.push(await renderLabel(html, set));
    await rawPrint(printer, tspl.buildJob(labels, set));
    return { ok: true, printed: labels.length, dpi: set.dpi };
  });
});
ipcMain.handle('lp:calibrate', event => {
  if (!fromJms(event)) throw new Error('Not allowed');
  const printer = qcPrinterName();
  if (!printer) throw new Error('Choose the label printer first');
  return queueQc(() => rawPrint(printer, tspl.calibrateJob(qcSettings())));
});

/* ---------- print preview (own window; the Windows print dialog has no preview) ----------
   The page lays the labels out in its print area (@page 150 x 100 mm) and calls
   printPreview(). We render that to a PDF, show it in a preview window with printer +
   orientation, and print the page silently to the chosen printer. */
let preview = null;
let previewSource = null;
const PAGE_LANDSCAPE = { width: 150000, height: 100000 }; // microns
const PAGE_ROTATED = { width: 100000, height: 150000 };

ipcMain.handle('lp:printPreview', async (event, opts) => {
  if (!fromJms(event)) throw new Error('Not allowed');
  if (preview) { preview.focus(); return true; }
  const src = event.sender;
  const pdf = await src.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { marginType: 'none' } });
  const file = path.join(os.tmpdir(), `jms-labels-preview-${Date.now()}.pdf`);
  fs.writeFileSync(file, pdf);
  previewSource = src;
  preview = new BrowserWindow({
    parent: win, modal: true, width: 1100, height: 780,
    title: 'Print preview - JMS Label Printer',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preview-preload.js'), plugins: true, contextIsolation: true, sandbox: true },
  });
  preview.setMenu(null);
  preview.loadFile(path.join(__dirname, 'preview.html'), {
    query: { pdf: require('url').pathToFileURL(file).href, count: String((opts && opts.count) || '') },
  });
  preview.on('closed', () => { preview = null; previewSource = null; fs.unlink(file, () => {}); });
  return true;
});
const fromPreview = event => !!preview && event.sender === preview.webContents;
ipcMain.handle('pv:init', async event => {
  if (!fromPreview(event)) return null;
  const list = await event.sender.getPrintersAsync();
  const c = readCfg();
  return {
    printers: list.map(p => ({ name: p.name, isDefault: !!p.isDefault })),
    printer: c.printer || '',
    // v1.3.0: TSC prints the label right with the rotated page, so that is the default now
    orientation: c.orient2 === 'landscape' ? 'landscape' : 'rotated',
  };
});
ipcMain.handle('pv:print', (event, o) => {
  if (!fromPreview(event) || !previewSource || previewSource.isDestroyed()) throw new Error('Nothing to print');
  const printer = String((o && o.printer) || '');
  if (!printer) throw new Error('Choose the printer');
  const orientation = o && o.orientation === 'rotated' ? 'rotated' : 'landscape';
  writeCfg({ printer, orient2: orientation });
  return new Promise((resolve, reject) => {
    previewSource.print({
      silent: true,
      deviceName: printer,
      printBackground: true,
      margins: { marginType: 'none' },
      pageSize: orientation === 'rotated' ? PAGE_ROTATED : PAGE_LANDSCAPE,
      landscape: orientation === 'rotated',
    }, (ok, reason) => (ok ? resolve(true) : reject(new Error(reason || 'Print failed'))));
  });
});
ipcMain.handle('pv:close', event => { if (fromPreview(event)) preview.close(); return true; });

ipcMain.handle('lp:setServer', (event, url) => {
  // only from the local setup page
  if (!String(event.senderFrame.url).startsWith('file:')) return false;
  const s = serverOriginOf(url);
  if (!s) throw new Error('Enter an address like https://jmsocean.cloud');
  writeCfg({ server: s });
  openJms();
  return true;
});

/* ---------- self-update ---------- */
/**
 * Where to look for updates: the server this PC uses (the factory LOCAL, on the
 * local network, fast) first, then MAIN over the internet. A LOCAL copies MAIN's
 * feed and can be behind or half-way through a copy, so its installer is used only
 * when it matches the size/sha256 MAIN published; otherwise MAIN is tried.
 */
function updateSources() {
  const own = serverOrigin();
  return own === UPDATE_SERVER ? [UPDATE_SERVER] : [own, UPDATE_SERVER];
}

/** Newest usable installer from one source, or null when it has nothing newer/valid. */
async function fetchUpdateFrom(origin, mainMeta) {
  const base = origin + '/qc-app/labelprinter/';
  const res = await fetch(base + 'version.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(origin + ': no update feed (HTTP ' + res.status + ')');
  const meta = await res.json();
  const latest = parseInt(meta.versionCode, 10) || 0;
  if (latest <= (pkg.versionCode || 0)) return { meta, latest, buf: null };
  // A LOCAL must offer the same build MAIN published (when MAIN told us which one).
  if (mainMeta && mainMeta.sha256 && meta.sha256 !== mainMeta.sha256) throw new Error(origin + ': copy is not the published build yet');
  if (win && !win.isDestroyed()) win.setTitle(`JMS Label Printer ${pkg.version} - downloading update ${meta.versionName || latest}...`);
  const file = String(meta.apk || 'jms-label-printer-setup.exe').replace(/[^A-Za-z0-9_.-]/g, '');
  const dl = await fetch(base + file + '?v=' + latest, { cache: 'no-store' });
  if (!dl.ok) throw new Error(origin + ': download failed (HTTP ' + dl.status + ')');
  const buf = Buffer.from(await dl.arrayBuffer());
  if (buf.length < 1024 * 1024 || buf.slice(0, 2).toString() !== 'MZ') throw new Error(origin + ': downloaded file is not an installer');
  if (meta.size && buf.length !== Number(meta.size)) throw new Error(origin + ': installer is incomplete (still copying?)');
  if (meta.sha256 && require('crypto').createHash('sha256').update(buf).digest('hex') !== meta.sha256) {
    throw new Error(origin + ': installer does not match the published build');
  }
  return { meta, latest, buf };
}

async function checkForUpdate(manual) {
  if (updating) return;
  try {
    // MAIN's version.json is small: read it first (when reachable) to know which build
    // is current, then download the installer from the nearest source that has it.
    let mainMeta = null;
    try {
      const r = await fetch(UPDATE_SERVER + '/qc-app/labelprinter/version.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (r.ok) mainMeta = await r.json();
    } catch (_) { /* offline from MAIN: the LOCAL alone decides */ }
    if (mainMeta && (parseInt(mainMeta.versionCode, 10) || 0) <= (pkg.versionCode || 0)) {
      if (manual) dialog.showMessageBox(win, { message: `You have the latest version (${pkg.version}).` });
      return;
    }
    updating = true;
    let got = null;
    const errors = [];
    for (const origin of updateSources()) {
      try {
        got = await fetchUpdateFrom(origin, origin === UPDATE_SERVER ? null : mainMeta);
        if (got.buf) break;
        got = null;
      } catch (e) { errors.push(e.message); }
    }
    if (win && !win.isDestroyed()) win.setTitle(`JMS Label Printer ${pkg.version}`);
    if (!got) {
      updating = false;
      if (manual) {
        if (errors.length) dialog.showMessageBox(win, { type: 'warning', message: 'Update check failed', detail: errors.join('\n') });
        else dialog.showMessageBox(win, { message: `You have the latest version (${pkg.version}).` });
      }
      return;
    }
    const { meta, latest, buf } = got;
    const setup = path.join(os.tmpdir(), `JMS-Label-Printer-Setup-${latest}.exe`);
    fs.writeFileSync(setup, buf);
    await dialog.showMessageBox(win, {
      message: `Updating JMS Label Printer to ${meta.versionName || latest}`,
      detail: (meta.notes ? meta.notes + '\n\n' : '') + 'The app closes, installs the update and opens again (about 20 seconds).',
    });
    // Silent install, then start the app again from the same place.
    const exe = process.execPath;
    spawn('cmd.exe', ['/c', `start "" /wait "${setup}" /S && start "" "${exe}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    app.quit();
  } catch (e) {
    updating = false;
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Update check failed', detail: e.message });
  }
}

/* ---------- start ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  removeLabelZoomEntries(path.join(app.getPath('userData'), 'Preferences'));
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    createWindow();
    setTimeout(() => checkForUpdate(false), 15000);
    setInterval(() => checkForUpdate(false), UPDATE_EVERY_MS);
  });
  app.on('window-all-closed', () => app.quit());
}
