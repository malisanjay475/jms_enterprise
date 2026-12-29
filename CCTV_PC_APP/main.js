'use strict';
/**
 * JMS CCTV Viewer (Windows) - the PC twin of the CCTV Viewer TV app (android_cctv_tv/).
 *
 * How video gets on screen: for every camera tile the window asks this process for
 *   http://127.0.0.1:<port>/stream?t=<token>&ch=<n>&hd=<0|1>&w=<px>&fps=<n>
 * and this process runs the bundled ffmpeg on the DVR's RTSP stream, turning it into
 * MJPEG (multipart JPEG frames). ffmpeg decodes H.264 and H.265, so cameras the TV
 * cannot show still work here. The server listens on 127.0.0.1 only and needs a
 * random per-run token, so other PCs and other programs cannot use it.
 *
 * The DVR password stays in this process: it is saved encrypted with Windows DPAPI
 * (safeStorage) and is never sent to the window.
 *
 * Self-update: reads https://jmsocean.cloud/qc-app/cctvpc/version.json (published by
 * CI through /api/qc-app/publish app=cctvpc), checks size + sha256, installs silently.
 */
const { app, BrowserWindow, ipcMain, safeStorage, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const pkg = require('./package.json');

const UPDATE_FEED = 'https://jmsocean.cloud/qc-app/cctvpc/';
const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;

const bundledSdk = path.join(process.resourcesPath, 'camera-sdk');
const standalone = app.isPackaged && fs.existsSync(bundledSdk);

let win = null;
let updating = false;

/* ---------- settings ---------- */
const DEFAULTS = {
  brand: 'hikvision', // hikvision | dahua | custom
  ip: '',
  port: 554,
  user: 'admin',
  pass: '',
  channels: 4,
  startChannel: 1,
  layout: 4, // tiles per page: 1, 4, 9, 16
  rotateSec: 0, // auto page change, 0 = off
  tcp: true,
  names: '', // optional camera names, one per line
  customMain: 'rtsp://{user}:{pass}@{ip}:{port}/stream1?ch={ch}',
  customSub: 'rtsp://{user}:{pass}@{ip}:{port}/stream2?ch={ch}',
};
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...DEFAULTS };

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const s = { ...DEFAULTS, ...raw };
    if (raw.passEnc) {
      try { s.pass = safeStorage.decryptString(Buffer.from(raw.passEnc, 'base64')); } catch (_) { s.pass = ''; }
    }
    delete s.passEnc;
    return s;
  } catch (_) {
    return { ...DEFAULTS };
  }
}

function saveSettings(s) {
  const out = { ...s };
  if (out.pass && !safeStorage.isEncryptionAvailable()) throw new Error("Windows password storage unavailable");
  delete out.pass;
  if (s.pass) {
    out.passEnc = safeStorage.encryptString(String(s.pass)).toString('base64');
  }
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(out, null, 2));
}

/** Clean a settings object coming from the window. pass === null keeps the saved one. */
function sanitize(input) {
  const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const str = (v, d = '') => (typeof v === 'string' ? v.trim() : d);
  return {
    brand: ['hikvision', 'dahua', 'custom'].includes(input.brand) ? input.brand : 'hikvision',
    ip: str(input.ip),
    port: int(input.port, 1, 65535, 554),
    user: str(input.user),
    pass: input.pass === null || input.pass === undefined ? settings.pass : String(input.pass),
    channels: int(input.channels, 1, 128, 4),
    startChannel: int(input.startChannel, 0, 999, 1),
    layout: [1, 4, 9, 16].includes(parseInt(input.layout, 10)) ? parseInt(input.layout, 10) : 4,
    rotateSec: int(input.rotateSec, 0, 3600, 0),
    tcp: input.tcp !== false,
    names: typeof input.names === 'string' ? input.names.slice(0, 10000) : '',
    customMain: str(input.customMain, DEFAULTS.customMain) || DEFAULTS.customMain,
    customSub: str(input.customSub, DEFAULTS.customSub) || DEFAULTS.customSub,
  };
}

/** What the window may see: everything but the password. */
function publicSettings() {
  const { pass, ...rest } = settings;
  return { ...rest, hasPass: !!pass };
}

/** RTSP URL for a channel, same rules as the TV app (Prefs.url). hd = main stream. */
function rtspUrl(s, ch, hd) {
  const u = encodeURIComponent(s.user);
  const p = encodeURIComponent(s.pass);
  const auth = s.user ? `${u}:${p}@` : '';
  const host = `${s.ip}:${s.port}`;
  if (s.brand === 'dahua') return `rtsp://${auth}${host}/cam/realmonitor?channel=${ch}&subtype=${hd ? 0 : 1}`;
  if (s.brand === 'custom') {
    return (hd ? s.customMain : s.customSub)
      .replace(/\{user\}/g, u).replace(/\{pass\}/g, p).replace(/\{ip\}/g, s.ip)
      .replace(/\{port\}/g, String(s.port)).replace(/\{ch\}/g, String(ch));
  }
  return `rtsp://${auth}${host}/Streaming/Channels/${ch}0${hd ? 1 : 2}`;
}

