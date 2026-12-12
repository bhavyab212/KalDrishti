export type Role = 'questioned' | 'reference';
export const GENERATOR_PROFILE_COVERAGE = [
  { profile: 'OpenAI GPT Image / ChatGPT', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'OpenAI DALL·E', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Adobe Firefly', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Google Gemini Image / Nano Banana', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Google Imagen', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Google Veo', supportedFields: 'C2PA actions/claim_generator & container metadata', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Microsoft Image Creator', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Midjourney', supportedFields: 'C2PA actions/claim_generator & PNG software/model', scopeNote: 'Recognizes supported credential/metadata fields; not a pixel classifier.' },
  { profile: 'Stable Diffusion', supportedFields: 'C2PA actions/claim_generator & PNG parameters Model / ComfyUI ckpt', scopeNote: 'Prompt prose is ignored; only structured model/checkpoint fields count.' },
  { profile: 'Black Forest Labs FLUX', supportedFields: 'C2PA actions/claim_generator & PNG parameters Model / ComfyUI unet', scopeNote: 'Prompt prose is ignored; only structured model/checkpoint fields count.' },
] as const;
export type MediaKind = 'image' | 'video' | 'audio' | 'document';
export type AudioCheck = 'audioSpeech' | 'audioPartial' | 'audioEdits' | 'audioMusic' | 'audioSinging' | 'audioSound';
export type Check = AudioCheck | 'scene' | 'inspect' | 'screen' | 'generative' | 'tamper' | 'faces' | 'gend' | 'compare' | 'credentials' | 'swin' | 'openfake' | 'spai' | 'detectra' | 'commfor' | 'dima' | 'mvss' | 'physical' | 'synthesis' | 'sbi' | 'mars' | 'ftcn' | 'syncnet' | 'aasist';
export type TaskState = 'queued' | 'running' | 'completed' | 'unavailable' | 'inapplicable' | 'inconclusive' | 'failed' | 'cancelled' | 'interrupted';
export interface Artifact {
  id: string; name: string; mime: string; sha256: string; size: number; kind: 'original' | 'preview' | 'overlay' | 'map';
  pts?: number; timeBaseNum?: number; timeBaseDen?: number; startPts?: number; timeSec?: number; frameIndex?: number;
  sourceWidth?: number; sourceHeight?: number; orientation?: number; cropRect?: [number, number, number, number];
}
export interface FrameScore {
  frameIndex: number; pts: number | null; timeBaseNum?: number; timeBaseDen?: number; startPts?: number; timeSec: number;
  score: number | null; status: 'scored' | 'inconclusive' | 'no_face' | 'no_audio' | 'failed'; reason?: string;
  index?: number; state?: TaskState;
}
export interface AudioFinding { startSec: number; endSec: number; label: string; score?: number }
export interface CoverageStats { examinedRatio?: number; sampledFrames?: number; totalFrames?: number }
export interface KeyFrameInfo { index: number; timeSec: number; label?: string; pts?: number; artifact: Artifact }
export interface TemporalSegment { index: number; label: string; startSec?: number; endSec?: number; score: number; status: 'clear' | 'caution' | 'flagged' }
export interface RegionFinding { id: string; label: string; box: [number, number, number, number]; score: number; kind?: string }
export interface BrowserAcquisition {
  method: 'fetched' | 'crop';
  at: string;
  site?: string;
  page?: string;
  crop?: [number, number, number, number];
}
export interface Evidence {
  acquisition?: BrowserAcquisition;
  id: string; name: string; role: Role; mediaKind?: MediaKind; sha256: string; size: number; format: string;
  width: number; height: number; durationSec?: number; fps?: number; frameCount?: number;
  sampleRate?: number; channels?: number; pageCount?: number; codec?: string;
  keyFrames?: KeyFrameInfo[];
  preview: Artifact; original: Artifact; importedAt: string;
}
export interface CaseNote { id: string; at: string; author: string; text: string; evidenceId?: string; runId?: string; taskId?: string; targetLabel?: string }
export type CaseStatus = 'active' | 'completed' | 'on_hold';
export type CasePriority = 'high' | 'medium' | 'low';
export type CaseType = 'Investigation' | 'Verification' | 'Analysis Only' | 'Training';
export interface CaseTeamMember { name: string; role: 'Owner' | 'Investigator' | 'Analyst' | 'Reviewer' }
export type ReportDisposition = 'not_reviewed' | 'confirm' | 'reject' | 'inconclusive' | 'needs_examination';
export interface CaseReportDraft {
  status: 'draft' | 'reviewed';
  disposition: ReportDisposition;
  dispositionNote?: string;
  executiveSummary?: string;
  updatedAt: string;
  updatedBy?: string;
}
export interface CaseMetadataInput {
  code?: string;
  category?: string;
  priority?: CasePriority;
  caseType?: CaseType;
  description?: string;
  tags?: string[];
  department?: string;
  referenceNumber?: string;
  dueDate?: string;
  accessLevel?: 'Team Only' | 'Private' | 'Organization';
  team?: CaseTeamMember[];
  starred?: boolean;
  status?: CaseStatus;
  notes?: CaseNote[];
  reportDraft?: CaseReportDraft;
  reportDraftsByRun?: Record<string, CaseReportDraft>;
}
export interface StagedCaseFile { path: string; name: string; size: number; format: string; mediaKind?: MediaKind; thumbnail?: string }
export interface CaseRecord extends CaseMetadataInput { browserImageJobs?: string[]; id: string; title: string; createdAt: string; updatedAt: string; evidence: Evidence[] }
export interface Face { id: string; box: [number, number, number, number]; score?: number; proposalScore?: number }
export interface ScreeningBlend {
  id: string; label: string; score?: number; cutoff?: number;
  inputs: Array<{ check: Check; taskId?: string; state?: TaskState; weight?: number; score?: number; feature?: string }>;
}
export interface Observation {
  summary: string; detail?: string; score?: number; semantics?: string; coverage?: string;
  coverageStats?: CoverageStats;
  frameScores?: FrameScore[];
  audioFindings?: AudioFinding[];
  methodVersion?: string; checkpointSha256?: string; device?: string; precision?: string;
  peakVramMb?: number; peakRamMb?: number; timingMs?: number;
  status?: TaskState | string; reason?: string; attempt?: number;
  blends?: ScreeningBlend[]; faces?: Face[]; artifacts?: Artifact[]; metadata?: Record<string, unknown>;
}
export type TaskLiveStage =
  | 'verifying'
  | 'starting'
  | 'preparing'
  | 'warming'
  | 'processing'
  | 'inference'
  | 'postprocess'
  | 'aggregating';
