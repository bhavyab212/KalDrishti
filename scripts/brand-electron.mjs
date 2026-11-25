import { existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const iconPath = path.join(root, 'public', 'brand', 'kaldrishti.ico');
const buildDir = path.join(root, 'build');
const buildIcon = path.join(buildDir, 'icon.ico');

if (existsSync(iconPath)) {
  mkdirSync(buildDir, { recursive: true });
  copyFileSync(iconPath, buildIcon);
}

const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const candidateRcedit = [
  path.join(root, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe'),
  path.join(root, 'node_modules', 'rcedit', 'bin', 'rcedit.exe'),
  'D:\\KalDrishti-Rebuild\\node_modules\\electron-winstaller\\vendor\\rcedit.exe'
];
const rceditExe = candidateRcedit.find(p => existsSync(p));

if (process.platform === 'win32' && existsSync(electronExe) && rceditExe && existsSync(iconPath)) {
  try {
    execFileSync(rceditExe, [
      electronExe,
      '--set-icon', iconPath,
      '--set-version-string', 'FileDescription', 'KalDrishti',
      '--set-version-string', 'ProductName', 'KalDrishti',
      '--set-version-string', 'CompanyName', 'KalDrishti'
    ], { stdio: 'ignore' });
    console.log('[brand-electron] Successfully branded electron.exe with KalDrishti icon.');
  } catch (err) {
    console.warn('[brand-electron] Warning: Could not stamp electron.exe:', err?.message || err);
  }
}