/* ---------- local MJPEG stream server ---------- */
const TOKEN = crypto.randomBytes(16).toString('hex');
let streamBases = [];
const running = new Set();

function ffmpegPath() {
  // Packaged: the binary is unpacked next to app.asar (see asarUnpack in package.json).
  return require('ffmpeg-static').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** ffmpeg messages can contain the RTSP URL: never show the password. */
function scrub(text) {
  let t = String(text || '');
  if (settings.pass) t = t.split(settings.pass).join('***').split(encodeURIComponent(settings.pass)).join('***');
  return t.replace(/rtsp:\/\/[^@\s/]*@/gi, 'rtsp://***@').trim();
}

/** Plain words for the usual ffmpeg failures; anything else is shown scrubbed. */
function friendlyError(text, code) {
  const t = String(text || '');
  if (/401|unauthori[sz]ed/i.test(t)) return 'Wrong username or password';
  if (/404|not found/i.test(t)) return 'Camera channel not found on the DVR';
  if (/connection to tcp:.*failed|refused|-138|-10061|timed? ?out|-10060/i.test(t)) {
    return `Cannot reach the DVR at ${settings.ip}:${settings.port}`;
  }
  return scrub(t).split(/\r?\n/).filter(Boolean).slice(-1)[0] || `Camera did not answer (ffmpeg exit ${code})`;
}

function handleStream(req, res) {
  const q = new URL(req.url, 'http://127.0.0.1').searchParams;
  const ch = parseInt(q.get('ch'), 10);
  if (!Number.isFinite(ch)) { res.writeHead(400); return res.end('bad channel'); }
  if (!settings.ip) { res.writeHead(409); return res.end('Set the DVR IP address in Settings'); }
  const hd = q.get('hd') === '1';
  const w = Math.min(3840, Math.max(160, parseInt(q.get('w'), 10) || 640));
  const fps = Math.min(30, Math.max(1, parseInt(q.get('fps'), 10) || 10));
  // JMS_CCTV_TEST=1 (developers only): ffmpeg's own test picture instead of the DVR,
  // to check the whole picture path on a PC that has no camera.
  const hik = settings.brand === 'hikvision' && settings.port === 8000 && process.env.JMS_CCTV_TEST !== '1';
  const sdkDir = standalone ? bundledSdk : path.join(process.env.ProgramFiles || '', 'iVMS-4200 Lite');
  const helper = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, 'dist'), 'HikStream.exe');
  if (hik && (!fs.existsSync(path.join(sdkDir, 'HCNetSDK.dll')) || !fs.existsSync(helper))) {
    res.writeHead(503);
    return res.end('Hikvision port 8000 requires the standalone installer or iVMS-4200 Lite.');
  }
  const input = hik ? ['-analyzeduration', '500000', '-probesize', '65536', '-i', 'pipe:0']
    : process.env.JMS_CCTV_TEST === '1'
    ? ['-re', '-f', 'lavfi', '-i', `testsrc2=size=${hd ? '1920x1080' : '704x576'}:rate=25`]
    : [
      '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-rtsp_transport', settings.tcp ? 'tcp' : 'udp',
      '-timeout', '10000000', // 10 s connect / read timeout (microseconds)
      '-i', rtspUrl(settings, ch, hd),
    ];
  const args = [
    '-hide_banner', '-loglevel', 'error',
    ...input,
    '-an',
    '-vf', `fps=${fps},scale=w='min(${w},iw)':h=-2`,
    '-q:v', hd ? '4' : '7',
    '-f', 'mpjpeg', '-',
  ];
  const ff = spawn(ffmpegPath(), args, { windowsHide: true, stdio: [hik ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  running.add(ff);
  let errText = '';
  let sdkError = '';
  let source;
  if (hik) {
    source = spawn(helper, [settings.ip, String(settings.port), String(ch), hd ? '0' : '1'],
      { cwd: sdkDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    source.on('error', () => { sdkError = 'Cannot start HikStream'; ff.kill(); });
    source.stderr.on('data', d => { sdkError = (sdkError + d).slice(-200); });
    // A decoder or SDK exit can close either pipe before the other process stops.
    source.stdin.on('error', () => ff.kill());
    ff.stdin.on('error', () => source.stdin.end());
    source.stdout.pipe(ff.stdin);
    source.stdin.write(settings.user + '\n' + settings.pass + '\n');
  }
  let started = false;
  ff.stderr.on('data', d => { errText = (errText + d).slice(-1500); });
  ff.stdout.on('data', chunk => {
    if (!started) {
      started = true;
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=ffmpeg', 'Cache-Control': 'no-store' });
    }
    if (!res.write(chunk)) { ff.stdout.pause(); res.once('drain', () => ff.stdout.resume()); }
  });
  const kill = () => { try { ff.kill('SIGKILL'); } catch (_) { /* gone */ } };
  req.on('close', kill);
  res.on('close', kill);
  ff.on('error', e => { errText = e.message; });
  ff.on('close', code => {
    if (source) {
      source.stdin.end();
      setTimeout(() => { if (source.exitCode === null) source.kill(); }, 2500).unref();
    }
    running.delete(ff);
    if (res.writableEnded) return;
    if (!started) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(sdkError ? scrub(sdkError) : friendlyError(errText, code));
    } else {
      res.end();
    }
  });
}

function startStreamServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/stream' || u.searchParams.get('t') !== TOKEN) { res.writeHead(404); return res.end(); }
      handleStream(req, res);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port + '/stream?t=' + TOKEN));
  });
}

