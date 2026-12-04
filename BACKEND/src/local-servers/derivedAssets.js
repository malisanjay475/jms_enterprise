'use strict';

// Which files are build artifacts that a LOCAL server makes for itself at boot, and so must
// never be sent by auto-update (their bytes never match MAIN's, which once caused an endless
// download -> restart loop, KAN-81):
//   - scripts/minify-assets.js writes  PUBLIC/assets/<name>.min.js  next to <name>.js
//   - scripts/precompress-assets.js writes <file>.gz and <file>.br next to <file>
//   - .precompress-manifest.json (the precompressor's state) and source maps
// A .min.js / .min.css / .gz / .br is only "derived" when its source file sits next to it.
// Third-party files that are shipped minified or gzipped (assets/vendor/pdf-tools/pdf-lib.min.js,
// ocr/lang/eng.traineddata.gz, ...) have no such source, so they are real files and must
// be sent; skipping every *.min.js by name left PDF Tools blank on LOCAL servers.

const ALWAYS_DERIVED_RE = /(\.map|\.precompress-manifest\.json)$/i;
const COMPRESSED_RE = /\.(gz|br)$/i;
const MINIFIED_RE = /\.min\.(js|css)$/i;

/**
 * @param {string} relPath path relative to BACKEND, either slash style
 * @param {(relPath: string) => boolean} exists whether a sibling path exists (on disk, or in a manifest)
 */
function isDerivedAsset(relPath, exists) {
  const p = String(relPath || '');
  if (ALWAYS_DERIVED_RE.test(p)) return true;
  if (COMPRESSED_RE.test(p)) return !!exists(p.replace(COMPRESSED_RE, ''));
  if (MINIFIED_RE.test(p)) return !!exists(p.replace(MINIFIED_RE, '.$1'));
  return false;
}

module.exports = { isDerivedAsset };
