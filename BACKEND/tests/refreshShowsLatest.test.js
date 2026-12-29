'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { Writable } = require('stream');
const createPrecompressedStatic = require('../src/app/precompressedStatic');

const PUBLIC = path.join(__dirname, '..', 'PUBLIC');

// Runs the real sw.js with a small fake browser around it.
function loadServiceWorker({ fetchImpl, stored = {}, putFails = false }) {
  const store = new Map(Object.entries(stored));
  const handlers = {};
  const cache = {
    match: async (req) => store.get(req.url),
    put: async (req, resp) => { if (putFails) throw new Error('QuotaExceededError'); store.set(req.url, resp); },
    add: async () => {}
  };
  const self = {
    location: { origin: 'https://jms.test' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting() {},
    clients: { claim: async () => {} }
  };
  vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8'), {
    self, importScripts() {}, URL, Promise, console,
    fetch: fetchImpl,
    caches: { open: async () => cache, match: cache.match, keys: async () => [], delete: async () => true },
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 30)), // the 5 s limit, sped up
    clearTimeout
  });
  const get = async (url) => {
    let answer;
    const waits = [];
    handlers.fetch({
      request: { method: 'GET', url: `https://jms.test${url}`, mode: 'no-cors' },
      respondWith: (p) => { answer = p; },
      waitUntil: (p) => { waits.push(p); }
    });
    const resp = await answer;
    await Promise.all(waits);
    return resp;
  };
  return { get, store };
}
const reply = (body, status = 200) => ({ body, status, ok: status >= 200 && status < 300, clone() { return reply(body, status); } });
const APP = 'https://jms.test/assets/app.min.js?v=1583';

describe('service worker: one refresh shows the new version', () => {
  it('serves the new script, not the saved old one, and saves it', async () => {
    const sw = loadServiceWorker({ fetchImpl: async () => reply('new'), stored: { [APP]: reply('old') } });
    expect((await sw.get('/assets/app.min.js?v=1583')).body).toBe('new');
    expect(sw.store.get(APP).body).toBe('new');
  });

  it('still serves the new script when the browser storage is full', async () => {
    const sw = loadServiceWorker({ fetchImpl: async () => reply('new'), stored: { [APP]: reply('old') }, putFails: true });
    expect((await sw.get('/assets/app.min.js?v=1583')).body).toBe('new');
  });

  it.each([
    ['offline', async () => { throw new Error('offline'); }],
    ['server restarting (404 from the gateway)', async () => reply('404 page not found', 404)],
    ['very slow network', () => new Promise((r) => setTimeout(() => r(reply('new')), 120))]
  ])('uses the saved copy: %s', async (_name, fetchImpl) => {
    const sw = loadServiceWorker({ fetchImpl, stored: { [APP]: reply('old') } });
    expect((await sw.get('/assets/app.min.js?v=1583')).body).toBe('old');
  });

  it('keeps versioned libraries instant from the saved copy', async () => {
    const url = '/assets/vendor/jquery/3.7.1/jquery.min.js';
    const sw = loadServiceWorker({ fetchImpl: async () => reply('net'), stored: { [`https://jms.test${url}`]: reply('saved') } });
    expect((await sw.get(url)).body).toBe('saved');
  });
});

describe('server side', () => {
  it('after a rollback the browser gets the older file, not "304 unchanged"', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jms-rollback-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.js'), 'x');
      fs.writeFileSync(path.join(dir, 'a.js.gz'), require('zlib').gzipSync('x'));
      const serve = createPrecompressedStatic(dir, () => 'no-cache');
      const ask = (ifModifiedSince) => new Promise((resolve, reject) => {
        const headers = {};
        const res = new Writable({ write(_chunk, _enc, done) { done(); } });
        Object.assign(res, {
          statusCode: 200,
          setHeader(k, v) { headers[k.toLowerCase()] = v; },
          removeHeader(k) { delete headers[k.toLowerCase()]; }
        });
        res.on('finish', () => resolve({ status: res.statusCode, headers }));
        serve({ method: 'GET', path: '/a.js', headers: { 'accept-encoding': 'gzip', 'if-modified-since': ifModifiedSince } },
          res, () => reject(new Error('not served')));
      });
      const newer = new Date(Date.now() + 3600 * 1000).toUTCString();
      const first = await ask(newer);
      expect(first.status).toBe(200);
      expect((await ask(first.headers['last-modified'])).status).toBe(304);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a missing file answer is never stored by the browser', () => {
    const legacy = fs.readFileSync(path.join(__dirname, '..', 'src', 'legacy', 'registerLegacyRoutes.js'), 'utf8');
    expect(legacy).toMatch(/isMissingFileRequest\(req\.path\)\) return res\.status\(404\)\.set\('Cache-Control', 'no-store'\)/);
  });
});
