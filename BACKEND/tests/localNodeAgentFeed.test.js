'use strict';

// LOCAL auto-update and the app update feeds (PUBLIC/qc-app/**), 19-Dec-2026: the
// Label Printer installer (77 MB) never finished on a slow factory line while its
// version.json did, so the LOCAL offered 1.6.0 with the 1.5.0 installer behind it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { __test: { applyManifest } } = require('../src/local-servers/localNodeAgent');

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const EXE = 'PUBLIC/qc-app/labelprinter/jms-label-printer-setup.exe';
const JSON_ = 'PUBLIC/qc-app/labelprinter/version.json';

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jms-feed-'));
  const put = (rel, s) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), s); };
  put(EXE, 'old exe');
  put(JSON_, '{"versionCode":10500}');
  return { root, put, read: rel => fs.readFileSync(path.join(root, rel), 'utf8') };
}

describe('LOCAL auto-update: app update feeds', () => {
  let logs;
  beforeEach(() => { logs = [jest.spyOn(console, 'log').mockImplementation(() => {}), jest.spyOn(console, 'warn').mockImplementation(() => {})]; });
  afterEach(() => logs.forEach(s => s.mockRestore()));

  const remote = { [EXE]: 'new exe', [JSON_]: '{"versionCode":10600}', 'src/x.js': 'new code' };
  const manifest = Object.fromEntries(Object.entries(remote).map(([k, v]) => [k, sha(v)]));

  it('keeps the old version.json while the installer fails, and still updates code', async () => {
    const t = tmpRoot();
    const exit = jest.fn();
    const download = jest.fn(async (rel, dest) => {
      if (rel === EXE) throw new Error('no data for 2 minutes');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, remote[rel]);
    });
    const r = await applyManifest(manifest, { download, root: t.root, exit });
    expect(t.read(JSON_)).toBe('{"versionCode":10500}');
    expect(t.read(EXE)).toBe('old exe');
    expect(r.skipped.sort()).toEqual([EXE, JSON_].sort());
    expect(r.updated).toEqual(['src/x.js']);
    expect(exit).toHaveBeenCalledTimes(1); // code changed
  });

  it('downloads the installer first, then version.json, without a restart', async () => {
    const t = tmpRoot();
    const exit = jest.fn();
    const order = [];
    const download = jest.fn(async (rel, dest) => { order.push(rel); fs.writeFileSync(dest, remote[rel]); });
    const m = { [EXE]: manifest[EXE], [JSON_]: manifest[JSON_] };
    const r = await applyManifest(m, { download, root: t.root, exit });
    expect(order).toEqual([EXE, JSON_]);
    expect(t.read(JSON_)).toBe('{"versionCode":10600}');
    expect(r.restart).toBe(false);
    expect(exit).not.toHaveBeenCalled(); // static feed files need no restart
  });

  it('rejects an installer that does not match MAIN and keeps version.json', async () => {
    const t = tmpRoot();
    const download = jest.fn(async (rel, dest) => { fs.writeFileSync(dest, rel === EXE ? 'half an exe' : remote[rel]); });
    const m = { [EXE]: manifest[EXE], [JSON_]: manifest[JSON_] };
    const r = await applyManifest(m, { download, root: t.root, exit: jest.fn() });
    expect(r.skipped).toContain(EXE);
    expect(r.skipped).toContain(JSON_);
    expect(t.read(JSON_)).toBe('{"versionCode":10500}');
  });

  it('does nothing when everything matches', async () => {
    const t = tmpRoot();
    const download = jest.fn();
    const r = await applyManifest({ [EXE]: sha('old exe') }, { download, root: t.root, exit: jest.fn() });
    expect(download).not.toHaveBeenCalled();
    expect(r.updated).toEqual([]);
  });
});
