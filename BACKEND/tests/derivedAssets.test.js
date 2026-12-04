'use strict';

const { isDerivedAsset } = require('../src/local-servers/derivedAssets');

describe('LOCAL auto-update: which files are derived (never sent)', () => {
  const tree = new Set([
    'PUBLIC/assets/app.js',
    'PUBLIC/assets/app.min.js',
    'PUBLIC/assets/app.css',
    'PUBLIC/assets/vendor/pdf-tools/pdf-lib.min.js',
    'PUBLIC/assets/vendor/pdf-tools/pdf-lib.min.js.gz',
    'PUBLIC/assets/vendor/pdf-tools/ocr/lang/eng.traineddata.gz',
    'PUBLIC/assets/bootstrap-icons.min.css',
    'PUBLIC/dpr.html'
  ]);
  const exists = (p) => tree.has(p);

  it('skips files the server builds for itself', () => {
    expect(isDerivedAsset('PUBLIC/assets/app.min.js', exists)).toBe(true);            // minify output
    expect(isDerivedAsset('PUBLIC/assets/vendor/pdf-tools/pdf-lib.min.js.gz', exists)).toBe(true); // precompress output
    expect(isDerivedAsset('PUBLIC/assets/app.js.map', exists)).toBe(true);
    expect(isDerivedAsset('PUBLIC/assets/.precompress-manifest.json', exists)).toBe(true);
  });

  it('sends shipped minified / gzipped files that have no source next to them', () => {
    expect(isDerivedAsset('PUBLIC/assets/vendor/pdf-tools/pdf-lib.min.js', exists)).toBe(false);
    expect(isDerivedAsset('PUBLIC/assets/vendor/pdf-tools/ocr/lang/eng.traineddata.gz', exists)).toBe(false);
    expect(isDerivedAsset('PUBLIC/assets/bootstrap-icons.min.css', exists)).toBe(false);
  });

  it('sends ordinary files', () => {
    expect(isDerivedAsset('PUBLIC/assets/app.js', exists)).toBe(false);
    expect(isDerivedAsset('PUBLIC/dpr.html', exists)).toBe(false);
  });

  it('works with Windows separators', () => {
    const win = (p) => tree.has(p.replace(/\\/g, '/'));
    expect(isDerivedAsset('PUBLIC\\assets\\app.min.js', win)).toBe(true);
    expect(isDerivedAsset('PUBLIC\\assets\\vendor\\pdf-tools\\pdf.min.js', win)).toBe(false);
  });
});
