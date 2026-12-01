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

const DEFAULT_SERVER = 'https://jmsocean.cloud';
const START_PAGE = '/billing_barcode.html';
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
  const s = String(readCfg().server || DEFAULT_SERVER).trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(s) ? s : DEFAULT_SERVER;
}
const serverOrigin = () => new URL(serverUrl()).origin;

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
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3) return; // aborted by a redirect
    win.loadFile(path.join(__dirname, 'setup.html'), { query: { error: `${desc} (${url})`, server: serverUrl() } });
  });

  openJms();
  buildMenu();
}
function openJms() {
  if (win) win.loadURL(serverUrl() + START_PAGE);
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'App',
      submenu: [
        { label: 'Billing Barcode', click: openJms },
        { label: 'Reload', accelerator: 'F5', click: () => win && win.webContents.reload() },
        { label: 'Server address...', click: () => win.loadFile(path.join(__dirname, 'setup.html'), { query: { server: serverUrl() } }) },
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
    fs.writeFileSync(file, Buffer.from(String(text), 'latin1'));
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
  return { version: pkg.version, printer: readCfg().printer || '', server: serverUrl() };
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
ipcMain.handle('lp:setServer', (event, url) => {
  // only from the local setup page
  if (!String(event.senderFrame.url).startsWith('file:')) return false;
  const s = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(s)) throw new Error('Enter an address like https://jmsocean.cloud');
  writeCfg({ server: s });
  openJms();
  return true;
});

/* ---------- self-update ---------- */
async function checkForUpdate(manual) {
  if (updating) return;
  try {
    const base = serverUrl() + '/qc-app/labelprinter/';
    const res = await fetch(base + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('no update feed yet (HTTP ' + res.status + ')');
    const meta = await res.json();
    const latest = parseInt(meta.versionCode, 10) || 0;
    if (latest <= (pkg.versionCode || 0)) {
      if (manual) dialog.showMessageBox(win, { message: `You have the latest version (${pkg.version}).` });
      return;
    }
    updating = true;
    const file = String(meta.apk || 'jms-label-printer-setup.exe').replace(/[^A-Za-z0-9_.-]/g, '');
    const dl = await fetch(base + file + '?v=' + latest, { cache: 'no-store' });
    if (!dl.ok) throw new Error('download failed (HTTP ' + dl.status + ')');
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.length < 1024 * 1024 || buf.slice(0, 2).toString() !== 'MZ') throw new Error('downloaded file is not an installer');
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
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    createWindow();
    setTimeout(() => checkForUpdate(false), 15000);
    setInterval(() => checkForUpdate(false), UPDATE_EVERY_MS);
  });
  app.on('window-all-closed', () => app.quit());
}