export interface Task { id: string; evidenceId: string; referenceId?: string; check: Check; state: TaskState; attempts: number; liveStage?: TaskLiveStage; liveDetail?: string; startedAt?: string; memoryRetries?: Array<{ attempt: number; reason: string; nextDevice: 'GPU' | 'CPU' }>; gpuBatch?: { gpu: string; freeMiB: number; estimatedMiB: number; peer: string }; observation?: Observation; reason?: string; elapsedMs?: number }
export interface RunEvent { sequence: number; taskId: string; evidenceId: string; at: string; state: TaskState }
export interface Review { id: string; taskId: string; at: string; note: string }
export type EvidenceAssessmentOutcome = 'flagged' | 'clear' | 'inconclusive' | 'running';
export type ImageFindingScope =
  | 'integrity'
  | 'provenance'
  | 'synthesis'
  | 'localization'
  | 'face'
  | 'scene'
  | 'comparison'
  | 'source'
  | 'physical';
export type ImageFindingStatus = 'flagged' | 'clear' | 'inconclusive' | 'unavailable' | 'info';
export type FindingReviewDecision = 'confirm' | 'reject' | 'inconclusive' | 'needs_examination';
export interface FindingReview {
  id: string;
  evidenceId: string;
  findingId: string;
  decision: FindingReviewDecision;
  rationale: string;
  taskId?: string;
  artifactId?: string;
  regionId?: string;
  referenceId?: string;
  sourceUrl?: string;
  sidecarId?: string;
  reviewer?: string;
  at: string;
}
export interface SaveFindingReviewInput {
  evidenceId: string;
  findingId: string;
  decision: FindingReviewDecision;
  rationale: string;
  taskId?: string;
  artifactId?: string;
  regionId?: string;
  referenceId?: string;
  sourceUrl?: string;
  sidecarId?: string;
  reviewer?: string;
}
export interface ImageAssessmentFinding {
  id: string;
  scope: ImageFindingScope;
  status: ImageFindingStatus;
  title: string;
  summary: string;
  limitation?: string;
  evidenceLevel?: 'verified fact' | 'measured difference' | 'screening lead';
  comparisonEvidence?: {
    version: 1;
    where: string;
    basis: string;
    controls: string[];
    method: string[];
  };
  taskId?: string;
  artifactId?: string;
  regionId?: string;
  referenceId?: string;
  review?: FindingReview;
}
export interface ImageAssessment {
  title: string;
  summary: string;
  outcome: EvidenceAssessmentOutcome;
  findings: ImageAssessmentFinding[];
}
export interface AssessImageInput {
  evidence: Evidence;
  run: Run;
  references?: Evidence[];
  sources?: SearchResult[];
  sidecars?: SidecarCheck[];
}
export type ImageFocus = 'automatic' | 'synthesis' | 'edits' | 'face' | 'source';
export interface ImageRunOptions { focus?: ImageFocus; caption?: string; previousRunId?: string }
export interface ImageRoute {
  version: 1; inputSha256: string; focus: ImageFocus; referenceId?: string;
  choices: Array<{ check: Check; selected: boolean; reason: string }>;
}
export interface RunLiveUpdate {
  at: string;
  taskId: string;
  check: Check;
  stage: TaskLiveStage;
  detail: string;
}
export interface Run { id: string; caseId: string; mode: 'quick' | 'case'; createdAt: string; completedAt?: string; observedEtaSec?: number | null; state: 'running' | 'complete' | 'partial' | 'cancelled' | 'interrupted'; tasks: Task[]; events: RunEvent[]; liveUpdates?: RunLiveUpdate[]; reviews: Review[]; findingReviews?: FindingReview[]; imageOptions?: ImageRunOptions; imageRoutes?: Record<string, ImageRoute>; imagePlanVersion?: 1 | 2; imageReferenceId?: string; sceneReleased?: boolean }
export interface PlanRow {
  check: Check; evidenceId: string; readiness: 'ready' | 'unavailable' | 'inapplicable'; reason?: string;
  evidenceName?: string; mediaKind?: MediaKind; methodId?: Check; status?: 'ready' | 'inapplicable' | 'unavailable' | 'blocked'; referenceId?: string;
}
export interface BatchImportSavedItem {
  path: string; name: string; role: Role; evidenceId: string; sha256: string; mediaKind: MediaKind; deduplicated?: boolean;
}
export interface BatchImportFailedItem {
  path: string; name: string; role: Role; reason: string;
}
export interface BatchImportResult {
  caseRecord: CaseRecord; saved: BatchImportSavedItem[]; failed: BatchImportFailedItem[];
}
export interface PackageImportResult {
  caseRecord: CaseRecord; restoredRuns: number; restoredArtifacts: number; skippedDuplicates: number; warnings: string[];
}
export interface ProfileStatus { check: Check; name: string; available: boolean; reason?: string }
export interface Settings { python: string; packPath: string; useGpu: boolean; storage: string; trustAnchors?: string }
export interface SystemMetrics {
  cpuModel: string;
  cpuPercent: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  gpuName?: string;
  gpuPercent?: number;
  vramUsedGb?: number;
  vramTotalGb?: number;
}
export interface Overview { cases: CaseRecord[]; evidence: Array<Evidence & { caseId: string; caseTitle: string }>; runs: Run[] }
export type SearchProvider = 'serper' | 'brave' | 'google';
export type SearchKind = 'text' | 'news' | 'image';
export interface SearchResult {
  id?: string; provider: string; requestType?: 'web' | 'news' | 'image'; locale?: string; status?: 'completed' | 'empty';
  at: string; payloadSha256: string; query?: string;
  candidates: Array<{ title: string; url: string; description?: string; date?: string; source?: string; referenceId?: string; comparisonTaskId?: string }>;
}
export interface PreparedSearch {
  id: string; provider: string; requestType?: 'web' | 'news' | 'image'; locale?: string;
  destination: string; payload: string; sha256: string; caseId: string; evidenceId: string; note?: string;
}
export interface SidecarCheck { id: string; at: string; sidecarSha256: string; assetSha256: string; trustPolicy: string; result: Awaited<ReturnType<typeof import('./c2pa-service.js').validateCredentials>> }
export type MeetingPlatform = 'google_meet' | 'zoom_web' | 'generic';
export type MeetingAlertCategory = 'face_swap' | 'person_swap' | 'multiple_faces' | 'replay_loop' | 'off_screen_gaze';
export type MeetingAlertSeverity = 'attention' | 'high';
export type MeetingSensitivity = 'conservative' | 'balanced' | 'strict';
export interface NormalizedBox { x: number; y: number; w: number; h: number }
export interface MeetingBridgeConfig { enabled: boolean; port: number; sensitivity: MeetingSensitivity; defaultCaseId?: string }
export interface MeetingTargetSummary {
  sessionId: string; targetId: string; participantLabel: string; platform: MeetingPlatform;
  status: 'monitoring' | 'attention' | 'high' | 'unavailable'; note?: string;
}
export interface MeetingAlertPayload {
  alertId: string; sessionId: string; targetId: string; participantLabel: string; platform: MeetingPlatform;
  timestampMs: number; severity: MeetingAlertSeverity; category: MeetingAlertCategory;
  reason: string; caveat: string; frameJpegBase64: string; regionBox: NormalizedBox;
  modelVersions: Record<string, string>; sensitivity: MeetingSensitivity;
}
export interface MeetingMonitorState {
  status: 'stopped' | 'listening' | 'connected'; port: number; hasToken: boolean; provider: string;
  degraded: boolean; sensitivity: MeetingSensitivity; activeTargets: MeetingTargetSummary[];
  recentAlerts: MeetingAlertPayload[];
  config?: MeetingBridgeConfig;
  note?: string;
}
export interface SavedMeetingAlertRecord {
  id: string; caseId: string; evidenceId: string; savedAt: string;
  alertId: string; sessionId: string; targetId: string; participantLabel: string; platform: MeetingPlatform;
  timestampMs: number; severity: MeetingAlertSeverity; category: MeetingAlertCategory;
  reason: string; caveat: string; regionBox: NormalizedBox;
  modelVersions: Record<string, string>; sensitivity: MeetingSensitivity;
}
export type BrowserPlan = Pick<ImageRunOptions, 'focus' | 'caption'>;

