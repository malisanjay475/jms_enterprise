'use strict';

// Label printer on a USB cable of the factory server, against a stand-in helper program that
// answers like usb-printer.ps1. The real helper needs Windows and a printer.

const fs = require('fs');
const os = require('os');
const path = require('path');
const usb = require('../src/modules/jobLabels/usbPrinter');
const direct = require('../src/modules/jobLabels/directPrinter');

const HOST = 'usb:VID_0471&PID_8A00#001';
const FAKE = `
const fs = require('fs');
const [,, dir] = process.argv;
const mode = () => fs.readFileSync(dir + '/mode', 'utf8');
const log = (t) => fs.appendFileSync(dir + '/log', t + '\\n');
let sent = false;
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const [cmd, arg] = l.split(' ');
  const say = (t) => process.stdout.write(t + '\\n');
  if (cmd === 'status') {
    if (mode() === 'silent') return say('none');
    if (mode() === 'paper') return say('st 4');
    if (sent && mode() === 'unplug') return say('err Connection lost');
    return say('st 0');
  }
  log(cmd === 'send' ? 'send ' + Buffer.from(arg, 'base64').toString() : l);
  if (cmd === 'open') return say(mode() === 'off' ? 'err Windows error 2' : mode() === 'busy' ? 'err It is printing something else' : 'ok');
  if (cmd === 'send') { sent = true; if (mode() === 'die') process.exit(1); return say('ok'); }
  if (cmd === 'list') return say('ok [{"id":"VID_0471&PID_8A00#001","name":"RETSOL RT-240"},{"id":"bad id","name":"x"}]');
  say('ok');
});`;

let dir;
const mode = (m) => fs.writeFileSync(path.join(dir, 'mode'), m);
const log = () => (fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') : []);
const fast = { pollMs: 10, silentMs: 500 };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jms-usb-'));
  fs.writeFileSync(path.join(dir, 'fake.js'), FAKE);
  mode('ready');
  usb.useHelper([process.execPath, [path.join(dir, 'fake.js'), dir]]);
});
afterEach(() => { usb.useHelper(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

test('only a USB printer id is taken, nothing that could be a path or a second command', () => {
  expect(usb.idOf(HOST)).toBe('VID_0471&PID_8A00#001');
  expect(usb.idOf('usb:VID_1203&PID_0284&MI_01#6&5b29b84&0&2')).toBeTruthy();
  for (const h of ['', '192.168.1.123', 'usb:', 'usb:..\\x', 'usb:VID_0471&PID_8A00#001\nsend AAAA', 'usb:VID_0471&PID_8A00#a\\b']) expect(usb.idOf(h)).toBeNull();
});

test('lists the printers that can be saved', async () => {
  expect(await usb.listPrinters()).toEqual([{ host: HOST, name: 'RETSOL RT-240' }]);
});

test('sends the job and lets go of the printer', async () => {
  await direct.sendAndWait({ host: HOST }, Buffer.from('CLS'), async () => {}, fast);
  expect(log()).toEqual(['open VID_0471&PID_8A00#001', 'send CLS', 'close']);
});

test('state for the page', async () => {
  expect(await direct.readState({ host: HOST })).toMatchObject({ ok: true, text: 'Ready' });
  mode('paper');
  expect(await direct.readState({ host: HOST })).toMatchObject({ ok: false, text: 'Out of labels' });
  mode('off');
  expect(await direct.readState({ host: HOST })).toMatchObject({ ok: false, off: true, text: expect.stringMatching(/^Printer does not answer/) });
  mode('silent'); // a receipt printer
  expect(await direct.readState({ host: HOST })).toMatchObject({ ok: false, off: true, text: expect.stringContaining('label printer') });
});

test('nothing is sent when the printer is not ready', async () => {
  for (const m of ['paper', 'silent']) {
    mode(m);
    await expect(direct.sendAndWait({ host: HOST }, Buffer.from('CLS'), async () => {}, fast)).rejects.toMatchObject({ notSent: true });
  }
  for (const m of ['off', 'busy']) { // this text keeps the jobs waiting
    mode(m);
    await expect(direct.sendAndWait({ host: HOST }, Buffer.from('CLS'), async () => {}, fast)).rejects.toThrow(/^Printer does not answer/);
  }
  expect(log().some((l) => l.startsWith('send'))).toBe(false);
});

test('cable out or helper gone after sending: a person decides', async () => {
  for (const m of ['unplug', 'die']) {
    mode(m);
    const e = await direct.sendAndWait({ host: HOST }, Buffer.from('CLS'), async () => {}, fast).catch((x) => x);
    expect(e.message).toMatch(/^Connection to the printer was lost/);
    expect(e.notSent).toBeUndefined();
  }
  mode('ready'); // a new helper is started by itself
  expect((await direct.readState({ host: HOST })).ok).toBe(true);
});
