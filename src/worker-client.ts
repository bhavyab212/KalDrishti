import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AudioFinding, Check, CoverageStats, FrameScore, ProfileStatus, ScreeningBlend, Settings, TaskLiveStage } from './contracts.js';

export interface WorkerReply {
  state: 'completed' | 'unavailable' | 'inconclusive' | 'failed';
  summary: string; detail?: string; score?: number; semantics?: string; coverage?: string;
  coverageStats?: CoverageStats;
  frameScores?: FrameScore[];
  audioFindings?: AudioFinding[];
  methodVersion?: string; checkpointSha256?: string; device?: string; precision?: string;
  peakVramMb?: number; peakRamMb?: number; timingMs?: number;
  status?: string; reason?: string;
  blends?: ScreeningBlend[];
  faces?: Array<{ id: string; box: [number, number, number, number]; score?: number; proposalScore?: number }>;
  files?: Array<{ file: string; kind: 'preview' | 'overlay' | 'map' }>;
  metadata?: Record<string, unknown>; width?: number; height?: number; format?: string;
}

interface Profile { runtime?: string; root: string; files: Record<string, string> }
import { models } from './analysis-catalog.js';
export const sha256 = async (file: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

export function readProfiles(packPath: string): Partial<Record<Check, Profile>> {
  if (!packPath) return {};
  const raw = JSON.parse(readFileSync(packPath, 'utf8').replace(/^\uFEFF/, ''));
  if (raw.schema !== 1 || !raw.profiles || typeof raw.profiles !== 'object') throw new Error('This is not a model library manifest.');
  const profiles: Partial<Record<Check, Profile>> = {};
  for (const id of Object.keys(models) as Array<keyof typeof models>) {
    const p = raw.profiles[id];
    if (!p) continue;
    if (typeof p.root !== 'string' || !path.isAbsolute(p.root) || !p.files || !Object.keys(p.files).length || (p.runtime && !path.isAbsolute(p.runtime))) {
      throw new Error('Each profile needs an absolute model folder, a file inventory, and a valid runtime path if supplied.');
    }
    for (const [name, hash] of Object.entries(p.files)) {
      if (name.split('/').some(part => !part || part === '..' || part === '.' || /[\\:]/.test(part)) || !/^[a-f0-9]{64}$/.test(String(hash))) throw new Error('Invalid model inventory entry.');
    }
    profiles[id] = p;
  }
  return profiles;
}

export const profileStatuses = (settings: Settings): ProfileStatus[] => {
  let profiles: ReturnType<typeof readProfiles> = {};
  let issue = '';
  try { profiles = readProfiles(settings.packPath); } catch { issue = 'The model library manifest could not be read.'; }
  return (Object.keys(models) as Array<keyof typeof models>).map(check => {
    const p = profiles[check];
    const complete = !!p && Object.keys(p.files).every(file => existsSync(path.join(p.root, file)));
    const runtime = !p?.runtime || existsSync(p.runtime);
    const available = complete && runtime;
    const reason = p ? (!complete ? 'Model library files are missing.' : 'The model’s Python runtime is missing.')
      : issue || 'This checkpoint is missing from the configured model library.';
    return { check, name: models[check].name, available, reason: available ? undefined : reason };
  });
};

export class WorkerClient {
  constructor(private readonly script: string, private readonly settings: Settings) {}
  async run(check: Check, input: string, output: string, reference?: string, signal?: AbortSignal, forensic = false, mediaKind?: string, execution?: { useGpu?: boolean; imageRouting?: boolean; imageBenchmark?: boolean }, onStage?: (stage: TaskLiveStage, detail: string) => void): Promise<WorkerReply> {
    const profileId = check === 'compare' && mediaKind === 'audio' ? 'audioEdits' : check;
    const profiles = readProfiles(this.settings.packPath);
    const profile = profiles[profileId];
    if (check in models && !profile) return { state: 'unavailable', summary: 'Model profile is unavailable.' };
    if (profile) {
      onStage?.('verifying', 'Verifying offline model inventory & checkpoint hashes…');
      const root = realpathSync(profile.root);
      const listed = new Set(Object.keys(profile.files));
      const stack = [root];
      // Executable upstream code and model configs must also appear in the pinned inventory.
      while (stack.length) {
        const folder = stack.pop()!;
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          if (entry.name === '.git' || entry.name === '__pycache__') continue;
          const file = path.join(folder, entry.name);
          if (entry.isSymbolicLink()) throw new Error('Model libraries must contain regular files.');
          if (entry.isDirectory()) { stack.push(file); continue; }
          const relative = path.relative(root, file).split(path.sep).join('/');
          if (/\.(py|pyc|pyd|dll|json|yaml|yml|safetensors|pt|pth|bin|ckpt|tar|onnx|model)$/i.test(entry.name) && !listed.has(relative)) {
            throw new Error('Model library contains an unverified executable, config, or checkpoint.');
          }
        }
      }
      for (const [relative, expected] of Object.entries(profile.files)) {
        signal?.throwIfAborted();
        const file = realpathSync(path.join(root, relative));
        const within = path.relative(root, file);
        if (within.startsWith('..') || path.isAbsolute(within) || !statSync(file).isFile() || await sha256(file) !== expected) {
          throw new Error('Model or configuration hash did not match the library manifest.');
        }
      }
    }
    const executable = profile?.runtime ||
      (check === 'physical' && execution?.imageBenchmark ? profiles.commfor?.runtime : undefined) ||
      this.settings.python;
    const prefix = executable === 'py' ? ['-3'] : [];
    const payload = { schema: 1, check, input, output, reference, profile, forensic, useGpu: execution?.useGpu ?? this.settings.useGpu, imageRouting: execution?.imageRouting, imageBenchmark: execution?.imageBenchmark, mediaKind };
    signal?.throwIfAborted();
    onStage?.('starting', 'Spawning local Python worker runtime…');
    const reply = await this.invoke(executable, prefix, payload, signal, onStage);
    if (this.settings.useGpu && (profileId?.startsWith('audio') ?? false) && reply.state === 'failed' &&
      /cuda.*out of memory|OutOfMemoryError.*CUDA/i.test(reply.summary)) {
      onStage?.('warming', 'CUDA out of memory; retrying on CPU…');
      const retried = await this.invoke(executable, prefix, { ...payload, useGpu: false }, signal, onStage);
      if (retried.state === 'completed' || retried.state === 'inconclusive') {
        retried.metadata = { ...retried.metadata, cpuFallback: 'CUDA out of memory' };
        retried.detail = [retried.detail, 'Retried on CPU after CUDA ran out of memory.'].filter(Boolean).join(' ');
      }
      return retried;
    }
    return reply;
  }

  private async invoke(executable: string, prefix: string[], payload: object, signal?: AbortSignal, onStage?: (stage: TaskLiveStage, detail: string) => void): Promise<WorkerReply> {
    signal?.throwIfAborted();
    return await new Promise<WorkerReply>((resolve, reject) => {
      const child: ChildProcessWithoutNullStreams = spawn(executable, [...prefix, '-s', '-B', '-u', this.script], {
        windowsHide: true, stdio: 'pipe', env: {
          ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', NO_ALBUMENTATIONS_UPDATE: '1',
          PYTHONIOENCODING: 'utf-8', PYTHONPATH: '', PYTHONNOUSERSITE: '1',
        },
      });
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        if (process.platform === 'win32' && child.pid) {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {
            try { child.kill('SIGKILL'); } catch {}
          });
        } else {
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { if (child.exitCode === null) child.kill('SIGKILL'); } catch {} }, 1000).unref();
        }
      };
      signal?.addEventListener('abort', stop, { once: true });
      let expired = false;
      const timeout = setTimeout(() => { expired = true; stop(); }, 300_000);
      let stdout = '';
      let stderr = '';
      let stderrBuf = '';
      const handleStderrLine = (line: string) => {
        if (line.startsWith('KD_STAGE:')) {
          try {
            const parsed = JSON.parse(line.slice(9)) as { stage?: TaskLiveStage; detail?: string };
            if (parsed.stage && parsed.detail) onStage?.(parsed.stage, parsed.detail);
          } catch {}
        } else if (line) {
          stderr = (stderr + line + '\n').slice(-3000);
        }
      };
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        if (stdout.length > 1_000_000) stop();
      });
      child.stderr.setEncoding('utf8').on('data', chunk => {
        stderrBuf += chunk;
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? '';
        for (const line of lines) handleStderrLine(line);
      });
      child.stdin.on('error', () => {});
      child.once('error', reject);
      child.once('close', code => {
        if (stderrBuf) handleStderrLine(stderrBuf);
        clearTimeout(timeout);
        signal?.removeEventListener('abort', stop);
        if (signal?.aborted) return reject(new Error('Task cancelled.'));
        if (expired) return reject(new Error('The local check exceeded the five-minute time limit.'));
        if (code !== 0) {
          const last = stderr.trim().split('\n').at(-1)?.replace(/[A-Za-z]:[\\/][^\r\n]*/g, '[local path]');
          return reject(new Error(last || 'Local worker exited before producing a result.'));
        }
        try {
          const value = JSON.parse(stdout.trim()) as WorkerReply;
          if (!['completed', 'unavailable', 'inconclusive', 'failed'].includes(value.state) || typeof value.summary !== 'string') throw new Error();
          resolve(value);
        } catch { reject(new Error('Local worker returned an invalid result.')); }
      });
      child.stdin.end(JSON.stringify(payload) + '\n');
    });
  }
}
