'use strict';

/**
 * Direct printing of store labels: page -> factory server -> TSC network printer, without a
 * print window. Uses the printer connection of the QC labels (jobLabels/directPrinter.js) but
 * has its own printer, because its roll is 100 mm wide with 150 mm long labels.
 *
 * The settings stay on this server (not synced). A print job lives in memory: when the server
 * restarts the page says so and a person looks which labels came out. Label numbers are saved
 * before printing, so trying again never makes new ones.
 */

const crypto = require('crypto');
const dgram = require('dgram');
const os = require('os');
const direct = require('../jobLabels/directPrinter');
const { drawLabel } = require('./storeLabelImage');

const DPMM = { 203: 8, 300: 12, 600: 24 };
const CHUNK = 5; // printed and confirmed together
const num = (v, def, lo, hi) => { const n = v === null || v === '' ? NaN : Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };

function cleanSettings(s) {
  const o = s || {};
  return {
    dpi: DPMM[Number(o.dpi)] ? Number(o.dpi) : 300,
    turned: o.turned !== false, // the roll is 100 mm wide: the label is printed turned by 90 degrees
    flip: o.flip === true,
    gap: num(o.gap, 3, 0, 20), // 0 = what the printer measured itself
    density: Math.round(num(o.density, 10, 0, 15)),
    speed: Math.round(num(o.speed, 3, 2, 6)),
    across: num(o.across, 0, -10, 10),
    along: num(o.along, 0, -10, 10)
  };
}

const setup = (s) => Buffer.from([
  s.turned ? 'SIZE 100 mm,150 mm' : 'SIZE 150 mm,100 mm', ...(s.gap > 0 ? [`GAP ${s.gap} mm,0 mm`] : []), `DIRECTION ${s.flip ? 0 : 1},0`,
  'REFERENCE 0,0', 'OFFSET 0 mm', 'SHIFT 0', `DENSITY ${s.density}`, `SPEED ${s.speed}`, 'SET TEAR ON', 'SET CUTTER OFF'
].join('\r\n') + '\r\n', 'latin1');

/** The page as printer dots (bit 0 = black), turned and moved as set. */
function toTspl(page, s) {
  const k = DPMM[s.dpi];
  const w = s.turned ? page.h : page.w; const h = s.turned ? page.w : page.h;
  const dx = Math.round(s.across * k); const dy = Math.round(s.along * k);
  const wb = Math.ceil(w / 8);
  const bits = Buffer.alloc(wb * h, 0xff);
  for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y++) {
    const sy = y - dy;
    for (let x = Math.max(0, dx); x < Math.min(w, w + dx); x++) {
      const sx = x - dx;
      if (page.data[s.turned ? (page.h - 1 - sx) * page.w + sy : sy * page.w + sx] < 128) bits[y * wb + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return Buffer.concat([Buffer.from(`CLS\r\nBITMAP 0,0,${wb},${h},0,`, 'latin1'), bits, Buffer.from('\r\nPRINT 1,1\r\n', 'latin1')]);
}

// ---- the printer of a factory ----
const ready = new WeakMap();
function ensureSchema(pool) {
  let p = ready.get(pool);
  if (!p) {
    p = pool.query(`CREATE TABLE IF NOT EXISTS store_printers (factory_id INTEGER PRIMARY KEY, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 9100,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`).catch((e) => { ready.delete(pool); throw e; });
    ready.set(pool, p);
  }
  return p;
}
async function getPrinter(pool, factory) {
  await ensureSchema(pool);
  const { rows: [p] } = await pool.query('SELECT factory_id, host, port, settings FROM store_printers WHERE factory_id = $1', [factory]);
  return p ? { ...p, settings: cleanSettings(p.settings) } : null;
}
async function savePrinter(pool, factory, { host, port, settings }, by) {
  const a = direct.cleanAddress(host, port);
  if (a.error) return a;
  // An office printer would print our commands on paper: only a printer that answers like a label printer is taken
  const state = await stateOf(a);
  if (state.text === 'Connected') return { error: `${a.host} is not a TSC label printer. Choose another one.` };
  await ensureSchema(pool);
  const qc = await direct.getPrinter(pool, factory);
  if (qc && qc.enabled && qc.factory_id === factory && qc.host === a.host && qc.port === a.port) return { error: `${a.host} is the printer of the QC labels. It has another label roll. Choose the printer with the 150 x 100 mm labels.` };
  await pool.query(
    `INSERT INTO store_printers (factory_id, host, port, settings, updated_by) VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (factory_id) DO UPDATE SET host = EXCLUDED.host, port = EXCLUDED.port, settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [factory, a.host, a.port, JSON.stringify(cleanSettings(settings)), by]);
  return { ...a, state };
}

// SNMP "get sysDescr", community public: the only question that no printer prints on paper
const ASK_NAME = Buffer.from('302902010004067075626c6963a01c02040a0b0c0d020100020100300e300c06082b060102010101000500', 'hex');
/** The name in an SNMP answer, or null. */
function readName(m) {
  const at = m.indexOf(Buffer.from('06082b06010201010100', 'hex')); // the value follows the number asked for
  if (at < 0 || m[at + 10] !== 4) return null;
  const long = m[at + 11] & 0x80 ? m[at + 11] & 0x7f : 0;
  return m.subarray(at + 12 + long).toString('latin1').replace(/[^ -~]+/g, ' ').trim().slice(0, 60);
}

/**
 * TSC label printers in this server's own network: [{ host, name }].
 * No connection is opened: a label printer takes one at a time, so a scan could disturb a print,
 * and an office printer would print what it gets. Asked 3 times, because an answer can get lost.
 */
function findPrinters() {
  const nets = [...new Set(Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal && !direct.cleanAddress(i.address).error)
    .map((i) => i.address.replace(/\.\d+$/, '')))].slice(0, 3);
  const hosts = new Set(nets.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`)));
  return new Promise((ok) => {
    const names = new Map();
    const s = dgram.createSocket('udp4');
    const ask = () => hosts.forEach((h) => { if (!names.has(h)) s.send(ASK_NAME, 161, h, () => {}); });
    const timers = [setTimeout(ask, 900), setTimeout(ask, 1800), setTimeout(() => end(), 2700)];
    let over = false;
    const end = () => {
      if (over) return;
      over = true; timers.forEach(clearTimeout);
      try { s.close(); } catch { /* closed */ }
      ok([...names].filter(([, name]) => /\b(EZD|TSC)\b/i.test(name)).map(([host, name]) => ({ host, name })).sort((a, b) => a.host.localeCompare(b.host, 'en', { numeric: true })));
    };
    s.on('error', end);
    s.on('message', (m, from) => { if (hosts.has(from.address)) { const n = readName(m); if (n !== null) names.set(from.address, n); } });
    ask();
  });
}

