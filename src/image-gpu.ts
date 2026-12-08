import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Check, Run, Settings } from './contracts.js';
import { scenePromptVersion, visionDigest } from './image-scene.js';

export interface GpuMemory { uuid: string; freeMiB: number }
export function readGpuMemory(signal: AbortSignal): Promise<GpuMemory | undefined> {
  return new Promise(resolve => {
    execFile('nvidia-smi', ['--query-gpu=uuid,memory.free', '--format=csv,noheader,nounits'],
      { timeout: 1500, windowsHide: true, signal }, (error, output) => {
        const rows = output.trim().split(/\r?\n/);
        const [uuid, free] = rows[0].split(',').map(field => field.trim());
        const freeMiB = Number(free);
        resolve(!error && rows.length === 1 && uuid.startsWith('GPU-') && Number.isInteger(freeMiB) && freeMiB >= 0
          ? { uuid, freeMiB } : undefined);
      });
  });
}

export const fitsGpuPair = (memory: GpuMemory | undefined, first: number, second: number) =>
  !!memory && first > 0 && second > 0 && first + second + 512 <= memory.freeMiB;

interface Validation {
  schema: 1;
  librarySha256: string; workerSha256?: string; visionSha256?: string; scenePromptVersion?: number;
  routes?: Array<{ check: Check; recallRetained: number; falsePositiveIncrease: number }>;
  scene?: { recall: number; falseLeadRate: number };
  pairs?: Array<{ gpu: string; checks: [Check, Check]; peaksMiB: [number, number]; maxSide: number;
    speedGain: number; p95Increase: number; equivalent: boolean; modes?: Run['mode'][] }>;
}

export function imageValidation(settings: Settings, workerScript: string) {
  let result: Validation | undefined;
  let workerVerified = false;
  try {
    const manifest = readFileSync(settings.packPath);
    const librarySha256 = createHash('sha256').update(manifest).digest('hex');
    const candidate = JSON.parse(readFileSync(path.join(path.dirname(settings.packPath), 'image-validation.json'), 'utf8')) as Validation;
    if (candidate.schema === 1 && candidate.librarySha256 === librarySha256) {
      result = candidate;
      workerVerified = candidate.workerSha256 === createHash('sha256').update(readFileSync(workerScript)).digest('hex');
    }
  } catch { /* Fixed checks and serial execution are available without a validation record. */ }

  const visionVerified = result?.visionSha256 === visionDigest && result?.scenePromptVersion === scenePromptVersion;
  const routes = new Set<Check>((workerVerified && visionVerified && Array.isArray(result?.routes) ? result.routes : []).filter(item =>
    item && Number.isFinite(item.recallRetained) && Number.isFinite(item.falsePositiveIncrease) &&
    item.recallRetained >= 0.95 && item.falsePositiveIncrease <= 0.02).map(item => item.check));
  return { routes, scene: visionVerified && !!result?.scene && result.scene.recall >= 0.8 && result.scene.falseLeadRate <= 0.1,
    pair(gpu: string, first: Check, second: Check, width: number, height: number, mode: Run['mode'] = 'quick') {
      if (!workerVerified || !Array.isArray(result?.pairs) || ((first === 'scene' || second === 'scene') && !visionVerified)) return undefined;
      const pair = result.pairs.find(item => item && item.gpu === gpu && item.maxSide >= Math.max(width, height) &&
        (Array.isArray(item.modes) ? item.modes.includes(mode) : mode === 'quick') &&
        item.equivalent && item.speedGain >= 0.10 && item.p95Increase <= 0.05 &&
        Array.isArray(item.checks) && item.checks.length === 2 && item.checks.includes(first) && item.checks.includes(second) &&
        Array.isArray(item.peaksMiB) && item.peaksMiB.length === 2 && item.peaksMiB.every(value => Number.isFinite(value) && value > 0));
      return pair?.peaksMiB;
    },
  };
}
