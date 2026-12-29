const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
fs.mkdirSync('dist', { recursive: true });
const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
execFileSync(compiler, ['/nologo', '/platform:x86', '/out:dist/HikStream.exe', 'HikStream.cs'], { stdio: 'inherit' });
