import { ImageFindings } from './image-findings';
import { MatrixPulse, centerElementInContainer } from './matrix-loader';
import { EvidenceInspector } from './evidence-inspector';
import { normalizeInspectExhibit, type InspectExhibitState } from './examination-workspace';
import { imageFocusOptions } from './image-routing';
import type { ImageFocus, ImageRunOptions } from './contracts';
import { useEffect, useRef, useState } from 'react';
import {
  Activity, AlertCircle, AlertTriangle, ArrowLeft, ArrowRight, ArrowUpRight, Award, BadgeCheck,
  Calendar, Check as CheckIcon, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck,
  CircleX, Clock, Copy, Cpu, Database, Download, FileAudio, FileCheck, FileCode, FileImage,
  FileText, Flame, FolderOpen, FolderPlus, HardDrive, History, Images, Info, Layers, LoaderCircle, Lock,
  MessageSquare, PauseCircle, Play, Plus, Printer, ScanFace, ScanLine, Search, Shield,
  ShieldCheck, SlidersHorizontal, SplitSquareHorizontal, Square, Star, Terminal, Upload, Users,
  Video, X, Zap, ZoomIn, ZoomOut
} from 'lucide-react';
import {
  GENERATOR_PROFILE_COVERAGE,
  type Artifact, type CaseMetadataInput, type CaseRecord, type CaseTeamMember, type Check, type Evidence, type PlanRow,
  type PreparedSearch, type ProfileStatus, type RegionFinding, type Role, type Run, type SavedMeetingAlertRecord,
  type SearchKind, type SearchProvider, type SearchResult, type SidecarCheck, type SystemMetrics, type Task,
  type TemporalSegment, type WorkspaceAPI
} from './contracts';
import { credentialBadge } from './credential-badge';
import { CredentialDetails } from './credential-details';
import { AudioResults } from './audio-results';
import { comparedFaces, isAudioCheck, models, techniques } from './analysis-catalog';
import { meetingCategoryLabel, meetingPlatformLabel, regionBoxStyle } from './meeting-ui-helpers';

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const shortTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const formatSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;
const formatDuration = (sec?: number) => {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const stateText: Record<string, string> = {
  partial: 'Limited coverage', complete: 'Finished', completed: 'Completed', running: 'Running',
  queued: 'Queued', unavailable: 'Unavailable', inapplicable: 'Not applicable', inconclusive: 'Inconclusive',
  failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted',
};
const displayState = (state: string) => stateText[state] || state;

function mediaKindOf(ev?: Evidence): 'image' | 'video' | 'audio' | 'document' {
  if (!ev) return 'image';
  if (ev.mediaKind) return ev.mediaKind;
  const low = ev.name.toLowerCase();
  if (/\.(mp4|mov|avi|mkv|webm)$/i.test(low)) return 'video';
  if (/\.(wav|mp3|flac|ogg|m4a)$/i.test(low)) return 'audio';
  if (/\.(pdf|docx|txt|md)$/i.test(low)) return 'document';
  return 'image';
}

function MediaIcon({ kind, size = 16 }: { kind: 'image' | 'video' | 'audio' | 'document'; size?: number }) {
  if (kind === 'video') return <Video size={size} aria-hidden="true" />;
  if (kind === 'audio') return <FileAudio size={size} aria-hidden="true" />;
  if (kind === 'document') return <FileText size={size} aria-hidden="true" />;
  return <FileImage size={size} aria-hidden="true" />;
}

function StatusPill({ value }: { value: string }) {
  return <span className={`status status-${value}`}>
    {value === 'completed' || value === 'complete' ? <CheckIcon size={12} strokeWidth={2.6} aria-hidden="true" />
      : value === 'running' || value === 'queued' ? <Zap size={12} aria-hidden="true" />
        : value === 'partial' || value === 'inconclusive' ? <AlertTriangle size={12} aria-hidden="true" />
          : value === 'interrupted' ? <AlertCircle size={12} aria-hidden="true" />
            : value === 'cancelled' || value === 'failed' ? <X size={12} strokeWidth={2.5} aria-hidden="true" />
              : <i aria-hidden="true" />}
    <span>{displayState(value)}</span>
  </span>;
}

function SegmentedBar({ pct, active = false, tone = 'blue' }: { pct: number; active?: boolean; tone?: 'blue' | 'green' | 'amber' | 'rose' }) {
  const safe = Math.max(0, Math.min(100, pct));
  const totalSegments = 16;
  const filledSegments = Math.floor((safe / 100) * totalSegments);
  const partialFill = ((safe / 100) * totalSegments) - filledSegments;
  return (
    <div className={`seg-progress-track tone-${tone}${active ? ' is-running' : ''}`} role="progressbar" aria-valuenow={Math.round(safe)} aria-valuemin={0} aria-valuemax={100}>
      {Array.from({ length: totalSegments }).map((_, idx) => {
        const isDone = idx < filledSegments;
        const isActive = active && idx === filledSegments && safe < 100;
        const fillPct = isDone ? 100 : isActive ? Math.max(25, Math.round(partialFill * 100)) : 0;
        return <span key={idx} className={`seg-cell${isDone ? ' done' : ''}${isActive ? ' active' : ''}`}>
          <i className="seg-fill" style={{ width: `${fillPct}%` }} />
        </span>;
      })}
    </div>
  );
}

function useArtifactPreview(api: WorkspaceAPI, caseId?: string, artifact?: Artifact) {
  const [view, setView] = useState<{ id: string; image?: string }>();
  useEffect(() => {
    if (!caseId || !artifact) return;
    let live = true;
    api.preview(caseId, artifact.id).then(image => { if (live) setView({ id: artifact.id, image }); }, () => {});
    return () => { live = false; };
  }, [api, caseId, artifact?.id]);
  return artifact && artifact.id === view?.id ? view.image : undefined;
}

function MediaThumb({ api, caseId, evidence, decorative = true }: { api: WorkspaceAPI; caseId: string; evidence: Evidence; decorative?: boolean }) {
  const image = useArtifactPreview(api, caseId, evidence.preview);
  const kind = mediaKindOf(evidence);
  return <span className="run-thumb">
    {image ? <img src={image} alt={decorative ? '' : evidence.name} /> : <MediaIcon kind={kind} size={18} />}
    <span className="run-thumb-badge">{evidence.format?.toUpperCase() || kind.toUpperCase()}</span>
  </span>;
}

function KeyFrameThumb({ api, caseId, artifact, label, active, onClick }: {
  api: WorkspaceAPI; caseId: string; artifact: Artifact; label: string; active: boolean; onClick: () => void;
}) {
  const src = useArtifactPreview(api, caseId, artifact);
  return <button type="button" className={`cw-kf-card${active ? ' active' : ''}`} onClick={onClick}>
    <span className="cw-kf-frame">{src ? <img src={src} alt="" /> : <FileImage size={16} />}</span>
    <small>{label}</small>
  </button>;
}

function MapTile({ api, caseId, artifact, label, active, onClick }: {
  api: WorkspaceAPI; caseId: string; artifact: Artifact; label: string; active: boolean; onClick: () => void;
}) {
  const src = useArtifactPreview(api, caseId, artifact);
  return <button type="button" className={`cw-map-pill${active ? ' active' : ''}`} onClick={onClick}>
    <span>{label}</span>
    {src && <i className="cw-map-dot" aria-hidden="true" />}
  </button>;
}

function MeetingRegionOverlay({ alerts }: { alerts: SavedMeetingAlertRecord[] }) {
  if (!alerts.length) return null;
  return <>
    {alerts.map(alert => (
      <div
        key={alert.id}
        className={`cw-meeting-region-box severity-${alert.severity}`}
        style={regionBoxStyle(alert.regionBox)}
        role="region"
        aria-label={`Saved meeting alert region: ${meetingCategoryLabel(alert.category)}`}
      >
        <span>{meetingCategoryLabel(alert.category)} · {alert.severity === 'high' ? 'High' : 'Attention'}</span>
      </div>
    ))}
  </>;
}

function MeetingAlertMetadataCard({ alerts }: { alerts: SavedMeetingAlertRecord[] }) {
  if (!alerts.length) return null;
  return (
    <section className="panel cw-card cw-meeting-meta-card" aria-label="Saved meeting triage alert">
      <div className="cw-card-head">
        <h2><AlertTriangle size={16} /> Saved Meeting Triage Alert</h2>
        <span className="count">{alerts.length}</span>
      </div>
      <div className="cw-meeting-meta-list">
        {alerts.map(alert => (
          <div key={alert.id} className="cw-meeting-meta-item">
            <div className="cw-meeting-meta-badges">
              <span className={`qa-pill tone-${alert.severity === 'high' ? 'rose' : 'amber'}`}>
                {alert.severity === 'high' ? 'High' : 'Attention'}
              </span>
              <strong>{meetingCategoryLabel(alert.category)}</strong>
            </div>
            <dl className="qa-meta-list compact">
              <div><dt>Participant</dt><dd>{alert.participantLabel} · {meetingPlatformLabel(alert.platform)}</dd></div>
              <div><dt>Timestamp</dt><dd>{dates.format(new Date(alert.timestampMs))}</dd></div>
              <div><dt>Reason</dt><dd>{alert.reason}</dd></div>
            </dl>
            <div className="qa-coverage-note cw-meeting-caveat" role="note">
              <Info size={14} />
              <span><b>Caveat:</b> {alert.caveat}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export type CaseTab = 'overview' | 'evidence' | 'analysis' | 'findings' | 'timeline' | 'team' | 'notes' | 'reports';

type WorkspaceRegionFinding = {
  id: string;
  label: string;
  box: [number, number, number, number];
  score: number | null;
  kind?: string;
  frameIndex?: number;
  timeSec?: number;
};

export function CaseWorkspaceView({
  api, caseRecord, runs, history, run, setRunId, evidenceId, setEvidenceId, referenceId, setReferenceId,
  activeTask, setTaskId, initialArtifactId, layer, setLayer, rows, allPlanRows, onSelectedEvidenceChange, profiles, sidecars, sourceResults,
  query, setQuery, prepared, setPrepared, manualUrl, setManualUrl, manualNote, setManualNote,
  busy, running, preferredTab, browserPlan, showCreatedBanner, onDismissCreatedBanner, onGoCases, onAddEvidence,
  onStartRun, onCancelRun, onResumeRun, onExportDialog, onOpenFullReport, onOpenLegacyRun,
  onReviewTask, onRunUpdated, onAddCaseNote, onUpdateCaseMeta, onValidateSidecar,
  onPrepareSearch, onSubmitSearch, onCancelSearch, onOpenSource, onAddManualSource, onLinkSource,
}: {
  api: WorkspaceAPI;
  caseRecord: CaseRecord;
  runs: Run[];
  history: Run[];
  run?: Run;
  setRunId: (id: string) => void;
  evidenceId: string;
  setEvidenceId: (id: string) => void;
  referenceId: string;
  setReferenceId: (id: string) => void;
  activeTask?: Task;
  setTaskId: (id: string) => void;
  initialArtifactId?: string;
  layer: string;
  setLayer: (v: string) => void;
  rows: PlanRow[];
  allPlanRows?: PlanRow[];
  onSelectedEvidenceChange?: (ids: string[]) => void;
  profiles: ProfileStatus[];
  sidecars: SidecarCheck[];
  sourceResults: SearchResult[];
  query: string;
  setQuery: (v: string) => void;
  prepared?: PreparedSearch;
  setPrepared: (v: PreparedSearch | undefined) => void;
  manualUrl: string;
  setManualUrl: (v: string) => void;
  manualNote: string;
  setManualNote: (v: string) => void;
  busy: boolean;
  running: boolean;
  preferredTab?: CaseTab;
  browserPlan?: import('./contracts.js').BrowserPlan;
  showCreatedBanner: boolean;
  onDismissCreatedBanner: () => void;
  onGoCases: () => void;
  onAddEvidence: (role: Role) => void;
  onStartRun: (evidenceIds?: string[], options?: ImageRunOptions, overrideReferenceId?: string) => Promise<void>;
  onCancelRun: (caseId: string, runId: string) => Promise<void>;
  onResumeRun: (caseId: string, runId: string) => Promise<void>;
  onExportDialog: () => void;
  onOpenFullReport: (runItem: Run) => void;
  onOpenLegacyRun: () => void;
  onReviewTask: (taskId: string, note: string) => Promise<void>;
  onRunUpdated?: (run: Run) => void;
  onAddCaseNote: (text: string, link?: { evidenceId?: string; runId?: string; taskId?: string }) => Promise<void>;
  onUpdateCaseMeta: (patch: CaseMetadataInput) => Promise<void>;
  onValidateSidecar: () => Promise<void>;
  onPrepareSearch: (kind: SearchKind, options?: { provider?: SearchProvider; gl?: string; hl?: string; num?: number }) => Promise<void>;
  onSubmitSearch: (id: string) => Promise<void>;
  onCancelSearch: (id: string) => Promise<void>;
  onOpenSource: (url: string) => Promise<void>;
  onAddManualSource: () => Promise<void>;
  onLinkSource: (searchId: string, url: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<Exclude<CaseTab, 'findings'>>(() => (preferredTab === 'findings' ? 'analysis' : preferredTab || 'overview'));
  const [analysisMode, setAnalysisMode] = useState<'pipeline' | 'findings'>(() =>
    preferredTab === 'findings' || (!!run && run.state !== 'running') ? 'findings' : 'pipeline',
  );
  useEffect(() => {
    setTab(preferredTab === 'findings' ? 'analysis' : preferredTab || 'overview');
    if (preferredTab === 'findings') {
      setAnalysisMode('findings');
    } else {
      setAnalysisMode(run && run.state !== 'running' ? 'findings' : 'pipeline');
    }
  }, [caseRecord.id, preferredTab]);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedEvHash, setCopiedEvHash] = useState(false);
  const [selectedEvIds, setSelectedEvIds] = useState<string[]>(() => caseRecord.evidence.filter(e => e.role === 'questioned').map(q => q.id));
  const [findingSubTab, setFindingSubTab] = useState<'faces' | 'tampering' | 'integrity' | 'models'>('tampering');
  const [selectedMapIdx, setSelectedMapIdx] = useState(0);
  const [imageFocus, setImageFocus] = useState<ImageFocus>('automatic');
  const [imageCaption, setImageCaption] = useState('');
  useEffect(() => {
    if (!browserPlan) return;
    setAnalysisMode('pipeline');
    setImageFocus(browserPlan.focus || 'automatic');
    setImageCaption(browserPlan.caption || '');
  }, [browserPlan]);
  const [selectedKfIdx, setSelectedKfIdx] = useState<number | null>(null);
  const [viewKfStill, setViewKfStill] = useState(false);
  const [splitReveal, setSplitReveal] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [examinerNoteDraft, setExaminerNoteDraft] = useState('');
  const [caseNoteDraft, setCaseNoteDraft] = useState('');
  const [noteLinkEvId, setNoteLinkEvId] = useState('');
  const [noteLinkRunId, setNoteLinkRunId] = useState('');
  const [noteLinkTaskId, setNoteLinkTaskId] = useState('');
  const [showCaseNoteInput, setShowCaseNoteInput] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<CaseTeamMember['role']>('Investigator');
  const [sysMetrics, setSysMetrics] = useState<SystemMetrics>();
  const [nowTick, setNowTick] = useState(Date.now());
  const [searchProvider, setSearchProvider] = useState<'serper' | 'brave'>('serper');
  const [searchMode, setSearchMode] = useState<'text' | 'news'>('text');
  const [searchGl, setSearchGl] = useState('us');
  const [searchHl, setSearchHl] = useState('en');
  const [savedMeetingAlerts, setSavedMeetingAlerts] = useState<SavedMeetingAlertRecord[]>([]);
  const [inspectedExhibit, setInspectedExhibit] = useState<InspectExhibitState | undefined>();
  const wasRunningIdRef = useRef<string | null>(null);
  const findingAudioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const evVideoRef = useRef<HTMLVideoElement | null>(null);

  const questioned = caseRecord.evidence.filter(e => e.role === 'questioned');
  const selectedQuestioned = selectedEvIds.filter(id => questioned.some(q => q.id === id));
  const references = caseRecord.evidence.filter(e => e.role === 'reference');
  const currentEvidence = caseRecord.evidence.find(e => e.id === evidenceId) || questioned[0] || caseRecord.evidence[0];
  const currentRef = references.find(e => e.id === referenceId);
  const currentKind = mediaKindOf(currentEvidence);
  const currentIndex = questioned.findIndex(e => e.id === currentEvidence?.id);

  // Auto-select newly imported questioned items while preserving explicit user unchecks
  const knownQRef = useRef<string[]>([]);
  const qKey = questioned.map(q => q.id).join(',');
  useEffect(() => {
    const currentIds = questioned.map(q => q.id);
    const prevKnown = new Set(knownQRef.current);
    const newlyAdded = currentIds.filter(id => !prevKnown.has(id));
    knownQRef.current = currentIds;
    setSelectedEvIds(prev => {
      const valid = prev.filter(id => currentIds.includes(id));
      if (newlyAdded.length) return Array.from(new Set([...valid, ...newlyAdded]));
      return valid.length ? valid : currentIds;
    });
  }, [caseRecord.id, qKey]);

  useEffect(() => {
    onSelectedEvidenceChange?.(selectedEvIds);
  }, [selectedEvIds.join(','), onSelectedEvidenceChange]);

  // Auto-transition in-place from Pipeline -> Findings when a tracked run finishes
  useEffect(() => {
    if (run?.state === 'running') {
      wasRunningIdRef.current = run.id;
    } else if (wasRunningIdRef.current && run && wasRunningIdRef.current === run.id) {
      wasRunningIdRef.current = null;
      setAnalysisMode('findings');
      if (tab === 'overview') setTab('analysis');
    }
  }, [run?.id, run?.state, tab]);

  // Live metrics & decisecond timer polling while active
  useEffect(() => {
    const viewingPipeline = tab === 'analysis' && analysisMode === 'pipeline';
    if (!viewingPipeline && run?.state !== 'running') return;
    let alive = true;
    const poll = () => {
      void api.metrics().then(m => { if (alive) setSysMetrics(m); }, () => {});
    };
    poll();
    const timer = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [api, tab, analysisMode, run?.state]);

  useEffect(() => {
    if (run?.state !== 'running') return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [run?.state]);

  const tasks = run?.tasks.filter(t => t.evidenceId === currentEvidence?.id) || [];
  const pipelineListRef = useRef<HTMLDivElement>(null);
  const activePipeRowRef = useRef<HTMLDivElement>(null);
  const activePipeKey = tasks.filter(t => t.state === 'running').map(t => t.id).join(',');
  useEffect(() => {
    if (tab !== 'analysis' || analysisMode !== 'pipeline' || run?.state !== 'running' || !activePipeKey) return;
    const raf = window.requestAnimationFrame(() => {
      centerElementInContainer(pipelineListRef.current, activePipeRowRef.current);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [tab, analysisMode, run?.state, activePipeKey]);
  const selectedTask = activeTask && tasks.some(t => t.id === activeTask.id) ? activeTask : (tasks.find(t => t.check === 'synthesis') || tasks[0]);
  useEffect(() => setExaminerNoteDraft(''), [selectedTask?.id]);
  useEffect(() => { setSelectedMapIdx(0); setSelectedKfIdx(null); setViewKfStill(false); setInspectedExhibit(undefined); }, [currentEvidence?.id, run?.id]);
  useEffect(() => {
    if (!activeTask || !tasks.some(t => t.id === activeTask.id)) return;
    const matchedArtifact = initialArtifactId
      ? activeTask.observation?.artifacts?.find(a => a.id === initialArtifactId)
      : undefined;
    setInspectedExhibit(prev =>
      prev?.task.id === activeTask.id && (!initialArtifactId || prev.artifact?.id === initialArtifactId)
        ? prev
        : { task: activeTask, artifact: matchedArtifact },
    );
  }, [activeTask?.id, initialArtifactId]);
  useEffect(() => {
    let live = true;
    if (!currentEvidence?.id || typeof api.meetingAlerts !== 'function') {
      setSavedMeetingAlerts([]);
      return;
    }
    void api.meetingAlerts(caseRecord.id, currentEvidence.id).then(
      rows => { if (live) setSavedMeetingAlerts(rows); },
      () => { if (live) setSavedMeetingAlerts([]); }
    );
    return () => { live = false; };
  }, [api, caseRecord.id, currentEvidence?.id]);

  // Preview artifacts resolution
  const activeKeyFrameObj = selectedKfIdx != null ? currentEvidence?.keyFrames?.[selectedKfIdx] : undefined;
  const activeKeyFrame = activeKeyFrameObj?.artifact;
  const previewSrc = useArtifactPreview(api, caseRecord.id, (viewKfStill && activeKeyFrame) ? activeKeyFrame : currentEvidence?.preview);
  const refPreviewSrc = useArtifactPreview(api, caseRecord.id, currentRef?.preview);

  const taskArtifacts = tasks.flatMap(t => (t.observation?.artifacts || []).map(a => ({ task: t, artifact: a })));
  const overlayCandidates = taskArtifacts.filter(x => x.artifact.kind === 'overlay' || x.artifact.name === 'examined-face-crops.jpg');
  const chosenOverlay = selectedTask?.observation?.artifacts?.find(a => a.kind === 'overlay' || a.name === 'examined-face-crops.jpg')
    || overlayCandidates[0]?.artifact;
  const overlaySrc = useArtifactPreview(api, caseRecord.id, chosenOverlay);

  const mapCandidates = taskArtifacts.filter(x => x.artifact.kind === 'map' && x.artifact.mime.startsWith('image/'));
  const selectedMapEntry = mapCandidates[selectedMapIdx] || mapCandidates[0];
  const selectedMapSrc = useArtifactPreview(api, caseRecord.id, selectedMapEntry?.artifact);

  const mediaUrl = currentEvidence ? `kaldrishti-media://case/${caseRecord.id}/${currentEvidence.id}` : '';
  const code = caseRecord.code || `KD-CASE-${short(caseRecord.id)}`;
  const priority = caseRecord.priority || 'medium';
  const status = caseRecord.status || (run?.state === 'running' ? 'active' : run?.state === 'complete' ? 'completed' : 'active');
  const team = caseRecord.team?.length ? caseRecord.team : [{ name: 'KalDrishti Examiner', role: 'Owner' as const }];
  const caseNotes = caseRecord.notes || [];
  const caseRuns = runs.filter(r => r.mode === 'case');

  // Verdict & metrics for current evidence
  const synthesisTask = tasks.find(t => t.check === 'synthesis');
  const physicalTask = tasks.find(t => t.check === 'physical');
  const credentialsTask = tasks.find(t => t.check === 'credentials');
  const credentialMetadata = credentialsTask?.observation?.metadata;
  const credentialStatus = credentialBadge(credentialsTask);
  const generatorSummary = typeof credentialMetadata?.generatorSummary === 'string' ? credentialMetadata.generatorSummary : '';

  const inspectTask = tasks.find(t => t.check === 'inspect');
  const compareTask = tasks.find(
    t => t.check === 'compare' && (!currentRef || !t.referenceId || t.referenceId === currentRef.id),
  );
  const faceTasks = tasks.filter(t => t.check === 'faces' || t.check === 'sbi');
  const faceComparisons = comparedFaces(tasks);

  const refCompatible = !!currentEvidence && !!currentRef && (
    (currentKind === 'image' && mediaKindOf(currentRef) === 'image') || (currentKind !== 'audio' && compareTask?.state === 'completed')
  );

  const primaryScore = currentKind === 'audio' || currentKind === 'document'
    ? physicalTask?.observation?.score
    : (synthesisTask?.observation?.score ?? physicalTask?.observation?.score);
  const primaryPct = primaryScore != null ? Number((primaryScore * 100).toFixed(1)) : undefined;
  const isFlagged = (primaryScore != null && primaryScore >= 0.5)
    || tasks.some(t => !isAudioCheck(t.check) && t.state === 'completed' && t.observation?.score != null && t.observation.score >= 0.5);
  const isHtml5Video = !!currentEvidence && /\.(mp4|webm|mov)$/i.test(currentEvidence.name);
  const verdictTone = isFlagged ? 'rose' : (synthesisTask?.state === 'completed' || ((currentKind === 'audio' || currentKind === 'document') && physicalTask?.state === 'completed')) ? 'slate' : 'amber';

  const activeExhibit: InspectExhibitState | undefined = inspectedExhibit;

  const timelineSegments: TemporalSegment[] = (() => {
    if (currentKind === 'audio') return [];
    const fromPhys = physicalTask?.observation?.metadata?.temporalSegments as TemporalSegment[] | undefined;
    if (Array.isArray(fromPhys) && fromPhys.length) return fromPhys;
    const fromSyn = tasks.find(t => Array.isArray(t.observation?.metadata?.temporalSegments))?.observation?.metadata?.temporalSegments as TemporalSegment[] | undefined;
    if (Array.isArray(fromSyn) && fromSyn.length) return fromSyn;
    // Honest per-check signal bars for still images
    return tasks.filter(t => !isAudioCheck(t.check) && t.observation?.score != null).map((t, idx) => {
      const s = t.observation!.score!;
      return { index: idx, label: techniques[t.check].name, score: Number(s.toFixed(3)), status: s >= 0.5 ? 'flagged' : s >= 0.3 ? 'caution' : 'clear' };
    });
  })();

  const regionFindings: WorkspaceRegionFinding[] = (() => {
    const rawRegions = physicalTask?.observation?.metadata?.regions as Array<Omit<WorkspaceRegionFinding, 'score'> & { score?: number | null }> | undefined;
    if (Array.isArray(rawRegions) && rawRegions.length) {
      return rawRegions.map(r => ({ ...r, score: typeof r.score === 'number' ? r.score : null }));
    }
    return faceComparisons.map(f => ({
      id: f.id,
      label: `${f.id} (${f.dfd != null ? 'DFD-HR' : 'SBI'})`,
      box: f.box,
      score: f.dfd ?? f.sbi ?? null,
      kind: 'face',
    }));
  })();

  const activeFrameRegions = regionFindings.filter(r => {
    if (currentKind !== 'video') return true;
    if (selectedKfIdx == null) return r.frameIndex == null;
    return r.frameIndex == null || r.frameIndex === activeKeyFrameObj?.index;
  });

  const activeRunTasks = run?.tasks || [];
  const resolvedCount = activeRunTasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const currentEvResolvedCount = tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const runPct = activeRunTasks.length ? Math.round((resolvedCount / activeRunTasks.length) * 100) : 0;
  const runningTasks = activeRunTasks.filter(t => t.state === 'running');
  const runningTask = runningTasks[0];
  const completedFindingsCount = activeRunTasks.filter(t => t.state === 'completed' && !!t.observation).length;
  const runEndMs = run ? (run.state === 'running' ? nowTick : new Date(run.completedAt || run.events.at(-1)?.at || run.createdAt).getTime()) : 0;
  const runElapsedSec = run ? Math.max(0, (runEndMs - new Date(run.createdAt).getTime()) / 1000) : 0;
  const latestImportedAt = caseRecord.evidence.length
    ? caseRecord.evidence.reduce((max, item) => (item.importedAt > max ? item.importedAt : max), caseRecord.evidence[0].importedAt)
    : undefined;
  const latestRunActivityAt = run ? (run.events.at(-1)?.at || run.completedAt || run.createdAt) : undefined;

  const copyCode = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1500);
    });
  };

  const copyEvHash = (hash: string) => {
    void navigator.clipboard.writeText(hash).then(() => {
      setCopiedEvHash(true);
      window.setTimeout(() => setCopiedEvHash(false), 1500);
    });
  };

  const seekVideoTo = (timeSec: number, kfIdx?: number) => {
    if (kfIdx != null) setSelectedKfIdx(kfIdx);
    setViewKfStill(false);
    if (videoRef.current && Number.isFinite(timeSec)) {
      videoRef.current.currentTime = Math.max(0, timeSec);
    }
    if (evVideoRef.current && Number.isFinite(timeSec)) {
      evVideoRef.current.currentTime = Math.max(0, timeSec);
    }
  };

  const launchAnalysis = () => {
    if (!selectedQuestioned.length) return;
    setTab('analysis');
    setAnalysisMode('pipeline');
    void onStartRun(selectedQuestioned, { focus: imageFocus, caption: imageCaption });
  };

  const stepEv = (delta: number) => {
    if (questioned.length <= 1) return;
    const nextIdx = (Math.max(0, currentIndex) + delta + questioned.length) % questioned.length;
    setEvidenceId(questioned[nextIdx].id);
    setTaskId('');
    setLayer('Original');
  };

  return <div className="page cw-page">
    {showCreatedBanner && <div className="cw-created-banner" role="status">
      <div className="cw-created-left">
        <span className="cw-created-ico" aria-hidden="true"><CircleCheck size={20} /></span>
        <div>
          <b>Case Created Successfully</b>
          <p>Your case has been created and is ready for forensic investigation.</p>
        </div>
      </div>
      <div className="cw-created-right">
        <div className="cw-id-chip">
          <small>Case ID:</small>
          <b>{code}</b>
          <button type="button" className="icon ghost" aria-label="Copy Case ID" onClick={copyCode}>
            {copiedId ? <CheckIcon size={13} className="copied-check" /> : <Copy size={13} />}
          </button>
        </div>
        <button type="button" className="secondary small" onClick={onGoCases}>View Case History <ArrowRight size={13} /></button>
        <button type="button" className="icon ghost" aria-label="Dismiss banner" onClick={onDismissCreatedBanner}><X size={16} /></button>
      </div>
    </div>}

    <div className="cw-header panel">
      <div className="cw-head-main">
        <span className="hero-badge cw-head-badge" aria-hidden="true"><FolderOpen size={19} /></span>
        <div className="cw-head-title">
          <h1 title={caseRecord.title}>{caseRecord.title}</h1>
          <div className="cw-head-meta">
            <code>{code}</code>
            <span>·</span>
            <span>{caseRecord.category || 'Forensic Investigation'}</span>
            <span className={`case-pri pri-${priority}`}>{priority === 'high' ? '» High Priority' : priority === 'low' ? '⌄ Low Priority' : '= Medium Priority'}</span>
            <span className={`case-pill case-pill-${status === 'completed' ? 'green' : status === 'on_hold' ? 'amber' : 'blue'}`}>
              <i aria-hidden="true" />{status === 'completed' ? 'Completed' : status === 'on_hold' ? 'On Hold' : 'Active'}
            </span>
            {run?.state === 'running' && <span className="qa-pill tone-blue">Analysis Running · {runPct}%</span>}
            {run && run.state !== 'running' && <span className={`qa-pill tone-${run.state === 'complete' ? 'green' : 'amber'}`}>{displayState(run.state)}</span>}
          </div>
        </div>
      </div>

      <div className="actions cw-head-actions">
        <button type="button" className="text-button back-inline" onClick={onGoCases}><ArrowLeft size={14} /> Case History</button>
        {currentRef && <button type="button" className="secondary" disabled={!refCompatible} title={!refCompatible ? 'Reference comparison requires compatible still images.' : undefined} onClick={() => {
          if (currentEvidence?.role === 'reference' && questioned[0]) setEvidenceId(questioned[0].id);
          setLayer('Compare');
          if (compareTask) { setTaskId(compareTask.id); setInspectedExhibit({ task: compareTask }); }
          setTab('analysis');
          setAnalysisMode('findings');
        }}>
          <SplitSquareHorizontal size={15} /> Compare
        </button>}
        <button type="button" className="secondary" disabled={busy || !run || run.state === 'running'} onClick={onExportDialog}>
          <Download size={15} /> Export report
        </button>
        <button type="button" className={run && run.state !== 'running' ? 'secondary' : 'primary'} disabled={busy || !selectedQuestioned.length || running} title={!selectedQuestioned.length && questioned.length ? 'Select at least one questioned evidence item to analyze.' : undefined} aria-label={tab === 'overview' ? undefined : 'Run analysis'} onClick={launchAnalysis}>
          <Play size={15} /> Run Forensic Analysis
        </button>
        {run && run.state !== 'running' && (
          <button type="button" className="primary" onClick={() => onOpenFullReport(run)}>
            <ArrowUpRight size={15} /> Full Report
          </button>
        )}
      </div>
    </div>

    <div className="cw-tabs" role="tablist" aria-label="Case workspace sections">
      {([
        ['overview', 'Overview', <FolderOpen key="o" size={15} />],
        ['evidence', `Evidence (${caseRecord.evidence.length})`, <Database key="e" size={15} />],
        ['analysis', 'Analysis & Findings', <Activity key="a" size={15} />],
        ['timeline', 'Timeline', <Clock key="t" size={15} />],
        ['team', 'Team', <Users key="tm" size={15} />],
        ['notes', `Notes (${caseNotes.length + (run?.reviews.length || 0)})`, <MessageSquare key="n" size={15} />],
        ['reports', `Reports (${caseRuns.length})`, <FileText key="r" size={15} />],
      ] as Array<[Exclude<CaseTab, 'findings'>, string, React.ReactNode]>).map(([key, label, icon]) => (
        <button key={key} type="button" role="tab" aria-selected={tab === key} className={`cw-tab${tab === key ? ' active' : ''}`} onClick={() => setTab(key)}>
          {icon}<span>{label}</span>
        </button>
      ))}
    </div>

    {tab === 'overview' && <div className="cw-overview-grid">
      <div className="cw-ov-main">
        <div className="cw-kpi-4">
          <button type="button" className="ev-kpi ev-kpi-total" onClick={() => setTab('evidence')}>
            <span className="kpi-icon"><Database size={18} /></span>
            <span className="ev-kpi-body"><small>Evidence Items</small><span className="ev-kpi-val"><strong>{caseRecord.evidence.length}</strong></span></span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-videos" onClick={() => { setTab('analysis'); setAnalysisMode('pipeline'); }}>
            <span className="kpi-icon"><Activity size={18} /></span>
            <span className="ev-kpi-body"><small>Analyses Running</small><span className="ev-kpi-val"><strong>{runs.filter(r => r.state === 'running').length}</strong></span></span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-docs" onClick={() => { setTab('analysis'); setAnalysisMode('findings'); }}>
            <span className="kpi-icon"><FileText size={18} /></span>
            <span className="ev-kpi-body"><small>Findings</small><span className="ev-kpi-val"><strong>{completedFindingsCount}</strong></span></span>
          </button>
          <div className="ev-kpi ev-kpi-images">
            <span className="kpi-icon"><Clock size={18} /></span>
            <span className="ev-kpi-body"><small>Investigation Progress</small><span className="ev-kpi-val"><strong>{run ? `${runPct}%` : '0%'}</strong></span></span>
          </div>
        </div>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2>Investigation Pipeline</h2></div>
          <div className="cw-pipeline">
            {([
              { label: 'Evidence Ingestion', done: questioned.length > 0, sub: questioned.length ? `Complete (${caseRecord.evidence.length} items)` : 'Add evidence' },
              { label: 'Forensic Analysis', done: !!run && run.state !== 'running', active: run?.state === 'running', sub: run?.state === 'running' ? `Running (${runPct}%)` : run ? displayState(run.state) : 'Pending' },
              { label: 'Findings & Correlation', done: completedFindingsCount > 0, sub: completedFindingsCount ? `${completedFindingsCount} observations` : 'Pending' },
              { label: 'Report & Closure', done: status === 'completed', sub: status === 'completed' ? 'Ready / Completed' : 'Pending' },
            ]).map((st, i) => (
              <div key={st.label} className={`cw-pipe-step${st.done ? ' done' : st.active ? ' active' : ''}`}>
                <span className="cw-pipe-dot">{st.done ? <CircleCheck size={17} /> : st.active ? <MatrixPulse size={15} tone="blue" /> : <Circle size={16} />}</span>
                <div><b className={st.active ? 'kd-shimmer-text' : undefined}>{st.label}</b><small>{st.sub}</small></div>
                {i < 3 && <ArrowRight size={14} className="cw-pipe-arrow" aria-hidden="true" />}
              </div>
            ))}
          </div>
        </section>

        {(caseRecord.caseType || caseRecord.department || caseRecord.referenceNumber || caseRecord.dueDate || caseRecord.description || (caseRecord.tags?.length ?? 0) > 0) && (
          <section className="panel cw-card">
            <div className="cw-card-head"><h2><Info size={16} /> Case Metadata</h2></div>
            {caseRecord.description && <p className="cw-muted-p">{caseRecord.description}</p>}
            <dl className="qa-meta-list compact">
              {caseRecord.caseType && <div><dt>Case Type</dt><dd>{caseRecord.caseType}</dd></div>}
              {caseRecord.department && <div><dt>Department</dt><dd>{caseRecord.department}</dd></div>}
              {caseRecord.referenceNumber && <div><dt>Reference #</dt><dd>{caseRecord.referenceNumber}</dd></div>}
              {caseRecord.dueDate && <div><dt>Due Date</dt><dd>{caseRecord.dueDate}</dd></div>}
              {caseRecord.accessLevel && <div><dt>Access Label</dt><dd>{caseRecord.accessLevel}</dd></div>}
            </dl>
            {!!caseRecord.tags?.length && <div className="wiz-tags-list">
              {caseRecord.tags.map(t => <span key={t} className="wiz-tag-mini">{t}</span>)}
            </div>}
          </section>
        )}

        <div className="cw-ov-split">
          <section className="panel cw-card">
            <div className="cw-card-head">
              <h2><FileText size={16} /> Evidence <small>({caseRecord.evidence.length})</small></h2>
              <div className="actions">
                <button type="button" className="secondary small" aria-label="Add questioned images" disabled={busy} onClick={() => onAddEvidence('questioned')}><Plus size={13} /> Questioned</button>
                <button type="button" className="text-button" onClick={() => setTab('evidence')}>View All <ArrowRight size={13} /></button>
              </div>
            </div>
            {caseRecord.evidence.length ? <div className="cw-ev-mini-list">
              {caseRecord.evidence.slice(0, 4).map(item => (
                <div key={item.id} className="cw-ev-mini-row" onClick={() => { if (item.role === 'questioned') { setEvidenceId(item.id); setTab('analysis'); setAnalysisMode('findings'); } else { setReferenceId(item.id); } }}>
                  <MediaThumb api={api} caseId={caseRecord.id} evidence={item} decorative={item.role !== 'questioned'} />
                  <div className="cw-ev-mini-copy">
                    <b title={item.name}>{item.name}</b>
                    <small>{mediaKindOf(item).toUpperCase()} · {formatSize(item.size)} · {item.role === 'reference' && referenceId === item.id ? 'Selected for comparison' : item.role}</small>
                  </div>
                  <span className="qa-pill tone-green"><CheckIcon size={11} /> {item.role === 'reference' ? 'Reference' : 'Preserved'}</span>
                </div>
              ))}
            </div> : <div className="cw-empty-inline"><p>No evidence added yet. Upload an image, video, audio file, or document to begin.</p></div>}
          </section>

          <section className="panel cw-card">
            <div className="cw-card-head">
              <h2><Users size={16} /> Team <small>({team.length})</small></h2>
              <button type="button" className="text-button" onClick={() => setTab('team')}>Manage <ArrowRight size={13} /></button>
            </div>
            <div className="cw-team-mini-list">
              {team.map((m, idx) => (
                <div key={m.name} className="cw-team-mini-row">
                  <span className={`wiz-avatar av-${idx % 4}`}>{m.name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase()}</span>
                  <div className="cw-team-copy"><b>{m.name}</b><small>{m.role}</small></div>
                </div>
              ))}
            </div>
          </section>
        </div>

        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><MessageSquare size={16} /> Case Notes <small>({caseNotes.length})</small></h2>
            <button type="button" className="text-button" onClick={() => setShowCaseNoteInput(v => !v)}>+ Add Note</button>
          </div>
          {showCaseNoteInput && <form className="cw-note-form" onSubmit={async e => { e.preventDefault(); await onAddCaseNote(caseNoteDraft); setCaseNoteDraft(''); setShowCaseNoteInput(false); }}>
            <textarea rows={2} value={caseNoteDraft} onChange={e => setCaseNoteDraft(e.target.value)} placeholder="Add investigation notes or observations..." />
            <div className="actions"><button type="submit" className="primary small" disabled={!caseNoteDraft.trim() || busy}>Save Note</button></div>
          </form>}
          {caseNotes.length ? <div className="cw-notes-mini-list">
            {caseNotes.slice(-3).reverse().map(n => <blockquote key={n.id} className="qa-note-quote"><p>{n.text}</p><small>{n.author}{n.targetLabel ? ` · ${n.targetLabel}` : ''} · {dates.format(new Date(n.at))}</small></blockquote>)}
          </div> : <div className="cw-notes-empty"><FileText size={20} /><p>No notes yet</p><small>Add investigation notes, observations or important updates.</small></div>}
        </section>
      </div>

      <aside className="cw-ov-side">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Zap size={16} /> Quick Actions</h2></div>
          <button type="button" className="primary cw-qa-primary" disabled={busy || !selectedQuestioned.length || running} title={!selectedQuestioned.length && questioned.length ? 'Select at least one questioned evidence item to analyze.' : undefined} aria-label="Run analysis" onClick={launchAnalysis}>
            <Play size={15} /> Run Forensic Analysis
          </button>
          <div className="cw-qa-grid-2">
            <button type="button" className="secondary" disabled={busy} onClick={() => onAddEvidence('questioned')}><Plus size={14} /> Add Evidence</button>
            <button type="button" className="secondary" aria-label="Add reference images" disabled={busy} onClick={() => onAddEvidence('reference')}><Plus size={14} /> Add Reference</button>
            <button type="button" className="secondary" onClick={() => setTab('notes')}><MessageSquare size={14} /> Add Note</button>
            <button type="button" className="secondary" disabled={!run || run.state === 'running'} onClick={() => run && onOpenFullReport(run)}><FileText size={14} /> Generate Report</button>
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><Clock size={16} /> Case Activity</h2>
            <button type="button" className="text-button" onClick={() => setTab('timeline')}>View All <ArrowRight size={13} /></button>
          </div>
          <ol className="cw-activity-feed">
            <li className="done"><span><b>Case created</b><small>{code}</small></span><small>{dates.format(new Date(caseRecord.createdAt))}</small></li>
            {latestImportedAt && <li className="done"><span><b>Evidence added</b><small>{caseRecord.evidence.length} item(s) SHA-256 preserved</small></span><small>{dates.format(new Date(latestImportedAt))}</small></li>}
            {run && <li className={run.state === 'complete' ? 'done' : 'active'}><span><b>Analysis {displayState(run.state)}</b><small>{resolvedCount} of {run.tasks.length} checks resolved</small></span><small>{shortTime.format(new Date(latestRunActivityAt || run.createdAt))}</small></li>}
          </ol>
        </section>
      </aside>
    </div>}

    {tab === 'evidence' && <div className="cw-evidence-tab">
      <div className="cw-ev-split">
        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><Images size={16} /> Questioned Evidence <small>({questioned.length})</small></h2>
            <button type="button" className="primary small" aria-label="Add questioned images" disabled={busy} onClick={() => onAddEvidence('questioned')}><Plus size={14} /> Add questioned images</button>
          </div>
          {questioned.length ? <div className="cw-ev-full-list">
            {questioned.map(item => <div key={item.id} className={`cw-ev-full-row${currentEvidence?.id === item.id ? ' selected' : ''}`} onClick={() => { setEvidenceId(item.id); setTaskId(''); }}>
              <MediaThumb api={api} caseId={caseRecord.id} evidence={item} decorative={true} />
              <div className="cw-ev-full-copy">
                <b>{item.name}</b>
                <small>{mediaKindOf(item).toUpperCase()} · {item.format}{item.width > 0 && item.height > 0 ? ` · ${item.width}×${item.height}` : item.durationSec != null ? ` · ${formatDuration(item.durationSec)}` : item.pageCount != null ? ` · ${item.pageCount}p` : ''} · {formatSize(item.size)}</small>
                <code className="ev-hash-code">{short(item.sha256)}…</code>
              </div>
              <button type="button" className="secondary small" onClick={e => { e.stopPropagation(); setEvidenceId(item.id); setTab('analysis'); setAnalysisMode('findings'); }}>Inspect</button>
            </div>)}
          </div> : <div className="cw-empty-inline"><p>No questioned media uploaded yet.</p><button type="button" className="secondary small" onClick={() => onAddEvidence('questioned')}><Plus size={14} /> Add an image or media file</button></div>}
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><Layers size={16} /> Reference Copies <small>({references.length})</small></h2>
            <button type="button" className="secondary small" aria-label="Add reference images" disabled={busy} onClick={() => onAddEvidence('reference')}><Plus size={14} /> Add reference images</button>
          </div>
          {references.length ? <div className="cw-ev-full-list">
            {references.map(item => <div key={item.id} className={`cw-ev-full-row${referenceId === item.id ? ' selected' : ''}`} onClick={() => setReferenceId(referenceId === item.id ? '' : item.id)}>
              <MediaThumb api={api} caseId={caseRecord.id} evidence={item} decorative={true} />
              <div className="cw-ev-full-copy">
                <b>{item.name}</b>
                <small>{mediaKindOf(item).toUpperCase()} · {referenceId === item.id ? 'Selected for comparison' : 'Examiner-supplied reference copy'}</small>
                <code className="ev-hash-code">{short(item.sha256)}…</code>
              </div>
              <span className={`qa-pill tone-${referenceId === item.id ? 'blue' : 'slate'}`}>{referenceId === item.id ? 'Selected for comparison' : 'Select'}</span>
            </div>)}
          </div> : <div className="cw-empty-inline"><p>Add an earlier or trusted copy to compare with the questioned evidence.</p></div>}
        </section>
      </div>

      {currentEvidence && <section className="panel cw-card" aria-label="Evidence inspector">
        <div className="cw-card-head">
          <h2><MediaIcon kind={currentKind} /> Selected Evidence Inspector · {currentEvidence.name}</h2>
          <span className={`qa-pill tone-${currentEvidence.role === 'reference' ? 'blue' : 'slate'}`}>{currentEvidence.role}</span>
        </div>
        <div className="cw-ev-split">
          <div className="cw-stage">
            {currentKind === 'video' && isHtml5Video ? <video ref={evVideoRef} key={mediaUrl} controls src={mediaUrl} poster={previewSrc} className="cw-media-player" />
              : currentKind === 'audio' ? <div className="cw-audio-stage">{previewSrc && <img src={previewSrc} alt="" className="cw-wave-img" />}<audio key={mediaUrl} controls src={mediaUrl} className="cw-audio-bar" /></div>
                : previewSrc ? (
                  savedMeetingAlerts.length > 0 ? (
                    <div className="cw-annotated-wrap">
                      <img src={previewSrc} alt={currentEvidence.name} className="cw-stage-img" />
                      <MeetingRegionOverlay alerts={savedMeetingAlerts} />
                    </div>
                  ) : <img src={previewSrc} alt={currentEvidence.name} className="cw-stage-img" />
                ) : <MediaIcon kind={currentKind} size={42} />}
          </div>
          <div>
            <dl className="qa-meta-list compact">
              <div><dt>File Name</dt><dd>{currentEvidence.name}</dd></div>
              <div><dt>Media Kind</dt><dd>{currentKind.toUpperCase()} ({currentEvidence.format})</dd></div>
              <div><dt>Size</dt><dd>{formatSize(currentEvidence.size)}</dd></div>
              {currentEvidence.width > 0 && currentEvidence.height > 0 && <div><dt>Dimensions</dt><dd>{currentEvidence.width} × {currentEvidence.height} px</dd></div>}
              {currentEvidence.durationSec != null && <div><dt>Duration</dt><dd>{formatDuration(currentEvidence.durationSec)}</dd></div>}
              {currentEvidence.fps != null && <div><dt>Frame Rate</dt><dd>{currentEvidence.fps} fps{currentEvidence.frameCount ? ` (${currentEvidence.frameCount} frames)` : ''}</dd></div>}
              {currentEvidence.codec && <div><dt>Codec</dt><dd>{currentEvidence.codec}</dd></div>}
              {currentEvidence.sampleRate != null && <div><dt>Audio</dt><dd>{currentEvidence.sampleRate} Hz · {currentEvidence.channels || 1} ch</dd></div>}
              {currentEvidence.pageCount != null && <div><dt>Pages</dt><dd>{currentEvidence.pageCount}</dd></div>}
              <div><dt>Imported</dt><dd>{dates.format(new Date(currentEvidence.importedAt))}</dd></div>
            </dl>
            <div className="qa-rpt-hash-box" style={{ marginTop: 10 }}>
              <small>Preserved Original SHA-256</small>
              <code className="full-hash">{currentEvidence.sha256}</code>
              <button type="button" className="secondary small" onClick={() => copyEvHash(currentEvidence.sha256)}>
                {copiedEvHash ? 'Copied SHA-256' : 'Copy SHA-256'}
              </button>
            </div>
            {!!currentEvidence.keyFrames?.length && currentKind === 'video' && isHtml5Video && (
              <div className="actions" style={{ marginTop: 10 }}>
                {currentEvidence.keyFrames.map(kf => (
                  <button key={kf.artifact.id} type="button" className="secondary small" onClick={() => seekVideoTo(kf.timeSec)}>
                    Seek {kf.timeSec.toFixed(1)}s
                  </button>
                ))}
              </div>
            )}
            <MeetingAlertMetadataCard alerts={savedMeetingAlerts} />
          </div>
        </div>
      </section>}

      {currentEvidence && <div className="cw-ev-split">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><ShieldCheck size={16} /> Content Credentials Sidecar</h2></div>
          <p className="cw-muted-p">Validate an examiner-supplied <code>.c2pa</code> file offline against <b>{currentEvidence.name}</b>.</p>
          <div className="actions"><button type="button" className="secondary small" disabled={busy} onClick={() => void onValidateSidecar()}>Select and validate sidecar</button></div>
          {sidecars.map(check => <details key={check.id} className="qa-tech-details"><summary>{check.result.summary} · {dates.format(new Date(check.at))}</summary><CredentialDetails value={check.result} /></details>)}
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Search size={16} /> Online Source Verification</h2></div>
          <p className="cw-muted-p">Review provider, request type, locale, and exact outgoing payload before dispatching any lookup.</p>
          <div className="actions">
            <select aria-label="Search provider" value={`${searchProvider}:${searchMode}`} onChange={e => {
              const [prov, mode] = e.target.value.split(':') as ['serper' | 'brave', 'text' | 'news'];
              setSearchProvider(prov);
              setSearchMode(mode);
            }}>
              <option value="serper:text">Serper · Web (Primary)</option>
              <option value="serper:news">Serper · News (Primary)</option>
              <option value="brave:text">Brave Search · Web</option>
            </select>
            {searchProvider === 'serper' && <>
              <input className="cw-inline-input" style={{ width: 64 }} aria-label="Search region gl" placeholder="gl (us)" value={searchGl} onChange={e => setSearchGl(e.target.value)} maxLength={2} />
              <input className="cw-inline-input" style={{ width: 64 }} aria-label="Search language hl" placeholder="hl (en)" value={searchHl} onChange={e => setSearchHl(e.target.value)} maxLength={8} />
            </>}
            <input className="cw-inline-input" aria-label="Text search query" placeholder="Enter a claim or search terms" value={query} onChange={e => setQuery(e.target.value)} />
            <button type="button" className="secondary small" disabled={busy || !query.trim()} onClick={() => void onPrepareSearch(searchProvider === 'serper' ? searchMode : 'text', { provider: searchProvider, gl: searchGl, hl: searchHl })}>Prepare text search</button>
            <button type="button" className="secondary small" disabled={busy} onClick={() => void onPrepareSearch('image')}>Prepare image search</button>
          </div>
          {prepared && prepared.caseId === caseRecord.id && prepared.evidenceId === currentEvidence.id && <div className="search-consent">
            <b>Review request to {prepared.provider}</b>
            <p>Type: <b>{prepared.requestType || 'web'}</b>{prepared.locale ? <> · Locale: <b>{prepared.locale}</b></> : null} · Destination: <code>{prepared.destination}</code></p>
            <p>Payload SHA-256: <code>{prepared.sha256}</code></p>
            <p>Outgoing payload: <code>{prepared.payload}</code></p>
            {prepared.note && <small>{prepared.note}</small>}
            <div className="actions">
              <button type="button" className="secondary small" onClick={() => void onCancelSearch(prepared.id)}>Cancel</button>
              <button type="button" className="primary small" disabled={busy} onClick={() => void onSubmitSearch(prepared.id)}>Send search request</button>
            </div>
          </div>}
          <details className="qa-tech-details">
            <summary>Find and add a source manually</summary>
            <div className="actions" style={{ marginTop: 8 }}>
              <button type="button" className="secondary small" onClick={() => void onOpenSource('https://lens.google.com/')}>Open Google Lens</button>
              <button type="button" className="secondary small" onClick={() => void onOpenSource('https://search.brave.com/')}>Open Brave Search</button>
            </div>
            <div className="actions" style={{ marginTop: 8 }}>
              <input className="cw-inline-input" aria-label="Candidate source URL" placeholder="https://example.com/article" value={manualUrl} onChange={e => setManualUrl(e.target.value)} />
              <input className="cw-inline-input" aria-label="Candidate source note" placeholder="Examiner note" value={manualNote} onChange={e => setManualNote(e.target.value)} />
              <button type="button" className="secondary small" disabled={busy || !manualUrl} onClick={() => void onAddManualSource()}>Add candidate</button>
            </div>
          </details>
          {sourceResults.map((res, idx) => <div key={res.at + idx} className="cw-src-list">
            <b>{res.provider}{res.requestType ? ` (${res.requestType})` : ''}{res.locale ? ` · ${res.locale}` : ''} · {dates.format(new Date(res.at))}</b>
            {res.candidates.length === 0 && <p className="cw-muted-p">No candidate URLs returned for this query.</p>}
            {res.candidates.map(c => <div key={c.url} className="cw-src-row">
              <div><b>{c.title}</b><small>{c.url}{c.source ? ` · ${c.source}` : ''}{c.date ? ` · ${c.date}` : ''}</small></div>
              <div className="actions">
                <button type="button" className="secondary small" onClick={() => void onOpenSource(c.url)}>Open source</button>
                <button type="button" className="secondary small" disabled={!referenceId || !res.id || busy} onClick={() => res.id && void onLinkSource(res.id, c.url)}>Link reference</button>
              </div>
            </div>)}
          </div>)}
        </section>
      </div>}
    </div>}

    {tab === 'analysis' && <div className="cw-analysis-tab">
      <section className="panel cw-an-shell">
      <div className="cw-an-banner">
        <div className="cw-an-main">
          <div className="cw-an-ring">{run?.state === 'running' ? <MatrixPulse size={16} tone="blue" /> : run ? `${runPct}%` : 'Ready'}</div>
          <div className="cw-an-banner-copy">
            <h2>{run?.state === 'running' ? <span className="kd-shimmer-text">Forensic Analysis in Progress</span> : run ? 'Forensic Analysis' : 'Ready to Analyze Case Evidence'}</h2>
            <p>{run?.state === 'running' ? `Running ${runningTask ? runningTasks.map(task => techniques[task.check].name).join(' · ') : 'checks'} across ${selectedEvIds.length || questioned.length} item(s)…` : `${run ? `${displayState(run.state)} · ` : ''}${questioned.length} evidence item${questioned.length === 1 ? '' : 's'}`}</p>
          </div>
          <div className="cw-an-timers">
            <div><small>Elapsed</small><b>{run ? formatDuration(runElapsedSec) : '00:00'}</b></div>
            <div><small>ETA</small><b>{run?.state === 'running' ? (run.observedEtaSec != null ? formatDuration(run.observedEtaSec) : 'Measuring…') : '—'}</b></div>
            <div><small>Resolved</small><b>{run ? `${resolvedCount}/${run.tasks.length}` : '0/0'}</b></div>
          </div>
        </div>
        <div className="cw-unified-bar-controls">
          <div className="cw-mode-switch" role="tablist" aria-label="Analysis & Findings sub-view">
            <button
              type="button"
              role="tab"
              aria-selected={analysisMode === 'findings'}
              className={`cw-mode-btn${analysisMode === 'findings' ? ' active' : ''}`}
              onClick={() => setAnalysisMode('findings')}
            >
              <FileCheck size={14} aria-hidden="true" />
              <span>Findings</span>
              {completedFindingsCount > 0 && <span className="cw-mode-pill">{completedFindingsCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analysisMode === 'pipeline'}
              className={`cw-mode-btn${analysisMode === 'pipeline' ? ' active' : ''}`}
              onClick={() => setAnalysisMode('pipeline')}
            >
              <Activity size={14} aria-hidden="true" />
              <span>Run activity</span>
              <span className="cw-mode-pill">{selectedQuestioned.length}</span>
            </button>
          </div>
          {run?.state === 'running' ? (
            <button type="button" className="cancel-run-btn cw-bar-btn" onClick={() => void onCancelRun(caseRecord.id, run.id)}><Square size={14} /> Stop Analysis</button>
          ) : (
            <div className="actions cw-bar-actions">
              {run && run.tasks.some(t => ['cancelled', 'failed', 'interrupted'].includes(t.state) || (t.state === 'unavailable' && profiles.some(p => p.check === t.check && p.available))) && (
                <button type="button" className="secondary cw-bar-btn" disabled={busy || running} onClick={() => void onResumeRun(caseRecord.id, run.id)}>Retry Unfinished</button>
              )}
              <button type="button" className="primary cw-bar-btn" disabled={busy || !selectedQuestioned.length || running} title={!selectedQuestioned.length && questioned.length ? 'Select at least one questioned evidence item to analyze.' : undefined} onClick={launchAnalysis}><Play size={14} /> Run Forensic Analysis</button>
            </div>
          )}
        </div>
      </div>

      {(questioned.length > 1 || currentKind === 'image') && (
        <div className="cw-unified-toolbar">
          {questioned.length === 1 && currentEvidence && (
            <div className="cw-unified-target">
              <MediaIcon kind={mediaKindOf(currentEvidence)} size={14} />
              <b title={currentEvidence.name}>{currentEvidence.name}</b>
              <small>{mediaKindOf(currentEvidence).toUpperCase()} · {formatSize(currentEvidence.size)}</small>
            </div>
          )}
          {questioned.length > 1 && <>
            <div className="cw-ev-switch-pills">
              {questioned.map((item, idx) => (
                <button key={item.id} type="button" className={`cw-ev-chip${item.id === currentEvidence?.id ? ' active' : ''}`} onClick={() => { setEvidenceId(item.id); setTaskId(''); }}>
                  <MediaIcon kind={mediaKindOf(item)} size={14} />
                  <span>{idx + 1}. {item.name}</span>
                </button>
              ))}
            </div>
            <div className="cw-pager">
              <button type="button" className="icon ghost" aria-label="Previous findings item" onClick={() => stepEv(-1)}><ChevronLeft size={16} /></button>
              <span>{currentIndex + 1} / {questioned.length}</span>
              <button type="button" className="icon ghost" aria-label="Next findings item" onClick={() => stepEv(1)}><ChevronRight size={16} /></button>
            </div>
          </>}
          {currentKind === 'image' && (
            <details className="cw-unified-focus options-disclosure">
              <summary>Analysis options</summary>
              <div className="ew-tool-content">
              <label>Analysis focus <select aria-label="Analysis focus" value={imageFocus} onChange={event => setImageFocus(event.target.value as ImageFocus)}>
                {Object.entries(imageFocusOptions).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select></label>
              {imageFocus === 'source' && <label>Caption to check <input aria-label="Caption to check" value={imageCaption} maxLength={600} onChange={event => setImageCaption(event.target.value)} /></label>}
              <button type="button" className="secondary small" disabled={busy || running || !selectedQuestioned.length} onClick={launchAnalysis}>Run focused analysis</button>
              </div>
            </details>
          )}
        </div>
      )}
      </section>

      {analysisMode === 'pipeline' && <>
      <div className="cw-an-grid">
        <div className="cw-an-left">
          <section className="panel cw-card">
            <div className="cw-card-head"><h2>Evidence for Analysis <small>({questioned.length})</small></h2></div>
            <div className="cw-an-ev-list">
              {questioned.map(item => {
                const checked = selectedEvIds.includes(item.id);
                return <div key={item.id} className={`cw-an-ev-item${currentEvidence?.id === item.id ? ' selected' : ''}`} onClick={() => setEvidenceId(item.id)}>
                  <input type="checkbox" aria-label={`Include ${item.name} in analysis`} checked={checked} onClick={e => e.stopPropagation()} onChange={() => setSelectedEvIds(list => checked ? list.filter(id => id !== item.id) : [...list, item.id])} />
                  <MediaThumb api={api} caseId={caseRecord.id} evidence={item} />
                  <div className="cw-ev-mini-copy"><b>{item.name}</b><small>{mediaKindOf(item).toUpperCase()} · {formatSize(item.size)}</small></div>
                </div>;
              })}
            </div>
          </section>

          <section className="panel cw-card">
            <div className="cw-card-head"><h2><ShieldCheck size={16} /> Analysis Scope</h2></div>
            {(() => {
              const scopeSource = allPlanRows?.length ? allPlanRows : rows;
              const targetIds = new Set(selectedQuestioned);
              const visibleRows = scopeSource.filter(r => targetIds.has(r.evidenceId));
              if (!visibleRows.length) return <p className="cw-muted-p">Select questioned evidence above to preview compatible forensic checks.</p>;
              const byEv = new Map<string, PlanRow[]>();
              for (const row of visibleRows) {
                const list = byEv.get(row.evidenceId) || [];
                list.push(row);
                byEv.set(row.evidenceId, list);
              }
              return <div className="cw-scroll-list">
                {Array.from(byEv.entries()).map(([evId, evRows]) => {
                  const evItem = caseRecord.evidence.find(e => e.id === evId);
                  return <div key={evId} style={{ marginBottom: 10 }}>
                    <b style={{ fontSize: 12 }}>{evRows[0]?.evidenceName || evItem?.name || short(evId)} ({(evRows[0]?.mediaKind || mediaKindOf(evItem)).toUpperCase()})</b>
                    <ul className="cw-scope-list" style={{ marginTop: 6 }}>
                      {evRows.map(r => (
                        <li key={`${evId}:${r.check}`} title={r.reason || ''}>
                          {r.readiness === 'ready'
                            ? <CircleCheck size={14} className="task-dot-done" />
                            : r.readiness === 'inapplicable'
                              ? <Circle size={14} className="task-dot-queue" />
                              : <AlertTriangle size={14} className="task-dot-warn" />}
                          <span>
                            {techniques[r.check].name} · <b>{r.readiness === 'ready' ? 'Ready' : r.readiness === 'inapplicable' ? 'Not applicable' : 'Unavailable'}</b>
                            {r.reason ? <small style={{ display: 'block', color: '#5c7084' }}>{r.reason}</small> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>;
                })}
              </div>;
            })()}
          </section>
        </div>

        <div className="cw-an-center">
          <section className="panel cw-card cw-media-card">
            <div className="cw-card-head">
              <h2>{currentEvidence ? currentEvidence.name : 'No evidence selected'}</h2>
              {questioned.length > 1 && <div className="cw-pager">
                <button type="button" className="icon ghost" aria-label="Previous evidence" onClick={() => stepEv(-1)}><ChevronLeft size={16} /></button>
                <span>{currentIndex + 1} / {questioned.length}</span>
                <button type="button" className="icon ghost" aria-label="Next evidence" onClick={() => stepEv(1)}><ChevronRight size={16} /></button>
              </div>}
            </div>
            <div className="cw-stage">
              {currentEvidence ? (
                currentKind === 'video' && isHtml5Video ? <video key={mediaUrl} controls src={mediaUrl} poster={previewSrc} className="cw-media-player" />
                  : currentKind === 'audio' ? <div className="cw-audio-stage">{previewSrc && <img src={previewSrc} alt="" className="cw-wave-img" />}<audio key={mediaUrl} controls src={mediaUrl} className="cw-audio-bar" /></div>
                    : previewSrc ? <img src={previewSrc} alt="" className="cw-stage-img" /> : <MediaIcon kind={currentKind} size={42} />
              ) : <p>Add evidence to inspect.</p>}
            </div>
          </section>

          <section className="panel cw-card">
            <div className="cw-card-head">
              <h2>
                {runningTask ? (
                  <>
                    <MatrixPulse size={15} tone={runningTask.liveStage === 'warming' ? 'amber' : 'blue'} />{' '}
                    <span className={runningTask.liveStage === 'warming' ? 'kd-shimmer-amber' : 'kd-shimmer-text'}>
                      Running: {runningTasks.map(task => techniques[task.check].name).join(' · ')}
                    </span>
                  </>
                ) : 'Pipeline Progress'}
              </h2>
              <b>{runPct}%</b>
            </div>
            <SegmentedBar pct={runPct} active={run?.state === 'running'} tone={run?.state === 'complete' ? 'green' : 'blue'} />
          </section>
        </div>

        <div className="cw-an-right">
          <section className="panel cw-card">
            <div className="cw-card-head"><h2><Zap size={16} /> Analysis Pipeline</h2><span className="count">{currentEvResolvedCount}/{tasks.length}</span></div>
            <div className="qa-pipe-list cw-scroll-list" ref={pipelineListRef}>
              {tasks.map(t => {
                const liveSec = t.state === 'running' && t.startedAt
                  ? Math.max(0, (nowTick - Date.parse(t.startedAt)) / 1000).toFixed(1)
                  : undefined;
                const glowTone = t.liveStage === 'warming' ? 'amber' : 'blue';
                return <div
                  key={t.id}
                  ref={t.state === 'running' && t.id === runningTask?.id ? activePipeRowRef : undefined}
                  className={`qa-pipe-row${t.state === 'running' ? ` state-running glow-${glowTone}` : ''}`}
                >
                  <span className="qa-check-dot">
                    {t.state === 'completed' ? <CircleCheck size={15} className="task-dot-done" />
                      : t.state === 'running' ? <MatrixPulse size={14} tone={t.liveStage === 'warming' ? 'amber' : 'blue'} />
                        : <Circle size={15} className="task-dot-queue" />}
                  </span>
                  <div className="qa-pipe-copy">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <b>{techniques[t.check].name}</b>
                      {liveSec != null && <span className="kd-live-timer" style={{ fontSize: 11 }}>{liveSec}s</span>}
                    </div>
                    <small className={t.state === 'running' ? (t.liveStage === 'warming' ? 'kd-shimmer-amber' : 'kd-shimmer-text') : undefined}>
                      {t.state === 'running' && t.liveDetail ? t.liveDetail : `${displayState(t.state)}${t.elapsedMs != null ? ` · ${(t.elapsedMs / 1000).toFixed(1)}s` : ''}${t.reason && t.state !== 'completed' ? ` · ${t.reason}` : ''}`}
                    </small>
                  </div>
                </div>;
              })}
            </div>
          </section>

          <section className="panel cw-card">
            <div className="cw-card-head"><h2><Terminal size={16} /> Live Analysis Log</h2><span className="count">{(run?.events.length || 0) + (run?.liveUpdates?.length || 0)}</span></div>
            <div className="cw-log-list">
              {[
                ...(run?.events || []).map((ev, i) => ({ at: ev.at, ord: i, ev })),
                ...(run?.liveUpdates || []).map((upd, i) => ({ at: upd.at, ord: 1000 + i, upd })),
              ]
                .sort((a, b) => b.at.localeCompare(a.at) || b.ord - a.ord)
                .map((entry, idx) => {
                  if ('upd' in entry) {
                    return <div key={`upd-${idx}`} className="cw-log-row">
                      <code>{shortTime.format(new Date(entry.at))}</code>
                      <span>{techniques[entry.upd.check].name} · <b>{entry.upd.stage}</b> · {entry.upd.detail}</span>
                    </div>;
                  }
                  const ev = entry.ev;
                  const t = run?.tasks.find(x => x.id === ev.taskId);
                  const evItem = caseRecord.evidence.find(item => item.id === ev.evidenceId);
                  return <div key={`ev-${ev.sequence}`} className="cw-log-row">
                    <code>{shortTime.format(new Date(ev.at))}</code>
                    <span>{evItem ? `${evItem.name} · ` : ''}{t ? techniques[t.check].name : 'Task'} · <b>{displayState(ev.state)}</b>{t?.elapsedMs != null && ev.state !== 'running' && ev.state !== 'queued' ? ` (${(t.elapsedMs / 1000).toFixed(1)}s)` : ''}</span>
                  </div>;
                })}
              {!run?.events.length && !run?.liveUpdates?.length && <p className="cw-muted-p">Run events stream here during execution.</p>}
            </div>
          </section>
        </div>
      </div>

      <section className="panel cw-card cw-metrics-strip">
        <div className="cw-card-head"><h2><Cpu size={16} /> System Utilization (Analysis Runtime)</h2></div>
        <div className="cw-metrics-grid">
          <div className="cw-metric-tile"><small>CPU ({sysMetrics?.cpuModel || 'Host'})</small><b>{sysMetrics ? `${sysMetrics.cpuPercent}%` : '—'}</b></div>
          <div className="cw-metric-tile"><small>GPU ({sysMetrics?.gpuName || 'Not detected'})</small><b>{sysMetrics?.gpuPercent != null ? `${sysMetrics.gpuPercent}%` : sysMetrics?.gpuName ? 'Idle' : 'Unavailable'}</b></div>
          <div className="cw-metric-tile"><small>VRAM</small><b>{sysMetrics?.vramUsedGb != null ? `${sysMetrics.vramUsedGb} / ${sysMetrics.vramTotalGb} GB` : '—'}</b></div>
          <div className="cw-metric-tile"><small>System RAM</small><b>{sysMetrics ? `${sysMetrics.memoryUsedGb} / ${sysMetrics.memoryTotalGb} GB` : '—'}</b></div>
        </div>
      </section>
      </>}

      {analysisMode === 'findings' && <div className="cw-findings-tab">

      {currentKind !== 'audio' && currentKind !== 'image' && <div className={`panel cw-verdict-banner tone-${verdictTone}`}>
        <div className="cw-verdict-left">
          <span className={`qa-verdict-icon tone-${verdictTone}`}>
            {isFlagged ? <AlertTriangle size={20} /> : verdictTone === 'slate' && (synthesisTask?.state === 'completed' || (currentKind === 'document' && physicalTask?.state === 'completed')) ? <CircleCheck size={20} /> : <AlertTriangle size={20} />}
          </span>
          <div>
            <small>Forensic Verdict · {currentKind.toUpperCase()}</small>
            <strong>{!run ? 'Not Yet Analyzed' : isFlagged ? `Manipulation Signal Flagged (${currentKind})` : synthesisTask?.state === 'completed' ? 'No Whole-Frame Manipulation Flagged' : currentKind === 'document' && physicalTask?.state === 'completed' ? 'Document Structural Checks Completed' : run.state === 'partial' ? 'Partial Check Coverage' : run.state === 'complete' ? 'Checks Completed' : displayState(run.state)}</strong>
            <p>{synthesisTask?.observation?.summary || physicalTask?.observation?.summary || (run ? 'Review completed check outputs, abstentions, and limitations below.' : 'Click Run Forensic Analysis to screen this evidence.')}</p>
          </div>
        </div>
        <div className="cw-verdict-score">
          <small>{currentKind === 'document' ? 'Structural Signal' : 'Composite Score'}</small>
          <strong>{primaryPct != null ? `${primaryPct}%` : '—'}</strong>
          <div className="progress-track"><span className={`progress-fill fill-${isFlagged ? 'rose' : primaryScore != null ? 'blue' : 'muted'}`} style={{ width: `${primaryPct ?? 0}%` }} /></div>
        </div>
      </div>

      }
      <AudioResults tasks={tasks} onSeek={currentKind === 'audio' ? time => {
        if (findingAudioRef.current) findingAudioRef.current.currentTime = time;
      } : undefined} onSelect={setTaskId} />

      {currentKind !== 'image' && (() => {
        const abstentions: string[] = [];
        if (currentRef && !refCompatible && !(currentKind === 'audio' && mediaKindOf(currentRef) === 'audio')) abstentions.push(`Unsupported reference pairing (${currentKind} vs ${mediaKindOf(currentRef)}) — reference comparison skipped.`);
        for (const t of tasks) {
          if (t.state === 'unavailable' && t.reason) abstentions.push(`${techniques[t.check].name}: ${t.reason}`);
          else if (t.state === 'inapplicable' && t.check !== 'compare' && t.reason) abstentions.push(`${techniques[t.check].name}: ${t.reason}`);
          else if (t.observation?.status === 'no_face' || t.observation?.status === 'no_audio') abstentions.push(`${techniques[t.check].name}: ${t.observation.reason || t.observation.summary}`);
          else if (t.observation?.frameScores?.some(fs => fs.status === 'no_face' || fs.status === 'no_audio' || fs.status === 'inconclusive')) {
            const uncomputed = t.observation.frameScores.filter(fs => fs.score == null).length;
            if (uncomputed > 0) abstentions.push(`${techniques[t.check].name}: ${uncomputed} of ${t.observation.frameScores.length} sampled frames abstained (no usable signal).`);
          }
        }
        if (currentKind === 'video' && currentEvidence?.durationSec && currentEvidence.keyFrames?.length) {
          abstentions.push(`Sampled ${currentEvidence.keyFrames.length} key frames across ${formatDuration(currentEvidence.durationSec)} — unexamined intervals exist between sampled frames.`);
        }
        return abstentions.length > 0 ? (
          <div className="qa-coverage-note" role="note">
            <Info size={15} />
            <span><b>Coverage &amp; Abstentions:</b> {abstentions.slice(0, 3).join(' · ')}</span>
          </div>
        ) : null;
      })()}

      {currentKind === 'image' && currentEvidence ? (
        <div className="cw-findings-shared-wrap">
          <ImageFindings
            mediaSlot={
              <div className="ew-main-col">
                <EvidenceInspector
                  api={api}
                  caseId={caseRecord.id}
                  evidence={currentEvidence}
                  reference={currentRef}
                  comparison={compareTask}
                  exhibit={activeExhibit}
                  onAnalyzeWithReference={() => {
                    if (referenceId) {
                      setTab('analysis');
                      setAnalysisMode('pipeline');
                      void onStartRun(selectedQuestioned.length ? selectedQuestioned : [currentEvidence.id], { focus: imageFocus, caption: imageCaption }, referenceId);
                    } else {
                      onAddEvidence('reference');
                    }
                  }}
                  busy={busy || running}
                />
                <details className="panel ew-tool-disclosure" open={!!currentRef || undefined}>
                  <summary><SplitSquareHorizontal size={16} aria-hidden="true" /> Compare with a reference</summary>
                  <div className="ew-tool-content">
                  <div className="ew-ref-controls">
                    <label>
                      <SplitSquareHorizontal size={15} aria-hidden="true" />
                      <span>Reference copy</span>
                      <select aria-label="Select reference image" value={referenceId} onChange={e => setReferenceId(e.target.value)}>
                        <option value="">None selected</option>
                        {references.map(refItem => (
                          <option key={refItem.id} value={refItem.id}>{refItem.name} ({short(refItem.sha256)})</option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="secondary small" disabled={busy} onClick={() => onAddEvidence('reference')}>
                      <Plus size={14} /> Add reference images
                    </button>
                  </div>
                  {currentRef && (
                    <button
                      type="button"
                      className="secondary small"
                      disabled={busy || running}
                      onClick={() => {
                        setTab('analysis');
                        setAnalysisMode('pipeline');
                        void onStartRun(selectedQuestioned.length ? selectedQuestioned : [currentEvidence.id], { focus: imageFocus, caption: imageCaption }, currentRef.id);
                      }}
                    >
                      <SplitSquareHorizontal size={14} /> Analyze with reference
                    </button>
                  )}
                  </div>
                </details>
              </div>
            }
            api={api}
            caseId={caseRecord.id}
            evidence={currentEvidence}
            run={run}
            tasks={tasks}
            references={references}
            sources={sourceResults}
            sidecars={sidecars}
            onSelect={task => {
              setTaskId(task.id);
              setInspectedExhibit({ task });
            }}
            onInspect={finding => {
              if (finding.referenceId) setReferenceId(finding.referenceId);
              const next = normalizeInspectExhibit(finding, tasks);
              if (next) {
                setTaskId(next.task.id);
                setInspectedExhibit(next);
              }
            }}
            onReview={async input => {
              if (!run) return;
              const updated = await api.saveFindingReview(caseRecord.id, run.id, input);
              onRunUpdated?.(updated);
            }}
            onCompare={(_finding, refId) => {
              const targetRef = refId || referenceId;
              if (targetRef) {
                if (targetRef !== referenceId) setReferenceId(targetRef);
                setTab('analysis');
                setAnalysisMode('pipeline');
                void onStartRun(selectedQuestioned.length ? selectedQuestioned : [currentEvidence.id], { focus: imageFocus, caption: imageCaption }, targetRef);
              } else {
                onAddEvidence('reference');
              }
            }}
          />
          <details className="image-case-technical" open={!!activeTask || undefined}>
            <summary>Check inspector and evidence details</summary>
            <div className="image-case-technical-grid">
              <section className="panel cw-card">
                <div className="cw-card-head"><h2><ScanLine size={16} /> Key Findings</h2><span className="count">{tasks.length}</span></div>
                <div className="cw-checks-list">
                  {tasks.map(t => {
                    const sc = t.observation?.score;
                    const isSelected = selectedTask?.id === t.id;
                    return <button key={t.id} type="button" className={`qa-check-row${isSelected ? ' selected' : ''}`} onClick={() => {
                      setTaskId(t.id);
                      setInspectedExhibit({ task: t });
                    }}>
                      <span className="qa-check-dot">
                        {t.state === 'completed' ? <CircleCheck size={15} className="task-dot-done" />
                          : t.state === 'inconclusive' || t.state === 'unavailable' ? <AlertTriangle size={15} className="task-dot-warn" />
                            : <CircleX size={15} className="task-dot-bad" />}
                      </span>
                      <span className="qa-finding-btn-copy">
                        <span className="qa-check-name">{techniques[t.check].name}</span>
                        <small>{sc != null ? `${isAudioCheck(t.check) ? sc.toPrecision(4) : `${(sc * 100).toFixed(1)}%`} · ` : ''}{displayState(t.state)}</small>
                      </span>
                      <StatusPill value={t.state} />
                    </button>;
                  })}
                  {!tasks.length && rows.map(r => <div key={r.check} className="plan-row" title={r.reason || ''}><span>{techniques[r.check].name}</span><small>{r.readiness === 'ready' ? 'Ready' : r.readiness === 'inapplicable' ? 'Not applicable' : 'Unavailable'}</small></div>)}
                </div>
              </section>

              <div className="cw-f-right-col">
                <section className="panel cw-card">
                  <div className="cw-card-head"><h2><MediaIcon kind={currentKind} /> Evidence Details</h2></div>
                  <dl className="qa-meta-list compact">
                    <div><dt>File Name</dt><dd title={currentEvidence.name}>{currentEvidence.name}</dd></div>
                    <div><dt>Media Type</dt><dd>{currentKind.toUpperCase()} ({currentEvidence.format})</dd></div>
                    <div><dt>Size</dt><dd>{formatSize(currentEvidence.size)}</dd></div>
                    {currentEvidence.width > 0 && currentEvidence.height > 0 && <div><dt>Dimensions</dt><dd>{currentEvidence.width} × {currentEvidence.height} px</dd></div>}
                    <div><dt>SHA-256</dt><dd><code>{short(currentEvidence.sha256)}…</code></dd></div>
                  </dl>
                </section>

                <section className="panel cw-card">
                  <div className="cw-card-head"><h2><Shield size={16} /> Media Integrity</h2></div>
                  <dl className="qa-meta-list compact">
                    <div><dt>Hash Verification</dt><dd><span className={`qa-pill tone-${inspectTask?.state === 'completed' ? 'green' : 'slate'}`}>{inspectTask?.state === 'completed' ? 'Verified' : 'Pending'}</span></dd></div>
                    <div><dt>C2PA Credentials</dt><dd><span className={`qa-pill tone-${credentialStatus.tone}`}>{credentialStatus.label}</span></dd></div>
                    {generatorSummary && <div><dt>Generator signals</dt><dd>{generatorSummary}</dd></div>}
                    {compareTask && <div><dt>Reference comparison</dt><dd><span className="qa-pill tone-blue">{displayState(compareTask.state)}</span></dd></div>}
                  </dl>
                </section>

                <MeetingAlertMetadataCard alerts={savedMeetingAlerts} />

                {selectedTask && (() => {
                  const refItem = selectedTask.referenceId ? caseRecord.evidence.find(e => e.id === selectedTask.referenceId) : undefined;
                  const profileName = typeof selectedTask.observation?.metadata?.profile === 'string' ? selectedTask.observation.metadata.profile : undefined;
                  const methodVer = selectedTask.observation?.methodVersion || profileName;
                  const obs = selectedTask.observation;
                  return <section className="panel cw-card" aria-label="Selected check">
                    <div className="cw-card-head"><h2>{techniques[selectedTask.check].name}</h2><StatusPill value={selectedTask.state} /></div>
                    <dl className="qa-meta-list compact">
                      <div><dt>Claim / Scope</dt><dd>{techniques[selectedTask.check].scope}</dd></div>
                      <div><dt>Method</dt><dd>{techniques[selectedTask.check].method}{methodVer ? ` (${methodVer})` : ''}</dd></div>
                      <div><dt>Score</dt><dd>{obs?.score != null ? `${isAudioCheck(selectedTask.check) ? obs.score.toPrecision(4) : obs.score.toFixed(3)} · ${obs.semantics || 'Model score'}` : 'Uncomputed / N/A'}</dd></div>
                      {refItem && <div><dt>Reference</dt><dd>{refItem.name}</dd></div>}
                      {selectedTask.elapsedMs != null && <div><dt>Runtime</dt><dd>{(selectedTask.elapsedMs / 1000).toFixed(2)}s{obs?.device ? ` · ${obs.device}` : ''}</dd></div>}
                    </dl>
                    <p className="cw-selected-sum">{obs?.summary || selectedTask.reason || displayState(selectedTask.state)}</p>
                    {selectedTask.reason && obs?.summary && selectedTask.reason !== obs.summary && (
                      <p className="cw-muted-p"><b>Status reason:</b> {selectedTask.reason}</p>
                    )}
                    {obs?.detail && <p className="cw-muted-p">{obs.detail}</p>}
                    {obs?.coverage && <small className="cw-cov-note">{obs.coverage}</small>}
                    {!!obs?.artifacts?.length && <div className="cw-muted-p">
                      <b>Artifacts ({obs.artifacts.length}):</b> {obs.artifacts.map(a => `${a.name} (${a.kind})`).join(', ')}
                    </div>}
                    {run && run.state !== 'running' && <form className="cw-examiner-form" onSubmit={async e => { e.preventDefault(); await onReviewTask(selectedTask.id, examinerNoteDraft); setExaminerNoteDraft(''); }}>
                      <label htmlFor="cw-examiner-note">Examiner notes</label>
                      {run.reviews.filter(r => r.taskId === selectedTask.id).map(r => <blockquote key={r.id} className="qa-note-quote"><p>{r.note}</p><small>{dates.format(new Date(r.at))}</small></blockquote>)}
                      <textarea id="cw-examiner-note" rows={2} value={examinerNoteDraft} onChange={e => setExaminerNoteDraft(e.target.value)} placeholder="Add observation for this check..." />
                      <button type="submit" className="secondary small" disabled={!examinerNoteDraft.trim() || busy}>Save note</button>
                    </form>}
                  </section>;
                })()}
              </div>
            </div>
          </details>
        </div>
      ) : (
      <div className="cw-f-top-grid">
        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><Images size={16} /> Evidence Preview</h2>
            <div className="cw-layer-pills">
              {(currentKind === 'video' || !!overlaySrc || (currentRef && refCompatible)) && (
                <button type="button" className={layer === 'Original' ? 'active' : ''} onClick={() => setLayer('Original')}>Original</button>
              )}
              {(currentKind === 'video' || !!overlaySrc) && (
                <button type="button" disabled={!overlaySrc} className={layer === 'Overlay' ? 'active' : ''} onClick={() => setLayer('Overlay')}>Overlay</button>
              )}
              {currentKind === 'video' && currentRef && (
                <button type="button" disabled={!refPreviewSrc || !refCompatible} title={!refCompatible ? 'Reference comparison requires compatible still images.' : undefined} className={layer === 'Compare' ? 'active' : ''} onClick={() => setLayer('Compare')}>Compare</button>
              )}
              {layer !== 'Compare' && currentKind !== 'audio' && <>
                <button type="button" className="icon ghost" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(1, z - 0.25))}><ZoomOut size={14} /></button>
                <button type="button" className="icon ghost" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(2.5, z + 0.25))}><ZoomIn size={14} /></button>
              </>}
            </div>
          </div>

          <div className="cw-preview-stage">
            {currentEvidence ? (
              layer === 'Compare' && refPreviewSrc && refCompatible ? (
                <div className="cw-compare-box">
                  <img src={previewSrc} alt={`Questioned ${currentEvidence.name}`} />
                  <img src={refPreviewSrc} alt="Reference copy" style={{ clipPath: `inset(0 ${100 - splitReveal}% 0 0)` }} className="cw-compare-ref" />
                  <div className="cw-split-rule" style={{ left: `${splitReveal}%` }} />
                </div>
              ) : layer === 'Overlay' && overlaySrc ? (
                <div className="cw-annotated-wrap">
                  <img src={overlaySrc} alt={`Forensic visualization of ${currentEvidence.name}`} style={{ transform: `scale(${zoom})` }} />
                  {activeFrameRegions.map(r => (
                    <div key={r.id} className="cw-region-box" style={{ left: `${r.box[0] * 100}%`, top: `${r.box[1] * 100}%`, width: `${r.box[2] * 100}%`, height: `${r.box[3] * 100}%` }}>
                      <span>{r.label} ({r.score != null ? `${(r.score * 100).toFixed(1)}%` : 'Uncomputed'})</span>
                    </div>
                  ))}
                  {chosenOverlay?.timeSec != null && <span className="canvas-badge">Frame {chosenOverlay.frameIndex ?? '?'} · {chosenOverlay.timeSec.toFixed(2)}s</span>}
                </div>
              ) : currentKind === 'audio' ? (
                <div className="cw-audio-stage">{previewSrc && <img src={previewSrc} alt="Evidence waveform" className="cw-wave-img" />}
                  <audio ref={findingAudioRef} key={mediaUrl} controls src={mediaUrl} className="cw-audio-bar" /></div>
              ) : currentKind === 'video' && isHtml5Video && !viewKfStill ? (
                <video ref={videoRef} key={mediaUrl} controls src={mediaUrl} poster={previewSrc} className="cw-media-player" />
              ) : previewSrc ? (
                <div className="cw-annotated-wrap">
                  <img src={previewSrc} alt={currentEvidence.name} style={{ transform: `scale(${zoom})` }} />
                  {activeFrameRegions.map(r => (
                    <div key={r.id} className="cw-region-box" style={{ left: `${r.box[0] * 100}%`, top: `${r.box[1] * 100}%`, width: `${r.box[2] * 100}%`, height: `${r.box[3] * 100}%` }}>
                      <span>{r.label} ({r.score != null ? `${(r.score * 100).toFixed(1)}%` : 'Uncomputed'})</span>
                    </div>
                  ))}
                  <MeetingRegionOverlay alerts={savedMeetingAlerts} />
                </div>
              ) : <MediaIcon kind={currentKind} size={42} />
            ) : <p>Select an evidence item.</p>}
          </div>

          {layer === 'Compare' && refPreviewSrc && refCompatible && <div className="cw-compare-slider">
            <label htmlFor="cw-compare-range">Reference reveal ({splitReveal}%)</label>
            <input id="cw-compare-range" aria-label="Reference image reveal" type="range" min={0} max={100} value={splitReveal} onChange={e => setSplitReveal(Number(e.target.value))} />
          </div>}

          {!!currentEvidence?.keyFrames?.length && <div className="cw-kf-strip-wrap">
            <div className="cw-kf-strip-head">
              <b>Key Frames Sampled ({currentEvidence.keyFrames.length})</b>
              <div className="actions">
                {selectedKfIdx != null && isHtml5Video && (
                  <button type="button" className="text-button" onClick={() => setViewKfStill(v => !v)}>
                    {viewKfStill ? 'Show video player' : 'Inspect frame still'}
                  </button>
                )}
                <button type="button" className="text-button" onClick={() => { setSelectedKfIdx(null); setViewKfStill(false); }}>Reset to player</button>
              </div>
            </div>
            <div className="cw-kf-strip">
              {currentEvidence.keyFrames.map((kf, idx) => (
                <KeyFrameThumb key={kf.artifact.id} api={api} caseId={caseRecord.id} artifact={kf.artifact} label={`${kf.timeSec.toFixed(1)}s`} active={selectedKfIdx === idx} onClick={() => { setLayer('Original'); seekVideoTo(kf.timeSec, idx); }} />
              ))}
            </div>
          </div>}
        </section>

        <details className="plain-disclosure" open>
          <summary>Check inspector and evidence details</summary>
          <div className="image-case-technical-grid">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><ScanLine size={16} /> Key Findings</h2><span className="count">{tasks.length}</span></div>
          <div className="cw-checks-list">
            {tasks.map(t => {
              const sc = t.observation?.score;
              const isSelected = selectedTask?.id === t.id;
              return <button key={t.id} type="button" className={`qa-check-row${isSelected ? ' selected' : ''}`} onClick={() => {
                setTaskId(t.id);
                if (t.observation?.artifacts?.some(a => a.kind === 'overlay')) setLayer('Overlay');
                else setLayer('Original');
              }}>
                <span className="qa-check-dot">
                  {t.state === 'completed' ? <CircleCheck size={15} className="task-dot-done" />
                    : t.state === 'inconclusive' || t.state === 'unavailable' ? <AlertTriangle size={15} className="task-dot-warn" />
                      : <CircleX size={15} className="task-dot-bad" />}
                </span>
                <span className="qa-finding-btn-copy">
                  <span className="qa-check-name">{techniques[t.check].name}</span>
                  <small>{sc != null ? `${isAudioCheck(t.check) ? sc.toPrecision(4) : `${(sc * 100).toFixed(1)}%`} · ` : ''}{displayState(t.state)}</small>
                </span>
                <StatusPill value={t.state} />
              </button>;
            })}
            {!tasks.length && rows.map(r => <div key={r.check} className="plan-row" title={r.reason || ''}><span>{techniques[r.check].name}</span><small>{r.readiness === 'ready' ? 'Ready' : r.readiness === 'inapplicable' ? 'Not applicable' : 'Unavailable'}</small></div>)}
          </div>
        </section>

        <div className="cw-f-right-col">
          <section className="panel cw-card">
            <div className="cw-card-head"><h2><MediaIcon kind={currentKind} /> Evidence Details</h2></div>
            {currentEvidence && <dl className="qa-meta-list compact">
              <div><dt>File Name</dt><dd title={currentEvidence.name}>{currentEvidence.name}</dd></div>
              <div><dt>Media Type</dt><dd>{currentKind.toUpperCase()} ({currentEvidence.format})</dd></div>
              <div><dt>Size</dt><dd>{formatSize(currentEvidence.size)}</dd></div>
              {currentKind === 'video' && <>
                <div><dt>Resolution</dt><dd>{currentEvidence.width} × {currentEvidence.height}</dd></div>
                <div><dt>Duration / FPS</dt><dd>{formatDuration(currentEvidence.durationSec)} · {currentEvidence.fps || '—'} fps</dd></div>
              </>}
              {currentKind === 'audio' && <>
                <div><dt>Duration</dt><dd>{formatDuration(currentEvidence.durationSec)}</dd></div>
                <div><dt>Sample Rate</dt><dd>{currentEvidence.sampleRate ? `${currentEvidence.sampleRate} Hz (${currentEvidence.channels || 1}ch)` : '—'}</dd></div>
              </>}
              {currentKind === 'document' && <div><dt>Pages</dt><dd>{currentEvidence.pageCount ?? '—'}</dd></div>}
              <div><dt>SHA-256</dt><dd><code>{short(currentEvidence.sha256)}…</code></dd></div>
            </dl>}
          </section>

          <section className="panel cw-card">
            <div className="cw-card-head"><h2><Shield size={16} /> Media Integrity</h2></div>
            <dl className="qa-meta-list compact">
              <div><dt>Hash Verification</dt><dd><span className={`qa-pill tone-${inspectTask?.state === 'completed' ? 'green' : 'slate'}`}>{inspectTask?.state === 'completed' ? 'Verified' : 'Pending'}</span></dd></div>
              <div><dt>C2PA Credentials</dt><dd><span className={`qa-pill tone-${credentialStatus.tone}`}>{credentialStatus.label}</span></dd></div>
              {generatorSummary && <div><dt>Generator signals</dt><dd>{generatorSummary}</dd></div>}
              {compareTask && <div><dt>Reference comparison</dt><dd><span className="qa-pill tone-blue">{displayState(compareTask.state)}</span></dd></div>}
            </dl>
          </section>

          <MeetingAlertMetadataCard alerts={savedMeetingAlerts} />

          {selectedTask && (() => {
            const refItem = selectedTask.referenceId ? caseRecord.evidence.find(e => e.id === selectedTask.referenceId) : undefined;
            const profileName = typeof selectedTask.observation?.metadata?.profile === 'string' ? selectedTask.observation.metadata.profile : undefined;
            const methodVer = selectedTask.observation?.methodVersion || profileName;
            const obs = selectedTask.observation;
            return <section className="panel cw-card" aria-label="Selected check">
              <div className="cw-card-head"><h2>{techniques[selectedTask.check].name}</h2><StatusPill value={selectedTask.state} /></div>
              <dl className="qa-meta-list compact">
                <div><dt>Claim / Scope</dt><dd>{techniques[selectedTask.check].scope}</dd></div>
                <div><dt>Method</dt><dd>{techniques[selectedTask.check].method}{methodVer ? ` (${methodVer})` : ''}</dd></div>
                <div><dt>Score</dt><dd>{obs?.score != null ? `${isAudioCheck(selectedTask.check) ? obs.score.toPrecision(4) : obs.score.toFixed(3)} · ${obs.semantics || 'Model score'}` : 'Uncomputed / N/A'}</dd></div>
                {refItem && <div><dt>Reference</dt><dd>{refItem.name}</dd></div>}
                {selectedTask.elapsedMs != null && <div><dt>Runtime</dt><dd>{(selectedTask.elapsedMs / 1000).toFixed(2)}s{obs?.device ? ` · ${obs.device}` : ''}</dd></div>}
              </dl>
              <p className="cw-selected-sum">{obs?.summary || selectedTask.reason || displayState(selectedTask.state)}</p>
              {selectedTask.reason && obs?.summary && selectedTask.reason !== obs.summary && (
                <p className="cw-muted-p"><b>Status reason:</b> {selectedTask.reason}</p>
              )}
              {obs?.detail && <p className="cw-muted-p">{obs.detail}</p>}
              {obs?.coverage && <small className="cw-cov-note">{obs.coverage}</small>}
              {!!obs?.artifacts?.length && <div className="cw-muted-p">
                <b>Artifacts ({obs.artifacts.length}):</b> {obs.artifacts.map(a => `${a.name} (${a.kind})`).join(', ')}
              </div>}
              {run && run.state !== 'running' && <form className="cw-examiner-form" onSubmit={async e => { e.preventDefault(); await onReviewTask(selectedTask.id, examinerNoteDraft); setExaminerNoteDraft(''); }}>
                <label htmlFor="cw-examiner-note">Examiner notes</label>
                {run.reviews.filter(r => r.taskId === selectedTask.id).map(r => <blockquote key={r.id} className="qa-note-quote"><p>{r.note}</p><small>{dates.format(new Date(r.at))}</small></blockquote>)}
                <textarea id="cw-examiner-note" rows={2} value={examinerNoteDraft} onChange={e => setExaminerNoteDraft(e.target.value)} placeholder="Add observation for this check..." />
                <button type="submit" className="secondary small" disabled={!examinerNoteDraft.trim() || busy}>Save note</button>
              </form>}
            </section>;
          })()}
        </div>
          </div>
        </details>
      </div>
      )}

      {timelineSegments.length > 0 && <section className="panel cw-card">
        <div className="cw-card-head">
          <h2><Activity size={16} /> Evidence Timeline</h2>
          <div className="cw-tl-legend">
            <span><i className="leg-green" /> Clear (&lt;30%)</span>
            <span><i className="leg-amber" /> Caution (30–49%)</span>
            <span><i className="leg-red" /> Flagged (&ge;50%)</span>
          </div>
        </div>
        <div className="cw-timeline-bars" role="list">
          {timelineSegments.map(seg => (
            <button key={seg.index} type="button" className={`cw-tl-seg seg-${seg.status}`} title={`${seg.label}: ${(seg.score * 100).toFixed(1)}%`} onClick={() => {
              if (currentKind === 'video') {
                const kf = currentEvidence?.keyFrames?.[seg.index];
                const tSec = seg.startSec ?? kf?.timeSec;
                if (tSec != null) seekVideoTo(tSec, kf ? seg.index : undefined);
              }
            }}>
              <i style={{ height: `${Math.max(22, Math.round(seg.score * 100))}%` }} />
            </button>
          ))}
        </div>
        <div className="cw-tl-axis">
          <span>{timelineSegments[0]?.label}</span>
          <span>{timelineSegments[Math.floor(timelineSegments.length / 2)]?.label}</span>
          <span>{timelineSegments[timelineSegments.length - 1]?.label}</span>
        </div>
      </section>}

      {(() => {
        const showTamperingTab = currentKind === 'image' || currentKind === 'video' || mapCandidates.length > 0;
        const showFacesTab = currentKind === 'image' || faceTasks.some(t => t.state !== 'inapplicable') || faceComparisons.length > 0;
        const showModelsTab = currentKind === 'image' || currentKind === 'video' || tasks.some(t => t.state !== 'inapplicable' && (t.check in models || t.check === 'synthesis'));
        const visibleDetailTabs = ([
          ...(showTamperingTab ? [['tampering', 'Tampering & Local Maps'] as const] : []),
          ...(showFacesTab ? [['faces', 'Face Analysis'] as const] : []),
          ['integrity', 'Media Integrity & C2PA'] as const,
          ...(showModelsTab ? [['models', 'Model Results'] as const] : []),
        ]);
        const effectiveSubTab = visibleDetailTabs.some(([key]) => key === findingSubTab)
          ? findingSubTab
          : visibleDetailTabs[0][0];
        return <section className="panel cw-card">
        <div className="cw-detail-tabs-row">
          <h2>Detailed Analysis</h2>
          <div className="cw-sub-tabs" role="tablist">
            {visibleDetailTabs.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={effectiveSubTab === key} className={`cw-sub-tab${effectiveSubTab === key ? ' active' : ''}`} onClick={() => setFindingSubTab(key)}>{label}</button>
            ))}
          </div>
        </div>

        {effectiveSubTab === 'tampering' && <div className="cw-tamper-workspace">
          {mapCandidates.length > 0 ? <>
            <div className="cw-map-pills-bar">
              {mapCandidates.map((entry, idx) => (
                <MapTile key={entry.artifact.id} api={api} caseId={caseRecord.id} artifact={entry.artifact} label={`${techniques[entry.task.check].name} (${entry.artifact.name.replace(/\.[^.]+$/, '')})`} active={idx === selectedMapIdx} onClick={() => setSelectedMapIdx(idx)} />
              ))}
            </div>
            <div className="cw-tamper-split">
              <div className="cw-tamper-pair">
                <figure className="cw-map-fig">
                  <figcaption>Original / Reference View</figcaption>
                  {previewSrc ? <img src={previewSrc} alt="" /> : <MediaIcon kind={currentKind} size={28} />}
                </figure>
                <figure className="cw-map-fig">
                  <figcaption>{selectedMapEntry ? `${techniques[selectedMapEntry.task.check].name} Map` : 'Diagnostic Map'}</figcaption>
                  {selectedMapSrc ? <img src={selectedMapSrc} alt="Selected forensic diagnostic map" /> : <LoaderCircle size={20} />}
                </figure>
              </div>
              <div className="cw-regions-panel">
                <h3>Manipulation &amp; Signal Regions</h3>
                {regionFindings.length ? regionFindings.map(r => (
                  <div key={r.id} className="cw-region-score-row">
                    <span>{r.label}</span>
                    <div className="progress-track"><span className={`progress-fill fill-${(r.score ?? 0) >= 0.5 ? 'rose' : 'blue'}`} style={{ width: `${r.score != null ? Math.min(100, Math.round(r.score * 100)) : 0}%` }} /></div>
                    <b>{r.score != null ? `${(r.score * 100).toFixed(1)}%` : '—'}</b>
                  </div>
                )) : (tasks.filter(t => t.observation?.score != null).map(t => (
                  <div key={t.id} className="cw-region-score-row">
                    <span>{techniques[t.check].name}</span>
                    <div className="progress-track"><span className={`progress-fill fill-${t.observation!.score! >= 0.5 ? 'rose' : 'blue'}`} style={{ width: `${Math.min(100, Math.round(t.observation!.score! * 100))}%` }} /></div>
                    <b>{(t.observation!.score! * 100).toFixed(1)}%</b>
                  </div>
                )))}
              </div>
            </div>
          </> : <p className="cw-muted-p">No spatial diagnostic maps produced in this run yet. Run analysis or select a run with TruFor, MVSS-Net, DinoLizer, or Physical diagnostics.</p>}
        </div>}

        {effectiveSubTab === 'faces' && <div className="cw-faces-panel">
          {faceComparisons.length ? <table className="history-table">
            <thead><tr><th>Face Crop</th><th>Region Size</th><th>DFD-HR</th><th>SBI</th></tr></thead>
            <tbody>{faceComparisons.map(f => <tr key={f.id}><td><b>{f.id}</b></td><td>{currentEvidence ? `${Math.round(f.box[2] * currentEvidence.width)}×${Math.round(f.box[3] * currentEvidence.height)} px` : '—'}</td><td><b>{f.dfd != null ? `${(f.dfd * 100).toFixed(1)}%` : '—'}</b></td><td><b>{f.sbi != null ? `${(f.sbi * 100).toFixed(1)}%` : '—'}</b></td></tr>)}</tbody>
          </table> : <p className="cw-muted-p">{faceTasks.length ? faceTasks[0].observation?.summary || faceTasks[0].reason || 'No face candidate crops scored in this item.' : 'No face detection models executed yet.'}</p>}
        </div>}

        {effectiveSubTab === 'integrity' && <div className="cw-integrity-panel">
          <div className="qa-cred-box">
            <ShieldCheck size={16} />
            <div><b>C2PA Content Credentials</b><p>{credentialsTask?.observation?.summary || credentialsTask?.reason || 'Not checked yet.'}</p>{credentialsTask?.observation?.detail && <small>{credentialsTask.observation.detail}</small>}</div>
          </div>
          <CredentialDetails value={credentialsTask?.observation?.metadata} />
          <details className="qa-tech-details" style={{ marginTop: 10 }}>
            <summary>Built-in Generator Provenance Coverage ({GENERATOR_PROFILE_COVERAGE.length} profiles)</summary>
            <table className="history-table" style={{ marginTop: 8 }}>
              <thead><tr><th>Profile</th><th>Supported Credential / Metadata Fields</th><th>Scope</th></tr></thead>
              <tbody>{GENERATOR_PROFILE_COVERAGE.map(row => <tr key={row.profile}><td><b>{row.profile}</b></td><td>{row.supportedFields}</td><td>{row.scopeNote}</td></tr>)}</tbody>
            </table>
          </details>
          {currentEvidence && <div className="qa-rpt-hash-box" style={{ marginTop: 10 }}>
            <small>Full Preserved SHA-256 Digest</small>
            <code className="full-hash">{currentEvidence.sha256}</code>
          </div>}
        </div>}

        {effectiveSubTab === 'models' && <div className="cw-models-cards">
          {tasks.filter(t => t.check in models || t.check === 'synthesis').map(t => {
            const sc = t.observation?.score;
            const pct = sc != null ? Number((sc * 100).toFixed(1)) : undefined;
            return <div key={t.id} className="cw-model-card">
              <div className="cw-model-card-top"><b>{techniques[t.check].name}</b><StatusPill value={t.state} /></div>
              <strong>{pct != null ? `${pct}%` : displayState(t.state)}</strong>
              <small>{t.observation?.summary || t.reason || techniques[t.check].scope}</small>
            </div>;
          })}
        </div>}
      </section>;
      })()}
      </div>}
    </div>}

    {tab === 'timeline' && <div className="cw-analysis-tab">
      <section className="panel cw-card">
        <div className="cw-card-head"><h2><ShieldCheck size={16} /> 1. Custody &amp; Execution Events</h2><span className="count">{1 + caseRecord.evidence.length + (run?.events.length || 0)} records</span></div>
        <div className="qa-audit-events-list">
          <div className="qa-audit-event-row">
            <span className="qa-audit-seq">CASE</span>
            <b>Case created ({code})</b>
            <span className="qa-pill tone-slate">Custody</span>
            <small>{dates.format(new Date(caseRecord.createdAt))}</small>
          </div>
          {caseRecord.evidence.map(ev => (
            <div key={ev.id} className="qa-audit-event-row">
              <span className="qa-audit-seq">{ev.role === 'reference' ? 'REF' : 'EV'}</span>
              <b>Preserved {ev.name} · SHA-256 {short(ev.sha256)}…</b>
              <span className="qa-pill tone-green">Verified copy</span>
              <small>{dates.format(new Date(ev.importedAt))}</small>
            </div>
          ))}
          {run?.events.map(ev => {
            const t = run.tasks.find(x => x.id === ev.taskId);
            const evItem = caseRecord.evidence.find(item => item.id === ev.evidenceId);
            return <div key={ev.sequence} className="qa-audit-event-row">
              <span className="qa-audit-seq">#{ev.sequence}</span>
              <b>{evItem ? `${evItem.name} · ` : ''}{t ? techniques[t.check].name : 'Task'}</b>
              <StatusPill value={ev.state} />
              <small>{dates.format(new Date(ev.at))}</small>
            </div>;
          })}
        </div>
      </section>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2><Activity size={16} /> 2. Observed Media Intervals</h2><span className="count">{timelineSegments.length} intervals</span></div>
        {timelineSegments.length > 0 ? <div className="qa-audit-events-list">
          {timelineSegments.map(seg => (
            <div key={`seg-${seg.index}`} className="qa-audit-event-row">
              <span className="qa-audit-seq">{seg.startSec != null ? `${seg.startSec.toFixed(1)}s` : `#${seg.index + 1}`}</span>
              <b>{seg.label}{seg.endSec != null ? ` (${seg.startSec?.toFixed(1)}s–${seg.endSec.toFixed(1)}s)` : ''} · {(seg.score * 100).toFixed(1)}%</b>
              <span className={`qa-pill tone-${seg.status === 'flagged' ? 'rose' : seg.status === 'caution' ? 'amber' : 'green'}`}>{seg.status}</span>
              <small>{currentEvidence?.name || 'Evidence'}</small>
            </div>
          ))}
        </div> : <p className="cw-muted-p">No observed temporal intervals or media measurements recorded for the selected item yet.</p>}
      </section>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2><MessageSquare size={16} /> 3. Examiner Assertions &amp; Disposition</h2><span className="count">{caseNotes.length + (run?.reviews.length || 0) + (run?.findingReviews?.length || 0)} notes</span></div>
        {(() => {
          const activeDraft = run ? (caseRecord.reportDraftsByRun?.[run.id] ?? (Object.keys(caseRecord.reportDraftsByRun || {}).length ? undefined : caseRecord.reportDraft)) : caseRecord.reportDraft;
          return <div className="qa-audit-events-list">
            {activeDraft && <div className="qa-audit-event-row">
              <span className="qa-audit-seq">DISP</span>
              <b>Report Disposition: {activeDraft.disposition}{activeDraft.dispositionNote ? ` — ${activeDraft.dispositionNote}` : ''}</b>
              <span className={`qa-pill tone-${activeDraft.status === 'reviewed' ? 'green' : 'amber'}`}>{activeDraft.status}</span>
              <small>{dates.format(new Date(activeDraft.updatedAt))}</small>
            </div>}
            {caseNotes.map(n => (
              <div key={n.id} className="qa-audit-event-row">
                <span className="qa-audit-seq">NOTE</span>
                <b>{n.text}{n.targetLabel ? ` (${n.targetLabel})` : ''}</b>
                <span className="qa-pill tone-blue">{n.author}</span>
                <small>{dates.format(new Date(n.at))}</small>
              </div>
            ))}
            {run?.reviews.map(r => {
              const t = run.tasks.find(x => x.id === r.taskId);
              const evItem = t ? caseRecord.evidence.find(e => e.id === t.evidenceId) : undefined;
              return <div key={r.id} className="qa-audit-event-row">
                <span className="qa-audit-seq">CHK</span>
                <b>{r.note} ({evItem ? `${evItem.name} · ` : ''}{t ? techniques[t.check].name : short(r.taskId)})</b>
                <span className="qa-pill tone-slate">Check Review</span>
                <small>{dates.format(new Date(r.at))}</small>
              </div>;
            })}
            {(run?.findingReviews || []).map(fr => {
              const evItem = caseRecord.evidence.find(e => e.id === fr.evidenceId);
              return <div key={fr.id} className="qa-audit-event-row">
                <span className="qa-audit-seq">FND</span>
                <b>{fr.rationale} ({evItem ? `${evItem.name} · ` : ''}{fr.findingId})</b>
                <span className="qa-pill tone-blue">{fr.decision}</span>
                <small>{dates.format(new Date(fr.at))}</small>
              </div>;
            })}
            {!activeDraft && !caseNotes.length && !(run?.reviews.length) && !(run?.findingReviews?.length) && <p className="cw-muted-p">No examiner assertions or disposition recorded yet.</p>}
          </div>;
        })()}
      </section>
    </div>}

    {tab === 'team' && <section className="panel cw-card">
      <div className="cw-card-head">
        <h2><Users size={16} /> Case Team &amp; Access</h2>
        <select aria-label="Case access label" value={caseRecord.accessLevel || 'Team Only'} disabled={busy} onChange={e => void onUpdateCaseMeta({ accessLevel: e.target.value as 'Team Only' | 'Private' | 'Organization' })}>
          <option value="Team Only">Team Only</option>
          <option value="Private">Private</option>
          <option value="Organization">Organization</option>
        </select>
      </div>
      <div className="wiz-next-tip" role="note">
        <Info size={15} aria-hidden="true" />
        <div>
          <b>Descriptive Local Metadata Only</b>
          <p>Team members, role tags, and access-level labels document case assignment inside this local workstation database. They are not enforced multi-user authentication or OS access controls.</p>
        </div>
      </div>
      <div className="wiz-team-add">
        <input value={newMemberName} onChange={e => setNewMemberName(e.target.value)} placeholder="Add collaborator name..." />
        <select value={newMemberRole} onChange={e => setNewMemberRole(e.target.value as CaseTeamMember['role'])}>
          <option value="Investigator">Investigator</option>
          <option value="Analyst">Analyst</option>
          <option value="Reviewer">Reviewer</option>
          <option value="Owner">Owner</option>
        </select>
        <button type="button" className="secondary" disabled={!newMemberName.trim() || busy} onClick={() => {
          const clean = newMemberName.trim();
          if (clean && !team.some(m => m.name.toLowerCase() === clean.toLowerCase())) {
            void onUpdateCaseMeta({ team: [...team, { name: clean, role: newMemberRole }] });
          }
          setNewMemberName('');
        }}><Plus size={14} /> Add</button>
      </div>
      <div className="wiz-team-list" style={{ marginTop: 10 }}>
        {team.map((m, idx) => <div key={m.name} className="wiz-member-row">
          <span className={`wiz-avatar av-${idx % 4}`}>{m.name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase()}</span>
          <div className="wiz-member-copy"><b>{m.name}</b><small>{m.role}</small></div>
          {team.length > 1 && <button type="button" className="icon ghost" onClick={() => void onUpdateCaseMeta({ team: team.filter(x => x.name !== m.name) })}><X size={14} /></button>}
        </div>)}
      </div>
    </section>}

    {tab === 'notes' && <section className="panel cw-card">
      <div className="cw-card-head"><h2><MessageSquare size={16} /> Investigation Notes</h2></div>
      <form className="cw-note-form" onSubmit={async e => {
        e.preventDefault();
        const link = (noteLinkEvId || noteLinkRunId || noteLinkTaskId)
          ? { ...(noteLinkEvId ? { evidenceId: noteLinkEvId } : {}), ...(noteLinkRunId ? { runId: noteLinkRunId } : {}), ...(noteLinkTaskId ? { taskId: noteLinkTaskId } : {}) }
          : undefined;
        await onAddCaseNote(caseNoteDraft, link);
        setCaseNoteDraft('');
      }}>
        <div className="actions">
          <select aria-label="Link note to evidence" value={noteLinkEvId} onChange={e => setNoteLinkEvId(e.target.value)}>
            <option value="">All case items (no specific evidence)</option>
            {caseRecord.evidence.map(ev => <option key={ev.id} value={ev.id}>{ev.name} ({ev.role})</option>)}
          </select>
          <select aria-label="Link note to run" value={noteLinkRunId} onChange={e => { setNoteLinkRunId(e.target.value); setNoteLinkTaskId(''); }}>
            <option value="">No specific run</option>
            {runs.map(r => <option key={r.id} value={r.id}>Run {short(r.id)} ({r.mode})</option>)}
          </select>
          {noteLinkRunId && <select aria-label="Link note to check" value={noteLinkTaskId} onChange={e => setNoteLinkTaskId(e.target.value)}>
            <option value="">Any check in run</option>
            {(runs.find(r => r.id === noteLinkRunId)?.tasks || []).filter(t => !noteLinkEvId || t.evidenceId === noteLinkEvId).map(t => (
              <option key={t.id} value={t.id}>{techniques[t.check].name} ({displayState(t.state)})</option>
            ))}
          </select>}
        </div>
        <textarea rows={3} value={caseNoteDraft} onChange={e => setCaseNoteDraft(e.target.value)} placeholder="Record investigative findings, chain-of-custody notes, or next actions..." />
        <div className="actions"><button type="submit" className="primary small" disabled={!caseNoteDraft.trim() || busy}>Save Case Note</button></div>
      </form>
      <div className="cw-notes-mini-list">
        {caseNotes.slice().reverse().map(n => <blockquote key={n.id} className="qa-note-quote"><p>{n.text}</p><small>{n.author}{n.targetLabel ? ` · Linked: ${n.targetLabel}` : ''} · {dates.format(new Date(n.at))}</small></blockquote>)}
        {run?.reviews.map(r => {
          const t = run.tasks.find(x => x.id === r.taskId);
          const evItem = t ? caseRecord.evidence.find(e => e.id === t.evidenceId) : undefined;
          return <blockquote key={r.id} className="qa-note-quote"><p>{r.note}</p><small>Check Review · Run {short(run.id)}{evItem ? ` · ${evItem.name}` : ''}{t ? ` · ${techniques[t.check].name}` : ''} · {dates.format(new Date(r.at))}</small></blockquote>;
        })}
        {run && (run.findingReviews || []).map(fr => {
          const evItem = caseRecord.evidence.find(e => e.id === fr.evidenceId);
          return <blockquote key={fr.id} className="qa-note-quote"><p><b>{fr.decision}</b> — {fr.rationale}</p><small>Finding Review · Run {short(run.id)}{evItem ? ` · ${evItem.name}` : ''} · {fr.findingId} · {dates.format(new Date(fr.at))}</small></blockquote>;
        })}
      </div>
    </section>}

    {tab === 'reports' && <section className="panel cw-card">
      <div className="cw-card-head">
        <h2><FileText size={16} /> Case Analysis Reports <small>({caseRuns.length})</small></h2>
        <div className="actions">
          <button type="button" className="secondary small" onClick={onOpenLegacyRun}>Verify External Package</button>
          <button type="button" className="primary small" disabled={!run || run.state === 'running'} onClick={onExportDialog}><Download size={14} /> Export Package</button>
        </div>
      </div>
      {caseRuns.length ? <div className="qa-recent-list">
        {caseRuns.map(item => {
          const runDraft = caseRecord.reportDraftsByRun?.[item.id] ?? (Object.keys(caseRecord.reportDraftsByRun || {}).length ? undefined : caseRecord.reportDraft);
          return <div key={item.id} className="qa-recent-row">
            <div>
              <b>Run {short(item.id)} (Forensic)</b>
              <small> · {dates.format(new Date(item.createdAt))}</small>
              {runDraft && <small> · {runDraft.status === 'reviewed' ? 'Reviewed' : 'Draft'} ({runDraft.disposition})</small>}
            </div>
            <div className="qa-recent-badges">
              <StatusPill value={item.state} />
              <button type="button" className="secondary small" onClick={() => { setRunId(item.id); setTab('analysis'); setAnalysisMode('findings'); }}>Inspect Findings</button>
              <button type="button" className="qa-full-report-btn small" disabled={item.state === 'running'} onClick={() => onOpenFullReport(item)}>View Report <ArrowRight size={13} /></button>
            </div>
          </div>;
        })}
      </div> : <p className="cw-muted-p">No formal case analysis runs recorded yet. Quick screening runs live under Quick Analysis.</p>}
    </section>}
  </div>;
}