function stopAllStreams() {
  for (const ff of running) { try { ff.kill('SIGKILL'); } catch (_) { /* gone */ } }
  running.clear();
}

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 800,
    minHeight: 500,
    backgroundColor: '#0b0d10',
    title: `JMS CCTV Viewer ${pkg.version}`,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.maximize();
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('page-title-updated', e => e.preventDefault());
  // The window only shows local files; nothing may navigate it elsewhere or open new windows.
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('cctv:config', () => ({
  settings: publicSettings(),
  streamBases,
  version: pkg.version,
}));
ipcMain.handle('cctv:save', (_e, input) => {
  const next = sanitize(input || {});
  saveSettings(next);
  settings = next;
  stopAllStreams();
  return publicSettings();
});
ipcMain.handle('cctv:fullscreen', () => {
  if (win) win.setFullScreen(!win.isFullScreen());
  return win ? win.isFullScreen() : false;
});
ipcMain.handle('cctv:update', () => checkForUpdate(true));

/* ---------- self-update ---------- */
async function checkForUpdate(manual) {
  if (standalone) {
    if (manual) dialog.showMessageBox(win, { message: 'Use the standalone installer to update this copy. The standard feed omits the camera SDK.' });
    return;
  }
  if (updating) return;
  const info = (message, detail) => win && dialog.showMessageBox(win, { message, detail });
  try {
    const r = await fetch(UPDATE_FEED + 'version.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('No update feed yet (HTTP ' + r.status + ')');
    const meta = await r.json();
    const latest = parseInt(meta.versionCode, 10) || 0;
    if (latest <= (pkg.versionCode || 0)) {
      if (manual) info(`You have the latest version (${pkg.version}).`);
      return;
    }
    updating = true;
    if (win) win.setTitle(`JMS CCTV Viewer ${pkg.version} - downloading update ${meta.versionName || latest}...`);
    const file = String(meta.apk || 'jms-cctv-viewer-setup.exe').replace(/[^A-Za-z0-9_.-]/g, '');
    const dl = await fetch(UPDATE_FEED + file + '?v=' + latest, { cache: 'no-store' });
    if (!dl.ok) throw new Error('Download failed (HTTP ' + dl.status + ')');
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.length < 1024 * 1024 || buf.slice(0, 2).toString() !== 'MZ') throw new Error('Downloaded file is not an installer');
    if (meta.size && buf.length !== Number(meta.size)) throw new Error('Installer is incomplete');
    if (!meta.sha256 || crypto.createHash('sha256').update(buf).digest('hex') !== meta.sha256) {
      throw new Error('Installer does not match the published build');
    }
    const setup = path.join(os.tmpdir(), `JMS-CCTV-Viewer-Setup-${latest}.exe`);
    fs.writeFileSync(setup, buf);
    if (win) win.setTitle(`JMS CCTV Viewer ${pkg.version}`);
    await info(`Updating JMS CCTV Viewer to ${meta.versionName || latest}`,
      (meta.notes ? meta.notes + '\n\n' : '') + 'The app closes, installs the update and opens again (about 20 seconds).');
    stopAllStreams();
    const exe = process.execPath;
    spawn('cmd.exe', ['/c', `start "" /wait "${setup}" /S && start "" "${exe}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    app.quit();
  } catch (e) {
    updating = false;
    if (win) win.setTitle(`JMS CCTV Viewer ${pkg.version}`);
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Update check failed', detail: e.message });
  }
}

/* ---------- start ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    settings = loadSettings();
    // Chromium queues HTTP/1.1 requests beyond six per origin. Keep four tiles per local port.
    streamBases = await Promise.all(Array.from({ length: 4 }, startStreamServer));
    createWindow();
    if (app.isPackaged) {
      setTimeout(() => checkForUpdate(false), 15000);
      setInterval(() => checkForUpdate(false), UPDATE_EVERY_MS);
    }
  });
  app.on('before-quit', stopAllStreams);
  app.on('window-all-closed', () => app.quit());
}
