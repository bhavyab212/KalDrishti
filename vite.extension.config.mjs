import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const extSrcDir = path.join(rootDir, 'extension', 'src');
const outDir = path.join(rootDir, 'dist-extension');
const libOutDir = path.join(outDir, 'lib');
const iconsOutDir = path.join(outDir, 'icons');

export async function buildExtension() {
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(libOutDir, { recursive: true });
  await fs.mkdir(iconsOutDir, { recursive: true });

  // 1. Bundle MV3 extension entrypoints (IIFE for service worker, content script, popup)
  await esbuild.build({
    entryPoints: [
      path.join(extSrcDir, 'background.ts'),
      path.join(extSrcDir, 'content.ts'),
      path.join(extSrcDir, 'popup.ts'),
    ],
    outdir: outDir,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120', 'edge120'],
    sourcemap: false,
    logLevel: 'silent',
  });

  // 2. Emit Node-importable ESM modules for pure adapter, capture, and overlay helpers
  await fs.writeFile(
    path.join(libOutDir, 'package.json'),
    JSON.stringify({ type: 'module' }, null, 2) + '\n',
    'utf8',
  );
  await esbuild.build({
    entryPoints: [
      path.join(extSrcDir, 'adapters', 'types.ts'),
      path.join(extSrcDir, 'adapters', 'meet.ts'),
      path.join(extSrcDir, 'adapters', 'zoom.ts'),
      path.join(extSrcDir, 'adapters', 'generic.ts'),
      path.join(extSrcDir, 'capture.ts'),
      path.join(extSrcDir, 'overlay.ts'),
    ],
    outbase: extSrcDir,
    outdir: libOutDir,
    bundle: false,
    format: 'esm',
    platform: 'neutral',
    target: ['node22'],
    sourcemap: false,
    logLevel: 'silent',
  });

  // 3. Copy static manifest, popup HTML, and brand icons
  await fs.copyFile(
    path.join(rootDir, 'extension', 'manifest.json'),
    path.join(outDir, 'manifest.json'),
  );
  await fs.copyFile(
    path.join(extSrcDir, 'popup.html'),
    path.join(outDir, 'popup.html'),
  );

  for (const size of ['16', '32', '48', '128']) {
    const iconName = `app-icon-${size}.png`;
    await fs.copyFile(
      path.join(rootDir, 'public', 'brand', iconName),
      path.join(iconsOutDir, iconName),
    );
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await buildExtension();
}
