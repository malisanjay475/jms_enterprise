'use strict';

// Helpers of the JMS Label Printer app (LABEL_PRINTER_APP/app-settings.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serverOriginOf, removeLabelZoomEntries } = require('../../LABEL_PRINTER_APP/app-settings');

describe('serverOriginOf', () => {
  test.each([
    ['http://192.168.1.173:3001/login.html', 'http://192.168.1.173:3001'],
    ['http://192.168.1.20:3000/', 'http://192.168.1.20:3000'],
    [' https://jmsocean.cloud/dpr.html?view=summary ', 'https://jmsocean.cloud'],
    ['192.168.1.20:3000', ''],
    ['file:///C:/x.html', ''],
    ['http://', ''],
    [undefined, ''],
  ])('%s -> %s', (value, want) => expect(serverOriginOf(value)).toBe(want));
});

describe('removeLabelZoomEntries', () => {
  let dir; let file;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jms-lp-')); file = path.join(dir, 'Preferences'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('removes only the label entries', () => {
    fs.writeFileSync(file, JSON.stringify({
      spellcheck: { a: 1 },
      partition: { per_host_zoom_levels: { 123: { 'data:text/html,one': 1, 'data:text/html,two': 1, 'jmsocean.cloud': 2 } } },
    }));
    expect(removeLabelZoomEntries(file)).toBe(2);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      spellcheck: { a: 1 }, partition: { per_host_zoom_levels: { 123: { 'jmsocean.cloud': 2 } } },
    });
    expect(fs.readdirSync(dir)).toEqual(['Preferences']);
  });

  test('leaves a missing, broken or clean file alone', () => {
    expect(removeLabelZoomEntries(file)).toBe(0);
    for (const text of ['{broken', '{ "spellcheck": {} }']) {
      fs.writeFileSync(file, text);
      expect(removeLabelZoomEntries(file)).toBe(0);
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
    }
  });
});