export interface WorkspaceAPI {
  browserImageConnected(): Promise<boolean>;
  overview(): Promise<Overview>;
  history(): Promise<Run[]>;
  saveKey(provider: SearchProvider, key: string): Promise<void>;
  configuredKeys(): Promise<Record<SearchProvider, boolean>>;
  prepareSearch(caseId: string, evidenceId: string, kind: SearchKind, query: string, options?: { provider?: SearchProvider; gl?: string; hl?: string; num?: number }): Promise<PreparedSearch>;
  submitSearch(id: string): Promise<SearchResult>;
  cancelSearch(id: string): Promise<void>;
  listSearches(caseId: string, evidenceId: string): Promise<SearchResult[]>;
  addSource(caseId: string, evidenceId: string, url: string, note: string): Promise<SearchResult>;
  openSource(url: string): Promise<void>;
  linkSource(caseId: string, evidenceId: string, searchId: string, url: string, referenceId: string, comparisonTaskId?: string): Promise<SearchResult>;
  inspectEvidenceCredentials(caseId: string, evidenceId: string): Promise<SidecarCheck['result']>;
  inspectCredentialsFile(withSidecar: boolean): Promise<{ name: string; result: SidecarCheck['result'] } | null>;
  validateSidecar(caseId: string, evidenceId: string): Promise<SidecarCheck | null>;
  sidecarChecks(caseId: string, evidenceId: string): Promise<SidecarCheck[]>;
  cases(): Promise<CaseRecord[]>;
  create(title: string, meta?: CaseMetadataInput): Promise<CaseRecord>;
  updateCaseMeta(caseId: string, patch: CaseMetadataInput): Promise<CaseRecord>;
  addCaseNote(caseId: string, text: string, author?: string, link?: { evidenceId?: string; runId?: string; taskId?: string }): Promise<CaseRecord>;
  pickImageFiles(): Promise<StagedCaseFile[]>;
  importFiles(caseId: string, files: Array<{ path: string; role: Role }>): Promise<BatchImportResult>;
  importEvidence(caseId: string, role: Role): Promise<BatchImportResult>;
  importCasePackage(): Promise<PackageImportResult | null>;
  runs(caseId: string): Promise<Run[]>;
  plan(caseId: string, referenceId?: string, evidenceIds?: string[]): Promise<PlanRow[]>;
  start(caseId: string, referenceId?: string, evidenceIds?: string[], imageOptions?: ImageRunOptions): Promise<Run>;
  quick(): Promise<{ caseRecord: CaseRecord; run: Run } | null>;
  cancel(caseId: string, runId: string): Promise<Run>;
  resume(caseId: string, runId: string): Promise<Run>;
  preview(caseId: string, artifactId: string): Promise<string>;
  review(caseId: string, runId: string, taskId: string, note: string): Promise<Run>;
  saveFindingReview(caseId: string, runId: string, input: SaveFindingReviewInput): Promise<Run>;
  exportRun(caseId: string, runId: string, includeOriginals: boolean): Promise<string | null>;
  exportPdf(caseId: string, suggestedFilename: string, htmlDocument: string): Promise<string | null>;
  openLegacy(): Promise<string | null>;
  settings(): Promise<Settings>;
  ready(): Promise<ProfileStatus[]>;
  choose(kind: 'python' | 'pack' | 'trust'): Promise<Settings>;
  setGpu(enabled: boolean): Promise<Settings>;
  handoff(): Promise<{ caseId: string; runId?: string; mode: 'case' | 'quick'; browserPlan?: BrowserPlan } | null>;
  metrics(): Promise<SystemMetrics>;
  onRun(listener: (run: Run) => void): () => void;
  onHandoff(listener: (event: { caseId: string; runId?: string; mode: 'case' | 'quick' | 'pick-quick'; browserPlan?: BrowserPlan }) => void): () => void;
  meetingState(): Promise<MeetingMonitorState>;
  setMeetingBridge(enabled: boolean, port?: number): Promise<{ state: MeetingMonitorState; token?: string }>;
  rotateMeetingToken(): Promise<{ state: MeetingMonitorState; token: string }>;
  revokeMeetingBridge(): Promise<MeetingMonitorState>;
  setMeetingConfig(patch: Partial<MeetingBridgeConfig>): Promise<MeetingBridgeConfig>;
  saveMeetingAlert(caseId: string, alert: MeetingAlertPayload): Promise<{ evidence: Evidence; record: SavedMeetingAlertRecord }>;
  meetingAlerts(caseId: string, evidenceId?: string): Promise<SavedMeetingAlertRecord[]>;
  dismissMeetingAlert(alertId: string): Promise<MeetingMonitorState>;
  onMeetingState(listener: (state: MeetingMonitorState) => void): () => void;
  onMeetingAlert(listener: (alert: MeetingAlertPayload) => void): () => void;
}
export const checkLabels: Record<Check, string> = {
  scene: 'Local scene review',
  inspect: 'File integrity and media inspection', screen: 'Whole-image / keyframe synthesis (Smaug)',
  generative: 'Generative edit regions', tamper: 'General tamper regions', faces: 'Face manipulation (DFD-HR)',
  compare: 'Reference comparison', credentials: 'Content Credentials',
  swin: 'Whole-image screening · SwinV2', openfake: 'Whole-image screening · OpenFake SwinV2',
  spai: 'Whole-image screening · SPAI', gend: 'Face manipulation · GenD', detectra: 'Whole-image screening · Detectra',
  commfor: 'Whole-image screening · Community Forensics', dima: 'Whole-image screening · dima806 ViT',
  sbi: 'Face manipulation · SBI', mvss: 'Local manipulation · MVSS-Net', physical: 'Physical & continuity diagnostics', synthesis: 'Combined synthesis assessment',
  mars: 'Native video synthesis · MARS (R01)', ftcn: 'Video temporal face · FTCN (R04b)',
  syncnet: 'Audio-visual sync lead · SyncNet (R12)', aasist: 'Synthetic speech · AASIST (Held)',
  audioSpeech: 'Synthetic speech · Pella v2', audioPartial: 'Partial speech replacement · PartialSpoof A3',
  audioEdits: 'Recording edit leads · A4', audioMusic: 'Synthetic music · Fakeprint',
  audioSinging: 'Synthetic singing · CtrSVDD', audioSound: 'Synthetic environmental sound · EnvSDD',
};
