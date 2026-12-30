'use strict';

/**
 * Prints released QC labels from the factory's own server straight to a TSC network
 * printer (raw TCP) or a label printer on its USB cable (usbPrinter.js), so no label PC is needed. One printer per factory, set by an Admin on
 * DPR > Print STD Label > Settings.
 *
 * The printer is asked for its state before a job is taken: if it is off or out of labels
 * the jobs stay PENDING and print by themselves later. A job counts as PRINTED only when
 * the printer says it is idle again. When the connection breaks in the middle nobody knows
 * what came out, so the job becomes FAILED and a person decides.
 *
 * Never on the main (cloud) server: it cannot reach a printer inside a factory.
 */

const net = require('net');
const tspl = require('./tspl');
const usb = require('./usbPrinter');
const { renderLabels } = require('./labelImage');
const { stampJobs, printTime } = require('./labelStamp');
const { ensurePrintHistory, withHistory } = require('./printHistory');

const BY = 'Direct printer';
const CHUNK = 40; // labels per job to the printer
const ESC_STATUS = Buffer.from([0x1b, 0x21, 0x3f]);

const isFactoryServer = () => ['LOCAL', 'STANDALONE'].includes(String(process.env.SERVER_TYPE || '').toUpperCase());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Only printers on the factory network: a private IPv4 address and a raw-print port. */
function cleanAddress(host, port) {
  const h = String(host || '').trim();
  const p = Number(port || 9100);
  const o = h.split('.').map(Number);
  const priv = net.isIPv4(h) && (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168));
  if (!priv) return { error: 'Type the printer\'s network address, for example 192.168.1.123.' };
  if (!Number.isInteger(p) || p < 9100 || p > 9109) return { error: 'The printer port must be 9100 to 9109.' };
  return { host: h, port: p };
}

// ---- connection ----
/** Open connection with status(ms) -> byte | null (no answer) and send(buffer). */
function connect({ host, port }, timeoutMs = 5000) {
  if (usb.isUsb(host)) return usb.connect({ host });
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    let onByte = null;
    let lost = null;
    const fail = (e) => { lost = lost || e; if (onByte) onByte(null); };
    const timer = setTimeout(() => { s.destroy(); reject(new Error('Printer does not answer. Is it on and connected to the network?')); }, timeoutMs);
    s.once('connect', () => {
      clearTimeout(timer);
      s.setKeepAlive(true, 5000);
      resolve({
        lost: () => lost,
        // done when it is really closed: the printer takes one connection at a time
        close: () => new Promise((ok) => {
          if (s.destroyed) return ok();
          const t = setTimeout(() => s.destroy(), 1000);
          s.once('close', () => { clearTimeout(t); ok(); });
          s.end();
        }),
        status: (ms = 1500) => new Promise((ok) => {
          if (lost) return ok(null);
          const t = setTimeout(() => { onByte = null; ok(null); }, ms);
          onByte = (b) => { clearTimeout(t); onByte = null; ok(b); };
          s.write(ESC_STATUS);
        }),
        send: (buf) => new Promise((ok, no) => {
          if (lost) return no(lost);
          const dead = () => no(lost || new Error('Connection to the printer was lost'));
          s.once('close', dead);
          s.write(buf, () => { s.removeListener('close', dead); ok(); });
        })
      });
    });
    s.on('data', (d) => { if (onByte) onByte(d[d.length - 1]); });
    s.on('error', (e) => { clearTimeout(timer); fail(e); reject(new Error(`Printer does not answer (${e.code || e.message}). Is it on and connected to the network?`)); });
    s.on('close', () => fail(new Error('Connection to the printer was lost')));
  });
}

// A USB label printer always tells its state. One that does not is another kind of printer.
const NO_STATUS = { ok: false, off: true, text: 'The printer does not tell its state. Is it a label printer (TSPL)?' };

/** The state right now, for the page. */
async function readState(addr) {
  let c;
  try {
    c = await connect(addr, 4000);
    const b = await c.status();
    if (b === null && usb.isUsb(addr.host)) return NO_STATUS;
    return b === null ? { ok: true, text: 'Connected' } : tspl.readStatus(b);
  } catch (e) {
    return { ok: false, off: true, text: e.message };
  } finally { if (c) await c.close(); }
}

/**
 * Send one job and wait until the printer is idle again. onState(st) is told about
 * trouble (out of labels ...): the printer goes on by itself once a person fixes it.
 */
async function sendAndWait(addr, buffer, onState, { pollMs = 700, silentMs = 45000 } = {}) {
  const c = await connect(addr);
  try {
    const before = await c.status();
    const st = before === null ? (usb.isUsb(addr.host) ? NO_STATUS : { ok: true }) : tspl.readStatus(before);
    if (!st.ok) { const e = new Error(st.text); e.notSent = true; e.state = st; throw e; }
    await c.send(buffer);
    if (before === null) { await sleep(1500); return; } // a printer that never reports its state
    let idle = 0;
    let heard = Date.now();
    while (idle < 2) {
      await sleep(pollMs);
      const b = await c.status();
      if (c.lost()) throw new Error('Connection to the printer was lost while printing');
      if (b === null) {
        if (Date.now() - heard > silentMs) throw new Error('The printer stopped answering while printing');
        continue;
      }
      heard = Date.now();
      idle = b === 0 ? idle + 1 : 0;
      await onState(tspl.readStatus(b));
    }
  } finally { await c.close(); }
}

