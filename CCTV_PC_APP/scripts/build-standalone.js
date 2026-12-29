const fs = require('fs');
const path = require('path');
const { build, Platform, Arch } = require('electron-builder');

// Explicit local build only. Never include a vendor runtime in the public CI feed.
const sdk = process.argv[2];
if (!sdk) throw new Error('Supply the directory of the 32-bit HCNetSDK runtime');
const files = ['HCNetSDK.dll', 'HCCore.dll', 'HCNetSDKCom/HCPreview.dll',
  'HCNetSDKCom/HCCoreDevCfg.dll', 'HCNetSDKCom/SystemTransform.dll'];
for (const name of files) {
  const dll = fs.readFileSync(path.join(sdk, name));
  if (dll.readUInt16LE(dll.readUInt32LE(60) + 4) !== 0x14c) throw new Error('Expected x86: ' + name);
}
require('./build-hik');
const config = require('../package.json').build;
config.extraResources.push({ from: path.resolve(sdk), to: 'camera-sdk', filter: files });
config.directories.output = 'dist/standalone';
config.win.artifactName = 'JMS-CCTV-Viewer-Standalone-Setup.exe';
build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), config })
  .catch(error => { console.error(error); process.exitCode = 1; });
