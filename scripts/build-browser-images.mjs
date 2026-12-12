import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'dist-image-extension');
mkdirSync(output, { recursive: true });
cpSync(path.join(root, 'image-extension'), output, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  cpSync(path.join(root, 'public', 'brand', `app-icon-${size}.png`), path.join(output, `icon-${size}.png`));
}

if (process.argv.includes('--host')) {
  const manifest = JSON.parse(readFileSync(path.join(output, 'manifest.json'), 'utf8'));
  const key = createPublicKey({ key: Buffer.from(manifest.key, 'base64'), format: 'der', type: 'spki' });
  const id = createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex').slice(0, 32)
    .replace(/[a-f0-9]/g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
  const hostDir = path.join(root, 'dist-browser-host');
  mkdirSync(hostDir, { recursive: true });
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  execFileSync(path.join(framework, 'csc.exe'), [
    '/nologo', '/optimize+', '/target:exe', '/platform:x64',
    '/reference:System.Web.Extensions.dll', '/out:' + path.join(hostDir, 'KalDrishtiBrowserHost.exe'),
    path.join(root, 'browser-host', 'Program.cs'),
  ], { stdio: 'inherit' });
  writeFileSync(path.join(hostDir, 'com.kaldrishti.images.json'), JSON.stringify({
    name: 'com.kaldrishti.images',
    description: 'KalDrishti Image Analysis',
    path: 'KalDrishtiBrowserHost.exe',
    type: 'stdio',
    allowed_origins: [`chrome-extension://${id}/`],
  }, null, 2));
}
