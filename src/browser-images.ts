import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { assessImage } from './examination.js';
import type { BrowserPlan, BrowserAcquisition, CaseRecord, ImageFocus, Run } from './contracts.js';
import type { Workspace } from './store.js';

export const browserId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maximumRequest = 24 * 1024 * 1024;
const maximumImage = 16 * 1024 * 1024;
const formats = new Set(['jpg', 'png', 'webp', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wav', 'mp3', 'flac', 'ogg', 'm4a', 'pdf', 'docx', 'txt', 'md']);
const focusOptions = new Set(['automatic', 'synthesis', 'edits', 'face', 'source']);
const shelfLife = 24 * 60 * 60 * 1000;

type BrowserItem = { format: string; name: string; bytes: string; role?: 'reference'; acquisition?: BrowserAcquisition };
type BrowserRequest = { version: number; id: string; mode: 'quick' | 'case' | 'prepare'; items: BrowserItem[]; focus?: ImageFocus; caption?: string; fromId?: string };
type Transfer = { caseId: string; runId?: string; mode: 'case' | 'quick'; browserPlan?: BrowserPlan };

export function browserAcquisition(value: unknown): BrowserAcquisition | undefined {
  if (!value || typeof value !== 'object') return;
  const input = value as Partial<BrowserAcquisition>;
  if (input.method !== 'fetched' && input.method !== 'crop') return;
  if (typeof input.at !== 'string' || !Number.isFinite(Date.parse(input.at))) return;
  const result: BrowserAcquisition = { method: input.method, at: new Date(input.at).toISOString() };
  if (typeof input.site === 'string') {
    try {
      const url = new URL(input.site);
      if (['http:', 'https:'].includes(url.protocol)) result.site = url.origin;
    } catch {}
  }
  if (typeof input.page === 'string' && input.page.length < 2048) {
    try {
      const page = new URL(input.page);
      if (page.origin === result.site && !page.username && !page.password) result.page = page.origin + page.pathname;
    } catch {}
  }
  const crop = input.crop;
  if (input.method === 'crop') {
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 32768) || !crop[2] || !crop[3]) return;
    result.crop = [crop[0], crop[1], crop[2], crop[3]];
  }
  return result;
}

export class BrowserImages {
  private active = new Set<string>();
  private saves = new Map<string, Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;
  private closing = false;
  constructor(private dir: string, private store: Workspace, private open: (event: Transfer) => void) {}

  async start() {
    await mkdir(this.dir, { recursive: true });
    await this.heartbeat();
    this.timer = setInterval(() => { void this.heartbeat().catch(() => {}); }, 5000);
    this.timer.unref();
    const files = await readdir(this.dir);
    await Promise.all(files.filter(file => /^[-a-f0-9]+\.(request\.json|tmp)$/.test(file) || file.endsWith('.tmp'))
      .map(async file => {
        const target = path.join(this.dir, file);
        const info = await lstat(target).catch(() => undefined);
        if (info?.isFile() && Date.now() - info.mtimeMs > shelfLife) await rm(target, { force: true });
      }));
    for (const record of this.store.cases().filter(item => item.browserImageJobs?.length)) {
      for (const run of this.store.runs(record.id)) {
        if (run.state !== 'running' && record.browserImageJobs?.includes(run.id)) await this.publish(run);
      }
    }
  }

  async recover() {
    for (const file of await readdir(this.dir)) {
      const id = file.split('.')[0];
      if (file === id + '.request.json' && browserId.test(id)) void this.submit(id).catch(console.error);
    }
  }

