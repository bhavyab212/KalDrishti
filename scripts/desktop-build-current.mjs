import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function modified(file) {
  try {
    return statSync(file).mtimeMs;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

function latestIn(directory) {
  return Math.max(modified(directory), ...readdirSync(directory, { withFileTypes: true }).map(entry => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? latestIn(file) : modified(file);
  }));
}

const newestInput = Math.max(...['src', 'public'].map(latestIn),
  ...['index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.main.json', 'vite.config.mjs'].map(modified));
const oldestOutput = Math.min(...['dist-main/main.js', 'dist/index.html'].map(modified));
if (!oldestOutput || oldestOutput < newestInput) process.exitCode = 1;