// ---- database ----
const ready = new WeakMap();
function ensureSchema(pool) {
  let p = ready.get(pool);
  if (!p) {
    p = pool.query(`CREATE TABLE IF NOT EXISTS label_direct_printers (
      factory_id INTEGER PRIMARY KEY, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 9100,
      enabled BOOLEAN NOT NULL DEFAULT false, settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`).catch((e) => { ready.delete(pool); throw e; });
    ready.set(pool, p);
  }
  return p;
}

async function getPrinter(pool, factoryId) {
  await ensureSchema(pool);
  const { rows } = await pool.query(
    'SELECT * FROM label_direct_printers WHERE $1::int IS NULL OR factory_id = $1 ORDER BY enabled DESC, factory_id LIMIT 1', [factoryId || null]);
  return rows[0] || null;
}

/** Does this server print for this factory itself? Then label PCs get no jobs. */
async function isOn(pool, factoryId) {
  if (!isFactoryServer()) return false;
  const p = await getPrinter(pool, factoryId);
  return !!(p && p.enabled);
}

async function savePrinter(pool, factoryId, { host, port, enabled, settings }, by) {
  await ensureSchema(pool);
  const s = tspl.cleanSettings(settings);
  delete s.dpmm;
  await pool.query(
    `INSERT INTO label_direct_printers (factory_id, host, port, enabled, settings, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW())
     ON CONFLICT (factory_id) DO UPDATE SET host = EXCLUDED.host, port = EXCLUDED.port, enabled = EXCLUDED.enabled,
       settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [factoryId, host, port, enabled, JSON.stringify(s), by]);
}

// ---- state shown on the page (this process prints, so memory is enough) ----
const states = new Map(); // factory_id -> { ok, text, at }
const setState = (f, st) => states.set(f, { ok: !!st.ok || !!st.busy, off: !!st.off, text: st.text || 'Ready', at: Date.now() });

/** Last known state; asks the printer again when it is old and nothing is printing. */
async function stateFor(p) {
  const s = states.get(p.factory_id);
  if (s && (Date.now() - s.at < 15000 || printing.has(p.factory_id))) return s;
  await exclusive(p.factory_id, async () => setState(p.factory_id, await readState(p)));
  return states.get(p.factory_id) || { ok: true, text: 'Printing', at: Date.now() };
}

/** One connection to a printer at a time in this process. Returns false when it is taken. */
const printing = new Set();
async function exclusive(factoryId, fn) {
  if (printing.has(factoryId)) return false;
  printing.add(factoryId);
  try { await fn(); return true; } finally { printing.delete(factoryId); }
}

// ---- printing the queue ----
const IN_FACTORY = '(factory_id = $1 OR factory_id IS NULL)';

/** Next jobs in print order, all from one release, up to CHUNK labels. */
async function takeJobs(client, factoryId) {
  const { rows } = await client.query(
    `SELECT id, batch_no, label_count FROM label_print_jobs WHERE status = 'PENDING' AND ${IN_FACTORY}
      ORDER BY COALESCE(batch_no, 0), COALESCE(print_seq, id) LIMIT 100`, [factoryId]);
  const ids = [];
  let n = 0;
  for (const j of rows) {
    if (ids.length && (j.batch_no !== rows[0].batch_no || n + Number(j.label_count) > CHUNK)) break;
    ids.push(j.id);
    n += Number(j.label_count) || 0;
  }
  if (!ids.length) return [];
  const got = await client.query(
    `UPDATE label_print_jobs SET status = 'PRINTING', printed_by = $2, claimed_at = NOW(), error = NULL
      WHERE id = ANY($1::int[]) AND status = 'PENDING' RETURNING id, batch_no, print_seq, labels, separator, dpr_date::text AS dpr_date`, [ids, BY]);
  return (await stampJobs(client, got.rows)).sort((a, b) => (a.print_seq || a.id) - (b.print_seq || b.id));
}

async function finish(client, ids, status, error) {
  await client.query(withHistory(
    `UPDATE label_print_jobs SET status = $2, error = $3, printed_at = CASE WHEN $2 = 'PRINTED' THEN NOW() ELSE printed_at END,
            claimed_at = CASE WHEN $2 = 'PENDING' THEN NULL ELSE claimed_at END
      WHERE id = ANY($1::int[]) AND status = 'PRINTING'`), [ids, status, error || null]);
}

/** Print everything released for this printer. */
async function printQueue(pool, p, opts) {
  const f = p.factory_id;
  const client = await pool.connect();
  let locked = false;
  try {
    // One process prints for a factory, also when the server runs as several.
    locked = (await client.query(`SELECT pg_try_advisory_lock(hashtext('label_direct_print'), $1) AS ok`, [f])).rows[0].ok;
    if (!locked) return;
    // We hold the lock, so our own PRINTING jobs are left over from a server that stopped.
    await client.query(
      `UPDATE label_print_jobs SET status = 'FAILED', error = 'The server stopped while printing. Check which labels came out before you print again.'
        WHERE status = 'PRINTING' AND printed_by = $2 AND ${IN_FACTORY}`, [f, BY]);
    for (;;) {
      const waiting = await client.query(`SELECT 1 FROM label_print_jobs WHERE status = 'PENDING' AND ${IN_FACTORY} LIMIT 1`, [f]);
      if (!waiting.rows.length) return;
      const cur = await getPrinter(pool, f); // switched off or changed meanwhile?
      if (!cur || !cur.enabled) return;
      const st = await readState(cur);
      setState(f, st);
      if (!st.ok) return; // stays PENDING; tried again in a few seconds
      const jobs = await takeJobs(client, f);
      if (!jobs.length) return;
      const ids = jobs.map((j) => j.id);
      let sent = false;
      try {
        const set = tspl.cleanSettings(cur.settings);
        const labels = jobs.flatMap((j) => [...(j.separator ? [j.separator] : []), ...(j.labels || [])]);
        const job = tspl.buildJob(await renderLabels(labels, set), set);
        sent = true;
        setState(f, { busy: true, text: 'Printing' });
        let touched = Date.now();
        await sendAndWait(cur, job, async (s) => {
          setState(f, s);
          if (Date.now() - touched < 30000) return;
          touched = Date.now(); // waiting for new labels is not "stuck"
          await client.query('UPDATE label_print_jobs SET claimed_at = NOW() WHERE id = ANY($1::int[])', [ids]);
        }, opts);
        await finish(client, ids, 'PRINTED');
        setState(f, { ok: true });
      } catch (e) {
        if (e.notSent || (sent && /^Printer does not answer/.test(e.message))) {
          await finish(client, ids, 'PENDING'); // nothing reached the printer
          setState(f, e.state || { off: true, text: e.message });
        } else {
          console.error('[labels] direct print failed', e.message);
          await finish(client, ids, 'FAILED', `${String(e.message).slice(0, 200)}. Check which labels came out before you print again.`);
          setState(f, { off: true, text: e.message });
        }
        return;
      }
    }
  } finally {
    if (locked) await client.query(`SELECT pg_advisory_unlock(hashtext('label_direct_print'), $1)`, [f]).catch(() => {});
    client.release();
  }
}

/** Look at every switched-on printer once. */
async function tick(pool, opts) {
  await ensureSchema(pool);
  const { rows } = await pool.query('SELECT * FROM label_direct_printers WHERE enabled');
  if (rows.length) await ensurePrintHistory(pool); // before anything prints
  await Promise.all(rows.map((p) => exclusive(p.factory_id, () => printQueue(pool, p, opts))));
}

/** Watch the queue (factory servers only). wake() prints at once after a release. */
function startWorker(pool) {
  let running = false;
  const run = async () => {
    if (running || !isFactoryServer()) return;
    running = true;
    try { await tick(pool); } catch (e) {
      if (e.code !== '42P01') console.error('[labels] direct printer', e.message); // 42P01: queue not used yet
    } finally { running = false; }
  };
  if (isFactoryServer() && process.env.NODE_ENV !== 'test') setInterval(run, 3000).unref();
  return { wake: () => { setImmediate(run); } };
}

/** Test label row, or let the printer measure the labels. For the Settings tab. */
async function sendTest(p, what) {
  const set = tspl.cleanSettings(p.settings);
  let done = null;
  const free = await exclusive(p.factory_id, async () => {
    if (what === 'calibrate') await sendAndWait(p, tspl.calibrateJob(set), async () => {}, { silentMs: 15000 });
    else {
      const sample = {
        machine_name: 'B -L1-HYD-350-1', jc_no: 'JC/TEST/0001', item_name: 'TEST LABEL - do not use', mould_name: 'TEST MOULD', mould_no: 'T-1',
        colour: 'TEST', sfg_std_packing: 32, label_qty: 32, label_date: '31-12-2026', shift_text: 'Day 08-09', label_no: 1, total_labels: 100, qc_status: 'QC OK',
        entry_by: 'Entry Name', qc_by: 'Qc Name', print_time: printTime()
      };
      const labels = [{ separator: true, line: 'TEST', machine_name: 'B -L1-HYD-350-1', labels: 1 }, sample].slice(-set.across);
      await sendAndWait(p, tspl.buildJob(await renderLabels(labels, set), set), async () => {}, { silentMs: 15000 });
    }
    done = true;
    setState(p.factory_id, { ok: true });
  });
  if (!free) throw new Error('The printer is printing labels now. Try again when it is done.');
  return done;
}

module.exports = { isFactoryServer, cleanAddress, ensureSchema, getPrinter, savePrinter, isOn, stateFor, startWorker, sendTest, tick, readState, sendAndWait };