  private heartbeat() { return writeFile(path.join(this.dir, 'desktop.touch'), ''); }
  async close() {
    this.closing = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.saves.values());
    await rm(path.join(this.dir, 'desktop.touch'), { force: true }).catch(() => {});
  }
  async connected() {
    const marker = await stat(path.join(this.dir, 'browser.touch')).catch(() => undefined);
    return Boolean(marker && Date.now() - marker.mtimeMs < 85_000);
  }

  private resultPath(id: string) { return path.join(this.dir, id + '.result.json'); }

  private async save(id: string, result: object) {
    const target = this.resultPath(id);
    const temp = target + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(result), { flag: 'wx' });
      for (let attempt = 0; ; attempt++) {
        try { await rename(temp, target); break; }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (attempt >= 7 || !['EPERM', 'EBUSY', 'EACCES'].includes(code || '')) throw error;
          await pause(15 * (attempt + 1));
        }
      }
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async readResult(id: string) {
    return JSON.parse(await readFile(this.resultPath(id), 'utf8')) as {
      caseId?: string; runId?: string; mode?: 'case' | 'quick'; browserPlan?: BrowserPlan;
    };
  }

  async openRequest(id: string) {
    if (!browserId.test(id)) return;
    const result = await this.readResult(id).catch(() => undefined);
    if (result?.caseId && result.mode) this.open({ caseId: result.caseId, runId: result.runId, mode: result.mode, browserPlan: result.browserPlan });
  }

  private summary(run: Run, record: CaseRecord) {
    return record.evidence.filter(item => item.mediaKind === 'image' && run.tasks.some(task => task.evidenceId === item.id))
      .slice(0, 6).map(evidence => {
        const assessment = assessImage({ evidence, run, references: record.evidence.filter(item => item.role === 'reference') });
        const synthesis = run.tasks.find(task => task.evidenceId === evidence.id && task.check === 'synthesis')?.observation;
        const recipe = synthesis?.blends?.find(blend => blend.id === synthesis.metadata?.recipeId);
        const screening = recipe?.score != null && recipe.cutoff != null
          ? { score: recipe.score, cutoff: recipe.cutoff, label: recipe.label } : undefined;
        return { name: evidence.name, title: assessment.title, summary: assessment.summary, screening,
          outcome: assessment.outcome, method: evidence.acquisition?.method, sha256: evidence.sha256,
          findings: assessment.findings.slice(0, 8).map(finding => ({
            title: finding.title, summary: finding.summary.slice(0, 400), status: finding.status,
          })) };
      });
  }

  async publish(run: Run) {
    const record = this.store.getCase(run.caseId);
    if (record.browserImageJobs?.includes(run.id)) await this.saveRun(run.id, run, record);
  }

  private saveRun(id: string, run: Run, record: CaseRecord) {
    const status = { ok: true, state: run.state, caseId: run.caseId, runId: run.id, mode: run.mode,
      assessments: this.summary(run, record), done: run.tasks.filter(task => !['queued', 'running'].includes(task.state)).length,
      total: run.tasks.length, stage: run.liveUpdates?.at(-1)?.detail };
    const previous = this.saves.get(id) || Promise.resolve();
    const write = previous.catch(() => {}).then(() => this.save(id, status));
    this.saves.set(id, write);
    return write.finally(() => { if (this.saves.get(id) === write) this.saves.delete(id); });
  }

  async submit(id: string) {
    if (!browserId.test(id) || this.active.has(id)) return;
    this.active.add(id);
    const file = path.join(this.dir, id + '.request.json');
    try {
      if (await this.readResult(id).catch(() => undefined)) return;
      const info = await lstat(file);
      if (!info.isFile() || info.size > maximumRequest) throw new Error('This evidence selection is too large.');
      const input = JSON.parse(await readFile(file, 'utf8')) as BrowserRequest;
      if (input.version !== 1 || input.id !== id || !['quick', 'case', 'prepare'].includes(input.mode)
          || !Array.isArray(input.items) || input.items.length > 6 || (input.mode === 'quick' && input.items.length !== 1)
          || (!input.items.length && !input.fromId)) throw new Error('Select up to six evidence items.');
      const items = input.items.map(item => {
        if (!formats.has(item.format) || typeof item.bytes !== 'string' || typeof item.name !== 'string') {
          throw new Error('An evidence file has an unsupported format.');
        }
        const bytes = Buffer.from(item.bytes, 'base64');
        if (!bytes.length || bytes.length > maximumImage) throw new Error('Each evidence file must be 16 MB or smaller.');
        const acquisition = browserAcquisition(item.acquisition);
        if ((input.mode === 'quick' || item.acquisition) && !['jpg', 'png', 'webp'].includes(item.format)) {
          throw new Error('Browser captures must be JPEG, PNG, or WebP.');
        }
        if (item.acquisition && !acquisition) throw new Error('Invalid browser acquisition details.');
        return { ...item, bytes, acquisition };
      });

      const prior = input.fromId && browserId.test(input.fromId) ? await this.readResult(input.fromId) : undefined;
      let record: CaseRecord | undefined = this.store.cases().find(item => item.id === (prior?.caseId || id));
      if (!record) record = this.store.create('Browser image investigation', undefined, id);
      if (!record.browserImageJobs?.includes(id)) record = this.store.linkBrowserImageJob(record.id, id);
      for (const item of items) {
        const name = path.basename(item.name, path.extname(item.name)).replace(/[^\p{L}\p{N} ._-]/gu, '_').trim().slice(0, 90) || 'Evidence';
        const stage = path.join(this.dir, id + '.stage.' + randomUUID());
        await mkdir(stage);
        const media = path.join(stage, name + '.' + item.format);
        try {
          await writeFile(media, item.bytes, { flag: 'wx' });
          const result = await this.store.addDetailed(record.id, media, item.role === 'reference' ? 'reference' : 'questioned', item.acquisition);
          record = result.caseRecord;
        } finally {
          await rm(media, { force: true });
          await rm(stage, { recursive: true, force: true });
        }
      }
      const options: BrowserPlan = {
        focus: input.focus && focusOptions.has(input.focus) ? input.focus : 'automatic',
        caption: typeof input.caption === 'string' ? input.caption.slice(0, 600) : undefined,
      };
      if (input.mode === 'prepare') {
        const transfer = { caseId: record.id, mode: 'case' as const, browserPlan: options };
        await this.save(id, { ok: true, state: 'prepared', ...transfer });
        this.open(transfer);
        return;
      }
      const initialRun = this.store.runs(record.id).find(run => run.id === id);
      while (!initialRun && this.store.isAnalysisRunning() && !this.closing) await pause(1000);
      if (this.closing) return;
      const reference = record.evidence.find(item => item.role === 'reference');
      const run = initialRun || this.store.start(record.id, reference?.id, input.mode, undefined, {
        ...options, previousRunId: prior?.runId,
      }, id);
      await this.saveRun(id, this.store.getRun(record.id, run.id), record);
    } catch (error) {
      await this.save(id, { ok: false, state: 'failed', error: error instanceof Error ? error.message.slice(0, 240) : 'Analysis failed.' });
    } finally {
      this.active.delete(id);
      if (!this.closing) await rm(file, { force: true });
    }
  }
}
