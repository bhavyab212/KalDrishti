import { selectImageChecks, imageFocusOptions, imageFindingsHtml } from './image-routing.js';
import { browserAcquisition } from './browser-images.js';
import type { BrowserAcquisition } from './contracts.js';
import { assessImage, imageAssessmentHtml, redactImageAssessment } from './examination.js';
import { reviewImage } from './image-scene.js';
import { readGpuMemory, fitsGpuPair, imageValidation } from './image-gpu.js';
import type { ImageRunOptions, ImageRoute } from './contracts.js';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type {
  Artifact, BatchImportFailedItem, BatchImportResult, BatchImportSavedItem,
  CaseMetadataInput, CaseNote, CaseRecord, Check, Evidence, FindingReview, KeyFrameInfo,
  MediaKind, MeetingAlertCategory, MeetingAlertPayload, MeetingAlertSeverity,
  MeetingBridgeConfig, MeetingPlatform, MeetingSensitivity,
  NormalizedBox, PackageImportResult, PlanRow, Role, Run,
  SaveFindingReviewInput, SavedMeetingAlertRecord, SearchResult, Settings, SidecarCheck, Task, TaskLiveStage
} from './contracts.js';
import { checkLabels } from './contracts.js';
import { imageBenchmarkChecks, runImageBenchmark } from './image-benchmark.js';
import { checksForMedia, combineSynthesis, comparedFaces, evaluateCheckCompatibility, models, quickChecks, techniques } from './analysis-catalog.js';
import { profileStatuses, sha256, WorkerClient, type WorkerReply } from './worker-client.js';
import { credentialRows } from './credential-attribution.js';
import { validateCredentials } from './c2pa-service.js';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const now = () => new Date().toISOString();
const readId = (value: string) => {
  if (!uuid.test(value)) throw new Error('Invalid case or run identifier.');
  return value;
};
const retryable = ['failed', 'unavailable', 'cancelled', 'interrupted'];
const maximumFileBytes = 250 * 1024 * 1024;
const maximumImageBytes = 60 * 1024 * 1024;
const defaultMeetingPort = 47832;
const maxMeetingFrameBytes = 512 * 1024;
const defaultMeetingCaveat = 'Triage indicator on compressed meeting stream — verify before acting.';
const meetingSensitivities = new Set<MeetingSensitivity>(['conservative', 'balanced', 'strict']);
const meetingPlatforms = new Set<MeetingPlatform>(['google_meet', 'zoom_web', 'generic']);
const meetingAlertSeverities = new Set<MeetingAlertSeverity>(['attention', 'high']);
const meetingAlertCategories = new Set<MeetingAlertCategory>(['face_swap', 'person_swap', 'multiple_faces', 'replay_loop', 'off_screen_gaze']);
function normalizeMeetingPort(port: unknown, fallback = defaultMeetingPort): number {
  if (typeof port !== 'number' || !Number.isFinite(port)) return fallback;
  return Math.min(65535, Math.max(1024, Math.trunc(port)));
}
const clamp01 = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
function normalizeNormalizedBox(box: NormalizedBox | undefined): NormalizedBox {
  return {
    x: clamp01(box?.x),
    y: clamp01(box?.y),
    w: clamp01(box?.w),
    h: clamp01(box?.h),
  };
}
const mimeByExt: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska', webm: 'video/webm',
  wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4',
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', md: 'text/markdown',
};
function inferMediaKind(ext: string): MediaKind {
  if (['.mp4', '.mov', '.avi', '.mkv', '.webm'].includes(ext)) return 'video';
  if (['.wav', '.mp3', '.flac', '.ogg', '.m4a'].includes(ext)) return 'audio';
  if (['.pdf', '.docx', '.txt', '.md'].includes(ext)) return 'document';
  return 'image';
}
const supportedExts = new Set(Object.keys(mimeByExt).map(e => '.' + e));

function containedFile(baseDir: string, relativeName: string): string {
  if (typeof relativeName !== 'string' || !relativeName || relativeName.includes('\0') || /[\\:]/.test(relativeName)) {
    throw new Error('Invalid artifact path.');
  }
  const parts = relativeName.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) {
    throw new Error('Invalid artifact path.');
  }
  const realBase = realpathSync(baseDir);
  const candidate = path.join(realBase, ...parts);
  const linkInfo = lstatSync(candidate);
  if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
    throw new Error('Artifact must be a regular non-symlink file.');
  }
  const realTarget = realpathSync(candidate);
  const rel = path.relative(realBase, realTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Artifact path escapes containment.');
  }
  return realTarget;
}

