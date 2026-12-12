import { app, BrowserWindow, dialog, ipcMain, protocol, Tray, Menu, Notification, safeStorage, shell, nativeImage } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { BrowserImages, browserId } from './browser-images.js';
import { Workspace } from './store.js';
import { profileStatuses, readProfiles, sha256 } from './worker-client.js';
import { SourceService } from './source-service.js';
import { credentialsFormats, validateCredentials } from './c2pa-service.js';
import { MeetingBridgeService } from './meeting-bridge.js';
import { MEETING_TOKEN_SECRET_KEY, hasMeetingToken, hashMeetingToken, loadMeetingTokenHash, revokeBridgeToken, rotateBridgeToken } from './meeting-token.js';
import type { BrowserPlan, MeetingAlertPayload, MeetingBridgeConfig, MeetingMonitorState, Role, Run, SystemMetrics } from './contracts.js';

let prevCpuTotals: { idle: number; total: number } | undefined = (() => {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
})();
function readCpuSample() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  const prev = prevCpuTotals;
  prevCpuTotals = { idle, total };
  const model = (cpus[0]?.model || 'CPU').replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim();
  if (!prev || total <= prev.total) return { model, percent: 0 };
  const dIdle = idle - prev.idle;
  const dTotal = total - prev.total;
  const percent = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
  return { model, percent };
}

let cachedGpu: { gpuName?: string; gpuPercent?: number; vramUsedGb?: number; vramTotalGb?: number } = {};
let lastGpuPollAt = 0;
let gpuPollPromise: Promise<void> | undefined;
function refreshGpuCache(): Promise<void> {
  if (gpuPollPromise) return gpuPollPromise;
  if (cachedGpu.gpuName && Date.now() - lastGpuPollAt < 1500) return Promise.resolve();
  gpuPollPromise = new Promise<void>(resolve => {
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { timeout: 1500, windowsHide: true }, (error, stdout) => {
      lastGpuPollAt = Date.now();
      const line = !error && stdout ? stdout.trim().split(/\r?\n/)[0] : '';
      const parts = line ? line.split(',').map(part => part.trim()) : [];
      if (parts.length >= 4 && Number.isFinite(Number(parts[1])) && Number.isFinite(Number(parts[2])) && Number.isFinite(Number(parts[3]))) {
        cachedGpu = {
          gpuName: parts[0],
          gpuPercent: Math.max(0, Math.min(100, Math.round(Number(parts[1])))),
          vramUsedGb: Number((Number(parts[2]) / 1024).toFixed(1)),
          vramTotalGb: Number((Number(parts[3]) / 1024).toFixed(1)),
        };
        gpuPollPromise = undefined;
        resolve();
        return;
      }
      if (!cachedGpu.gpuName) {
        void Promise.resolve(app.getGPUInfo('basic') as Promise<{ gpuDevice?: Array<{ description?: string }> }>)
          .then(info => {
            const desc = info?.gpuDevice?.find(d => d.description && !/basic render/i.test(d.description))?.description;
            if (desc) cachedGpu = { ...cachedGpu, gpuName: desc };
          })
          .catch(() => {})
          .finally(() => { gpuPollPromise = undefined; resolve(); });
      } else {
        gpuPollPromise = undefined;
        resolve();
      }
    });
  });
  return gpuPollPromise;
}

async function sampleMetrics(): Promise<SystemMetrics> {
  const cpu = readCpuSample();
  const totalBytes = os.totalmem();
  const usedBytes = totalBytes - os.freemem();
  await refreshGpuCache();
  return {
    cpuModel: cpu.model,
    cpuPercent: cpu.percent,
    memoryUsedGb: Number((usedBytes / 1024 ** 3).toFixed(1)),
    memoryTotalGb: Number((totalBytes / 1024 ** 3).toFixed(1)),
    ...cachedGpu,
  };
}

const data = process.env.KALDRISHTI_DATA_DIR || path.join(app.getPath('appData'), 'KalDrishti-Rebuild');
mkdirSync(data, { recursive: true });
app.setPath('userData', data);
app.setAppUserModelId('app.kaldrishti.workstation');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const root = app.getAppPath();
const iconIcoPath = existsSync(path.join(root, 'dist', 'brand', 'kaldrishti.ico'))
  ? path.join(root, 'dist', 'brand', 'kaldrishti.ico')
  : path.join(root, 'public', 'brand', 'kaldrishti.ico');
const iconPngPath = existsSync(path.join(root, 'dist', 'brand', 'app-icon-256.png'))
  ? path.join(root, 'dist', 'brand', 'app-icon-256.png')
  : path.join(root, 'public', 'brand', 'app-icon-256.png');
