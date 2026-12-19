'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const precompressAssets = require('../scripts/precompress-assets');

const BS = String.fromCharCode(92);

function makePublic() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'precompress-'));
  fs.mkdirSync(path.join(dir, 'assets', 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("x");\n'.repeat(200));
  fs.writeFileSync(path.join(dir, 'assets', 'vendor', 'lib.css'), 'body{color:red}\n'.repeat(200));
  fs.writeFileSync(path.join(dir, 'assets', 'tiny.js'), 'x');
  return dir;
}

const readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.precompress-manifest.json'), 'utf8'));

describe('precompress-assets', () => {
  test('manifest keys use / and a second run skips everything', () => {
    const dir = makePublic();
    expect(precompressAssets(dir)).toMatchObject({ written: 2, skipped: 0 });
    expect(Object.keys(readManifest(dir)).sort()).toEqual(['assets/app.js', 'assets/vendor/lib.css']);
    expect(precompressAssets(dir)).toMatchObject({ written: 0, skipped: 2 });
  });

  test('a manifest written with backslash keys is still honoured', () => {
    const dir = makePublic();
    precompressAssets(dir);
    const m = readManifest(dir);
    const old = {};
    for (const [k, v] of Object.entries(m)) old[k.split('/').join(BS)] = v;
    fs.writeFileSync(path.join(dir, '.precompress-manifest.json'), JSON.stringify(old));
    expect(precompressAssets(dir)).toMatchObject({ written: 0, skipped: 2 });
    expect(Object.keys(readManifest(dir)).every(k => !k.includes(BS))).toBe(true);
  });

  test('changed content is recompressed', () => {
    const dir = makePublic();
    precompressAssets(dir);
    fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("y");\n'.repeat(200));
    expect(precompressAssets(dir)).toMatchObject({ written: 1, skipped: 1 });
  });

  test('async form gives the same result and shares the manifest', async () => {
    const dir = makePublic();
    expect(await precompressAssets.async(dir)).toMatchObject({ written: 2, skipped: 0 });
    expect(precompressAssets(dir)).toMatchObject({ written: 0, skipped: 2 });
    expect(await precompressAssets.async(dir)).toMatchObject({ written: 0, skipped: 2 });
    const zlib = require('zlib');
    const br = fs.readFileSync(path.join(dir, 'assets', 'app.js.br'));
    expect(zlib.brotliDecompressSync(br).toString()).toBe(fs.readFileSync(path.join(dir, 'assets', 'app.js'), 'utf8'));
  });
});
