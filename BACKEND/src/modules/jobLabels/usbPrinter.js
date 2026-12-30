'use strict';

/**
 * Label printer on a USB cable of the factory server itself (Windows only). Gives the same
 * connection as the network one in directPrinter.js: status, send, close, lost.
 *
 * Node cannot open a USB printer, so a small helper (usb-printer.ps1) does. It stays open
 * between questions, because starting it takes a second or two, and ends when not used.
 *
 * Saved in label_direct_printers.host as "usb:VID_0471&PID_8A00#001".
 */

const path = require('path');
const { spawn } = require('child_process');

const HOST = /^usb:(VID_[0-9A-F]{4}&PID_[0-9A-F]{4}(?:&MI_[0-9A-F]{2})?#[\w&.-]{1,100})$/i;
const IDLE_MS = 60000;
const NO_ANSWER = 'Printer does not answer. Is it on, and is its USB cable in this server?';

const isUsb = (host) => String(host || '').startsWith('usb:');
const idOf = (host) => { const m = HOST.exec(String(host || '')); return m ? m[1] : null; };

let command = () => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'usb-printer.ps1')]];
let supported = process.platform === 'win32';

/** One helper process: ask(line, ms) -> its answer line. Questions go one after the other. */
function startHelper() {
  const [exe, args] = command();
  const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const h = { dead: false };
  let waiting = null;
  let text = '';
  let chain = Promise.resolve();
  const die = () => {
    if (h.dead) return;
    h.dead = true;
    child.kill();
    if (waiting) waiting('err The USB helper stopped');
  };
  child.on('error', die);
  child.on('exit', die);
  child.stdin.on('error', die);
  child.stdout.setEncoding('latin1');
  child.stdout.on('data', (d) => {
    text += d;
    let i;
    while ((i = text.indexOf('\n')) >= 0) {
      const line = text.slice(0, i).trim();
      text = text.slice(i + 1);
      if (waiting) waiting(line);
    }
  });
  h.stop = die;
  h.ask = (line, ms) => {
    const run = chain.then(() => new Promise((ok) => {
      if (h.dead) return ok('err The USB helper stopped');
      // no answer in time: its answers would no longer fit the questions, so start a new one
      const t = setTimeout(die, ms);
      waiting = (a) => { clearTimeout(t); waiting = null; ok(a); };
      child.stdin.write(`${line}\n`);
    }));
    chain = run;
    return run;
  };
  // never keep the server (or a test) alive
  child.unref();
  [child.stdin, child.stdout].forEach((s) => s.unref && s.unref());
  return h;
}

const helpers = new Map(); // printer id -> { helper, timer }
function helperFor(id) {
  let e = helpers.get(id);
  if (!e || e.helper.dead) { e = { helper: startHelper(), timer: null }; helpers.set(id, e); }
  clearTimeout(e.timer);
  return e;
}
function release(id, e) {
  clearTimeout(e.timer);
  e.timer = setTimeout(() => { e.helper.stop(); if (helpers.get(id) === e) helpers.delete(id); }, IDLE_MS);
  e.timer.unref();
}

async function connect({ host }) {
  const id = idOf(host);
  if (!id || !supported) throw new Error(NO_ANSWER);
  const e = helperFor(id);
  const h = e.helper;
  const opened = await h.ask(`open ${id}`, 30000); // the first question also waits for the helper to start
  if (opened !== 'ok') {
    release(id, e);
    throw new Error(/printing something else/.test(opened) ? 'Printer does not answer now: it is printing something else.' : NO_ANSWER);
  }
  let lost = null;
  const check = (a) => { if (a.startsWith('err')) lost = lost || new Error('Connection to the printer was lost'); return a; };
  return {
    lost: () => lost,
    close: async () => { if (!h.dead) await h.ask('close', 5000); release(id, e); },
    status: async (ms = 1500) => {
      if (lost) return null;
      const a = check(await h.ask(`status ${ms}`, ms * 2 + 5000));
      return a.startsWith('st ') ? Number(a.slice(3)) : null;
    },
    send: async (buf) => {
      if (lost) throw lost;
      const a = check(await h.ask(`send ${buf.toString('base64')}`, 600000));
      if (a !== 'ok') throw lost;
    }
  };
}

/** Printers plugged into this server and switched on: [{ host, name }]. */
async function listPrinters() {
  if (!supported) return [];
  const h = startHelper();
  try {
    const a = await h.ask('list', 30000);
    if (!a.startsWith('ok ')) throw new Error('Windows did not list the USB printers. Try again.');
    return JSON.parse(a.slice(3)).map((p) => ({ host: `usb:${p.id}`, name: p.name })).filter((p) => idOf(p.host));
  } finally { h.stop(); }
}

/** Tests: another helper program, on any system. */
function useHelper(cmd) {
  helpers.forEach((e) => { clearTimeout(e.timer); e.helper.stop(); });
  helpers.clear();
  if (cmd) { command = () => cmd; supported = true; }
}

module.exports = { isUsb, idOf, connect, listPrinters, useHelper };