const trayIconPath = existsSync(path.join(root, 'dist', 'brand', 'app-icon-32.png'))
  ? path.join(root, 'dist', 'brand', 'app-icon-32.png')
  : path.join(root, 'public', 'brand', 'app-icon-32.png');
const appIcon = existsSync(iconIcoPath) ? nativeImage.createFromPath(iconIcoPath) : nativeImage.createFromPath(iconPngPath);
const quickMedia = [{ name: 'Supported images and audio', extensions: ['jpg', 'jpeg', 'png', 'webp', 'wav', 'mp3', 'flac', 'ogg', 'm4a'] }];
const mediaFilters = [
  { name: 'All Forensic Media', extensions: ['jpg', 'jpeg', 'png', 'webp', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wav', 'mp3', 'flac', 'ogg', 'm4a', 'pdf', 'docx', 'txt', 'md'] },
  { name: 'Still Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] },
  { name: 'Videos', extensions: ['mp4', 'mov', 'avi', 'mkv', 'webm'] },
  { name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a'] },
  { name: 'Documents', extensions: ['pdf', 'docx', 'txt', 'md'] },
];
protocol.registerSchemesAsPrivileged([{ scheme: 'kaldrishti-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let store: Workspace;
let browserImages: BrowserImages | undefined;
let meetingBridge: MeetingBridgeService | undefined;
let lastMeetingNote: string | undefined;
let quitting = false;
let bridgeShutdownDone = false;
let bridgeShutdownPromise: Promise<void> | null = null;
let pending: { caseId: string; runId?: string; mode: 'case' | 'quick'; browserPlan?: BrowserPlan } | null = null;
const notified = new Set<string>();
const sourceService = new SourceService();
const sourceRequests = new Map<string, { caseId: string; evidenceId: string }>();
type Intent = { mode: 'case' | 'quick'; file: string } | { mode: 'browser-submit' | 'browser-open'; id: string };
const launches: Intent[] = [];

function show() {
  if (!window) {
    window = new BrowserWindow({
      width: 1450, height: 930, minWidth: 760, minHeight: 540, title: 'KalDrishti',
      backgroundColor: '#f2f6f8', icon: appIcon, show: false, autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window.setIcon(appIcon);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.on('close', event => { if (!quitting && tray) { event.preventDefault(); window?.hide(); } });
    window.on('closed', () => { window = undefined; });
    window.once('ready-to-show', () => window?.show());
    void window.loadFile(path.join(root, 'dist', 'index.html'));
  } else {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
}

function publish(run: Run) {
  window?.webContents.send('workspace:run', run);
  void browserImages?.publish(run).catch(console.error);
  if (run.mode !== 'quick' || run.state === 'running' || notified.has(run.id) || !Notification.isSupported()) return;
  notified.add(run.id);
  const notification = new Notification({
    title: 'KalDrishti · Quick analysis',
    body: run.state === 'complete' ? 'Screening finished. Open KalDrishti to see the result.' : 'Screening ended with limited coverage. Open KalDrishti for details.',
    icon: appIcon, silent: true,
  });
  notification.on('click', () => handoff({ caseId: run.caseId, runId: run.id, mode: 'quick' }));
  notification.show();
}

function handoff(event: NonNullable<typeof pending>) {
  pending = event;
  show();
  window?.webContents.send('workspace:handoff-event', event);
}

function encryptMeetingSecret(text: string): Buffer {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure storage is unavailable.');
  }
  return safeStorage.encryptString(text);
}

function decryptMeetingSecret(buf: Buffer): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure storage is unavailable.');
  }
  return safeStorage.decryptString(buf);
}

function buildMeetingState(): MeetingMonitorState {
  const config = store.meetingConfig();
  const hasStoredToken = hasMeetingToken(store);
  const raw = meetingBridge
    ? meetingBridge.state()
    : {
        status: 'stopped' as const,
        port: config.port,
        hasToken: hasStoredToken,
        provider: 'initializing',
        degraded: false,
        sensitivity: config.sensitivity,
        activeTargets: [],
        recentAlerts: [],
      };
  return {
    ...raw,
    port: raw.status === 'stopped' ? config.port : raw.port,
    sensitivity: raw.status === 'stopped' ? config.sensitivity : raw.sensitivity,
    hasToken: raw.hasToken || hasStoredToken,
    config,
    ...(lastMeetingNote !== undefined ? { note: lastMeetingNote } : {}),
  };
}

function normalizeBridgePort(port: unknown, fallback: number): number {
  if (typeof port !== 'number' || !Number.isFinite(port)) return fallback;
  return Math.min(65535, Math.max(1024, Math.trunc(port)));
}

function sanitizeMeetingError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'Meeting bridge operation failed.').slice(0, 240);
}

function emitMeetingState() {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('workspace:meeting-state', buildMeetingState());
  }
}

function emitMeetingAlert(alert: MeetingAlertPayload) {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('workspace:meeting-alert', alert);
  }
}

async function handleMeetingSaveRequest(
  alert: MeetingAlertPayload,
  requestedCaseId?: string,
): Promise<{ caseId: string; evidenceId: string }> {
  let targetCaseId = requestedCaseId;
  if (!targetCaseId) {
    const configuredCaseId = store.meetingConfig().defaultCaseId;
    if (configuredCaseId) {
      try {
        store.getCase(configuredCaseId);
        targetCaseId = configuredCaseId;
      } catch {
        targetCaseId = undefined;
      }
    }
  }
  if (!targetCaseId) {
    const dateStamp = new Date().toISOString().slice(0, 10);
    const created = store.create(`Meeting Watch · ${dateStamp}`);
    targetCaseId = created.id;
    store.saveMeetingConfig({ defaultCaseId: targetCaseId });
    emitMeetingState();
  }
  const saved = await store.saveMeetingAlert(targetCaseId, alert);
  return { caseId: targetCaseId, evidenceId: saved.evidence.id };
}

async function quick(file: string) {
  const caseRecord = await store.add(store.create(path.parse(file).name).id, file, 'questioned');
  const run = store.start(caseRecord.id, undefined, 'quick');
  return { caseRecord, run };
}

function parseArguments(argv: string[]): Intent | undefined {
  const browserFlag = argv.findIndex(arg => arg === '--browser-submit' || arg === '--browser-open');
  if (browserFlag >= 0 && browserId.test(argv[browserFlag + 1] || '')) {
    return { mode: argv[browserFlag] === '--browser-open' ? 'browser-open' : 'browser-submit', id: argv[browserFlag + 1] };
  }
  const flag = argv.findIndex(arg => arg === '--quick' || arg === '--case');
  if (flag < 0 || !argv[flag + 1]) return;
  const file = argv[flag + 1];
  if (!path.isAbsolute(file)) return;
  return { mode: argv[flag] === '--quick' ? 'quick' : 'case', file };
}

async function launchImage(intent: Intent) {
  if (intent.mode === 'browser-submit') return browserImages?.submit(intent.id);
  if (intent.mode === 'browser-open') return browserImages?.openRequest(intent.id);
  if (!('file' in intent)) return;
  const { file, mode } = intent;
  try {
    if (mode === 'quick') {
      const { caseRecord, run } = await quick(file);
      handoff({ caseId: caseRecord.id, runId: run.id, mode: 'quick' });
    } else {
      const record = await store.add(store.create(path.parse(file).name).id, file, 'questioned');
      handoff({ caseId: record.id, mode: 'case' });
    }
  } catch (error) {
    if (window) await dialog.showMessageBox(window, { type: 'error', message: 'Could not open the selected image.', detail: String(error) });
  }
}

async function verifyLegacy(report: string) {
  const folder = await realpath(path.dirname(report));
  const cleanPath = (name: string) => {
    if (typeof name !== 'string' || name.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) throw new Error('The package contains an invalid file path.');
    return path.join(folder, ...name.split('/'));
  };
  const manifestPath = cleanPath('manifest.json');
  if ((await stat(manifestPath)).size > 1024 * 1024) throw new Error('The manifest is too large.');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if ((manifest.schemaVersion !== 1 && manifest.schema !== 1) || !Array.isArray(manifest.files) || manifest.files.length > 500 ||
    !manifest.files.some((entry: { path: string }) => entry.path === 'report.json')) throw new Error('The package manifest is unsupported.');
  let verifiedReport: Buffer | undefined;
  const seen = new Set<string>();
  for (const entry of manifest.files) {
    const file = await realpath(cleanPath(entry.path));
    const relative = path.relative(folder, file);
    const info = await stat(file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !info.isFile() || info.size !== (entry.sizeBytes ?? entry.size) || seen.has(file.toLowerCase())) {
      throw new Error('A report package file failed verification.');
    }
    seen.add(file.toLowerCase());
    if (entry.path === 'report.json') {
      if (info.size > 1_000_000) throw new Error('The report is too large to open here.');
      verifiedReport = await readFile(file);
    }
    const digest = entry.path === 'report.json' ? createHash('sha256').update(verifiedReport!).digest('hex') : await sha256(file);
    if (digest !== entry.sha256) throw new Error('A report package file failed verification.');
  }
  return JSON.stringify(JSON.parse(verifiedReport!.toString('utf8')), null, 2);
}

function register() {
  const handler = (name: string, callback: (...args: never[]) => unknown) =>
    ipcMain.handle('workspace:' + name, (event: IpcMainInvokeEvent, ...args) => {
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Unrecognized application window.');
      return callback(...args as never[]);
    });
  handler('cases', () => store.cases());
  handler('browserImageConnected', () => browserImages?.connected() ?? false);
  handler('overview', () => store.overview());
  handler('history', () => store.history());
  handler('saveKey', (provider: import('./contracts.js').SearchProvider, key: string) => {
    if (!['serper', 'brave', 'google'].includes(provider) || typeof key !== 'string' || !key.trim() || key.length > 500) throw new Error('Enter a valid provider key.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.');
    store.saveSecret(provider, safeStorage.encryptString(key.trim()));
  });
  handler('configuredKeys', () => ({
    serper: Boolean(store.secret('serper')),
    brave: Boolean(store.secret('brave')),
    google: Boolean(store.secret('google')),
  }));
  handler('prepareSearch', async (caseId: string, evidenceId: string, kind: import('./contracts.js').SearchKind, query: string, options?: { provider?: import('./contracts.js').SearchProvider; gl?: string; hl?: string; num?: number }) => {
    if (!['text', 'news', 'image'].includes(kind)) throw new Error('Unsupported search type.');
    const textProvider: 'serper' | 'brave' = options?.provider === 'brave' ? 'brave' : 'serper';
    const selectedProvider = kind === 'image' ? 'google' : textProvider;
    const secret = store.secret(selectedProvider);
    if (!secret || !safeStorage.isEncryptionAvailable()) {
      const label = selectedProvider === 'serper' ? 'Serper' : selectedProvider === 'brave' ? 'Brave Search' : 'Google Cloud Vision';
      throw new Error(`Configure the ${label} provider key in Integrations first.`);
    }
    const key = safeStorage.decryptString(secret);
    const prepared = kind === 'image'
      ? sourceService.prepareImage(await store.evidenceBytes(caseId, evidenceId), key)
      : sourceService.prepareText(query, key, { provider: textProvider, searchType: kind === 'news' ? 'news' : 'web', gl: options?.gl, hl: options?.hl, num: options?.num });
    if (!store.getCase(caseId).evidence.some(item => item.id === evidenceId)) throw new Error('Evidence could not be found.');
    sourceRequests.set(prepared.id, { caseId, evidenceId });
    setTimeout(() => sourceRequests.delete(prepared.id), 300_000).unref();
    return { ...prepared, caseId, evidenceId };
  });
  handler('cancelSearch', (id: string) => { sourceRequests.delete(id); sourceService.cancel(id); });
  handler('submitSearch', async (id: string) => {
    const context = sourceRequests.get(id);
    sourceRequests.delete(id);
    if (!context) throw new Error('Prepare a new search request.');
    const result = await sourceService.submit(id);
    return store.saveSearch(context.caseId, context.evidenceId, result);
  });
  handler('listSearches', (caseId: string, evidenceId: string) => store.listSearches(caseId, evidenceId));
  handler('inspectEvidenceCredentials', (caseId: string, evidenceId: string) => store.inspectEvidenceCredentials(caseId, evidenceId));
  handler('inspectCredentialsFile', async (withSidecar: boolean) => {
    const options = { title: 'Choose a file to inspect for Content Credentials', properties: ['openFile' as const],
      filters: [{ name: 'Credential-capable media', extensions: Object.keys(credentialsFormats) }] };
    const selection = await dialog.showOpenDialog(window!, options);
    if (selection.canceled) return null;
    const target = selection.filePaths[0];
    const info = await lstat(target);
    const mime = credentialsFormats[path.extname(target).slice(1).toLowerCase()];
    if (!mime || !info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 250 * 1024 * 1024) {
      throw new Error('Choose a supported local media file up to 250 MB.');
    }
    let sidecar: string | undefined;
    if (withSidecar === true) {
      const selected = await dialog.showOpenDialog(window!, { title: 'Choose the accompanying C2PA manifest',
        properties: ['openFile'], filters: [{ name: 'C2PA manifest', extensions: ['c2pa'] }] });
      if (selected.canceled) return null;
      sidecar = selected.filePaths[0];
      const sc = await lstat(sidecar);
      if (!sc.isFile() || sc.isSymbolicLink() || sc.size < 1 || sc.size > 10_000_000) {
        throw new Error('Choose a local C2PA sidecar up to 10 MB.');
      }
    }
    const trust = store.settings().trustAnchors;
    return { name: path.basename(target), result: await validateCredentials(target, mime, sidecar, trust ? await readFile(trust, 'utf8') : undefined) };
  });
  handler('sidecarChecks', (caseId: string, evidenceId: string) => store.sidecarChecks(caseId, evidenceId));
  handler('validateSidecar', async (caseId: string, evidenceId: string) => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Select a C2PA sidecar', properties: ['openFile'], filters: [{ name: 'C2PA sidecar', extensions: ['c2pa'] }] });
    return selection.canceled ? null : store.validateSidecar(caseId, evidenceId, selection.filePaths[0]);
  });
  handler('addSource', (caseId: string, evidenceId: string, input: string, note: string) => {
    let url: URL;
    try { url = new URL(input); } catch { throw new Error('Enter a valid web address.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || input.length > 2048 || typeof note !== 'string' || note.length > 1000) throw new Error('Enter a valid web address and a note under 1,000 characters.');
    const result = { provider: 'Examiner', at: new Date().toISOString(), payloadSha256: createHash('sha256').update(input).digest('hex'), candidates: [{ title: 'Examiner-provided source', url: url.href, description: note.trim() }] };
    return store.saveSearch(caseId, evidenceId, result);
  });
  handler('linkSource', (caseId: string, evidenceId: string, searchId: string, url: string, referenceId: string, taskId?: string) => store.linkSource(caseId, evidenceId, searchId, url, referenceId, taskId));
  handler('openSource', async (input: string) => {
    let url: URL;
    try { url = new URL(input); } catch { throw new Error('Invalid web address.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || input.length > 2048) throw new Error('Invalid web address.');
    await shell.openExternal(url.href);
  });
  handler('create', (title: string, meta?: import('./contracts.js').CaseMetadataInput) => store.create(title, meta));
  handler('updateCaseMeta', (id: string, patch: import('./contracts.js').CaseMetadataInput) => store.updateCaseMeta(id, patch));
  handler('addCaseNote', (id: string, text: string, author?: string, link?: { evidenceId?: string; runId?: string; taskId?: string }) => store.addCaseNote(id, text, author, link));
  handler('pickImageFiles', async () => {
    const selection = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'], filters: mediaFilters });
    if (selection.canceled) return [];
    const results: import('./contracts.js').StagedCaseFile[] = [];
    for (const filePath of selection.filePaths) {
      try {
        const linkInfo = await lstat(filePath);
        const info = linkInfo.isSymbolicLink() ? linkInfo : await stat(filePath);
        const low = path.extname(filePath).toLowerCase();
        const ext = low.replace('.', '').toUpperCase() || 'FILE';
        const mediaKind: import('./contracts.js').MediaKind = ['.mp4', '.mov', '.avi', '.mkv', '.webm'].includes(low) ? 'video'
          : ['.wav', '.mp3', '.flac', '.ogg', '.m4a'].includes(low) ? 'audio'
            : ['.pdf', '.docx', '.txt', '.md'].includes(low) ? 'document' : 'image';
        let thumbnail: string | undefined;
        if (mediaKind === 'image' && info.isFile() && info.size > 0 && info.size <= 60 * 1024 * 1024 && !linkInfo.isSymbolicLink()) {
          try {
            const thumbImg = nativeImage.createFromPath(filePath);
            if (!thumbImg.isEmpty()) thumbnail = thumbImg.resize({ width: 220 }).toDataURL();
          } catch {}
        }
        results.push({ path: filePath, name: path.basename(filePath), size: info.size, format: ext, mediaKind, thumbnail });
      } catch {
        results.push({ path: filePath, name: path.basename(filePath), size: 0, format: 'FILE', mediaKind: 'image' });
      }
    }
    return results;
  });
  handler('importFiles', (id: string, files: Array<{ path: string; role: Role }>) => store.importFilesBatch(id, files));
  handler('importEvidence', async (id: string, role: Role) => {
    const selection = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'], filters: mediaFilters });
    if (selection.canceled) return { caseRecord: store.getCase(id), saved: [], failed: [] };
    return store.importFilesBatch(id, selection.filePaths.map(filePath => ({ path: filePath, role })));
  });
  handler('importCasePackage', async () => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Import verified case report package (report.json)', properties: ['openFile'], filters: [{ name: 'JSON report', extensions: ['json'] }] });
    if (selection.canceled) return null;
    if (path.basename(selection.filePaths[0]) !== 'report.json') throw new Error('Select report.json next to manifest.json.');
    return store.importPackage(selection.filePaths[0]);
  });
  handler('runs', (id: string) => store.runs(id));
  handler('plan', (id: string, reference?: string, evidenceIds?: string[]) => store.plan(id, reference, 'case', evidenceIds));
  handler('start', (id: string, reference?: string, evidenceIds?: string[], imageOptions?: import('./contracts.js').ImageRunOptions) => store.start(id, reference, 'case', evidenceIds, imageOptions));
  handler('quick', async () => {
    const selection = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: quickMedia });
    return selection.canceled ? null : quick(selection.filePaths[0]);
  });
  handler('cancel', (id: string, run: string) => store.cancel(id, run));
  handler('resume', (id: string, run: string) => store.resume(id, run));
  handler('preview', (id: string, artifact: string) => store.preview(id, artifact));
  handler('review', (id: string, run: string, task: string, note: string) => store.review(id, run, task, note));
  handler('saveFindingReview', (caseId: string, runId: string, input: import('./contracts.js').SaveFindingReviewInput) => {
    if (!input || typeof input !== 'object') {
      throw new Error('Provide a finding review payload.');
    }
    if (typeof input.evidenceId !== 'string' || !input.evidenceId.trim()) {
      throw new Error('Select evidence for the finding review.');
    }
    if (typeof input.findingId !== 'string' || !input.findingId.trim()) {
      throw new Error('Select a finding to review.');
    }
    if (!['confirm', 'reject', 'inconclusive', 'needs_examination'].includes(input.decision)) {
      throw new Error('Select a valid finding review decision.');
    }
    if (typeof input.rationale !== 'string' || !input.rationale.trim() || input.rationale.trim().length > 2000) {
      throw new Error('Enter a review rationale up to 2,000 characters.');
    }
    const hasOperationEvidence = Boolean(
      (typeof input.taskId === 'string' && input.taskId.trim()) ||
      (typeof input.artifactId === 'string' && input.artifactId.trim()) ||
      (typeof input.regionId === 'string' && input.regionId.trim()) ||
      (typeof input.referenceId === 'string' && input.referenceId.trim()) ||
      (typeof input.sidecarId === 'string' && input.sidecarId.trim()) ||
      (typeof input.sourceUrl === 'string' && input.sourceUrl.trim()),
    );
    if (!hasOperationEvidence) {
      throw new Error('Provide operation-specific evidence (task, artifact, region, reference, sidecar, or source) for the finding review.');
    }
    return store.saveFindingReview(caseId, runId, input);
  });
  handler('exportRun', async (id: string, run: string, include: boolean) => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Choose a parent folder for the report package', properties: ['openDirectory', 'createDirectory'] });
    return selection.canceled ? null : store.exportRun(id, run, selection.filePaths[0], include === true);
  });
  handler('exportPdf', async (id: string, suggestedFilename: string, htmlDocument: string) => {
    store.getCase(id);
    if (typeof htmlDocument !== 'string' || htmlDocument.length > 25_000_000) throw new Error('Invalid report document payload.');
    const safeName = (typeof suggestedFilename === 'string' ? suggestedFilename : 'KalDrishti-Report').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'KalDrishti-Report';
    const saveRes = await dialog.showSaveDialog(window!, {
      title: 'Export Forensic Examination Report PDF',
      defaultPath: safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return null;
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-pdf-'));
    const tempHtml = path.join(tempDir, 'report.html');
    let pdfWindow: BrowserWindow | undefined;
    try {
      await writeFile(tempHtml, htmlDocument, 'utf8');
      pdfWindow = new BrowserWindow({
        show: false,
        width: 980,
        height: 1280,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
      });
      await pdfWindow.loadFile(tempHtml);
      const pdfBytes = await pdfWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
      });
      await writeFile(saveRes.filePath, pdfBytes);
      return saveRes.filePath;
    } finally {
      pdfWindow?.destroy();
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });
  handler('openLegacy', async () => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Open a verified package report.json', properties: ['openFile'], filters: [{ name: 'JSON report', extensions: ['json'] }] });
    if (selection.canceled) return null;
    if (path.basename(selection.filePaths[0]) !== 'report.json') throw new Error('Select report.json next to manifest.json.');
    return verifyLegacy(selection.filePaths[0]);
  });
  handler('settings', () => store.settings());
  handler('ready', () => profileStatuses(store.settings()));
  handler('setGpu', (useGpu: boolean) => {
    const next = store.saveSettings({ useGpu: useGpu === true });
    if (meetingBridge && meetingBridge.state().status !== 'stopped') {
      meetingBridge.setSensitivity(store.meetingConfig().sensitivity, next.useGpu);
    }
    return next;
  });
  handler('choose', async (kind: 'pack' | 'python' | 'trust') => {
    if (kind !== 'pack' && kind !== 'python' && kind !== 'trust') throw new Error('Unknown setting.');
    const selection = await dialog.showOpenDialog(window!, {
      properties: ['openFile'], filters: [{ name: kind === 'pack' ? 'Model library manifest' : kind === 'trust' ? 'PEM trust anchors' : 'Python executable', extensions: [kind === 'pack' ? 'json' : kind === 'trust' ? 'pem' : 'exe'] }],
    });
    if (selection.canceled) return store.settings();
    const confirm = await dialog.showMessageBox(window!, {
      type: 'question', message: 'Use this local dependency?',
      detail: kind === 'trust' ? 'This trust list changes which credential signers are considered trusted.' : 'Model libraries and Python runtimes can execute code on this PC. Select files from a source you trust.',
      buttons: ['Cancel', 'Use selection'], defaultId: 0, cancelId: 0,
    });
    if (confirm.response !== 1) return store.settings();
    const file = selection.filePaths[0];
    if (kind === 'pack') readProfiles(file);
    return store.saveSettings(kind === 'pack' ? { packPath: file } : kind === 'trust' ? { trustAnchors: file } : { python: file });
  });
  handler('handoff', () => { const event = pending; pending = null; return event; });
  handler('metrics', () => sampleMetrics());
  handler('meetingState', () => buildMeetingState());
  handler('setMeetingBridge', async (enabled: boolean, port?: number) => {
    if (enabled === true) {
      const currentConfig = store.meetingConfig();
      const targetPort = port !== undefined ? normalizeBridgePort(port, currentConfig.port) : currentConfig.port;
      let candidateToken: string | undefined;
      let candidateEncrypted: Buffer | undefined;
      let tokenHash = loadMeetingTokenHash(store, decryptMeetingSecret);
      if (!tokenHash) {
        candidateToken = randomBytes(32).toString('base64url');
        candidateEncrypted = encryptMeetingSecret(candidateToken);
        tokenHash = hashMeetingToken(candidateToken);
      }
      try {
        const boundPort = await meetingBridge!.start(targetPort, tokenHash, currentConfig.sensitivity, store.settings().useGpu);
        if (candidateEncrypted !== undefined) {
          store.saveSecret(MEETING_TOKEN_SECRET_KEY, candidateEncrypted);
        }
        store.saveMeetingConfig({ enabled: true, port: boundPort });
        lastMeetingNote = undefined;
        emitMeetingState();
        return { state: buildMeetingState(), ...(candidateToken !== undefined ? { token: candidateToken } : {}) };
      } catch (error) {
        lastMeetingNote = sanitizeMeetingError(error);
        emitMeetingState();
        throw error;
      }
    }
    store.saveMeetingConfig({ enabled: false, ...(port !== undefined ? { port } : {}) });
    lastMeetingNote = undefined;
    await meetingBridge?.stop();
    emitMeetingState();
    return { state: buildMeetingState() };
  });
  handler('rotateMeetingToken', () => {
    const token = rotateBridgeToken(store, encryptMeetingSecret, meetingBridge);
    emitMeetingState();
    return { state: buildMeetingState(), token };
  });
  handler('revokeMeetingBridge', async () => {
    await revokeBridgeToken(store, meetingBridge);
    store.saveMeetingConfig({ enabled: false });
    lastMeetingNote = undefined;
    emitMeetingState();
    return buildMeetingState();
  });
  handler('setMeetingConfig', async (patch: Partial<MeetingBridgeConfig>) => {
    const prev = store.meetingConfig();
    const { enabled: _ignoredEnabled, ...safePatch } = patch && typeof patch === 'object' ? patch : {};
    const next = store.saveMeetingConfig(safePatch);
    if (meetingBridge && meetingBridge.state().status !== 'stopped') {
      if (next.port !== prev.port) {
        const tokenHash = loadMeetingTokenHash(store, decryptMeetingSecret);
        if (tokenHash) {
          try {
            await meetingBridge.start(next.port, tokenHash, next.sensitivity, store.settings().useGpu);
            lastMeetingNote = undefined;
          } catch (error) {
            lastMeetingNote = sanitizeMeetingError(error);
            store.saveMeetingConfig({ enabled: false });
            emitMeetingState();
            throw error;
          }
        }
      } else if (next.sensitivity !== prev.sensitivity) {
        meetingBridge.setSensitivity(next.sensitivity, store.settings().useGpu);
      }
    }
    emitMeetingState();
    return next;
  });
  handler('saveMeetingAlert', (caseId: string, alert: MeetingAlertPayload) => store.saveMeetingAlert(caseId, alert));
  handler('meetingAlerts', (caseId: string, evidenceId?: string) => store.listMeetingAlerts(caseId, evidenceId));
  handler('dismissMeetingAlert', (alertId: string) => {
    if (typeof alertId !== 'string' || !alertId.trim()) throw new Error('Alert identifier is required.');
    const match = meetingBridge?.state().recentAlerts.find(item => item.alertId === alertId);
    if (match && meetingBridge) {
      meetingBridge.dismissAlert(match.sessionId, match.targetId, match.category);
    }
    return buildMeetingState();
  });
}

const bootIntent = parseArguments(process.argv);
if (!app.requestSingleInstanceLock({ intent: bootIntent || null })) app.quit();
else {
  app.on('second-instance', (_, argv, _directory, additionalData) => {
    const added = (additionalData as { intent?: Intent } | null)?.intent;
    const validFile = added && 'file' in added && ['case', 'quick'].includes(added.mode) && typeof added.file === 'string' && path.isAbsolute(added.file);
    const validBrowser = added && 'id' in added && ['browser-submit', 'browser-open'].includes(added.mode) && typeof added.id === 'string' && browserId.test(added.id);
    const intent = validFile || validBrowser ? added : parseArguments(argv);
    if (store && browserImages) {
      if (!intent || 'file' in intent) show();
      if (intent) void launchImage(intent).catch(console.error);
    }
    else if (intent) launches.push(intent);
  });
  app.on('before-quit', event => {
    quitting = true;
    store?.stop();
    void browserImages?.close();
    tray?.destroy();
    tray = undefined;
    if (meetingBridge && !bridgeShutdownDone) {
      event.preventDefault();
      if (!bridgeShutdownPromise) {
        bridgeShutdownPromise = meetingBridge
          .stop()
          .catch(() => {})
          .finally(() => {
            bridgeShutdownDone = true;
            bridgeShutdownPromise = null;
            app.quit();
          });
      }
    }
  });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
  void app.whenReady().then(async () => {
    const source = app.isPackaged ? process.resourcesPath : root;
    const runtime = path.join(source, 'runtime', 'python.exe');
    const pythonPath = existsSync(runtime) ? runtime : 'py';
    store = new Workspace(path.join(data, 'workspace'), path.join(source, 'worker', 'analyze.py'), pythonPath, publish);
    meetingBridge = new MeetingBridgeService({
      pythonPath,
      workerScript: path.join(source, 'worker', 'meeting_triage.py'),
      onState: () => emitMeetingState(),
      onAlert: alert => emitMeetingAlert(alert),
      onSaveRequest: handleMeetingSaveRequest,
    });
    protocol.handle('kaldrishti-media', async request => {
      try {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response('Method not allowed', { status: 405, headers: { 'X-Content-Type-Options': 'nosniff' } });
        }
        const parsed = new URL(request.url);
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parsed.hostname !== 'case' || parts.length !== 2) {
          return new Response('Not found', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });
        }
        const { file, mime, size } = await store.mediaLocation(parts[0], parts[1]);
        const range = request.headers.get('range');
        if (range !== null) {
          const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
          let start = 0;
          let end = size - 1;
          let validRange = false;
          if (m && size > 0 && (m[1] !== '' || m[2] !== '')) {
            if (m[1] === '') {
              const suffix = Number(m[2]);
              if (Number.isInteger(suffix) && suffix > 0) {
                start = Math.max(0, size - suffix);
                end = size - 1;
                validRange = start <= end;
              }
            } else {
              start = Number(m[1]);
              end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
              validRange = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < size && end >= start;
            }
          }
          if (!validRange) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' },
            });
          }
          const body = request.method === 'HEAD' ? null : (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream);
          return new Response(body, {
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(end - start + 1),
              'Content-Type': mime,
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
        const body = request.method === 'HEAD' ? null : (Readable.toWeb(createReadStream(file)) as ReadableStream);
        return new Response(body, {
          status: 200,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(size), 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff' },
        });
      } catch {
        return new Response('Media unavailable', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });
      }
    });
    const imageService = new BrowserImages(path.join(data, 'browser-images'), store, handoff);
    await imageService.start();
    browserImages = imageService;
    register();
    if (bootIntent?.mode !== 'browser-submit' && bootIntent?.mode !== 'browser-open') show();
    const bootMeeting = store.meetingConfig();
    if (bootMeeting.enabled) {
      const tokenHash = loadMeetingTokenHash(store, decryptMeetingSecret);
      if (tokenHash) {
        void meetingBridge.start(bootMeeting.port, tokenHash, bootMeeting.sensitivity, store.settings().useGpu)
          .then(() => {
            lastMeetingNote = undefined;
            emitMeetingState();
          })
          .catch(error => {
            lastMeetingNote = sanitizeMeetingError(error);
            store.saveMeetingConfig({ enabled: false });
            emitMeetingState();
          });
      } else {
        lastMeetingNote = 'Pairing token unavailable; bridge remained stopped.';
        store.saveMeetingConfig({ enabled: false });
        emitMeetingState();
      }
    }
    if (!process.env.KALDRISHTI_NO_TRAY) {
      const trayImage = existsSync(trayIconPath) ? nativeImage.createFromPath(trayIconPath) : appIcon;
      tray = new Tray(trayImage);
      tray.setToolTip('KalDrishti');
      tray.on('double-click', show);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open KalDrishti', click: show },
        { label: 'Quick analysis…', click: () => { show(); window?.webContents.send('workspace:handoff-event', { mode: 'pick-quick' }); } },
        { type: 'separator' }, { label: 'Quit', click: () => app.quit() },
      ]));
    }
    void browserImages.recover().catch(console.error);
    if (bootIntent) void launchImage(bootIntent).catch(console.error);
    for (const intent of launches.splice(0)) void launchImage(intent).catch(console.error);
  }).catch(error => { dialog.showErrorBox('KalDrishti could not start', String(error)); app.quit(); });
}
