'use strict';

// Pre-compress static text assets (.js/.css) to Brotli (.br) and Gzip (.gz)
// siblings so the server can serve them directly instead of compressing on
// every request. Idempotent: a target is (re)written only when the source
// CONTENT changes (tracked by a sha256 manifest), so restarts are cheap and a
// deploy that ships new source always regenerates the compressed siblings.
//
// Content hashing (not mtime) is deliberate: across Docker deploys a stale
// .br/.gz on a persisted asset volume can carry an mtime >= the freshly
// deployed source, which made the old mtime check skip regeneration and serve
// stale brotli to browsers indefinitely.
//
// Manifest keys always use '/' (even on Windows), and a manifest written with
// '\' keys is still read. Before this, a Windows LOCAL server looked up
// 'assets\x.js' in a manifest holding 'assets/x.js', missed every file and
// re-compressed ~20 MB (~40 s) on every boot.
//
// Run manually:   node scripts/precompress-assets.js
// Runs on boot:   precompressAssets.async() from startServer after listen. The
//                 async form compresses on the libuv thread pool, so the server
//                 keeps answering requests while it runs.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const EXTS = new Set(['.js', '.css']);
const MIN_BYTES = 512; // tiny files aren't worth a separate request/decompress
const MANIFEST_NAME = '.precompress-manifest.json';

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (EXTS.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

const toKey = (rel) => rel.split(path.sep).join('/').replace(/\\/g, '/');

function normaliseManifest(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) out[String(k).replace(/\\/g, '/')] = v;
  }
  return out;
}

function loadManifest(manifestPath) {
  try { return normaliseManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8'))); }
  catch { return {}; }
}

const gzipOptions = { level: 9 };
const brotliOptions = (size) => ({
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size
  }
});

function precompressAssets(publicDir) {
  const root = path.resolve(publicDir);
  const manifestPath = path.join(root, MANIFEST_NAME);
  const manifest = loadManifest(manifestPath);
  const nextManifest = {};
  const files = walk(root, []);
  let written = 0, skipped = 0;

  for (const file of files) {
    const srcStat = fs.statSync(file);
    if (srcStat.size < MIN_BYTES) {
      // Drop stale siblings so a shrunk file isn't served as old compressed bytes.
      fs.rmSync(file + '.gz', { force: true });
      fs.rmSync(file + '.br', { force: true });
      continue;
    }
    const data = fs.readFileSync(file);
    const rel = toKey(path.relative(root, file));
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    nextManifest[rel] = hash;

    const gzPath = file + '.gz';
    const brPath = file + '.br';
    // Regenerate when content changed, or either sibling is missing on disk.
    const fresh = manifest[rel] === hash && fs.existsSync(gzPath) && fs.existsSync(brPath);
    if (fresh) { skipped++; continue; }

    fs.writeFileSync(gzPath, zlib.gzipSync(data, gzipOptions));
    fs.writeFileSync(brPath, zlib.brotliCompressSync(data, brotliOptions(data.length)));
    written++;
  }

  try { fs.writeFileSync(manifestPath, JSON.stringify(nextManifest)); }
  catch { /* manifest is an optimization; serving still works without it */ }

  return { files: files.length, written, skipped };
}

/* Same work without blocking the event loop: file I/O via fs.promises and
   compression on the libuv thread pool, one file at a time. */
async function precompressAssetsAsync(publicDir) {
  const fsp = fs.promises;
  const gzip = (d) => new Promise((resolve, reject) => zlib.gzip(d, gzipOptions, (e, r) => (e ? reject(e) : resolve(r))));
  const brotli = (d) => new Promise((resolve, reject) => zlib.brotliCompress(d, brotliOptions(d.length), (e, r) => (e ? reject(e) : resolve(r))));
  const exists = (p) => fsp.access(p).then(() => true, () => false);
  const root = path.resolve(publicDir);
  const manifestPath = path.join(root, MANIFEST_NAME);
  let manifest = {};
  try { manifest = normaliseManifest(JSON.parse(await fsp.readFile(manifestPath, 'utf8'))); } catch { manifest = {}; }
  const nextManifest = {};
  const files = walk(root, []);
  let written = 0, skipped = 0;

  for (const file of files) {
    const srcStat = await fsp.stat(file);
    if (srcStat.size < MIN_BYTES) {
      await fsp.rm(file + '.gz', { force: true });
      await fsp.rm(file + '.br', { force: true });
      continue;
    }
    const data = await fsp.readFile(file);
    const rel = toKey(path.relative(root, file));
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    nextManifest[rel] = hash;
    const gzPath = file + '.gz';
    const brPath = file + '.br';
    if (manifest[rel] === hash && await exists(gzPath) && await exists(brPath)) { skipped++; continue; }
    await fsp.writeFile(gzPath, await gzip(data));
    await fsp.writeFile(brPath, await brotli(data));
    written++;
  }

  try { await fsp.writeFile(manifestPath, JSON.stringify(nextManifest)); }
  catch { /* manifest is an optimization; serving still works without it */ }

  return { files: files.length, written, skipped };
}

module.exports = precompressAssets;
module.exports.async = precompressAssetsAsync;

if (require.main === module) {
  const publicDir = process.argv[2]
    || path.join(__dirname, '..', 'PUBLIC');
  const t0 = Date.now();
  const r = precompressAssets(publicDir);
  console.log(`[precompress] ${r.files} assets, ${r.written} written, ${r.skipped} up-to-date in ${Date.now() - t0}ms`);
}
