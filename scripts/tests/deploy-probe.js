'use strict';
// Asks the site for its version every 50 ms until the stop file appears, then prints a
// JSON summary. Used by test-zero-downtime-deploy.sh.
const https = require('https');
const fs = require('fs');
const [host, stopFile, certFile] = process.argv.slice(2);
const ca = fs.readFileSync(certFile); // the test's own certificate
const out = { ok: 0, bad: 0, badSamples: [], versions: [] };
const pending = new Set();

function ask(path) {
  const p = new Promise((resolve) => {
    const req = https.request({ host: '127.0.0.1', port: 443, path, servername: host, ca, headers: { Host: host }, timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', (e) => resolve({ status: 0, body: e.message }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.end();
  }).then((r) => {
    if (r.status !== 200) {
      out.bad++;
      if (out.badSamples.length < 5) out.badSamples.push(`${new Date().toISOString()} ${path} ${r.status} ${r.body.slice(0, 80)}`);
      return;
    }
    out.ok++;
    if (path !== '/api/version') return;
    const v = JSON.parse(r.body).version;
    if (out.versions[out.versions.length - 1] !== v) out.versions.push(v);
  });
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

(async () => {
  for (let n = 0; !fs.existsSync(stopFile); n++) {
    await ask('/api/version'); // one at a time, so "versions" is in true order
    if (n % 4 === 0) ask('/api/health'); // needs the database
    if (n % 20 === 0) ask('/slow'); // a 4 s request, to catch cut-off work
    await new Promise((r) => setTimeout(r, 50));
  }
  await Promise.all(pending);
  console.log(JSON.stringify(out));
})();