// ---- jobs ----
const jobs = new Map(); // id -> job
const line = new Map(); // host:port -> the last one in the line

/** The printer takes one connection at a time, and PCs and phones share it: everything waits its turn here. */
function inLine(p, fn) {
  const at = `${p.host}:${p.port}`;
  const mine = (line.get(at) || Promise.resolve()).then(fn);
  const tail = mine.catch(() => {}).then(() => { if (line.get(at) === tail) line.delete(at); });
  line.set(at, tail);
  return mine;
}
const inUse = (p) => line.has(`${p.host}:${p.port}`);
/** The state for the page. A printer that is at work is not disturbed. */
const stateOf = async (p) => (inUse(p) ? { ok: false, busy: true, text: 'Printing, your labels come next' } : inLine(p, () => direct.readState(p)));

/** Puts the labels in the line of the printer. */
function start(p, factory, labels, by, opts) {
  const job = { id: crypto.randomUUID(), factory, by, total: labels.length, printed: 0, text: inUse(p) ? 'Waiting for other labels' : 'Connecting to the printer', done: false, error: '', stop: false };
  jobs.set(job.id, job);
  for (const [id, j] of jobs) { if (jobs.size <= 50) break; if (j.done) jobs.delete(id); }
  job.promise = inLine(p, () => run(job, p, labels, opts)).catch((e) => { job.error = e.message; }).finally(() => { job.done = true; job.text = ''; });
  return { job };
}
async function run(job, p, labels, opts) {
  if (job.stop) throw new Error('Stopped.');
  job.text = 'Connecting to the printer';
  const cache = new Map();
  for (let i = 0; i < labels.length; i += CHUNK) {
    const part = labels.slice(i, i + CHUNK);
    const out = [setup(p.settings)];
    for (const l of part) out.push(toTspl(await drawLabel(l, DPMM[p.settings.dpi], cache), p.settings));
    if (job.stop) throw new Error('Stopped.');
    const watch = async (st) => {
      job.text = st.ok || st.busy ? 'Printing' : `${st.text}. Printing goes on when this is solved`;
      if (job.stop) throw new Error('Stopped. Labels already in the printer can still come out.');
    };
    for (let tries = 0; ; tries++) {
      try { await direct.sendAndWait(p, Buffer.concat(out), watch, { pollMs: 300, ...opts }); break; } catch (e) {
        if (!(e.notSent && e.state.busy) || tries >= 60) throw e; // still at the labels of someone else: wait a minute
        job.text = 'Waiting for the printer';
        if (job.stop) throw new Error('Stopped.');
        await new Promise((ok) => setTimeout(ok, 1000));
      }
    }
    job.printed += part.length;
  }
}
const view = ({ id, total, printed, text, done, error }) => ({ id, total, printed, text, done, error });
const jobOf = (id, factories) => { const j = jobs.get(String(id)); return j && factories.includes(j.factory) ? j : null; };

/** The printer measures the space between its labels. */
const measure = (p) => inLine(p, () => direct.sendAndWait(p, Buffer.concat([setup(p.settings), Buffer.from('GAPDETECT\r\n')]), async () => {}, { silentMs: 15000 }));

const TEST = { item_code: 'TEST', name: 'Test label of Store Stock', spec: 'All four lines around the label must be printed.', or_jr_no: 'JR/TEST/0000/0000', job_card_no: 'JC/TEST/0000/0000', product_name: 'Product name', party_type: 'Party type', vendor: 'Vendor', label_no: 'TEST' };
const testLabel = (today) => ({ ...TEST, jc_date: today, inward_date: today, printed_at: new Date() });

module.exports = { here: direct.isFactoryServer, stateOf, cleanSettings, setup, toTspl, ensureSchema, getPrinter, savePrinter, readName, findPrinters, start, jobOf, view, measure, testLabel };