async function sniffMediaFromFile(filePath: string, ext: string): Promise<MediaKind> {
  const handle = await open(filePath, 'r');
  let buf: Buffer;
  try {
    const raw = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(raw, 0, raw.length, 0);
    if (bytesRead === 0) throw new Error('The selected file is empty.');
    buf = raw.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  const headAscii = buf.subarray(0, 64).toString('latin1');
  const headTrimmed = headAscii.trimStart().toLowerCase();
  if ((buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) || (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46)) {
    throw new Error('Executable files are not supported as forensic evidence.');
  }
  if (headTrimmed.startsWith('<!doctype') || headTrimmed.startsWith('<html') || headTrimmed.startsWith('<script')) {
    throw new Error('HTML or script files are not supported as forensic evidence.');
  }

  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  const isRiff = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
  const riffType = isRiff ? buf.subarray(8, 12).toString('ascii') : '';
  const isWebp = isRiff && riffType === 'WEBP';
  const isWave = isRiff && riffType === 'WAVE';
  const isAvi = isRiff && (riffType === 'AVI ' || riffType === 'AVIX');
  const isFtyp = buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  const ftypBrand = isFtyp ? buf.subarray(8, 12).toString('ascii').toUpperCase() : '';
  const isM4a = isFtyp && ftypBrand.startsWith('M4A');
  const isMp4Mov = isFtyp && !isM4a;
  const isMkvWebm = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  const isMp3 = (buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3') || (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  const isFlac = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'fLaC';
  const isOgg = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS';
  const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

  let sniffed: MediaKind | undefined;
  if (isJpeg || isPng || isWebp) sniffed = 'image';
  else if (isAvi || isMkvWebm || isMp4Mov) sniffed = 'video';
  else if (isWave || isMp3 || isFlac || isOgg || isM4a) sniffed = 'audio';
  else if (isPdf || isZip) sniffed = 'document';

  if (ext) {
    if (!supportedExts.has(ext)) {
      throw new Error('File header does not match the selected format or is unsupported.');
    }
    if ((ext === '.jpg' || ext === '.jpeg') && !isJpeg) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.png' && !isPng) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.webp' && !isWebp) throw new Error('File header does not match the selected format or is unsupported.');
    if ((ext === '.mp4' || ext === '.mov') && !isFtyp) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.avi' && !isAvi) throw new Error('File header does not match the selected format or is unsupported.');
    if ((ext === '.mkv' || ext === '.webm') && !isMkvWebm) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.wav' && !isWave) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.mp3' && !isMp3) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.flac' && !isFlac) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.ogg' && !isOgg) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.m4a' && !isFtyp) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.pdf' && !isPdf) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.docx' && !isZip) throw new Error('File header does not match the selected format or is unsupported.');
    if (ext === '.txt' || ext === '.md') {
      if (sniffed || buf.includes(0)) throw new Error('File header does not match the selected format or is unsupported.');
      // Trim up to 3 trailing UTF-8 continuation bytes in case the 4096-byte sample cut mid-character.
      let end = buf.length;
      if (end === 4096) {
        while (end > 0 && (buf[end - 1] & 0xc0) === 0x80) end -= 1;
        if (end > 0 && (buf[end - 1] & 0x80) !== 0) end -= 1;
      }
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, end));
      } catch {
        throw new Error('File header does not match the selected format or is unsupported.');
      }
      return 'document';
    }
    return inferMediaKind(ext);
  }

  if (!sniffed) throw new Error('File header does not match the selected format or is unsupported.');
  return sniffed;
}
const safeText = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export class Workspace {
  private readonly db: DatabaseSync;
  private active?: { id: string; controller: AbortController };

  constructor(public readonly storage: string, private readonly workerScript: string, private readonly defaultPython = 'py',
    private readonly publish: (run: Run) => void = () => {}) {
    mkdirSync(storage, { recursive: true });
    this.db = new DatabaseSync(path.join(storage, 'workspace.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK (id=1), data TEXT NOT NULL);');
    this.db.exec('CREATE TABLE IF NOT EXISTS integration_secrets(provider TEXT PRIMARY KEY, encrypted BLOB NOT NULL); CREATE TABLE IF NOT EXISTS source_searches(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), evidence_id TEXT NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sidecar_checks(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), evidence_id TEXT NOT NULL, data TEXT NOT NULL);');
    this.migrate();
    for (const { data } of this.db.prepare('SELECT data FROM runs').all()) {
      const run = JSON.parse(data as string) as Run;
      if (run.state !== 'running') continue;
      const unfinished = run.tasks.filter(item => item.state === 'running' || item.state === 'queued');
      if (unfinished.length > 0) {
        for (const task of unfinished) {
          this.event(run, task, 'interrupted');
        }
        run.state = 'interrupted';
      } else {
        run.state = run.tasks.every(t => ['completed', 'inconclusive', 'inapplicable'].includes(t.state)) ? 'complete' : 'partial';
      }
      run.completedAt ||= now();
      run.observedEtaSec = null;
      this.saveRun(run, false);
    }
  }

  private migrate() {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    const version = versionRow?.user_version ?? 0;
    if (version >= 3) return;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      if (version < 2) {
        const allRuns = this.db.prepare('SELECT data FROM runs').all().map(r => JSON.parse(r.data as string) as Run)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const updateCase = this.db.prepare('UPDATE cases SET data=? WHERE id=?');
        for (const row of this.db.prepare('SELECT id, data FROM cases').all()) {
          const record = JSON.parse(row.data as string) as CaseRecord;
          let changed = false;
          if (!record.code?.trim()) {
            record.code = `KD-CASE-${record.id.slice(0, 8).toUpperCase()}`;
            changed = true;
          }
          if (!record.priority) { record.priority = 'medium'; changed = true; }
          if (!record.category) { record.category = 'General Forensics'; changed = true; }
          if (!record.team?.length) { record.team = [{ name: 'KalDrishti Examiner', role: 'Owner' }]; changed = true; }
          if (!Array.isArray(record.notes)) { record.notes = []; changed = true; }
          if (!record.status) { record.status = 'active'; changed = true; }
          if (!record.reportDraftsByRun || typeof record.reportDraftsByRun !== 'object') {
            record.reportDraftsByRun = {};
            changed = true;
          }
          if (record.reportDraft && Object.keys(record.reportDraftsByRun).length === 0) {
            const caseRuns = allRuns.filter(r => r.caseId === record.id);
            const targetRun = caseRuns.find(r => r.mode === 'case') || caseRuns[0];
            if (targetRun) {
              record.reportDraftsByRun[targetRun.id] = record.reportDraft;
              changed = true;
            }
          }
          for (const ev of record.evidence || []) {
            if (!ev.mediaKind) {
              ev.mediaKind = inferMediaKind(path.extname(ev.name).toLowerCase());
              changed = true;
            }
          }
          if (changed) {
            updateCase.run(JSON.stringify(record), record.id);
          }
        }
      }
      if (version < 3) {
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS meeting_triage_alerts(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), evidence_id TEXT NOT NULL, data TEXT NOT NULL);' +
          'CREATE TABLE IF NOT EXISTS meeting_config(id INTEGER PRIMARY KEY CHECK (id=1), data TEXT NOT NULL);'
        );
      }
      this.db.exec('PRAGMA user_version = 3; COMMIT;');
    } catch (error) {
      try { this.db.exec('ROLLBACK;'); } catch {}
      throw error;
    }
  }

  settings(): Settings {
    const row = this.db.prepare('SELECT data FROM settings WHERE id=1').get();
    const saved = JSON.parse((row?.data as string) || '{}') as Partial<Settings>;
    const envPack = process.env.KALDRISHTI_MODEL_LIBRARY;
    return {
      python: this.defaultPython,
      useGpu: true,
      ...saved,
      packPath: envPack !== undefined ? envPack : (saved.packPath || ''),
      storage: this.storage,
    };
  }

  saveSettings(change: Partial<Settings>) {
    if (this.active) throw new Error('Settings can be changed after the running analysis finishes.');
    const next = { ...this.settings(), ...change, storage: this.storage };
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (1, ?)').run(JSON.stringify(next));
    return next;
  }

  meetingConfig(): MeetingBridgeConfig {
    const row = this.db.prepare('SELECT data FROM meeting_config WHERE id=1').get();
    const saved = JSON.parse((row?.data as string) || '{}') as Partial<MeetingBridgeConfig>;
    const sensitivity: MeetingSensitivity = meetingSensitivities.has(saved.sensitivity as MeetingSensitivity)
      ? (saved.sensitivity as MeetingSensitivity)
      : 'balanced';
    const config: MeetingBridgeConfig = {
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : false,
      port: normalizeMeetingPort(saved.port, defaultMeetingPort),
      sensitivity,
    };
    if (typeof saved.defaultCaseId === 'string' && uuid.test(saved.defaultCaseId)) {
      config.defaultCaseId = saved.defaultCaseId;
    }
    return config;
  }

  saveMeetingConfig(patch: Partial<MeetingBridgeConfig>): MeetingBridgeConfig {
    const current = this.meetingConfig();
    const nextSensitivity: MeetingSensitivity = patch.sensitivity && meetingSensitivities.has(patch.sensitivity)
      ? patch.sensitivity
      : current.sensitivity;
    const next: MeetingBridgeConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      port: patch.port !== undefined ? normalizeMeetingPort(patch.port, current.port) : current.port,
      sensitivity: nextSensitivity,
    };
    if ('defaultCaseId' in patch) {
      if (patch.defaultCaseId) {
        next.defaultCaseId = readId(patch.defaultCaseId);
      }
    } else if (current.defaultCaseId) {
      next.defaultCaseId = current.defaultCaseId;
    }
    this.db.prepare('INSERT OR REPLACE INTO meeting_config VALUES (1, ?)').run(JSON.stringify(next));
    return next;
  }

  async saveMeetingAlert(caseId: string, alert: MeetingAlertPayload): Promise<{ evidence: Evidence; record: SavedMeetingAlertRecord }> {
    readId(caseId);
    this.getCase(caseId);
    if (!alert || typeof alert !== 'object') {
      throw new Error('Meeting alert payload is required.');
    }
    if (!meetingPlatforms.has(alert.platform)) {
      throw new Error('Invalid meeting platform.');
    }
    if (!meetingAlertSeverities.has(alert.severity)) {
      throw new Error('Invalid meeting alert severity.');
    }
    if (!meetingAlertCategories.has(alert.category)) {
      throw new Error('Invalid meeting alert category.');
    }
    if (alert.caveat !== undefined && typeof alert.caveat !== 'string') {
      throw new Error('Invalid meeting alert caveat.');
    }
    const caveat = typeof alert.caveat === 'string' && alert.caveat.trim()
      ? alert.caveat.trim()
      : defaultMeetingCaveat;
    if (typeof alert.frameJpegBase64 !== 'string') {
      throw new Error('Meeting alert frame must be a valid JPEG.');
    }
    const rawBase64 = alert.frameJpegBase64.replace(/\s+/g, '');
    if (!rawBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64)) {
      throw new Error('Meeting alert frame must be a valid JPEG.');
    }
    const bytes = Buffer.from(rawBase64, 'base64');
    if (bytes.length === 0) {
      throw new Error('Meeting alert frame must be a valid JPEG.');
    }
    if (bytes.length > maxMeetingFrameBytes) {
      throw new Error('Meeting alert frame exceeds the 512 KB limit.');
    }
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new Error('Meeting alert frame must be a valid JPEG.');
    }

    const frameSha256 = createHash('sha256').update(bytes).digest('hex');
    const stagingDir = path.join(this.storage, '.staging-meeting-frames', randomUUID());
    const safeSlug = String(alert.participantLabel || alert.targetId || 'frame')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'frame';
    const stamp = Number.isFinite(alert.timestampMs) ? Math.trunc(alert.timestampMs) : Date.now();
    const tempFile = path.join(stagingDir, `meeting-${safeSlug}-${stamp}.jpg`);

    await mkdir(stagingDir, { recursive: true });
    try {
      await writeFile(tempFile, bytes);
      const updatedCase = await this.add(caseId, tempFile, 'questioned');
      const evidence =
        updatedCase.evidence.find(item => item.sha256 === frameSha256 && item.role === 'questioned')
        || updatedCase.evidence.find(item => item.sha256 === frameSha256);
      if (!evidence) {
        throw new Error('Saved meeting alert evidence could not be located.');
      }
      const record: SavedMeetingAlertRecord = {
        id: randomUUID(),
        caseId,
        evidenceId: evidence.id,
        savedAt: now(),
        alertId: String(alert.alertId || randomUUID()),
        sessionId: String(alert.sessionId || ''),
        targetId: String(alert.targetId || ''),
        participantLabel: String(alert.participantLabel || 'Unknown participant'),
        platform: alert.platform,
        timestampMs: stamp,
        severity: alert.severity,
        category: alert.category,
        reason: String(alert.reason || ''),
        caveat,
        regionBox: normalizeNormalizedBox(alert.regionBox),
        modelVersions: alert.modelVersions && typeof alert.modelVersions === 'object' ? { ...alert.modelVersions } : {},
        sensitivity: meetingSensitivities.has(alert.sensitivity) ? alert.sensitivity : 'balanced',
      };
      this.db.prepare('INSERT INTO meeting_triage_alerts VALUES (?, ?, ?, ?)').run(
        record.id,
        caseId,
        evidence.id,
        JSON.stringify(record),
      );
      return { evidence, record };
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  listMeetingAlerts(caseId: string, evidenceId?: string): SavedMeetingAlertRecord[] {
    this.getCase(caseId);
    if (evidenceId !== undefined) {
      return this.db
        .prepare('SELECT data FROM meeting_triage_alerts WHERE case_id=? AND evidence_id=? ORDER BY rowid DESC')
        .all(caseId, readId(evidenceId))
        .map(row => JSON.parse(row.data as string) as SavedMeetingAlertRecord);
    }
    return this.db
      .prepare('SELECT data FROM meeting_triage_alerts WHERE case_id=? ORDER BY rowid DESC')
      .all(caseId)
      .map(row => JSON.parse(row.data as string) as SavedMeetingAlertRecord);
  }

  cases(): CaseRecord[] {
    return this.db.prepare('SELECT data FROM cases').all().map(row => JSON.parse(row.data as string) as CaseRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  history(): Run[] {
    return this.db.prepare('SELECT data FROM runs').all().map(row => JSON.parse(row.data as string) as Run)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  overview() {
    const cases = this.cases();
    return { cases, evidence: cases.flatMap(record => record.evidence.map(item => ({ ...item, caseId: record.id, caseTitle: record.title }))), runs: this.history() };
  }

  saveSecret(provider: string, secret: Buffer) {
    this.db.prepare('INSERT OR REPLACE INTO integration_secrets VALUES (?, ?)').run(provider, secret);
  }
  secret(provider: string): Buffer | undefined {
    const row = this.db.prepare('SELECT encrypted FROM integration_secrets WHERE provider=?').get(provider);
    return row ? Buffer.from(row.encrypted as Uint8Array) : undefined;
  }
  deleteSecret(provider: string) {
    this.db.prepare('DELETE FROM integration_secrets WHERE provider=?').run(provider);
  }
  async evidenceBytes(caseId: string, evidenceId: string): Promise<Buffer> {
    const evidence = this.getCase(caseId).evidence.find(item => item.id === evidenceId);
    if (!evidence) throw new Error('Evidence could not be found.');
    return readFile(await this.checkedEvidence(caseId, evidence));
  }
  saveSearch(caseId: string, evidenceId: string, result: SearchResult): SearchResult {
    if (!this.getCase(caseId).evidence.some(item => item.id === evidenceId)) throw new Error('Evidence could not be found.');
    const stored = { ...result, id: randomUUID() };
    this.db.prepare('INSERT INTO source_searches VALUES (?, ?, ?, ?)').run(stored.id, caseId, evidenceId, JSON.stringify(stored));
    return stored;
  }
  listSearches(caseId: string, evidenceId: string): SearchResult[] {
    if (!this.getCase(caseId).evidence.some(item => item.id === evidenceId)) throw new Error('Evidence could not be found.');
    return this.db.prepare('SELECT data FROM source_searches WHERE case_id=? AND evidence_id=? ORDER BY rowid DESC').all(caseId, evidenceId)
      .map(row => JSON.parse(row.data as string));
  }
  linkSource(caseId: string, evidenceId: string, searchId: string, url: string, referenceId: string, comparisonTaskId?: string): SearchResult {
    if (!this.getCase(caseId).evidence.some(item => item.id === referenceId && item.role === 'reference')) throw new Error('Select a reference in this case.');
    const row = this.db.prepare('SELECT data FROM source_searches WHERE id=? AND case_id=? AND evidence_id=?').get(readId(searchId), readId(caseId), readId(evidenceId));
    if (!row) throw new Error('Search could not be found.');
    const result = JSON.parse(row.data as string) as SearchResult;
    const candidate = result.candidates.find(item => item.url === url);
    if (!candidate) throw new Error('Candidate could not be found.');
    if (comparisonTaskId && !this.runs(caseId).some(run => run.tasks.some(task => task.id === comparisonTaskId && task.evidenceId === evidenceId && task.referenceId === referenceId && task.check === 'compare'))) throw new Error('The selected comparison does not match these images.');
    candidate.referenceId = referenceId;
    candidate.comparisonTaskId = comparisonTaskId;
    this.db.prepare('UPDATE source_searches SET data=? WHERE id=?').run(JSON.stringify(result), searchId);
    return result;
  }
  sidecarChecks(caseId: string, evidenceId: string): SidecarCheck[] {
    if (!this.getCase(caseId).evidence.some(item => item.id === evidenceId)) throw new Error('Evidence could not be found.');
    return this.db.prepare('SELECT data FROM sidecar_checks WHERE case_id=? AND evidence_id=? ORDER BY rowid DESC').all(caseId, evidenceId).map(row => JSON.parse(row.data as string));
  }
  async inspectEvidenceCredentials(caseId: string, evidenceId: string) {
    const evidence = this.getCase(caseId).evidence.find(item => item.id === evidenceId);
    if (!evidence) throw new Error('Evidence could not be found.');
    const original = await this.checkedEvidence(caseId, evidence);
    const trust = this.settings().trustAnchors;
    return validateCredentials(original, evidence.original.mime, undefined, trust ? await readFile(trust, 'utf8') : undefined);
  }
  async validateSidecar(caseId: string, evidenceId: string, source: string): Promise<SidecarCheck> {
    const evidence = this.getCase(caseId).evidence.find(item => item.id === evidenceId);
    if (!evidence) throw new Error('Evidence could not be found.');
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('Choose a valid C2PA sidecar path.');
    const linkInfo = await lstat(source);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) throw new Error('Symlink sidecar files are not supported.');
    const canonicalSource = await realpath(source);
    const info = await stat(canonicalSource);
    if (!info.isFile() || info.size === 0 || info.size > 10_000_000) throw new Error('Choose a C2PA sidecar under 10 MB.');
    const id = randomUUID();
    const dir = this.directory(caseId, 'sidecars', id);
    await mkdir(dir, { recursive: true });
    try {
      const copy = path.join(dir, 'manifest.c2pa');
      await copyFile(canonicalSource, copy);
      const [sidecarSha256, sourceHash] = await Promise.all([sha256(copy), sha256(canonicalSource)]);
      if (sidecarSha256 !== sourceHash) throw new Error('The sidecar changed during import.');
      const trust = this.settings().trustAnchors;
      const trustPem = trust ? await readFile(trust, 'utf8') : undefined;
      const result = await validateCredentials(await this.checkedEvidence(caseId, evidence), evidence.original.mime, copy, trustPem);
      const trustPolicy = result.trustPolicy;
      const check = { id, at: now(), sidecarSha256, assetSha256: evidence.sha256, trustPolicy, result };
      this.db.prepare('INSERT INTO sidecar_checks VALUES (?, ?, ?, ?)').run(id, caseId, evidenceId, JSON.stringify(check));
      return check;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  getCase(id: string): CaseRecord {
    const row = this.db.prepare('SELECT data FROM cases WHERE id=?').get(readId(id));
    if (!row) throw new Error('Case could not be found.');
    return JSON.parse(row.data as string);
  }

  private nextCaseCode(): string {
    const year = new Date().getFullYear();
    const prefix = `KD-CASE-${year}-`;
    let maxSeq = 0;
    for (const row of this.db.prepare('SELECT data FROM cases').all()) {
      const rec = JSON.parse(row.data as string) as CaseRecord;
      if (rec.code && rec.code.startsWith(prefix)) {
        const n = Number(rec.code.slice(prefix.length));
        if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
      }
    }
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  }

  create(title: string, meta?: CaseMetadataInput, id: string = randomUUID()): CaseRecord {
    const date = now();
    const record: CaseRecord = {
      ...(meta || {}),
      code: meta?.code?.trim() || this.nextCaseCode(),
      priority: meta?.priority || 'medium',
      category: meta?.category || 'General Forensics',
      team: meta?.team?.length ? meta.team : [{ name: 'KalDrishti Examiner', role: 'Owner' }],
      notes: meta?.notes || [],
      status: meta?.status || 'active',
      reportDraftsByRun: meta?.reportDraftsByRun ? { ...meta.reportDraftsByRun } : {},
      id,
      title: title.trim().slice(0, 140) || 'Untitled investigation',
      createdAt: date,
      updatedAt: date,
      evidence: [],
    };
    this.saveCase(record);
    return record;
  }

  updateCaseMeta(id: string, patch: CaseMetadataInput): CaseRecord {
    const record = this.getCase(id);
    const mergedDrafts = patch.reportDraftsByRun
      ? { ...(record.reportDraftsByRun || {}), ...patch.reportDraftsByRun }
      : record.reportDraftsByRun;
    const updated: CaseRecord = {
      ...record,
      ...patch,
      reportDraftsByRun: mergedDrafts,
      id: record.id,
      createdAt: record.createdAt,
      evidence: record.evidence,
      updatedAt: now(),
    };
    this.saveCase(updated);
    return updated;
  }

  addCaseNote(id: string, text: string, author = 'KalDrishti Examiner', link?: { evidenceId?: string; runId?: string; taskId?: string }): CaseRecord {
    const record = this.getCase(id);
    const clean = text.trim().slice(0, 2000);
    if (!clean) throw new Error('Enter a case note.');
    const parts: string[] = [];
    let linkedEvId: string | undefined;
    let linkedRunId: string | undefined;
    let linkedTaskId: string | undefined;
    if (link?.evidenceId) {
      const ev = record.evidence.find(item => item.id === link.evidenceId);
      if (!ev) throw new Error('Linked evidence could not be found in this case.');
      linkedEvId = ev.id;
      parts.push(ev.name);
    }
    if (link?.runId) {
      const run = this.getRun(id, link.runId);
      linkedRunId = run.id;
      parts.push(`Run ${run.id.slice(0, 8).toUpperCase()}`);
      if (link.taskId) {
        const task = run.tasks.find(t => t.id === link.taskId);
        if (!task) throw new Error('Linked analysis task could not be found in this run.');
        linkedTaskId = task.id;
        parts.push(techniques[task.check].name);
      }
    } else if (link?.taskId) {
      const matchingRun = this.runs(id).find(r => r.tasks.some(t => t.id === link.taskId));
      if (!matchingRun) throw new Error('Linked analysis task could not be found in this case.');
      const task = matchingRun.tasks.find(t => t.id === link.taskId)!;
      linkedRunId = matchingRun.id;
      linkedTaskId = task.id;
      parts.push(`Run ${matchingRun.id.slice(0, 8).toUpperCase()}`);
      parts.push(techniques[task.check].name);
    }
    const note: CaseNote = {
      id: randomUUID(),
      at: now(),
      author,
      text: clean,
      ...(linkedEvId ? { evidenceId: linkedEvId } : {}),
      ...(linkedRunId ? { runId: linkedRunId } : {}),
      ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
      ...(parts.length ? { targetLabel: parts.join(' · ') } : {}),
    };
    const notes = [...(record.notes || []), note];
    return this.updateCaseMeta(id, { notes });
  }

  private saveCase(record: CaseRecord) {
    this.db.prepare('INSERT INTO cases VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(record.id, JSON.stringify(record));
  }

  private directory(caseId: string, ...components: string[]) {
    return path.join(this.storage, 'cases', readId(caseId), ...components);
  }

  linkBrowserImageJob(caseId: string, jobId: string): CaseRecord {
    const record = this.getCase(caseId);
    record.browserImageJobs = [...new Set([...(record.browserImageJobs || []), jobId])];
    this.saveCase(record);
    return record;
  }

  async addDetailed(caseId: string, source: string, role: Role, acquisition?: BrowserAcquisition): Promise<{ caseRecord: CaseRecord; evidence: Evidence; deduplicated: boolean }> {
    if (!['questioned', 'reference'].includes(role)) throw new Error('Choose an evidence role.');
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('Choose a valid local file path.');
    this.getCase(caseId);
    const linkInfo = await lstat(source);
    if (linkInfo.isSymbolicLink()) throw new Error('Symbolic link sources are not supported.');
    if (!linkInfo.isFile()) throw new Error('Choose a regular file.');
    const canonicalSource = await realpath(source);
    const sourceInfo = await stat(canonicalSource);
    if (!sourceInfo.isFile()) throw new Error('Choose a regular file.');
    if (sourceInfo.size === 0) throw new Error('The selected file is empty.');
    const ext = path.extname(canonicalSource).toLowerCase();
    const sniffedKind = await sniffMediaFromFile(canonicalSource, ext);
    const maxAllowed = sniffedKind === 'image' ? maximumImageBytes : maximumFileBytes;
    if (sourceInfo.size > maxAllowed) {
      throw new Error(sniffedKind === 'image' ? 'Choose a still image up to 60 MB.' : 'Choose a file up to 250 MB.');
    }
    const id = randomUUID();
    const dir = this.directory(caseId, 'evidence', id);
    await mkdir(dir, { recursive: true });
    try {
      const temporary = path.join(dir, 'source.partial');
      await copyFile(canonicalSource, temporary);
      const [originalHash, copiedHash, after] = await Promise.all([sha256(canonicalSource), sha256(temporary), stat(canonicalSource)]);
      if (originalHash !== copiedHash || after.size !== sourceInfo.size || after.mtimeMs !== sourceInfo.mtimeMs) throw new Error('The source changed during import. Retry with a stable copy.');
      const metadata = await new WorkerClient(this.workerScript, this.settings()).run('inspect', temporary, dir, undefined, undefined, false, sniffedKind);
      if (metadata.state !== 'completed' || typeof metadata.width !== 'number' || metadata.width <= 0 || typeof metadata.height !== 'number' || metadata.height <= 0 || !metadata.format) {
        throw new Error(metadata.summary || 'Unable to verify media dimensions and format.');
      }
      const record = this.getCase(caseId);
      const existingFirst = record.evidence.find(item => item.sha256 === copiedHash && item.role === role);
      if (existingFirst) {
        await rm(dir, { recursive: true, force: true });
        return { caseRecord: record, evidence: existingFirst, deduplicated: true };
      }
      const mediaMeta = (metadata.metadata || {}) as Record<string, unknown>;
      const resolvedKind = (typeof mediaMeta.mediaKind === 'string' ? mediaMeta.mediaKind : sniffedKind) as MediaKind;
      const cleanExt = ext.replace('.', '') || ({ JPEG: 'jpg', PNG: 'png', WEBP: 'webp' }[metadata.format] || 'bin');
      const originalName = 'original.' + ({ JPEG: 'jpg', PNG: 'png', WEBP: 'webp' }[metadata.format] || cleanExt);
      await rename(temporary, path.join(dir, originalName));
      const originalMime = ({ JPEG: 'image/jpeg', PNG: 'image/png', WEBP: 'image/webp' }[metadata.format] || mimeByExt[cleanExt] || 'application/octet-stream');
      const original: Artifact = { id: randomUUID(), name: originalName, mime: originalMime, sha256: copiedHash, size: sourceInfo.size, kind: 'original' };
      const preview = await this.artifact(dir, 'preview.jpg', 'preview');
      const rawKf = Array.isArray(mediaMeta.keyFrames) ? mediaMeta.keyFrames as Array<{ index: number; timeSec: number; label?: string; pts?: number; file: string }> : [];
      const keyFrames: KeyFrameInfo[] | undefined = rawKf.length ? await Promise.all(rawKf.map(async kf => ({
        index: kf.index,
        timeSec: kf.timeSec,
        label: kf.label,
        ...(typeof kf.pts === 'number' ? { pts: kf.pts } : {}),
        artifact: await this.artifact(dir, kf.file, 'map'),
      }))) : undefined;
      const evidence: Evidence = {
        id, name: path.basename(source), role, mediaKind: resolvedKind, sha256: copiedHash, size: sourceInfo.size, format: metadata.format,
        width: metadata.width, height: metadata.height,
        durationSec: typeof mediaMeta.durationSec === 'number' ? mediaMeta.durationSec : undefined,
        fps: typeof mediaMeta.fps === 'number' ? mediaMeta.fps : undefined,
        frameCount: typeof mediaMeta.frameCount === 'number' ? mediaMeta.frameCount : undefined,
        sampleRate: typeof mediaMeta.sampleRate === 'number' ? mediaMeta.sampleRate : undefined,
        channels: typeof mediaMeta.channels === 'number' ? mediaMeta.channels : undefined,
        pageCount: typeof mediaMeta.pageCount === 'number' ? mediaMeta.pageCount : undefined,
        codec: typeof mediaMeta.codec === 'string' ? mediaMeta.codec : undefined,
        keyFrames,
        preview, original, importedAt: now(),
        ...(acquisition ? { acquisition } : {}),
      };
      // Fetch immediately before the write to preserve imports completed by other requests.
      const latest = this.getCase(caseId);
      const existingLatest = latest.evidence.find(item => item.sha256 === copiedHash && item.role === role);
      if (existingLatest) {
        await rm(dir, { recursive: true, force: true });
        return { caseRecord: latest, evidence: existingLatest, deduplicated: true };
      }
      latest.evidence.push(evidence);
      latest.updatedAt = now();
      this.saveCase(latest);
      return { caseRecord: latest, evidence, deduplicated: false };
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  async add(caseId: string, source: string, role: Role): Promise<CaseRecord> {
    const res = await this.addDetailed(caseId, source, role);
    return res.caseRecord;
  }

  async importFilesBatch(caseId: string, files: Array<{ path: string; role: Role }>): Promise<BatchImportResult> {
    this.getCase(caseId);
    if (!Array.isArray(files)) throw new Error('Provide a list of files to import.');
    const saved: BatchImportSavedItem[] = [];
    const failed: BatchImportFailedItem[] = [];
    for (const entry of files) {
      const filePath = typeof entry?.path === 'string' ? entry.path : '';
      const role: Role = entry?.role === 'reference' ? 'reference' : 'questioned';
      const name = filePath ? path.basename(filePath) : 'unknown';
      try {
        if (!filePath || !path.isAbsolute(filePath)) throw new Error('Choose a valid local file path.');
        if (!['questioned', 'reference'].includes(entry?.role)) throw new Error('Choose an evidence role.');
        const res = await this.addDetailed(caseId, filePath, role);
        saved.push({
          path: filePath,
          name: res.evidence.name,
          role,
          evidenceId: res.evidence.id,
          sha256: res.evidence.sha256,
          mediaKind: res.evidence.mediaKind || inferMediaKind(path.extname(res.evidence.name).toLowerCase()),
          deduplicated: res.deduplicated,
        });
      } catch (error) {
        failed.push({
          path: filePath,
          name,
          role,
          reason: error instanceof Error ? error.message : 'Import failed.',
        });
      }
    }
    return { caseRecord: this.getCase(caseId), saved, failed };
  }

  private async artifact(dir: string, name: string, kind: Artifact['kind']): Promise<Artifact> {
    if (!/^[a-z0-9][a-z0-9-]*\.(jpg|png|npy)$/i.test(name)) throw new Error('Unexpected artifact name.');
    const file = containedFile(dir, name);
    const info = await stat(file);
    if (!info.isFile() || info.size > maximumFileBytes) throw new Error('Invalid artifact.');
    return { id: randomUUID(), name, kind, mime: name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.png') ? 'image/png' : 'application/octet-stream', size: info.size, sha256: await sha256(file) };
  }

  runs(caseId: string): Run[] {
    this.getCase(caseId);
    return this.db.prepare('SELECT data FROM runs WHERE case_id=?').all(caseId).map(row => JSON.parse(row.data as string) as Run)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getRun(caseId: string, runId: string): Run {
    const row = this.db.prepare('SELECT data FROM runs WHERE case_id=? AND id=?').get(readId(caseId), readId(runId));
    if (!row) throw new Error('Run could not be found.');
    return JSON.parse(row.data as string);
  }

  plan(caseId: string, referenceId?: string, mode: Run['mode'] = 'case', evidenceIds?: string[]): PlanRow[] {
    const record = this.getCase(caseId);
    const refItem = referenceId ? record.evidence.find(e => e.id === referenceId && e.role === 'reference') : undefined;
    if (referenceId && !refItem) throw new Error('Select a reference in this case.');
    const refKind = refItem ? (refItem.mediaKind || inferMediaKind(path.extname(refItem.name).toLowerCase())) : undefined;
    const profiles = profileStatuses(this.settings());
    const chosen = new Set(evidenceIds?.length ? evidenceIds : []);
    const candidates = record.evidence.filter(e => e.role === 'questioned' && (!chosen.size || chosen.has(e.id)));
    return candidates.flatMap(e => {
      const kind = e.mediaKind || inferMediaKind(path.extname(e.name).toLowerCase());
      const checks: Check[] = kind === 'image'
        ? ['inspect', 'credentials', 'scene', ...imageBenchmarkChecks(mode), 'synthesis',
          ...(mode === 'case' ? ['tamper' as const, 'generative' as const, 'mvss' as const, 'faces' as const, 'gend' as const, 'sbi' as const] : []),
          ...(mode === 'case' || (refItem && refKind === 'image') ? ['compare' as const] : [])]
        : checksForMedia(kind, mode);
      return checks.map(check => {
        const compat = kind === 'image' && check === 'synthesis'
          ? { readiness: 'ready' as const, status: 'ready' as const, reason: undefined }
          : evaluateCheckCompatibility(check, kind, refKind, !!refItem, refItem?.id === e.id, profiles);
        return {
          check,
          methodId: check,
          evidenceId: e.id,
          evidenceName: e.name,
          mediaKind: kind,
          readiness: compat.readiness,
          status: compat.status,
          reason: compat.reason,
          ...(check === 'compare' && refItem ? { referenceId: refItem.id } : {}),
        };
      });
    });
  }

  start(caseId: string, referenceId?: string, mode: Run['mode'] = 'case', evidenceIds?: string[], imageOptions?: ImageRunOptions, runId: string = randomUUID()): Run {
    if (this.active) throw new Error('An analysis is already running.');
    const plan = this.plan(caseId, referenceId, mode, evidenceIds);
    if (!plan.length) throw new Error('Add a questioned evidence item first.');
    const run: Run = { id: runId, caseId, mode, createdAt: now(), observedEtaSec: null, state: 'running', tasks: [], events: [], reviews: [], findingReviews: [] };
    if (plan.some(row => row.check === 'scene')) {
      const focus = imageOptions?.focus && Object.hasOwn(imageFocusOptions, imageOptions.focus) ? imageOptions.focus : 'automatic';
      const caption = typeof imageOptions?.caption === 'string' ? imageOptions.caption.trim().slice(0, 600) : undefined;
      const previousRunId = typeof imageOptions?.previousRunId === 'string'
        && this.runs(caseId).some(item => item.id === imageOptions.previousRunId && item.mode === 'quick') ? imageOptions.previousRunId : undefined;
      run.imageOptions = { focus, caption, previousRunId };
      run.imagePlanVersion = 2;
      run.imageRoutes = {};
      run.imageReferenceId = referenceId;
      run.sceneReleased = imageValidation(this.settings(), this.workerScript).scene;
    }
    for (const row of plan) {
      if (row.mediaKind === 'image' && ['compare', 'tamper', 'generative', 'mvss', 'faces', 'gend', 'sbi'].includes(row.check)) continue;
      const task: Task = { id: randomUUID(), check: row.check, evidenceId: row.evidenceId, state: 'queued', attempts: 0, reason: row.reason, referenceId: row.check === 'compare' ? referenceId : undefined };
      run.tasks.push(task);
      this.event(run, task, row.readiness === 'ready' ? 'queued' : row.readiness);
    }
    this.saveRun(run);
    this.execute(run);
    return run;
  }

  cancel(caseId: string, runId: string) {
    const run = this.getRun(caseId, runId);
    if (this.active?.id === run.id) this.active.controller.abort();
    return run;
  }

  isAnalysisRunning() { return Boolean(this.active); }

  stop() { this.active?.controller.abort(); }
  close() { this.stop(); this.db.close(); }

  resume(caseId: string, runId: string): Run {
    if (this.active) throw new Error('An analysis is already running.');
    const record = this.getCase(caseId);
    const run = this.getRun(caseId, runId);
    const settings = this.settings();
    const profiles = profileStatuses(settings);
    const tasks = run.tasks.filter(task => {
      if (!retryable.includes(task.state)) return false;
      const ev = record.evidence.find(e => e.id === task.evidenceId);
      if (!ev) return false;
      const evKind = ev.mediaKind || inferMediaKind(path.extname(ev.name).toLowerCase());
      const refItem = task.referenceId ? record.evidence.find(e => e.id === task.referenceId && e.role === 'reference') : undefined;
      const refKind = refItem ? (refItem.mediaKind || inferMediaKind(path.extname(refItem.name).toLowerCase())) : undefined;
      const compat = evKind === 'image' && run.imagePlanVersion === 2 && task.check === 'synthesis'
        ? { readiness: 'ready' as const }
        : evaluateCheckCompatibility(task.check, evKind, refKind, !!refItem, refItem?.id === ev.id, profiles);
      return compat.readiness === 'ready';
    });
    for (const synthesis of run.tasks.filter(task => task.check === 'synthesis' && !tasks.includes(task))) {
      const ev = record.evidence.find(item => item.id === synthesis.evidenceId);
      if (!ev) continue;
      const kind = ev.mediaKind || inferMediaKind(path.extname(ev.name).toLowerCase());
      const currentRecipe = kind === 'image' && run.imagePlanVersion === 2;
      const inputs = currentRecipe ? imageBenchmarkChecks(run.mode) : [...quickChecks, 'detectra', 'commfor', 'dima'];
      if (tasks.some(retry => retry.evidenceId === ev.id && inputs.includes(retry.check)) &&
          (currentRecipe || evaluateCheckCompatibility('synthesis', kind, undefined, false, false, profiles).readiness === 'ready')) {
        tasks.push(synthesis);
      }
    }
    if (!tasks.length) throw new Error('No eligible unfinished checks. Review model readiness or start a new run.');
    for (const task of tasks) {
      delete task.reason;
      delete task.observation;
      delete task.elapsedMs;
      this.event(run, task, 'queued');
    }
    delete run.completedAt;
    run.observedEtaSec = null;
    run.state = 'running';
    this.saveRun(run);
    this.execute(run);
    return run;
  }

  private event(run: Run, task: Task, state: Task['state']) {
    task.state = state;
    run.events.push({ sequence: run.events.length + 1, taskId: task.id, evidenceId: task.evidenceId, at: now(), state });
  }

  private setStage(run: Run, task: Task, stage: TaskLiveStage, detail: string) {
    if (task.state !== 'running') return;
    if (task.liveStage === stage && task.liveDetail === detail) return;
    task.liveStage = stage;
    task.liveDetail = detail;
    const updates = run.liveUpdates || [];
    updates.push({ at: now(), taskId: task.id, check: task.check, stage, detail });
    run.liveUpdates = updates.slice(-60);
    this.saveRun(run);
  }

  private saveRun(run: Run, tell = true) {
    this.db.prepare('INSERT INTO runs VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(run.id, run.caseId, JSON.stringify(run));
    if (tell) this.publish(run);
  }

  private execute(run: Run) {
    const controller = new AbortController();
    this.active = { id: run.id, controller };
    void this.runTasks(run, controller.signal).catch(error => {
      for (const task of run.tasks.filter(t => t.state === 'running' || t.state === 'queued')) {
        task.reason = controller.signal.aborted ? 'Cancelled.' : (error instanceof Error ? error.message : 'Analysis interrupted.');
        this.event(run, task, controller.signal.aborted ? 'cancelled' : 'failed');
      }
      run.state = controller.signal.aborted ? 'cancelled' : 'partial';
      run.completedAt = now();
      run.observedEtaSec = null;
      this.active = undefined;
      this.saveRun(run);
    });
  }

  private updateObservedEta(run: Run) {
    const timed = run.tasks.filter(t => typeof t.elapsedMs === 'number' && t.elapsedMs > 0 && ['completed', 'inconclusive', 'failed'].includes(t.state));
    const remaining = run.tasks.filter(t => t.state === 'queued' || t.state === 'running').length;
    if (timed.length >= 2 && remaining > 0) {
      const meanMs = timed.reduce((sum, t) => sum + (t.elapsedMs || 0), 0) / timed.length;
      run.observedEtaSec = Math.max(1, Math.round((meanMs / 1000) * remaining));
    } else {
      run.observedEtaSec = null;
    }
  }

  private async runTasks(run: Run, signal: AbortSignal) {
    try {
      const record = this.getCase(run.caseId);
      const worker = new WorkerClient(this.workerScript, this.settings());
      const executeTask = async (task: Task, useGpu?: boolean) => {
        if (signal.aborted) {
          task.reason = 'Cancelled.';
          this.event(run, task, 'cancelled');
          return;
        }
        this.event(run, task, 'running');
        task.attempts += 1;
        task.startedAt = now();
        const targetName = record.evidence.find(e => e.id === task.evidenceId)?.name || 'preserved media';
        task.liveStage = 'preparing';
        task.liveDetail = task.check === 'synthesis'
          ? 'Preparing ensemble synthesis aggregation…'
          : task.check === 'credentials'
            ? 'Checking embedded Content Credentials (C2PA)…'
            : task.check === 'scene'
              ? 'Warming local vision-language scene model…'
              : `Initializing ${task.check} check for ${targetName}…`;
        const updates = run.liveUpdates || [];
        updates.push({ at: task.startedAt, taskId: task.id, check: task.check, stage: task.liveStage, detail: task.liveDetail });
        run.liveUpdates = updates.slice(-60);
        this.updateObservedEta(run);
        this.saveRun(run);
        const started = Date.now();
        try {
          const evidence = record.evidence.find(e => e.id === task.evidenceId);
          if (!evidence) throw new Error('Evidence could not be found.');
          const reference = record.evidence.find(e => e.id === task.referenceId);
          const original = await this.checkedEvidence(run.caseId, evidence);
          const referencePath = reference ? await this.checkedEvidence(run.caseId, reference) : undefined;
          const dir = this.taskDir(run, task);
          await mkdir(dir, { recursive: true });
          const trust = this.settings().trustAnchors;
          const trustPem = task.check === 'credentials' && trust ? await readFile(trust, 'utf8') : undefined;
          const imageKind = (evidence.mediaKind || inferMediaKind(path.extname(evidence.name).toLowerCase())) === 'image';
          const routedImage = imageKind && !!run.imagePlanVersion;
          const onStage = (stage: TaskLiveStage, detail: string) => this.setStage(run, task, stage, detail);
          if (task.check === 'credentials') onStage('verifying', 'Validating C2PA manifests against offline trust anchors…');
          if (task.check === 'scene') onStage('inference', 'Running Qwen3-VL scene plausibility evaluation…');
          if (task.check === 'synthesis') onStage('aggregating', 'Combining detector responses & calibrated cutoff…');
          const result: WorkerReply = task.check === 'scene'
            ? await this.reviewScene(run, evidence, record, useGpu ?? this.settings().useGpu, signal)
            : task.check === 'credentials' && evidence.acquisition?.method === 'crop'
            ? { state: 'unavailable', summary: 'Source Content Credentials are unavailable from a browser crop.' }
            : task.check === 'credentials'
            ? await validateCredentials(original, evidence.original.mime, undefined, trustPem).then(value => ({
              state: ['read_error', 'remote_unavailable', 'unsupported'].includes(value.state) ? 'inconclusive' as const : 'completed' as const, summary: value.summary,
              detail: value.limitations.join(' '),
              metadata: { ...value, validator: '@contentauth/c2pa-node 0.12.2' },
            }))
            : task.check === 'synthesis' ? (
              imageKind && run.imagePlanVersion === 2
                ? runImageBenchmark(run.tasks.filter(t => t.evidenceId === task.evidenceId), run.mode)
                : combineSynthesis(run.tasks.filter(t => t.evidenceId === task.evidenceId), run.mode === 'case' && (!routedImage || ['detectra', 'commfor', 'dima'].every(check =>
                    run.tasks.some(t => t.evidenceId === task.evidenceId && t.check === check)))))
            : await worker.run(task.check, original, dir, referencePath, signal, run.mode === 'case', evidence.mediaKind,
              { useGpu, imageRouting: routedImage, imageBenchmark: imageKind && run.imagePlanVersion === 2 }, onStage);
          signal.throwIfAborted();
          delete task.liveStage;
          delete task.liveDetail;
          const { files, state, width, height, format, ...observation } = result;
          const elapsedMs = Date.now() - started;
          task.elapsedMs = elapsedMs;
          if (state === 'completed' || state === 'inconclusive') {
            const artifacts = await Promise.all((files || []).map(item => this.artifact(dir, item.file, item.kind)));
            signal.throwIfAborted();
            const metaDevice = typeof observation.metadata?.device === 'string' ? observation.metadata.device : undefined;
            task.observation = {
              ...observation,
              attempt: task.attempts,
              timingMs: observation.timingMs ?? elapsedMs,
              status: state,
              ...(observation.device || metaDevice ? { device: observation.device || metaDevice } : {}),
              artifacts,
              metadata: { inputSha256: evidence.sha256, referenceSha256: reference?.sha256, ...observation.metadata },
            };
          } else {
            task.reason = result.summary.replace(/[A-Za-z]:[\\/][^\r\n]*/g, '[local path]');
          }
          this.event(run, task, state);
        } catch (error) {
          delete task.liveStage;
          delete task.liveDetail;
          task.elapsedMs = Date.now() - started;
          task.reason = signal.aborted ? 'Cancelled.' : (error instanceof Error ? error.message.replace(/[A-Za-z]:[\\/][^\r\n]*/g, '[local path]') : 'Worker failed.');
          this.event(run, task, signal.aborted ? 'cancelled' : 'failed');
        }
        this.updateObservedEta(run);
        this.saveRun(run);
      };
      if (run.imagePlanVersion) await this.runRoutedImages(run, record, signal, executeTask);
      for (const task of run.tasks.filter(task => task.state === 'queued')) await executeTask(task);
      run.state = signal.aborted ? 'cancelled' : run.tasks.every(t => ['completed', 'inconclusive', 'inapplicable'].includes(t.state)) ? 'complete' : 'partial';
      run.completedAt = now();
      run.observedEtaSec = null;
      const latest = this.getCase(run.caseId);
      this.saveCase({ ...latest, updatedAt: now() });
      this.saveRun(run);
    } finally {
      if (this.active?.id === run.id) this.active = undefined;
    }
  }

  private async reviewScene(run: Run, evidence: Evidence, record: CaseRecord, useGpu: boolean, signal: AbortSignal): Promise<WorkerReply> {
    if (!evidence.preview) return { state: 'unavailable', summary: 'Scene review unavailable. The oriented preview is missing.' };
    const directory = this.directory(record.id, 'evidence', readId(evidence.id));
    const preview = containedFile(directory, evidence.preview.name);
    if (await sha256(preview) !== evidence.preview.sha256) throw new Error('The scene review image failed its hash check.');
    return reviewImage(await readFile(preview), run.imageOptions?.caption || '', useGpu, signal);
  }

  private async runRoutedImages(run: Run, record: CaseRecord, signal: AbortSignal,
    execute: (task: Task, useGpu?: boolean) => Promise<void>) {
    const settings = this.settings();
    const profiles = profileStatuses(settings);
    const gates = imageValidation(settings, this.workerScript);
    const isOom = (task: Task) => task.state === 'failed' && /out of memory|cuda.*alloc/i.test(task.reason || '');
    const retryMemoryFailure = (task: Task, nextDevice: 'GPU' | 'CPU') => {
      task.memoryRetries = [...(task.memoryRetries || []), { attempt: task.attempts,
        reason: task.reason || 'GPU memory allocation failed.', nextDevice }];
      delete task.reason;
      delete task.observation;
      this.event(run, task, 'queued');
      this.saveRun(run);
    };
    const runBatch = async (tasks: Task[], evidence: Evidence, cpu: Task[] = []) => {
      const queue = tasks.filter(task => task.state === 'queued');
      let light = cpu.find(task => task.state === 'queued');
      while (queue.length && !signal.aborted) {
        const memory = settings.useGpu && queue.length > 1 ? await readGpuMemory(signal) : undefined;
        if (signal.aborted) break;
        let admitted: { first: Task; second: Task; estimatedMiB: number } | undefined;
        if (memory) {
          for (const first of queue) {
            for (const second of queue.slice(queue.indexOf(first) + 1)) {
              const limits = gates.pair(memory.uuid, first.check, second.check, evidence.width, evidence.height, run.mode);
              if (!limits || !fitsGpuPair(memory, limits[0], limits[1])) continue;
              admitted = { first, second, estimatedMiB: limits[0] + limits[1] };
              break;
            }
            if (admitted) break;
          }
        }
        const batch = admitted ? [admitted.first, admitted.second] : [queue[0]];
        for (const task of batch) queue.splice(queue.indexOf(task), 1);
        if (admitted && memory) {
          const booking = { gpu: memory.uuid, freeMiB: memory.freeMiB, estimatedMiB: admitted.estimatedMiB };
          admitted.first.gpuBatch = { ...booking, peer: admitted.second.id };
          admitted.second.gpuBatch = { ...booking, peer: admitted.first.id };
        }
        await Promise.allSettled([...batch.map(task => execute(task)), ...(light ? [execute(light, false)] : [])]).then(results => {
          const error = results.find(result => result.status === 'rejected');
          if (error) throw error.reason;
        });
        light = undefined;
        // Wait for the peer's worker to exit before retrying a memory failure.
        for (const task of batch) {
          if (!settings.useGpu || signal.aborted || !isOom(task)) continue;
          if (admitted) { retryMemoryFailure(task, 'GPU'); await execute(task, true); }
          if (!signal.aborted && isOom(task)) { retryMemoryFailure(task, 'CPU'); await execute(task, false); }
        }
      }
      if (light && !signal.aborted) await execute(light, false);
    };

    for (const evidence of record.evidence) {
      if (signal.aborted) break;
      const tasks = run.tasks.filter(task => task.evidenceId === evidence.id);
      if (!tasks.some(task => task.check === 'scene')) continue;
      const inspect = tasks.find(task => task.check === 'inspect')!;
      if (inspect.state === 'queued') await execute(inspect, false);
      if (signal.aborted) break;
      if (inspect.state !== 'completed') {
        for (const task of tasks.filter(task => task.state === 'queued')) {
          task.reason = 'Preserved image verification did not complete.';
          this.event(run, task, 'failed');
        }
        this.saveRun(run);
        continue;
      }

      const baseline = run.imagePlanVersion === 2 ? ['scene', ...imageBenchmarkChecks(run.mode)] : ['scene', 'screen', 'swin'];
      const fixedCpu = tasks.filter(task => task.check === 'credentials' || (run.imagePlanVersion === 2 && task.check === 'physical'));
      await runBatch(tasks.filter(task => baseline.includes(task.check) && task.check !== 'physical'), evidence, fixedCpu);
      for (const task of fixedCpu.filter(task => task.state === 'queued')) {
        if (!signal.aborted) await execute(task, false);
      }
      const earlySynthesis = tasks.find(task => run.imagePlanVersion === 2 && task.check === 'synthesis' && task.state === 'queued');
      if (earlySynthesis && !signal.aborted) await execute(earlySynthesis, false);
      if (signal.aborted) break;
      const route = run.imageRoutes?.[evidence.id];
      if (!route) {
        const ref = record.evidence.find(item => item.id === run.imageReferenceId && item.role === 'reference');
        const refKind = ref && (ref.mediaKind || inferMediaKind(path.extname(ref.name).toLowerCase()));
        const hasReference = refKind === 'image';
        const compatible = (check: Check) => evaluateCheckCompatibility(check, 'image', refKind, hasReference, false, profiles);
        const choices = selectImageChecks(run.mode, run.imageOptions?.focus || 'automatic', hasReference, tasks,
          check => (run.imagePlanVersion === 2 || check !== 'gend') && compatible(check).readiness === 'ready', gates.routes);
        const selected: ImageRoute = { version: 1, inputSha256: evidence.sha256, focus: run.imageOptions?.focus || 'automatic',
          referenceId: hasReference ? ref?.id : undefined, choices };
        run.imageRoutes = { ...run.imageRoutes, [evidence.id]: selected };
        for (const choice of choices.filter(item => item.selected)) {
          const task: Task = { id: randomUUID(), evidenceId: evidence.id, check: choice.check, attempts: 0, state: 'queued',
            referenceId: choice.check === 'compare' ? selected.referenceId : undefined };
          run.tasks.push(task);
          this.event(run, task, 'queued');
        }
        this.saveRun(run);
      }
      const pending = run.tasks.filter(task => task.evidenceId === evidence.id && task.state === 'queued');
      const cpu = pending.filter(task => ['compare', 'physical'].includes(task.check));
      await runBatch(pending.filter(task => !['synthesis', 'compare', 'physical'].includes(task.check)), evidence, cpu);
      if (signal.aborted) break;
      for (const task of cpu.filter(task => task.state === 'queued')) await execute(task, false);
      const synthesis = pending.find(task => task.check === 'synthesis');
      if (synthesis?.state === 'queued') await execute(synthesis, false);
    }
  }

  private taskDir(run: Run, task: Task) {
    return this.directory(run.caseId, 'runs', readId(run.id), readId(task.id), String(task.attempts));
  }

  private async checkedEvidence(caseId: string, evidence: Evidence) {
    const dir = this.directory(caseId, 'evidence', readId(evidence.id));
    const file = containedFile(dir, evidence.original.name);
    if (await sha256(file) !== evidence.sha256) throw new Error('Preserved evidence failed its hash check.');
    return file;
  }

  async mediaLocation(caseId: string, evidenceId: string) {
    const evidence = this.getCase(caseId).evidence.find(item => item.id === readId(evidenceId));
    if (!evidence) throw new Error('Evidence could not be found.');
    const file = await this.checkedEvidence(caseId, evidence);
    return { file, mime: evidence.original.mime, size: evidence.size };
  }

  private artifactEntries(caseId: string, run?: Run) {
    const record = this.getCase(caseId);
    const evidence = run ? record.evidence.filter(e => run.tasks.some(t => t.evidenceId === e.id || t.referenceId === e.id)) : record.evidence;
    return [
      ...evidence.flatMap(e => [e.original, e.preview, ...(e.keyFrames || []).map(k => k.artifact)].map(artifact => ({ artifact, directory: this.directory(caseId, 'evidence', readId(e.id)) }))),
      ...(run ? [run] : this.runs(caseId)).flatMap(r => r.tasks.flatMap(t => (t.observation?.artifacts || []).map(artifact => ({ artifact, directory: this.taskDir(r, t) })))),
    ];
  }

  async preview(caseId: string, artifactId: string) {
    const entry = this.artifactEntries(caseId).find(candidate => candidate.artifact.id === artifactId);
    if (!entry || entry.artifact.kind === 'original' || !entry.artifact.mime.startsWith('image/')) throw new Error('Preview is unavailable.');
    const filePath = containedFile(entry.directory, entry.artifact.name);
    const bytes = await readFile(filePath);
    if (createHash('sha256').update(bytes).digest('hex') !== entry.artifact.sha256) throw new Error('Preview has changed since creation.');
    return 'data:' + entry.artifact.mime + ';base64,' + bytes.toString('base64');
  }

  review(caseId: string, runId: string, taskId: string, note: string) {
    const run = this.getRun(caseId, runId);
    const value = note.trim();
    if (run.state === 'running' || !run.tasks.some(task => task.id === taskId) || !value || value.length > 2000) throw new Error('Select a completed run and enter a note up to 2,000 characters.');
    run.reviews.push({ id: randomUUID(), at: now(), taskId, note: value });
    this.saveRun(run);
    return run;
  }

  saveFindingReview(caseId: string, runId: string, input: SaveFindingReviewInput): Run {
    if (!input || typeof input !== 'object') {
      throw new Error('Provide a finding review payload.');
    }
    const record = this.getCase(caseId);
    const run = this.getRun(caseId, runId);
    if (run.state === 'running') {
      throw new Error('Wait for the current run to finish before reviewing findings.');
    }
    if (!['confirm', 'reject', 'inconclusive', 'needs_examination'].includes(input.decision)) {
      throw new Error('Select a valid finding review decision.');
    }
    const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : '';
    if (!rationale || rationale.length > 2000) {
      throw new Error('Enter a review rationale up to 2,000 characters.');
    }
    const evidenceId = readId(typeof input.evidenceId === 'string' ? input.evidenceId : '');
    const evidence = record.evidence.find(item => item.id === evidenceId);
    if (!evidence || !run.tasks.some(task => task.evidenceId === evidenceId)) {
      throw new Error('Select evidence evaluated in this run.');
    }
    const findingId = typeof input.findingId === 'string' ? input.findingId.trim() : '';
    if (!findingId || findingId.length > 200) {
      throw new Error('Select a valid finding to review.');
    }

    const references = record.evidence.filter(item => item.role === 'reference');
    const sources = this.listSearches(caseId, evidenceId);
    const sidecars = this.sidecarChecks(caseId, evidenceId);
    const assessment = assessImage({ evidence, run, references, sources, sidecars });
    const finding = assessment.findings.find(item => item.id === findingId);
    if (!finding) {
      throw new Error('Finding could not be found for this evidence run.');
    }

    const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : undefined;
    const artifactId = typeof input.artifactId === 'string' ? input.artifactId.trim() : undefined;
    const regionId = typeof input.regionId === 'string' ? input.regionId.trim() : undefined;
    const referenceId = typeof input.referenceId === 'string' ? input.referenceId.trim() : undefined;
    const sidecarId = typeof input.sidecarId === 'string' ? input.sidecarId.trim() : undefined;
    const sourceUrl = typeof input.sourceUrl === 'string' ? input.sourceUrl.trim() : undefined;

    if (!taskId && !artifactId && !regionId && !referenceId && !sidecarId && !sourceUrl) {
      throw new Error('Provide operation-specific evidence (task, artifact, region, reference, sidecar, or source) for the finding review.');
    }

    const evidenceTasks = run.tasks.filter(task => task.evidenceId === evidenceId);
    let targetTask: Task | undefined;
    if (finding.taskId) {
      if (taskId !== finding.taskId) {
        throw new Error('Task-backed findings require the matching taskId as operation-specific evidence.');
      }
      targetTask = evidenceTasks.find(task => task.id === taskId);
      if (!targetTask || targetTask.state === 'queued' || targetTask.state === 'running') {
        throw new Error('Referenced task is missing or not yet resolved.');
      }
    } else if (taskId) {
      targetTask = evidenceTasks.find(task => task.id === taskId);
      if (!targetTask) {
        throw new Error('Referenced task does not belong to this evidence in this run.');
      }
    }

    if (artifactId) {
      const taskHasArtifact = targetTask
        ? Boolean(targetTask.observation?.artifacts?.some(item => item.id === artifactId))
        : evidenceTasks.some(task => task.observation?.artifacts?.some(item => item.id === artifactId));
      const evidenceHasArtifact = evidence.preview.id === artifactId || evidence.original.id === artifactId;
      if (!taskHasArtifact && !evidenceHasArtifact) {
        throw new Error('Referenced artifact does not belong to the reviewed operation.');
      }
    }

    const faceRegions = comparedFaces(evidenceTasks);
    if (finding.regionId) {
      if (regionId !== finding.regionId || !faceRegions.some(face => face.id === regionId)) {
        throw new Error('Face region findings require the matching regionId as operation-specific evidence.');
      }
    } else if (regionId && !faceRegions.some(face => face.id === regionId)) {
      throw new Error('Referenced face region could not be found in this run.');
    }

    if (finding.scope === 'comparison') {
      if (!finding.taskId || !finding.referenceId) {
        throw new Error('Execute reference comparison before reviewing comparison findings.');
      }
      if (referenceId !== finding.referenceId || !references.some(item => item.id === referenceId)) {
        throw new Error('Comparison findings require the matching referenceId as operation-specific evidence.');
      }
      if (finding.comparisonEvidence && finding.artifactId && artifactId !== finding.artifactId) {
        throw new Error('Select the recorded comparison exhibit before saving this review.');
      }
    } else if (referenceId && !references.some(item => item.id === referenceId)) {
      throw new Error('Referenced item is not a reference in this case.');
    }

    if (finding.id.startsWith('provenance:sidecar:')) {
      const expectedSidecarId = finding.id.slice('provenance:sidecar:'.length);
      if (sidecarId !== expectedSidecarId || !sidecars.some(item => item.id === sidecarId)) {
        throw new Error('Sidecar findings require the matching sidecarId as operation-specific evidence.');
      }
    } else if (sidecarId && !sidecars.some(item => item.id === sidecarId)) {
      throw new Error('Referenced C2PA sidecar could not be found for this evidence.');
    }

    if (finding.scope === 'source') {
      if (!sourceUrl || !sources.some(search => search.candidates.some(candidate => candidate.url === sourceUrl))) {
        throw new Error('Source findings require a matching recorded sourceUrl as operation-specific evidence.');
      }
    } else if (sourceUrl && !sources.some(search => search.candidates.some(candidate => candidate.url === sourceUrl))) {
      throw new Error('Referenced source URL could not be found for this evidence.');
    }

    const review: FindingReview = {
      id: randomUUID(),
      evidenceId,
      findingId: finding.id,
      decision: input.decision,
      rationale,
      ...(taskId ? { taskId } : {}),
      ...(artifactId ? { artifactId } : {}),
      ...(regionId ? { regionId } : {}),
      ...(referenceId ? { referenceId } : {}),
      ...(sidecarId ? { sidecarId } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(typeof input.reviewer === 'string' && input.reviewer.trim()
        ? { reviewer: input.reviewer.trim().slice(0, 120) }
        : {}),
      at: now(),
    };
    run.findingReviews = [
      ...(run.findingReviews || []).filter(item => !(item.evidenceId === evidenceId && item.findingId === finding.id)),
      review,
    ];
    this.saveRun(run);
    return run;
  }

  async exportRun(caseId: string, runId: string, destination: string, includeOriginals: boolean) {
    const run = this.getRun(caseId, runId);
    if (run.state === 'running') throw new Error('Wait for the current run before exporting.');
    const record = this.getCase(caseId);
    const used = record.evidence.filter(e => run.tasks.some(t => t.evidenceId === e.id || t.referenceId === e.id));
    const folder = path.join(destination, 'KalDrishti-' + run.id.slice(0, 8) + '-' + randomUUID().slice(0, 6));
    const temporary = folder + '.partial';
    await mkdir(temporary);
    try {
      const included: Array<{ path: string; sha256: string; size: number }> = [];
      if (includeOriginals) for (const entry of this.artifactEntries(caseId, run)) {
        const name = entry.artifact.id + '-' + entry.artifact.name;
        const srcPath = containedFile(entry.directory, entry.artifact.name);
        await copyFile(srcPath, path.join(temporary, name));
        if (await sha256(path.join(temporary, name)) !== entry.artifact.sha256) throw new Error('An export artifact failed verification.');
        included.push({ path: name, sha256: entry.artifact.sha256, size: entry.artifact.size });
      }
      const safeRun: Run = {
        ...run,
        reviews: includeOriginals ? run.reviews : [],
        findingReviews: includeOriginals ? (run.findingReviews || []) : [],
        tasks: run.tasks.map(t => ({ ...t, observation: t.observation && { ...t.observation, artifacts: includeOriginals ? t.observation.artifacts : [],
          metadata: !includeOriginals && t.check === 'credentials' ? { ...t.observation.metadata, manifest: undefined } : t.observation.metadata } })),
      };
      const evidence = used.map(e => ({
        id: e.id,
        name: includeOriginals ? e.name : undefined,
        sha256: e.sha256,
        role: e.role,
        mediaKind: e.mediaKind,
        size: e.size,
        format: e.format,
        width: e.width,
        height: e.height,
        durationSec: e.durationSec,
        fps: e.fps,
        frameCount: e.frameCount,
        sampleRate: e.sampleRate,
        channels: e.channels,
        pageCount: e.pageCount,
        codec: e.codec,
        keyFrames: includeOriginals ? e.keyFrames : undefined,
        importedAt: e.importedAt,
        ...(e.acquisition ? { acquisition: { ...e.acquisition, page: includeOriginals ? e.acquisition.page : undefined } } : {}),
        original: includeOriginals ? e.original : undefined,
        preview: includeOriginals ? e.preview : undefined,
      }));
      const title = includeOriginals ? record.title : 'KalDrishti case';
      const caseMeta = includeOriginals ? {
        id: record.id,
        code: record.code,
        priority: record.priority,
        category: record.category,
        caseType: record.caseType,
        description: record.description,
        tags: record.tags,
        department: record.department,
        referenceNumber: record.referenceNumber,
        dueDate: record.dueDate,
        accessLevel: record.accessLevel,
        team: record.team,
        starred: record.starred,
        status: record.status,
        notes: record.notes,
        reportDraft: record.reportDraft,
        reportDraftsByRun: record.reportDraftsByRun,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      } : undefined;
      const sources = used.flatMap(e => this.listSearches(caseId, e.id).map(search => ({
        evidenceId: e.id, search: includeOriginals ? search : {
          ...search, query: undefined,
          candidates: search.candidates.map(c => ({
            title: c.title, url: c.url,
            ...(c.referenceId ? { referenceId: c.referenceId } : {}),
            ...(c.comparisonTaskId ? { comparisonTaskId: c.comparisonTaskId } : {}),
          })),
        },
      })));
      const sidecars = used.flatMap(e => this.sidecarChecks(caseId, e.id).map(check => ({ evidenceId: e.id, check: includeOriginals ? check : {
        ...check, result: { ...check.result, manifest: undefined },
      } })));
      if (includeOriginals) for (const { check } of sidecars) {
        const name = check.id + '-manifest.c2pa';
        const sidecarPath = containedFile(this.directory(caseId, 'sidecars', check.id), 'manifest.c2pa');
        await copyFile(sidecarPath, path.join(temporary, name));
        if (await sha256(path.join(temporary, name)) !== check.sidecarSha256) throw new Error('A sidecar failed verification.');
        included.push({ path: name, sha256: check.sidecarSha256, size: (await stat(path.join(temporary, name))).size });
      }
      const referenceEvidence = evidence.filter(item => item.role === 'reference') as Evidence[];
      const assessments = Object.fromEntries(
        evidence
          .filter(e => e.role === 'questioned' && (e.mediaKind || inferMediaKind(path.extname(e.name || e.original?.name || '').toLowerCase())) === 'image')
          .map(e => {
            const evSources = sources.filter(s => s.evidenceId === e.id).map(s => s.search);
            const evSidecars = sidecars.filter(s => s.evidenceId === e.id).map(s => s.check) as SidecarCheck[];
            const assessment = assessImage({
              evidence: e as Evidence,
              run: includeOriginals ? safeRun : {
                ...safeRun,
                tasks: safeRun.tasks.map((task, index) => task.observation && task.check === 'compare'
                  ? { ...task, observation: { ...task.observation, artifacts: run.tasks[index].observation?.artifacts } } : task),
              },
              references: referenceEvidence,
              sources: evSources,
              sidecars: evSidecars,
            });
            return [e.id, includeOriginals ? assessment : redactImageAssessment(assessment)];
          }),
      );
      await writeFile(path.join(temporary, 'report.json'), JSON.stringify({ schema: 1, title, ...(caseMeta ? { caseMeta } : {}), evidence, run: safeRun, sources, sidecars, assessments }, null, 2), 'utf8');
      const cards = safeRun.tasks.map(t => {
        const item = evidence.find(e => e.id === t.evidenceId);
        const ref = evidence.find(e => e.id === t.referenceId);
        const observation = t.observation;
        const links = observation?.artifacts?.map(a => '<a href="' + a.id + '-' + a.name + '">' + safeText(a.name) + '</a>').join(' · ') || '';
        const pictures = observation?.artifacts?.filter(a => (a.kind === 'map' || a.kind === 'overlay') && a.mime.startsWith('image/')) || [];
        const imageTag = pictures.length ? '<div class="visuals">' + pictures.map(a => {
          const caption = a.kind === 'map' ? a.name : t.check === 'compare' ? 'Measured difference visualization' : 'Model localization response';
          return '<figure><img alt="' + safeText(caption) + '" src="' + safeText(a.id + '-' + a.name) + '"><figcaption>' + safeText(caption) + '</figcaption></figure>';
        }).join('') + '</div>' : '';
        const modelScore = observation?.score == null ? '' : '<p><strong>' + (observation.audioFindings ? observation.score.toPrecision(4) : observation.score.toFixed(3)) + '</strong> · ' + safeText(observation.semantics || 'Model score') + '</p>';
        const audioRows = observation?.audioFindings?.map(finding => {
          const start = finding.startSec.toFixed(2);
          const time = finding.startSec === finding.endSec ? start : start + '–' + finding.endSec.toFixed(2);
          return '<li>' + safeText(time + ' s · ' + finding.label + (finding.score == null ? '' : ' · ' + finding.score.toPrecision(4))) + '</li>';
        }).join('') || '';
        const threshold = observation?.metadata?.threshold;
        const audioDetails = Array.isArray(observation?.audioFindings)
          ? (typeof threshold === 'number' ? '<p>Method cutoff ' + threshold + '</p>' : '') + (audioRows ? '<ul>' + audioRows + '</ul>' : '') : '';
        const credentialDetails = t.check === 'credentials' ? credentialRows(observation?.metadata)
          .map(([label, value]) => '<li><b>' + safeText(label) + '</b> · ' + safeText(value) + '</li>').join('') : '';
        const faces = observation?.faces?.map(f => '<li>' + safeText(f.id + (f.score == null ? '' : ' · model score ' + f.score.toFixed(3))) + '</li>').join('') || '';
        const profile = observation?.metadata?.profile;
        const method = '<p class="method">Method · ' + safeText(typeof profile === 'string' ? profile : techniques[t.check].name) + '</p>';
        const device = typeof observation?.metadata?.device === 'string' ? '<p class="method">Device · ' + safeText(observation.metadata.device) + '</p>' : '';
        const elapsed = t.elapsedMs != null ? '<p class="method">Elapsed · ' + (t.elapsedMs / 1000).toFixed(1) + ' seconds</p>' : '';
        const blends = observation?.blends?.map(b => '<details open><summary>' + safeText(b.id + ' · ' + b.label + ' · ' + (b.score?.toFixed(3) ?? 'Unavailable') + (b.cutoff == null ? '' : ' · cutoff ' + b.cutoff.toFixed(3))) +
          '</summary><ul>' + b.inputs.map(input => '<li>' + safeText((input.feature || techniques[input.check].name) +
            (input.weight == null ? '' : ' · ' + (input.weight * 100).toFixed(1) + '% weight') +
            ' · ' + (input.score?.toPrecision(4) ?? (input.state === 'completed' ? 'No benchmark-matched score' : input.state) ?? 'Missing')) + '</li>').join('') + '</ul></details>').join('') || '';
        return '<section id="task-' + t.id + '"><h2>' + checkLabels[t.check] + '</h2><div class="scope">' + safeText((item?.name || t.evidenceId) +
          (ref ? ' · Reference ' + (ref.name || ref.id) : '')) + '</div><p><strong>' + safeText(t.state) + '</strong> · ' +
          safeText(observation?.summary || t.reason || '') + '</p>' + method + elapsed + device + modelScore +
          (observation?.detail ? '<p>' + safeText(observation.detail) + '</p>' : '') +
          (observation?.coverage ? '<p>Coverage · ' + safeText(observation.coverage) + '</p>' : '') +
          (faces ? '<ul>' + faces + '</ul>' : '') + (credentialDetails ? '<ul>' + credentialDetails + '</ul>' : '') + audioDetails + blends + imageTag + (links ? '<p>' + links + '</p>' : '') + '</section>';
      }).join('');
      const evidenceRows = evidence.map(e => '<tr><td>' + safeText(e.name || e.id) + '</td><td>' + safeText(e.role) + '</td><td>' + safeText(e.format + ' · ' + e.width + ' × ' + e.height) + '</td><td><code>' + e.sha256 + '</code></td></tr>').join('');
      const sourceRows = sources.map(({evidenceId, search}) => '<section><h2>Source search · ' + safeText(search.provider) + '</h2><p>' + safeText(search.at + ' · evidence ' + evidenceId) + '</p>' +
        (search.query ? '<p>Query · ' + safeText(search.query) + '</p>' : '') + '<p>Payload SHA-256 <code>' + safeText(search.payloadSha256) + '</code></p><p>Candidate sources require examiner review.</p><ul>' +
        search.candidates.map(candidate => '<li>' + safeText(candidate.title + ' · ' + candidate.url) + '</li>').join('') + '</ul></section>').join('');
      const sidecarRows = sidecars.map(({evidenceId, check}) => '<section><h2>C2PA sidecar</h2><p>' +
        safeText(evidenceId + ' · ' + check.result.summary) + '</p><p>Sidecar SHA-256 <code>' + check.sidecarSha256 +
        '</code></p><ul>' + credentialRows(check.result).map(([label, value]) =>
          '<li><b>' + safeText(label) + '</b> · ' + safeText(value) + '</li>').join('') + '</ul></section>').join('');
      const findingNotes = (safeRun.findingReviews || []).map(fr =>
        '<li>' + safeText(fr.at + ' · ' + fr.findingId + ' (' + fr.decision + ') · ' + fr.rationale + (fr.reviewer ? ' · ' + fr.reviewer : '')) + '</li>',
      ).join('');
      const notes = [
        ...safeRun.reviews.map(note => '<li>' + safeText(note.at + ' · ' + note.note) + '</li>'),
        ...(findingNotes ? [findingNotes] : []),
      ].join('');
      const activeDraft = caseMeta?.reportDraftsByRun?.[run.id] || caseMeta?.reportDraft;
      const dispositionHtml = activeDraft
        ? '<section><h2>Examiner disposition</h2><p><strong>Status:</strong> ' + safeText(activeDraft.status) + ' · <strong>Disposition:</strong> ' + safeText(activeDraft.disposition) + '</p>' +
          (activeDraft.dispositionNote ? '<p>' + safeText(activeDraft.dispositionNote) + '</p>' : '') +
          (activeDraft.executiveSummary ? '<p><strong>Executive summary:</strong> ' + safeText(activeDraft.executiveSummary) + '</p>' : '') +
          '</section>'
        : '';
      const overviewCards = evidence.filter(e => e.role === 'questioned').map((e, index) => {
        const tasks = safeRun.tasks.filter(task => task.evidenceId === e.id);
        const combined = tasks.find(task => task.check === 'synthesis')?.observation;
        const provenance = tasks.find(task => task.check === 'credentials');
        const integrity = tasks.find(task => task.check === 'inspect');
        const available = tasks.filter(task => task.state === 'completed').length;
        const imageFigure = (a: Artifact, title: string, description: string) => '<figure><img loading="lazy" alt="' +
          safeText(title) + '" src="' + safeText(a.id + '-' + a.name) + '"><figcaption><strong>' + safeText(title) +
          '</strong><br>' + safeText(description) + '</figcaption></figure>';
        const exhibits = [
          ...(e.preview ? [imageFigure(e.preview, 'Preserved evidence preview', 'Oriented display copy')] : []),
          ...tasks.flatMap(task => task.observation?.artifacts?.filter(a =>
            a.mime.startsWith('image/') && (a.kind === 'overlay' || a.name === 'examined-face-crops.jpg' ||
              (task.check === 'compare' && ['measured-regions.png', 'aligned-questioned.png', 'aligned-reference.png', 'coverage.png'].includes(a.name)))).map(a =>
            imageFigure(a, a.name === 'examined-face-crops.jpg' ? 'Face candidate crops examined' : techniques[task.check].name,
              a.name === 'examined-face-crops.jpg' ? 'Cyan outlines identify candidate regions evaluated by the face models.'
                : a.name === 'measured-regions.png' ? 'Orange boxes mark regions where differences persisted. Yellow boxes mark unresolved or processing-compatible regions.'
                : a.name === 'coverage.png' ? 'White pixels show the registered overlap.'
                : a.name.startsWith('aligned-') ? a.name.replace('.png', '').replace('-', ' ') + ' working image.'
                : task.check === 'compare' ? 'Measured differences within the registered overlap.'
                : 'Brighter colors show a higher model response. Review the area in the original image.')) || []),
        ].join('');
        const diagnostics = tasks.find(task => task.check === 'physical')?.observation?.artifacts?.map(a => {
          const description = a.name.startsWith('frequency') ? 'Image frequencies. Bright points represent stronger periodic structure.'
            : a.name.startsWith('local') ? 'Local intensity variation. Fine texture and edges also appear.'
            : a.name === 'repeated-patch-correspondences.png' ? 'Lines connect the actual feature pairs that agreed with the estimated transform.'
            : a.name === 'jpeg-grid-deviation.png' ? 'Local deviation from the median JPEG block-boundary response.'
            : 'Difference after a JPEG quality 90 re-encode. Ordinary image detail can appear bright.';
          return imageFigure(a, a.name.replace(/\.png$/, '').replaceAll('-', ' '), description);
        }).join('') || '';
        const screenings = tasks.filter(task => task.check in models && techniques[task.check].scope === 'Whole-image synthesis');
        const scores = screenings.map(task => {
          const score = task.observation?.score;
          return '<div class="score-row"><a href="#task-' + task.id + '">' + safeText(techniques[task.check].name) + '</a>' +
            (score == null ? '<span>' + safeText(task.state) + '</span>' : '<meter aria-label="' + safeText(techniques[task.check].name) +
              '" min="0" max="1" value="' + score + '"></meter><b>' + score.toFixed(3) + '</b>') + '</div>';
        }).join('');
        const faces = comparedFaces(tasks).map(face => '<tr><td>' + safeText(face.id) + '</td><td>' +
          Math.round(face.box[2] * e.width) + ' × ' + Math.round(face.box[3] * e.height) + ' px</td><td>' +
          (face.dfd?.toFixed(3) ?? '—') + '</td><td>' + (face.sbi?.toFixed(3) ?? '—') + '</td><td>' + (face.gend?.toFixed(3) ?? '—') + '</td></tr>').join('');
        const facesReported = tasks.some(task => task.check === 'faces' || task.check === 'sbi' || task.check === 'gend');
        const methodLinks = tasks.map(task => '<a href="#task-' + task.id + '">' + safeText(techniques[task.check].name + ' · ' + task.state) + '</a>').join('');
        return '<article id="evidence-' + e.id + '" class="examination"><p class="exhibit-no">Evidence ' + (index + 1) + '</p><h3>' +
          safeText(e.name || e.id) + '</h3>' +
          ((e.mediaKind || inferMediaKind(path.extname(e.name || e.original?.name || '').toLowerCase())) === 'image'
            ? (assessments[e.id] ? imageAssessmentHtml(assessments[e.id], safeText, { includeReviews: includeOriginals }) : '') +
              imageFindingsHtml(tasks, run.imageRoutes?.[e.id], run.sceneReleased, safeText, !assessments[e.id])
            : '<p class="summary">' + safeText(combined?.summary || 'Review claim-specific findings below.') + '</p>') +
          '<p class="scope">' + safeText(available + ' of ' + tasks.length + ' checks completed. ' + (integrity?.observation?.summary || 'Integrity check pending or unavailable.')) +
          '</p><p class="scope">' + safeText(provenance?.observation?.summary || 'No provenance finding recorded.') + '</p>' +
          (exhibits ? '<div class="exhibit-grid">' + exhibits + '</div>' : '<p class="scope">Media was excluded from this export.</p>') +
          '<div class="readout-grid">' +
          (scores ? '<div><h4>Whole-image model scores</h4>' + scores + '</div>' : '') +
          (facesReported ? '<div><h4>Per-face model scores</h4>' + (faces ? '<table><thead><tr><th>Region</th><th>Crop size</th><th>DFD-HR</th><th>SBI</th><th>GenD</th></tr></thead><tbody>' +
            faces + '</tbody></table><p class="scope">Scores are uncalibrated and apply to the labeled crop only.</p>' : '<p>No face crops were scored in this run.</p>') + '</div>' : '') +
          '</div>' + (diagnostics ? '<details><summary>Physical image diagnostics</summary><div class="exhibit-grid">' + diagnostics + '</div></details>' : '') +
          '<details><summary>Check coverage and method details</summary><div class="check-links">' + methodLinks + '</div></details></article>';
      }).join('');
      const evidenceNav = evidence.filter(e => e.role === 'questioned').map((e, index) =>
        '<a href="#evidence-' + e.id + '">Evidence ' + (index + 1) + '</a>').join('');
      const auditRows = safeRun.events.map(event => {
        const task = safeRun.tasks.find(item => item.id === event.taskId);
        return '<li>' + safeText(event.at + ' · ' + (task ? techniques[task.check].name : event.taskId) + ' · ' + event.state) + '</li>';
      }).join('');
      const reportHtml = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\'; style-src \'unsafe-inline\';"><title>KalDrishti investigation report</title>' +
        '<style>body{font:15px/1.55 system-ui;color:#172e40;margin:0;background:#edf2f4}main{max-width:1100px;margin:auto;padding:32px 25px}header{background:#172f42;color:#fff;padding:27px 30px;border-radius:8px}header p{color:#d5e4e6}header h1{font-size:30px;margin:15px 0 4px}.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-size:11px;color:#8fd4c9}.meta{display:flex;flex-wrap:wrap;gap:12px 30px;font-size:13px}.summary{border-left:3px solid #08746d;background:#e5f2ef;padding:12px 16px;margin:20px 0;color:#274a4d}.inventory{overflow:auto;background:white;border:1px solid #d6e1e6;border-radius:8px;padding:15px}table{width:100%;border-collapse:collapse;text-align:left;font-size:13px}th,td{padding:9px;border-bottom:1px solid #e1e9ed;vertical-align:top}th{color:#526a78}section{background:white;border:1px solid #d6e1e6;border-radius:8px;padding:16px 19px;margin:12px 0;break-inside:avoid}h2{font-size:18px;margin:0 0 8px}h3{font-size:16px;margin:24px 0 10px}.scope,.method,figcaption{font-size:13px;color:#526a78}code{font-size:11px;overflow-wrap:anywhere}figure{margin:12px 0}img{max-width:100%;max-height:440px;border-radius:5px}a{color:#194caa}.examination{padding:18px;margin:12px 0;background:#f8faff;border:1px solid #d1dff2;border-left:4px solid #2258bd;border-radius:8px}.exhibit-no{color:#315a91;font-size:12px;font-weight:700;margin:0 0 5px}.exhibit-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr));gap:10px}.exhibit-grid figure{margin:0;border:1px solid #dce5ed;padding:8px;background:#fff;border-radius:6px}.exhibit-grid img{width:100%;height:220px;object-fit:contain;background:#edf2fa}.readout-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,255px),1fr));gap:18px}.score-row{display:flex;gap:8px;justify-content:space-between;align-items:center;border-bottom:1px solid #e1e9ed;padding:5px 0}.score-row a{flex:1}.score-row meter{width:60px}.report-nav{display:flex;flex-wrap:wrap;gap:12px;margin:14px 0}.readout-grid h4{margin:14px 0 4px}.examination h3{margin:0}.check-links{display:flex;flex-wrap:wrap;gap:7px 15px;font-size:13px}.visuals{display:flex;align-items:start;gap:10px;flex-wrap:wrap}.visuals figure{max-width:min(100%,360px)}details{margin:8px 0}summary{cursor:pointer;font-weight:650}@media print{body{background:white}main{padding:0}header{color:#172e40;background:white;border-bottom:2px solid #08746d}header p,.eyebrow{color:#526a78}}</style></head><body><main><header><div class="eyebrow">KalDrishti · evidence workstation</div><h1>' + safeText(title) +
        '</h1><div class="meta"><span>Image investigation</span><span>Run ' + safeText(run.id) + '</span><span>' + safeText(run.createdAt) + '</span><span>' + safeText(run.state) + '</span></div></header><div class="summary">Model scores are screening signals. Review each finding, its coverage, and its limitations alongside the evidence.</div>' + '<nav class="report-nav" aria-label="Evidence navigation">' + evidenceNav + '</nav>' + overviewCards + '<div class="inventory"><h2>Evidence inventory</h2><table><thead><tr><th>Evidence</th><th>Role</th><th>Format</th><th>SHA-256</th></tr></thead><tbody>' +
        evidenceRows + '</tbody></table></div><h3>Analysis findings</h3>' + cards + sidecarRows + sourceRows + '<section><details><summary>Evidence lifecycle / audit trail</summary><ol>' + auditRows + '</ol></details></section>' +
        (dispositionHtml ? dispositionHtml : '') +
        (notes ? '<h3>Examiner notes</h3><ul>' + notes + '</ul>' : '') + '<p><a href="report.json">Structured report</a> · <a href="manifest.json">Integrity manifest</a></p></main></body></html>';
      await writeFile(path.join(temporary, 'index.html'), reportHtml, 'utf8');
      for (const file of ['index.html', 'report.json']) included.push({ path: file, sha256: await sha256(path.join(temporary, file)), size: (await stat(path.join(temporary, file))).size });
      await writeFile(path.join(temporary, 'manifest.json'), JSON.stringify({ schema: 1, runId, mediaIncluded: includeOriginals, files: included }, null, 2), 'utf8');
      for (const item of included) if (await sha256(path.join(temporary, item.path)) !== item.sha256) throw new Error('Package verification failed.');
      await rename(temporary, folder);
      return folder;
    } catch (error) {
      if (existsSync(temporary)) await rm(temporary, { recursive: true, force: true });
      throw error;
    }
  }

  async importPackage(reportJsonPath: string): Promise<PackageImportResult> {
    if (typeof reportJsonPath !== 'string' || !path.isAbsolute(reportJsonPath)) {
      throw new Error('Select a valid report.json path.');
    }
    const linkInfo = await lstat(reportJsonPath);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
      throw new Error('Select a regular report.json file.');
    }
    const canonicalReport = await realpath(reportJsonPath);
    if (path.basename(canonicalReport) !== 'report.json') {
      throw new Error('Select report.json next to manifest.json.');
    }
    const folder = path.dirname(canonicalReport);
    const manifestPath = containedFile(folder, 'manifest.json');
    if ((await stat(manifestPath)).size > 1024 * 1024) {
      throw new Error('The manifest is too large.');
    }
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      schema?: number; schemaVersion?: number; runId?: string; mediaIncluded?: boolean;
      files?: Array<{ path: string; sha256: string; size?: number; sizeBytes?: number }>;
    };
    if ((manifest.schema !== 1 && manifest.schemaVersion !== 1) || !Array.isArray(manifest.files) || manifest.files.length > 500 ||
      !manifest.files.some(entry => entry.path === 'report.json')) {
      throw new Error('The package manifest is unsupported.');
    }
    if (manifest.mediaIncluded !== true) {
      throw new Error('This report package excludes evidence files and cannot restore a case. Use Verify Report Package to inspect it.');
    }

    const seenPaths = new Set<string>();
    const verifiedFiles = new Map<string, { absPath: string; sha256: string; size: number }>();
    let reportBytes: Buffer | undefined;
    for (const entry of manifest.files) {
      const file = containedFile(folder, entry.path);
      const low = file.toLowerCase();
      if (seenPaths.has(low)) throw new Error('A report package file failed verification.');
      seenPaths.add(low);
      const info = await stat(file);
      const expectedSize = entry.sizeBytes ?? entry.size;
      if (info.size !== expectedSize) throw new Error('A report package file failed verification.');
      if (entry.path === 'report.json') {
        if (info.size > 5_000_000) throw new Error('The report is too large to restore.');
        reportBytes = await readFile(file);
        if (createHash('sha256').update(reportBytes).digest('hex') !== entry.sha256) {
          throw new Error('A report package file failed verification.');
        }
      } else {
        if (await sha256(file) !== entry.sha256) throw new Error('A report package file failed verification.');
      }
      verifiedFiles.set(entry.path, { absPath: file, sha256: entry.sha256, size: info.size });
    }
    if (!reportBytes) throw new Error('report.json is missing from the manifest.');

    const parsed = JSON.parse(reportBytes.toString('utf8')) as {
      schema?: number;
      title?: string;
      caseMeta?: Partial<CaseRecord>;
      evidence?: Evidence[];
      run?: Run;
      sources?: Array<{ evidenceId: string; search: SearchResult }>;
      sidecars?: Array<{ evidenceId: string; check: SidecarCheck }>;
    };
    if (parsed.schema !== 1 || !parsed.run || !Array.isArray(parsed.evidence) || !Array.isArray(parsed.run.tasks)) {
      throw new Error('The report package structure is unsupported.');
    }
    if ((parsed.sidecars !== undefined && !Array.isArray(parsed.sidecars)) ||
      (parsed.sources !== undefined && !Array.isArray(parsed.sources))) {
      throw new Error('The report package structure is unsupported.');
    }
    const run = parsed.run;
    readId(run.id);
    readId(run.caseId);
    const caseId = run.caseId;
    const warnings: string[] = [];

    const existingCaseRow = this.db.prepare('SELECT data FROM cases WHERE id=?').get(caseId) as { data?: string } | undefined;
    const existingCase = existingCaseRow?.data ? JSON.parse(existingCaseRow.data) as CaseRecord : undefined;
    const existingRunRow = this.db.prepare('SELECT id FROM runs WHERE id=?').get(run.id);
    if (existingRunRow) {
      throw new Error('This case and run already exist in the workspace.');
    }

    const artifactExts = /\.(jpg|jpeg|png|webp|npy)$/i;
    const originalExts = /\.(jpg|jpeg|png|webp|mp4|mov|avi|mkv|webm|wav|mp3|flac|ogg|m4a|pdf|docx|txt|md)$/i;
    const resolvePackFile = (artifact: Artifact, label: string, allowedExts: RegExp = artifactExts) => {
      if (!artifact || typeof artifact !== 'object') {
        throw new Error(`Invalid package artifact entry for ${label}.`);
      }
      readId(artifact.id);
      if (
        typeof artifact.name !== 'string' ||
        artifact.name.includes('..') ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(artifact.name) ||
        /[\\/:]/.test(artifact.name) ||
        !allowedExts.test(artifact.name)
      ) {
        throw new Error(`Invalid artifact filename in package: ${String(artifact.name)}`);
      }
      if (typeof artifact.sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(artifact.sha256)) {
        throw new Error(`Invalid artifact digest in package for ${label}.`);
      }
      const key = `${artifact.id}-${artifact.name}`;
      const found = verifiedFiles.get(key);
      if (!found || found.sha256 !== artifact.sha256) {
        throw new Error(`Missing or unverified package artifact for ${label}.`);
      }
      return found;
    };

    const realStorage = await realpath(this.storage);
    const caseRoot = path.resolve(realStorage, 'cases', caseId);
    const assertSafeTargetDir = async (targetDir: string) => {
      const resolvedTarget = path.resolve(targetDir);
      const relToCase = path.relative(caseRoot, resolvedTarget);
      if (resolvedTarget !== caseRoot && (!relToCase || relToCase.startsWith('..') || path.isAbsolute(relToCase))) {
        throw new Error('Package target directory escapes case containment.');
      }
      const relFromStorage = path.relative(realStorage, resolvedTarget);
      if (!relFromStorage || relFromStorage.startsWith('..') || path.isAbsolute(relFromStorage)) {
        throw new Error('Package target directory escapes workspace containment.');
      }
      let cursor = realStorage;
      for (const segment of relFromStorage.split(path.sep)) {
        if (!segment || segment === '.' || segment === '..') {
          throw new Error('Invalid target directory segment in package.');
        }
        cursor = path.join(cursor, segment);
        if (existsSync(cursor)) {
          const info = await lstat(cursor);
          if (info.isSymbolicLink() || !info.isDirectory()) {
            throw new Error('Target directory cannot be a symbolic link or non-directory.');
          }
          const realCursor = await realpath(cursor);
          const realRel = path.relative(realStorage, realCursor);
          if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
            throw new Error('Target directory escapes workspace containment.');
          }
        }
      }
      return resolvedTarget;
    };
    const assertSafeTargetFile = async (targetDir: string, fileName: string) => {
      if (typeof fileName !== 'string' || !fileName || fileName.includes('..') || /[\\/:]/.test(fileName) || fileName.includes('\0')) {
        throw new Error(`Invalid target filename in package: ${String(fileName)}`);
      }
      const resolvedDir = await assertSafeTargetDir(targetDir);
      const resolvedFile = path.resolve(resolvedDir, fileName);
      const rel = path.relative(resolvedDir, resolvedFile);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel !== fileName) {
        throw new Error('Target file escapes case containment.');
      }
      if (existsSync(resolvedFile)) {
        const info = await lstat(resolvedFile);
        if (info.isSymbolicLink() || !info.isFile()) {
          throw new Error('Target file cannot be a symbolic link.');
        }
      }
      return resolvedFile;
    };

    // Pre-flight validate all package identifiers, attempts, filenames, and target paths before touching disk.
    await assertSafeTargetDir(caseRoot);
    for (const ev of parsed.evidence) {
      readId(ev.id);
      if (!ev.original || !ev.preview) {
        throw new Error(`Evidence ${ev.name || ev.id} is missing preserved files in the package.`);
      }
      resolvePackFile(ev.original, ev.name || ev.id, originalExts);
      resolvePackFile(ev.preview, ev.name || ev.id, artifactExts);
      const evDir = path.join(caseRoot, 'evidence', ev.id);
      await assertSafeTargetFile(evDir, ev.original.name);
      await assertSafeTargetFile(evDir, ev.preview.name);
      if (ev.keyFrames !== undefined) {
        if (!Array.isArray(ev.keyFrames)) throw new Error('The report package structure is unsupported.');
        for (const kf of ev.keyFrames) {
          resolvePackFile(kf?.artifact, `${ev.name || ev.id} keyframe`, artifactExts);
          await assertSafeTargetFile(evDir, kf.artifact.name);
        }
      }
    }
    for (const task of run.tasks) {
      readId(task.id);
      readId(task.evidenceId);
      if (task.referenceId !== undefined) readId(task.referenceId);
      if (task.attempts !== undefined && (typeof task.attempts !== 'number' || !Number.isInteger(task.attempts) || task.attempts < 0 || task.attempts > 1000)) {
        throw new Error('Invalid task attempt count in package.');
      }
      const audioFindings = task.observation?.audioFindings;
      if (audioFindings !== undefined && (!Array.isArray(audioFindings) || audioFindings.length > 300 ||
        audioFindings.some(finding => !finding || !Number.isFinite(finding.startSec) || !Number.isFinite(finding.endSec) ||
          finding.startSec < 0 || finding.endSec < finding.startSec || typeof finding.label !== 'string' ||
          finding.label.length > 500 || (finding.score !== undefined && !Number.isFinite(finding.score))))) {
        throw new Error('Invalid audio findings in package.');
      }
      const artifacts = task.observation?.artifacts ?? [];
      if (!Array.isArray(artifacts)) {
        throw new Error('The report package structure is unsupported.');
      }
      if (artifacts.length > 0) {
        if (task.attempts !== undefined && (!Number.isInteger(task.attempts) || task.attempts < 1 || task.attempts > 1000)) {
          throw new Error('Invalid task attempt count in package.');
        }
        const attempt = String(task.attempts ?? 1);
        const tDir = path.join(caseRoot, 'runs', run.id, task.id, attempt);
        await assertSafeTargetDir(tDir);
        for (const art of artifacts) {
          resolvePackFile(art, `${task.check} artifact`, artifactExts);
          await assertSafeTargetFile(tDir, art.name);
        }
      }
    }
    for (const item of parsed.sidecars || []) {
      if (!item?.check || typeof item.check !== 'object') throw new Error('The report package structure is unsupported.');
      readId(item.check.id);
      readId(item.evidenceId);
      if (typeof item.check.sidecarSha256 !== 'string' || !/^[a-f\d]{64}$/i.test(item.check.sidecarSha256)) {
        throw new Error('Invalid C2PA sidecar digest in package.');
      }
      const sDir = path.join(caseRoot, 'sidecars', item.check.id);
      await assertSafeTargetFile(sDir, 'manifest.c2pa');
    }
    for (const item of parsed.sources || []) {
      if (!item?.search || typeof item.search !== 'object') throw new Error('The report package structure is unsupported.');
      readId(item.evidenceId);
    }
    if (run.findingReviews !== undefined) {
      if (!Array.isArray(run.findingReviews) || run.findingReviews.length > 1000) {
        throw new Error('Invalid finding reviews in package.');
      }
      for (const rev of run.findingReviews) {
        if (!rev || typeof rev !== 'object') throw new Error('Invalid finding reviews in package.');
        readId(rev.id);
        readId(rev.evidenceId);
        if (typeof rev.findingId !== 'string' || !rev.findingId.trim() || rev.findingId.length > 200) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (!['confirm', 'reject', 'inconclusive', 'needs_examination'].includes(rev.decision)) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (typeof rev.rationale !== 'string' || !rev.rationale.trim() || rev.rationale.length > 2000) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (rev.taskId !== undefined) readId(rev.taskId);
        if (rev.artifactId !== undefined) readId(rev.artifactId);
        if (rev.referenceId !== undefined) readId(rev.referenceId);
        if (rev.sidecarId !== undefined) readId(rev.sidecarId);
        if (rev.regionId !== undefined && (typeof rev.regionId !== 'string' || rev.regionId.length > 200)) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (rev.sourceUrl !== undefined && (typeof rev.sourceUrl !== 'string' || rev.sourceUrl.length > 2048)) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (rev.reviewer !== undefined && (typeof rev.reviewer !== 'string' || rev.reviewer.length > 120)) {
          throw new Error('Invalid finding reviews in package.');
        }
        if (typeof rev.at !== 'string' || !rev.at.trim()) {
          throw new Error('Invalid finding reviews in package.');
        }
      }
    }

    const createdDirs: string[] = [];
    const caseRootExisted = existsSync(caseRoot);
    let restoredArtifacts = 0;
    let skippedDuplicates = 0;

    try {
      const copyVerified = async (src: string, dst: string, expectedHash: string) => {
        const safeDst = await assertSafeTargetFile(path.dirname(dst), path.basename(dst));
        const targetDir = path.dirname(safeDst);
        await mkdir(targetDir, { recursive: true });
        const dirInfo = await lstat(targetDir);
        if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
          throw new Error('Target directory cannot be a symbolic link.');
        }
        const realCaseRoot = await realpath(caseRoot);
        const realTargetDir = await realpath(targetDir);
        const dirRel = path.relative(realCaseRoot, realTargetDir);
        if (!dirRel || dirRel.startsWith('..') || path.isAbsolute(dirRel)) {
          throw new Error('Target directory escapes case containment.');
        }
        await copyFile(src, safeDst);
        if (await sha256(safeDst) !== expectedHash) {
          throw new Error('Restored file failed SHA-256 verification.');
        }
        restoredArtifacts += 1;
      };

      const evidenceToAdd: Evidence[] = [];
      for (const ev of parsed.evidence) {
        readId(ev.id);
        const origEntry = resolvePackFile(ev.original, ev.name || ev.id, originalExts);
        const prevEntry = resolvePackFile(ev.preview, ev.name || ev.id, artifactExts);
        const existingById = existingCase?.evidence.find(item => item.id === ev.id);
        const existingByHashRole = existingCase?.evidence.find(item => item.sha256 === ev.sha256 && item.role === ev.role);
        if (existingById) {
          if (existingById.sha256 !== ev.sha256) throw new Error('Existing case contains conflicting evidence.');
          skippedDuplicates += 1;
          continue;
        }
        if (existingByHashRole) {
          skippedDuplicates += 1;
          continue;
        }
        const evDir = await assertSafeTargetDir(path.join(caseRoot, 'evidence', ev.id));
        if (!existsSync(evDir)) createdDirs.push(evDir);
        await copyVerified(origEntry.absPath, await assertSafeTargetFile(evDir, ev.original.name), ev.original.sha256);
        await copyVerified(prevEntry.absPath, await assertSafeTargetFile(evDir, ev.preview.name), ev.preview.sha256);
        if (ev.keyFrames?.length) {
          for (const kf of ev.keyFrames) {
            const kfEntry = resolvePackFile(kf.artifact, `${ev.name || ev.id} keyframe`, artifactExts);
            await copyVerified(kfEntry.absPath, await assertSafeTargetFile(evDir, kf.artifact.name), kf.artifact.sha256);
          }
        }
        evidenceToAdd.push({
          ...ev,
          acquisition: browserAcquisition(ev.acquisition),
          name: ev.name || `evidence-${ev.id.slice(0, 8)}`,
          mediaKind: ev.mediaKind || inferMediaKind(path.extname(ev.name || ev.original.name).toLowerCase()),
        });
      }

      const runDir = await assertSafeTargetDir(path.join(caseRoot, 'runs', run.id));
      const runDirExisted = existsSync(runDir);
      for (const task of run.tasks) {
        readId(task.id);
        const artifacts = task.observation?.artifacts || [];
        if (!artifacts.length) continue;
        const attempt = String(task.attempts ?? 1);
        const tDir = await assertSafeTargetDir(path.join(runDir, task.id, attempt));
        if (!runDirExisted && !createdDirs.includes(runDir)) createdDirs.push(runDir);
        else if (!existsSync(tDir)) createdDirs.push(tDir);
        for (const art of artifacts) {
          const packFile = resolvePackFile(art, `${task.check} artifact`, artifactExts);
          await copyVerified(packFile.absPath, await assertSafeTargetFile(tDir, art.name), art.sha256);
        }
      }

      const sidecarsToInsert: Array<{ evidenceId: string; check: SidecarCheck }> = [];
      for (const item of parsed.sidecars || []) {
        readId(item.check.id);
        readId(item.evidenceId);
        const exists = this.db.prepare('SELECT id FROM sidecar_checks WHERE id=?').get(item.check.id);
        if (exists) {
          skippedDuplicates += 1;
          continue;
        }
        const packKey = `${item.check.id}-manifest.c2pa`;
        const found = verifiedFiles.get(packKey);
        if (!found || found.sha256 !== item.check.sidecarSha256) {
          throw new Error('Missing or unverified C2PA sidecar in package.');
        }
        const sDir = await assertSafeTargetDir(path.join(caseRoot, 'sidecars', item.check.id));
        if (!existsSync(sDir)) createdDirs.push(sDir);
        await copyVerified(found.absPath, await assertSafeTargetFile(sDir, 'manifest.c2pa'), item.check.sidecarSha256);
        sidecarsToInsert.push(item);
      }

      const searchesToInsert: Array<{ evidenceId: string; search: SearchResult }> = [];
      for (const item of parsed.sources || []) {
        readId(item.evidenceId);
        const sid = item.search.id && uuid.test(item.search.id) ? item.search.id : randomUUID();
        const exists = this.db.prepare('SELECT id FROM source_searches WHERE id=?').get(sid);
        if (exists) {
          skippedDuplicates += 1;
          continue;
        }
        searchesToInsert.push({ evidenceId: item.evidenceId, search: { ...item.search, id: sid } });
      }

      const targetCase: CaseRecord = existingCase ? {
        ...existingCase,
        evidence: [...existingCase.evidence, ...evidenceToAdd],
        updatedAt: now(),
      } : {
        ...(parsed.caseMeta || {}),
        id: caseId,
        title: (parsed.title || parsed.caseMeta?.title || 'Restored investigation').slice(0, 140),
        code: parsed.caseMeta?.code || `KD-CASE-${caseId.slice(0, 8).toUpperCase()}`,
        priority: parsed.caseMeta?.priority || 'medium',
        category: parsed.caseMeta?.category || 'General Forensics',
        team: parsed.caseMeta?.team?.length ? parsed.caseMeta.team : [{ name: 'KalDrishti Examiner', role: 'Owner' }],
        notes: Array.isArray(parsed.caseMeta?.notes) ? parsed.caseMeta!.notes : [],
        status: parsed.caseMeta?.status || 'active',
        reportDraftsByRun: parsed.caseMeta?.reportDraftsByRun || {},
        createdAt: parsed.caseMeta?.createdAt || run.createdAt || now(),
        updatedAt: now(),
        evidence: evidenceToAdd,
      };
      if (!parsed.caseMeta && !existingCase) {
        warnings.push('Legacy package did not include extended case metadata; default labels were applied.');
      }

      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.saveCase(targetCase);
        this.db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(run.id, caseId, JSON.stringify(run));
        for (const item of sidecarsToInsert) {
          this.db.prepare('INSERT INTO sidecar_checks VALUES (?, ?, ?, ?)').run(item.check.id, caseId, item.evidenceId, JSON.stringify(item.check));
        }
        for (const item of searchesToInsert) {
          this.db.prepare('INSERT INTO source_searches VALUES (?, ?, ?, ?)').run(item.search.id!, caseId, item.evidenceId, JSON.stringify(item.search));
        }
        this.db.exec('COMMIT;');
      } catch (dbErr) {
        try { this.db.exec('ROLLBACK;'); } catch {}
        throw dbErr;
      }

      return {
        caseRecord: targetCase,
        restoredRuns: 1,
        restoredArtifacts,
        skippedDuplicates,
        warnings,
      };
    } catch (error) {
      if (!caseRootExisted && existsSync(caseRoot)) {
        await rm(caseRoot, { recursive: true, force: true }).catch(() => {});
      } else {
        for (const dir of createdDirs) {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
      throw error;
    }
  }
}


