import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Check as CheckIcon,
  ChevronLeft, ChevronRight, Download, EllipsisVertical, FileAudio, FileCheck,
  FileImage, FileText, FolderArchive, Info, Layers, Maximize, Printer, Save,
  ShieldCheck, Video, Zap, ZoomIn, ZoomOut,
} from 'lucide-react';
import { assessImage, imageAssessmentHtml } from './examination';
import { imageBlendDetails, imageFinding, imageFindingsHtml, imageMeasurements } from './image-routing';
import { AudioResults, audioTimestamp } from './audio-results';
import { credentialBadge } from './credential-badge';
import { CredentialDetails } from './credential-details';
import { credentialRows } from './credential-attribution';
import { comparedFaces, isAudioCheck, techniques } from './analysis-catalog';
import type {
  Artifact, CaseMetadataInput, CaseRecord, CaseReportDraft, Evidence,
  FindingReviewDecision, FrameScore, ImageAssessment, ImageAssessmentFinding,
  MediaKind, ProfileStatus, ReportDisposition,
  Run, SaveFindingReviewInput, SearchResult,
  SidecarCheck, Task, TemporalSegment, WorkspaceAPI,
} from './contracts';
import './examination-report.css';

export interface CaseReportViewProps {
  api: WorkspaceAPI;
  caseRecord: CaseRecord;
  run?: Run;
  profiles: ProfileStatus[];
  evidenceId: string;
  setEvidenceId: (id: string) => void;
  sidecars?: SidecarCheck[];
  sourceResults?: SearchResult[];
  busy: boolean;
  onBackToFindings: () => void;
  onInspectEvidence?: (evidenceId: string, taskId?: string, artifactId?: string) => void;
  onSaveMeta: (patch: CaseMetadataInput) => Promise<void>;
  onRunUpdated?: (run: Run) => void;
  onAddCaseNote?: (text: string) => Promise<void>;
  onExportPackage: () => void;
  onValidateSidecar?: () => Promise<void>;
  onNotify: (text: string, bad?: boolean) => void;
}

interface ImageAssessmentShape {
  title: string;
  tone?: string;
  summary: string;
  flagged?: boolean;
  inconclusive?: boolean;
  score?: number;
  followUps?: Task[];
  sceneLead?: boolean;
  sceneReleased?: boolean;
  sceneTitle?: string;
  scene?: Task;
  sceneSummary?: string;
  detail?: string;
}

type DocSectionKey = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

const DOC_SECTIONS: Array<{ id: DocSectionKey; label: string }> = [
  { id: 1, label: 'Executive Summary' },
  { id: 2, label: 'Scope & Questions' },
  { id: 3, label: 'Evidence Register' },
  { id: 4, label: 'Acquisition & Chain of Custody' },
  { id: 5, label: 'Examination Methods' },
  { id: 6, label: 'Findings & Supporting Exhibits' },
  { id: 7, label: 'Limitations & Alternative Explanations' },
  { id: 8, label: 'Examiner Review & Disposition' },
  { id: 9, label: 'Package Manifest' },
];

const DISPOSITION_LABEL: Record<ReportDisposition, string> = {
  not_reviewed: 'Not reviewed',
  confirm: 'Confirmed — Authentic / Anomaly Verified',
  reject: 'Rejected — False Signal / Benign',
  inconclusive: 'Inconclusive',
  needs_examination: 'Needs further examination',
};

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const formatSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;
const formatDuration = (sec?: number) => {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const escHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

const stateText: Record<string, string> = {
  partial: 'Limited coverage',
  complete: 'Finished',
  completed: 'Completed',
  running: 'Running',
  queued: 'Queued',
  unavailable: 'Unavailable',
  inapplicable: 'Not applicable',
  inconclusive: 'Inconclusive',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};
const displayState = (state: string) => stateText[state] || state;

function mediaKindOf(ev?: Evidence): MediaKind {
  if (!ev) return 'image';
  if (ev.mediaKind) return ev.mediaKind;
  const low = ev.name.toLowerCase();
  if (/\.(mp4|mov|avi|mkv|webm)$/i.test(low)) return 'video';
  if (/\.(wav|mp3|flac|ogg|m4a)$/i.test(low)) return 'audio';
  if (/\.(pdf|docx|txt|md|json|csv|rtf)$/i.test(low)) return 'document';
  return 'image';
}

function MediaIcon({ kind, size = 15 }: { kind: MediaKind; size?: number }) {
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
          : <i aria-hidden="true" />}
    <span>{displayState(value)}</span>
  </span>;
}

function useArtifactData(api: WorkspaceAPI, caseId?: string, artifact?: Artifact) {
  const [view, setView] = useState<{ id: string; image?: string }>();
  useEffect(() => {
    if (!caseId || !artifact) return;
    let live = true;
    api.preview(caseId, artifact.id).then(image => { if (live) setView({ id: artifact.id, image }); }, () => {});
    return () => { live = false; };
  }, [api, caseId, artifact?.id]);
  return artifact && artifact.id === view?.id ? view.image : undefined;
}

function ThumbTile({ api, caseId, evidence }: { api: WorkspaceAPI; caseId: string; evidence: Evidence }) {
  const src = useArtifactData(api, caseId, evidence.preview);
  const kind = mediaKindOf(evidence);
  return <span className="run-thumb">
    {src ? <img src={src} alt="" /> : <MediaIcon kind={kind} size={16} />}
    <span className="run-thumb-badge">{evidence.format?.toUpperCase() || kind.toUpperCase()}</span>
  </span>;
}

function ExhibitCard({
  api, caseId, artifact, label, onInspect,
}: {
  api: WorkspaceAPI;
  caseId: string;
  artifact: Artifact;
  label: string;
  onInspect?: () => void;
}) {
  const src = useArtifactData(api, caseId, artifact);
  return <figure className="er-doc-exhibit">
    <div className="er-doc-exhibit-frame">{src ? <img src={src} alt={label} /> : <FileImage size={24} />}</div>
    <figcaption>
      <span title={`${label} · SHA-256 ${artifact.sha256}`}>{label}</span>
      {onInspect && <button type="button" className="er-exact-link" onClick={onInspect}>
        Inspect <ArrowUpRight size={11} />
      </button>}
    </figcaption>
  </figure>;
}

function KeyframeCard({
  api, caseId, artifact, label, onInspect,
}: {
  api: WorkspaceAPI;
  caseId: string;
  artifact: Artifact;
  label: string;
  onInspect?: () => void;
}) {
  const src = useArtifactData(api, caseId, artifact);
  return <button type="button" className="er-kf-card" onClick={onInspect}>
    <span className="er-kf-thumb">{src ? <img src={src} alt={label} /> : <FileImage size={16} />}</span>
    <small>{label}</small>
  </button>;
}

interface TimedPoint {
  key: string;
  label: string;
  timeSec?: number;
  score: number;
  status: string;
}

function TimedSignalSvg({ points, height = 96 }: { points: TimedPoint[]; height?: number }) {
  if (!points.length) return null;
  const w = 480;
  const coords = points.map((pt, idx) => {
    const x = points.length === 1 ? w / 2 : 16 + (idx / (points.length - 1)) * (w - 32);
    const clamped = Math.min(1, Math.max(0, pt.score));
    const y = (height - 16) - clamped * (height - 28);
    return { x, y, pt };
  });
  const pathStr = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const cutoffY = (height - 16) - 0.5 * (height - 28);
  return <svg className="er-timeline-svg" viewBox={`0 0 ${w} ${height}`} aria-label="Recorded temporal signal points">
    <line x1="12" y1={cutoffY} x2={w - 12} y2={cutoffY} stroke="#ef4444" strokeDasharray="3 3" strokeWidth="1" opacity="0.55" />
    {coords.length > 1 && <path d={pathStr} fill="none" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
    {coords.map(c => (
      <circle
        key={c.pt.key}
        cx={c.x}
        cy={c.y}
        r="3.5"
        fill={c.pt.score >= 0.5 || c.pt.status === 'flagged' ? '#ef4444' : c.pt.score >= 0.3 || c.pt.status === 'caution' ? '#f59e0b' : '#16a34a'}
        stroke="#fff"
        strokeWidth="1.2"
      >
        <title>{`${c.pt.label}: ${c.pt.score.toFixed(3)}`}</title>
      </circle>
    ))}
  </svg>;
}

const FINDING_DECISION_OPTIONS: Array<{ value: FindingReviewDecision; label: string }> = [
  { value: 'confirm', label: 'Confirm' },
  { value: 'reject', label: 'Reject' },
  { value: 'inconclusive', label: 'Inconclusive' },
  { value: 'needs_examination', label: 'Needs examination' },
];

const FINDING_DECISION_LABEL: Record<FindingReviewDecision, string> = {
  confirm: 'Confirmed',
  reject: 'Rejected',
  inconclusive: 'Inconclusive',
  needs_examination: 'Needs examination',
};

function resolveFindingOpEvidence(
  finding: ImageAssessmentFinding,
  sources?: SearchResult[],
): { supported: boolean; sidecarId?: string; sourceUrl?: string } {
  if (finding.id.startsWith('provenance:sidecar:')) {
    const sidecarId = finding.id.slice('provenance:sidecar:'.length);
    return { supported: Boolean(sidecarId), sidecarId };
  }
  if (finding.scope === 'source') {
    const sourceUrl = sources?.flatMap(s => s.candidates || []).find(c => Boolean(c.url))?.url;
    return { supported: Boolean(sourceUrl), sourceUrl };
  }
  if (finding.scope === 'comparison') {
    return { supported: Boolean(finding.taskId && finding.referenceId) };
  }
  return { supported: Boolean(finding.taskId) };
}

interface ReportImageAssessment {
  title: string;
  tone: 'slate' | 'amber' | 'rose' | 'green';
  summary: string;
  flagged: boolean;
  inconclusive: boolean;
  score?: number;
  sceneLead: boolean;
  sceneReleased: boolean;
  sceneTitle: string;
  sceneSummary?: string;
  assessment?: ImageAssessment;
}

function buildReportImageAssessment(
  evidence: Evidence,
  evTasks: Task[],
  run?: Run,
  references?: Evidence[],
  sources?: SearchResult[],
  sidecars?: SidecarCheck[],
): ReportImageAssessment {
  const legacy = imageFinding(evTasks, run?.sceneReleased) as ImageAssessmentShape;
  const synthesisScore = evTasks.find(t => t.check === 'synthesis' && t.state === 'completed')?.observation?.score;
  const score = typeof synthesisScore === 'number' && Number.isFinite(synthesisScore) ? synthesisScore : undefined;
  const assessment = run
    ? assessImage({ evidence, run, references, sources, sidecars })
    : undefined;
  const flagged = assessment ? assessment.outcome === 'flagged' : Boolean(legacy.flagged || legacy.title === 'Review suggested');
  const inconclusive = assessment ? assessment.outcome === 'inconclusive' : Boolean(legacy.inconclusive || legacy.title === 'Inconclusive');
  const tone: 'slate' | 'amber' | 'rose' | 'green' = flagged
    ? 'amber'
    : inconclusive
      ? 'amber'
      : assessment?.outcome === 'clear'
        ? 'green'
        : 'slate';
  return {
    title: assessment?.title || legacy.title,
    tone,
    summary: assessment?.summary || legacy.summary,
    flagged,
    inconclusive,
    score,
    sceneLead: !!legacy.sceneLead,
    sceneReleased: !!legacy.sceneReleased,
    sceneTitle: legacy.sceneTitle || 'Scene review',
    sceneSummary: legacy.sceneSummary,
    assessment,
  };
}

function formatTaskResult(task: Task): string {
  const score = task.observation?.score;
  if (score == null || !Number.isFinite(score)) {
    if (task.check === 'inspect') return task.state === 'completed' ? 'SHA-256 verified' : displayState(task.state);
    if (task.check === 'credentials') return credentialBadge(task).label;
    return displayState(task.state);
  }
  if (isAudioCheck(task.check)) return score.toPrecision(4);
  return `${(score * 100).toFixed(1)}% (${score.toFixed(3)})`;
}

function collectTimedPoints(tasks: Task[]): {
  points: TimedPoint[];
  frameRows: Array<{ task: Task; frame: FrameScore }>;
  segmentRows: Array<{ task: Task; segment: TemporalSegment }>;
} {
  const frameRows: Array<{ task: Task; frame: FrameScore }> = [];
  const segmentRows: Array<{ task: Task; segment: TemporalSegment }> = [];
  const points: TimedPoint[] = [];

  for (const task of tasks) {
    const fs = task.observation?.frameScores;
    if (Array.isArray(fs)) {
      for (const frame of fs) {
        frameRows.push({ task, frame });
        if (typeof frame.score === 'number' && Number.isFinite(frame.score)) {
          points.push({
            key: `${task.id}-f-${frame.frameIndex}-${frame.timeSec}`,
            label: `${techniques[task.check].name} · Frame #${frame.frameIndex} (${frame.timeSec.toFixed(2)}s)`,
            timeSec: frame.timeSec,
            score: frame.score,
            status: frame.score >= 0.5 ? 'flagged' : frame.score >= 0.3 ? 'caution' : 'clear',
          });
        }
      }
    }
    const metaSegs = task.observation?.metadata?.temporalSegments;
    if (Array.isArray(metaSegs)) {
      for (const seg of metaSegs as TemporalSegment[]) {
        if (seg && typeof seg.score === 'number' && Number.isFinite(seg.score)) {
          segmentRows.push({ task, segment: seg });
          points.push({
            key: `${task.id}-s-${seg.index}`,
            label: seg.label || `Segment #${seg.index + 1}`,
            timeSec: seg.startSec,
            score: seg.score,
            status: seg.status,
          });
        }
      }
    }
  }
  return { points, frameRows, segmentRows };
}

function evidenceTelemetryRows(ev: Evidence): Array<[string, string]> {
  const kind = mediaKindOf(ev);
  const rows: Array<[string, string]> = [
    ['Media Kind', kind.toUpperCase()],
    ['Format / Codec', ev.codec ? `${ev.format} (${ev.codec})` : ev.format],
    ['Role', ev.role],
    ['File Size', formatSize(ev.size)],
  ];
  if (ev.width > 0 && ev.height > 0) rows.push(['Dimensions', `${ev.width} × ${ev.height} px`]);
  if (ev.durationSec != null) rows.push(['Duration', formatDuration(ev.durationSec)]);
  if (ev.fps != null) rows.push(['Frame Rate', `${ev.fps} fps`]);
  if (ev.frameCount != null) rows.push(['Total Frames', String(ev.frameCount)]);
  if (ev.sampleRate != null) rows.push(['Audio Stream', `${ev.sampleRate} Hz${ev.channels ? ` · ${ev.channels} ch` : ''}`]);
  if (ev.pageCount != null) rows.push(['Page Count', String(ev.pageCount)]);
  rows.push(['Acquired At', dates.format(new Date(ev.importedAt))]);
  return rows;
}

function defaultInclusionFor(caseRecord: CaseRecord, run?: Run): string[] {
  const allIds = caseRecord.evidence.map(e => e.id);
  if (!run?.tasks.length) return allIds;
  if (run.mode === 'quick') {
    const runEvIds = new Set(run.tasks.map(t => t.evidenceId));
    const filtered = allIds.filter(id => runEvIds.has(id));
    return filtered.length ? filtered : allIds;
  }
  return allIds;
}

function inclusionStorageKey(caseId: string, runId?: string) {
  return `kaldrishti.reportInclusion.${caseId}.${runId || 'draft'}`;
}

function loadIncludedIds(caseRecord: CaseRecord, run?: Run): string[] {
  const validIds = new Set(caseRecord.evidence.map(e => e.id));
  try {
    const raw = window.localStorage.getItem(inclusionStorageKey(caseRecord.id, run?.id));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((id): id is string => typeof id === 'string' && validIds.has(id));
      }
    }
  } catch { /* ignore storage unavailable */ }
  return defaultInclusionFor(caseRecord, run);
}

export function CaseReportView({
  api, caseRecord, run, profiles, evidenceId, setEvidenceId,
  sidecars = [], sourceResults = [], busy, onBackToFindings, onInspectEvidence,
  onSaveMeta, onRunUpdated, onAddCaseNote, onExportPackage, onValidateSidecar, onNotify,
}: CaseReportViewProps) {
  const isQuick = run?.mode === 'quick';
  const hasPerRunDrafts = !!caseRecord.reportDraftsByRun && Object.keys(caseRecord.reportDraftsByRun).length > 0;
  const activeDraft = run?.id
    ? (caseRecord.reportDraftsByRun?.[run.id] ?? (hasPerRunDrafts ? undefined : caseRecord.reportDraft))
    : caseRecord.reportDraft;

  const [docPage, setDocPage] = useState<DocSectionKey>(1);
  const [docZoom, setDocZoom] = useState(100);
  const [menuOpen, setMenuOpen] = useState(false);
  const [caseNoteText, setCaseNoteText] = useState('');
  const [disposition, setDisposition] = useState<ReportDisposition>(activeDraft?.disposition || 'not_reviewed');
  const [dispositionNote, setDispositionNote] = useState(activeDraft?.dispositionNote || '');
  const [execSummaryDraft, setExecSummaryDraft] = useState(activeDraft?.executiveSummary || '');
  const [reviewStatus, setReviewStatus] = useState<'draft' | 'reviewed'>(activeDraft?.status || 'draft');
  const [includedIds, setIncludedIds] = useState<string[]>(() => loadIncludedIds(caseRecord, run));
  const [sourcesByEv, setSourcesByEv] = useState<Record<string, SearchResult[]>>({});
  const [sidecarsByEv, setSidecarsByEv] = useState<Record<string, SidecarCheck[]>>({});
  const [editingFindingKey, setEditingFindingKey] = useState<string | null>(null);
  const [findingDecision, setFindingDecision] = useState<FindingReviewDecision>('confirm');
  const [findingRationale, setFindingRationale] = useState('');
  const [findingError, setFindingError] = useState<string | null>(null);
  const [savingFindingReview, setSavingFindingReview] = useState(false);

  const docRefs = useRef<Record<number, HTMLElement | null>>({});
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});

  useEffect(() => {
    setDisposition(activeDraft?.disposition || 'not_reviewed');
    setDispositionNote(activeDraft?.dispositionNote || '');
    setExecSummaryDraft(activeDraft?.executiveSummary || '');
    setReviewStatus(activeDraft?.status || 'draft');
  }, [caseRecord.id, run?.id, activeDraft?.updatedAt, activeDraft?.status, activeDraft?.disposition]);

  useEffect(() => {
    setIncludedIds(loadIncludedIds(caseRecord, run));
  }, [caseRecord.id, run?.id, caseRecord.evidence.length]);

  useEffect(() => {
    let live = true;
    const evIds = caseRecord.evidence.map(e => e.id);
    if (!evIds.length) {
      setSourcesByEv({});
      setSidecarsByEv({});
      return;
    }
    void Promise.all(
      evIds.map(async id => {
        const [evSources, evSidecars] = await Promise.all([
          api.listSearches(caseRecord.id, id).catch(() => [] as SearchResult[]),
          api.sidecarChecks(caseRecord.id, id).catch(() => [] as SidecarCheck[]),
        ]);
        return [id, evSources, evSidecars] as const;
      }),
    ).then(entries => {
      if (!live) return;
      const nextSources: Record<string, SearchResult[]> = {};
      const nextSidecars: Record<string, SidecarCheck[]> = {};
      for (const [id, evSources, evSidecars] of entries) {
        nextSources[id] = evSources;
        nextSidecars[id] = evSidecars;
      }
      setSourcesByEv(nextSources);
      setSidecarsByEv(nextSidecars);
    });
    return () => {
      live = false;
    };
  }, [api, caseRecord.id, caseRecord.evidence.length, evidenceId, sourceResults.length, sidecars.length]);

  const updateIncludedIds = (next: string[]) => {
    setIncludedIds(next);
    try {
      window.localStorage.setItem(inclusionStorageKey(caseRecord.id, run?.id), JSON.stringify(next));
    } catch { /* ignore storage unavailable */ }
  };

  const toggleEvidenceInclusion = (evId: string) => {
    const exists = includedIds.includes(evId);
    updateIncludedIds(exists ? includedIds.filter(id => id !== evId) : [...includedIds, evId]);
  };

  const includedSet = useMemo(() => new Set(includedIds), [includedIds]);
  const includedEvidence = useMemo(
    () => caseRecord.evidence.filter(e => includedSet.has(e.id)),
    [caseRecord.evidence, includedSet],
  );
  const excludedCount = caseRecord.evidence.length - includedEvidence.length;

  const caseCode = caseRecord.code || `KD-CASE-${short(caseRecord.id)}`;
  const reportId = run ? `KD-RPT-${short(run.id).slice(0, 6)}` : `KD-RPT-DRAFT-${short(caseRecord.id).slice(0, 4)}`;

  const includedTasks = useMemo(
    () => (run?.tasks || []).filter(t => includedSet.has(t.evidenceId)),
    [run?.tasks, includedSet],
  );

  const referenceEvidence = useMemo(
    () => caseRecord.evidence.filter(e => e.role === 'reference'),
    [caseRecord.evidence],
  );

  const effectiveSourcesFor = (evId: string) =>
    evId === evidenceId && sourceResults.length ? sourceResults : (sourcesByEv[evId] || []);
  const effectiveSidecarsFor = (evId: string) =>
    evId === evidenceId && sidecars.length ? sidecars : (sidecarsByEv[evId] || []);

  const imageAssessments = useMemo(() => {
    const map = new Map<string, ReportImageAssessment>();
    for (const ev of includedEvidence) {
      if (mediaKindOf(ev) === 'image') {
        const evTasks = includedTasks.filter(t => t.evidenceId === ev.id);
        map.set(
          ev.id,
          buildReportImageAssessment(
            ev,
            evTasks,
            run,
            referenceEvidence,
            effectiveSourcesFor(ev.id),
            effectiveSidecarsFor(ev.id),
          ),
        );
      }
    }
    return map;
  }, [includedEvidence, includedTasks, run, referenceEvidence, evidenceId, sourceResults, sidecars, sourcesByEv, sidecarsByEv]);

  const defaultExecSummary = useMemo(() => {
    const scopeLabel = isQuick ? 'rapid local screening' : 'offline forensic examination';
    if (!run) {
      return `Case ${caseCode} (${caseRecord.title}) includes ${includedEvidence.length} of ${caseRecord.evidence.length} preserved evidence item(s). Model execution has not been started for a report run yet.`;
    }
    const completed = includedTasks.filter(t => t.state === 'completed').length;
    const imageLeads = [...imageAssessments.entries()]
      .filter(([, a]) => a.flagged)
      .map(([id]) => includedEvidence.find(e => e.id === id)?.name)
      .filter(Boolean);
    const firstSummary = [...imageAssessments.values()][0]?.summary
      || includedTasks.find(t => t.check === 'synthesis' || t.check === 'physical' || isAudioCheck(t.check))?.observation?.summary;
    const leadClause = imageLeads.length
      ? ` Review is suggested for: ${imageLeads.join(', ')}.`
      : firstSummary ? ` ${firstSummary}` : '';
    return `This canonical report records the ${scopeLabel} of ${includedEvidence.length} included evidence item(s) under ${caseCode} (${caseRecord.title}; run ${short(run.id)}). ${completed} of ${includedTasks.length} scheduled check(s) completed.${leadClause} Machine-generated detector outputs are screening indicators requiring examiner corroboration.`;
  }, [isQuick, caseCode, caseRecord.title, caseRecord.evidence.length, includedEvidence, includedTasks, imageAssessments, run]);

  const effectiveExecSummary = execSummaryDraft.trim() || defaultExecSummary;

  const allManifestArtifacts = useMemo(() => includedEvidence.flatMap(ev => [
    { item: ev.name, evidenceId: ev.id, taskId: undefined as string | undefined, artifact: ev.original },
    { item: ev.name, evidenceId: ev.id, taskId: undefined as string | undefined, artifact: ev.preview },
    ...(ev.keyFrames || []).map(kf => ({
      item: `${ev.name} (keyframe ${kf.timeSec.toFixed(2)}s)`,
      evidenceId: ev.id,
      taskId: undefined as string | undefined,
      artifact: kf.artifact,
    })),
    ...includedTasks
      .filter(t => t.evidenceId === ev.id)
      .flatMap(t => (t.observation?.artifacts || []).map(a => ({
        item: `${ev.name} · ${techniques[t.check].name}`,
        evidenceId: ev.id,
        taskId: t.id,
        artifact: a,
      }))),
  ]), [includedEvidence, includedTasks]);

  const inspectLink = (evId: string, taskId?: string, artifactId?: string) => {
    setEvidenceId(evId);
    if (onInspectEvidence) {
      onInspectEvidence(evId, taskId, artifactId);
    } else {
      onBackToFindings();
    }
  };

  const saveReportState = async (nextStatus: 'draft' | 'reviewed' = reviewStatus) => {
    const draft: CaseReportDraft = {
      status: nextStatus,
      disposition,
      dispositionNote: dispositionNote.trim() || undefined,
      executiveSummary: execSummaryDraft.trim() || undefined,
      updatedAt: new Date().toISOString(),
      updatedBy: caseRecord.team?.[0]?.name || 'KalDrishti Examiner',
    };
    setReviewStatus(nextStatus);
    const patch: CaseMetadataInput = run?.id
      ? {
          reportDraft: draft,
          reportDraftsByRun: { ...(caseRecord.reportDraftsByRun || {}), [run.id]: draft },
        }
      : { reportDraft: draft };
    await onSaveMeta(patch);
    onNotify(nextStatus === 'reviewed' ? 'Report marked Reviewed and saved per run.' : 'Per-run report draft and disposition saved.');
  };

  const submitFindingReview = async (ev: Evidence, finding: ImageAssessmentFinding) => {
    if (!run) return;
    const trimmed = findingRationale.trim();
    if (!trimmed) {
      setFindingError('Enter a rationale before saving the finding review.');
      return;
    }
    const evSources = effectiveSourcesFor(ev.id);
    const op = resolveFindingOpEvidence(finding, evSources);
    if (!op.supported) {
      setFindingError('Operation-specific evidence is required to review this finding.');
      return;
    }
    const input: SaveFindingReviewInput = {
      evidenceId: ev.id,
      findingId: finding.id,
      decision: findingDecision,
      rationale: trimmed,
      ...(finding.taskId ? { taskId: finding.taskId } : {}),
      ...(finding.artifactId ? { artifactId: finding.artifactId } : {}),
      ...(finding.regionId ? { regionId: finding.regionId } : {}),
      ...(finding.referenceId ? { referenceId: finding.referenceId } : {}),
      ...(op.sidecarId ? { sidecarId: op.sidecarId } : {}),
      ...(op.sourceUrl ? { sourceUrl: op.sourceUrl } : {}),
      reviewer: caseRecord.team?.[0]?.name || 'KalDrishti Examiner',
    };
    setSavingFindingReview(true);
    setFindingError(null);
    try {
      const updatedRun = await api.saveFindingReview(caseRecord.id, run.id, input);
      onRunUpdated?.(updatedRun);
      setEditingFindingKey(null);
      onNotify(`Saved ${FINDING_DECISION_LABEL[findingDecision].toLowerCase()} review for ${finding.title}.`);
    } catch (error) {
      setFindingError(error instanceof Error ? error.message : 'Could not save finding review.');
    } finally {
      setSavingFindingReview(false);
    }
  };

  const buildPdfHtml = async () => {
    const evidenceSections: string[] = [];
    for (const ev of includedEvidence) {
      const kind = mediaKindOf(ev);
      const evTasks = includedTasks.filter(t => t.evidenceId === ev.id);
      const inspectTask = evTasks.find(t => t.check === 'inspect');
      const credTask = evTasks.find(t => t.check === 'credentials');
      const physTask = evTasks.find(t => t.check === 'physical');
      const telemetryHtml = evidenceTelemetryRows(ev)
        .map(([k, v]) => `<span><b>${escHtml(k)}:</b> ${escHtml(v)}</span>`)
        .join(' · ');

      let bodyHtml = '';
      if (kind === 'image') {
        const assessment = imageAssessments.get(ev.id) || buildReportImageAssessment(
          ev,
          evTasks,
          run,
          referenceEvidence,
          effectiveSourcesFor(ev.id),
          effectiveSidecarsFor(ev.id),
        );
        const blends = imageBlendDetails(evTasks);
        const faces = comparedFaces(evTasks);
        const measurements = imageMeasurements(evTasks);
        bodyHtml += imageFindingsHtml(evTasks, run?.imageRoutes?.[ev.id], run?.sceneReleased, escHtml);
        if (assessment.assessment) {
          bodyHtml += imageAssessmentHtml(assessment.assessment, escHtml, { includeReviews: true });
        } else {
          bodyHtml += `<div class="banner"><b>Shared Assessment: ${escHtml(assessment.title)}</b>${assessment.score != null ? ` · W4 Score ${(assessment.score * 100).toFixed(1)}% (${assessment.score.toFixed(3)})` : ''}<p>${escHtml(assessment.summary)}</p></div>`;
        }
        if (assessment.sceneLead && assessment.sceneReleased && assessment.sceneSummary) {
          bodyHtml += `<p><b>${escHtml(assessment.sceneTitle)}:</b> ${escHtml(assessment.sceneSummary)}</p>`;
        }
        if (blends.length) {
          bodyHtml += blends.map(b => `<p><b>${escHtml(b.id)} · ${escHtml(b.label)}:</b> ${escHtml(b.value)}</p><ul>${b.inputs.map(i => `<li>${escHtml(i)}</li>`).join('')}</ul>`).join('');
        }
        if (faces.length) {
          bodyHtml += `<table><thead><tr><th>Face Crop</th><th>DFD-HR</th><th>SBI</th></tr></thead><tbody>${faces.map(f => `<tr><td>${escHtml(f.id)}</td><td>${f.dfd != null ? f.dfd.toFixed(3) : 'Unavailable'}</td><td>${f.sbi != null ? f.sbi.toFixed(3) : 'Unavailable'}</td></tr>`).join('')}</tbody></table>`;
        }
        if (measurements.rows.length) {
          bodyHtml += `<p><b>Physical Measurements</b> (${escHtml(measurements.grid)}):</p><ul>${measurements.rows.map(r => `<li>${escHtml(r.label)}: ${escHtml(r.value)}</li>`).join('')}</ul>`;
        }
      } else if (kind === 'video') {
        const timed = collectTimedPoints(evTasks);
        const covTasks = evTasks.filter(t => t.observation?.coverage || t.observation?.coverageStats);
        if (covTasks.length) {
          bodyHtml += `<ul>${covTasks.map(t => {
            const cs = t.observation?.coverageStats;
            const statsTxt = cs ? ` (sampled ${cs.sampledFrames ?? '—'} / ${cs.totalFrames ?? '—'} frames)` : '';
            return `<li><b>${escHtml(techniques[t.check].name)}:</b> ${escHtml(t.observation?.coverage || '')}${escHtml(statsTxt)}</li>`;
          }).join('')}</ul>`;
        }
        if (timed.frameRows.length) {
          bodyHtml += `<table><thead><tr><th>Frame</th><th>Time</th><th>PTS</th><th>Check</th><th>Status</th><th>Score</th></tr></thead><tbody>${timed.frameRows.slice(0, 60).map(({ task, frame }) => `<tr><td>#${frame.frameIndex}</td><td>${frame.timeSec.toFixed(2)}s</td><td>${frame.pts ?? '—'}</td><td>${escHtml(techniques[task.check].name)}</td><td>${escHtml(frame.status)}</td><td>${frame.score != null ? frame.score.toFixed(3) : '—'}</td></tr>`).join('')}</tbody></table>`;
        } else if (timed.segmentRows.length) {
          bodyHtml += `<table><thead><tr><th>Segment</th><th>Window</th><th>Status</th><th>Score</th></tr></thead><tbody>${timed.segmentRows.map(({ segment }) => `<tr><td>${escHtml(segment.label)}</td><td>${segment.startSec != null && segment.endSec != null ? `${segment.startSec.toFixed(2)}–${segment.endSec.toFixed(2)}s` : '—'}</td><td>${escHtml(segment.status)}</td><td>${segment.score.toFixed(3)}</td></tr>`).join('')}</tbody></table>`;
        } else {
          bodyHtml += `<p>No per-frame temporal scores were recorded for this video item.</p>`;
        }
        if (ev.keyFrames?.length) {
          const kfHtml: string[] = [];
          for (const kf of ev.keyFrames.slice(0, 12)) {
            const kfImg = await api.preview(caseRecord.id, kf.artifact.id).catch(() => '');
            kfHtml.push(`<div class="kf"><b>${kf.timeSec.toFixed(2)}s${kf.pts != null ? ` (PTS ${kf.pts})` : ''}</b>${kfImg ? `<img src="${kfImg}" />` : ''}</div>`);
          }
          bodyHtml += `<div class="kf-grid">${kfHtml.join('')}</div>`;
        }
      } else if (kind === 'document') {
        bodyHtml += `<p><b>Integrity:</b> ${escHtml(inspectTask?.observation?.summary || displayState(inspectTask?.state || 'unavailable'))}</p>`;
        if (physTask) {
          bodyHtml += `<p><b>Structural Inspection:</b> ${escHtml(physTask.observation?.summary || physTask.reason || displayState(physTask.state))}</p>`;
          if (physTask.observation?.detail) bodyHtml += `<p>${escHtml(physTask.observation.detail)}</p>`;
        }
      }

      const audioTasks = evTasks.filter(t => isAudioCheck(t.check) || t.observation?.metadata?.audioReference === true);
      if (audioTasks.length) {
        bodyHtml += audioTasks.map(task => {
          const obs = task.observation;
          const threshold = obs?.metadata?.threshold;
          const rows = obs?.audioFindings?.map(f => `<li>${escHtml(audioTimestamp(f))} · ${escHtml(f.label)}${f.score == null ? '' : ` · ${f.score.toPrecision(4)}`}</li>`).join('') || '';
          return `<div class="sub"><b>${escHtml(obs?.methodVersion || techniques[task.check].name)}</b> (${escHtml(displayState(task.state))})<p>${escHtml(obs?.summary || task.reason || displayState(task.state))}</p><p>${obs?.score == null ? '' : `Score ${obs.score.toPrecision(4)}. `}${typeof threshold === 'number' ? `Cutoff ${threshold}. ` : ''}${escHtml(obs?.coverage || '')}</p>${rows ? `<ul>${rows}</ul>` : ''}${obs?.detail ? `<p>${escHtml(obs.detail)}</p>` : ''}</div>`;
        }).join('');
      }

      if (credTask) {
        const rows = credentialRows(credTask.observation?.metadata).map(([l, v]) => `<li><b>${escHtml(l)}:</b> ${escHtml(v)}</li>`).join('');
        bodyHtml += `<div class="sub"><b>Content Credentials (${escHtml(credentialBadge(credTask).label)})</b><p>${escHtml(credTask.observation?.summary || credTask.reason || displayState(credTask.state))}</p>${rows ? `<ul>${rows}</ul>` : ''}</div>`;
      }

      const previewData = ev.preview ? await api.preview(caseRecord.id, ev.preview.id).catch(() => '') : '';
      const visualArtifacts = evTasks.flatMap(t => (t.observation?.artifacts || [])
        .filter(a => (a.kind === 'overlay' || a.kind === 'map') && a.mime.startsWith('image/'))
        .map(a => ({ task: t, artifact: a })));
      const exhibitParts: string[] = [];
      if (previewData) {
        exhibitParts.push(`<div class="ex"><b>Preserved Preview (${escHtml(ev.name)})</b><p>Artifact ID: <code>${escHtml(ev.preview.id)}</code> · SHA-256: <code>${escHtml(ev.preview.sha256)}</code></p><img src="${previewData}" /></div>`);
      }
      for (const { task, artifact } of visualArtifacts) {
        const artData = await api.preview(caseRecord.id, artifact.id).catch(() => '');
        if (artData) {
          exhibitParts.push(`<div class="ex"><b>${escHtml(techniques[task.check].name)} · ${escHtml(artifact.name)}</b><p>Task ID: <code>${escHtml(task.id)}</code> · Artifact ID: <code>${escHtml(artifact.id)}</code> · SHA-256: <code>${escHtml(artifact.sha256)}</code></p><img src="${artData}" /></div>`);
        }
      }

      const linkedSources = effectiveSourcesFor(ev.id).filter(s => s.candidates.length > 0);
      const sourcesHtml = linkedSources.length
        ? `<p><b>Recorded Corroborating Sources:</b></p><ul>${linkedSources.flatMap(res => res.candidates.slice(0, 5).map(c =>
            `<li><b>${escHtml(res.provider)}:</b> ${escHtml(c.title)} — <code>${escHtml(c.url)}</code></li>`,
          )).join('')}</ul>`
        : '';

      evidenceSections.push(`<section class="ev-card">
        <h3>${escHtml(ev.name)} <small>(${escHtml(kind.toUpperCase())} · ${escHtml(ev.role)} · Evidence ID: <code>${escHtml(ev.id)}</code>)</small></h3>
        <p>${telemetryHtml}</p>
        <p>SHA-256: <code>${escHtml(ev.sha256)}</code></p>
        ${bodyHtml}
        ${exhibitParts.join('')}
        ${sourcesHtml}
      </section>`);
    }

    const evRows = includedEvidence.map(e => `<tr><td>${escHtml(e.name)}<br/><small>ID: <code>${escHtml(e.id)}</code></small></td><td>${escHtml(mediaKindOf(e).toUpperCase())} (${escHtml(e.format)}, ${escHtml(e.role)})</td><td>${formatSize(e.size)}</td><td><code>${escHtml(e.sha256)}</code></td></tr>`).join('');
    const sidecarCustodyHtml = includedEvidence.flatMap(ev =>
      effectiveSidecarsFor(ev.id).map(sc =>
        `<li><b>Sidecar Validation · ${escHtml(ev.name)}</b> (${escHtml(dates.format(new Date(sc.at)))}): ${escHtml(sc.result.summary)} · Asset <code>${escHtml(short(sc.assetSha256))}…</code></li>`,
      ),
    ).join('');
    const methodRows = includedTasks.map(t => {
      const ev = includedEvidence.find(item => item.id === t.evidenceId);
      const dev = t.observation?.device ? ` (${escHtml(String(t.observation.device))})` : '';
      return `<tr><td>${escHtml(ev?.name || t.evidenceId)}</td><td>${escHtml(techniques[t.check].name)}${dev}<br/><small>Task: <code>${escHtml(t.id)}</code></small></td><td>${escHtml(displayState(t.state))}</td><td>${escHtml(formatTaskResult(t))}</td><td>${t.elapsedMs != null ? `${(t.elapsedMs / 1000).toFixed(1)}s` : '—'}</td></tr>`;
    }).join('');
    const unavailableHtml = unavailableChecks.length
      ? `<p><b>Unavailable local profiles at report time:</b> ${escHtml(unavailableChecks.map(p => `${p.name}${p.reason ? ` (${p.reason})` : ''}`).join(' · '))}</p>`
      : '';
    const noteItems = [
      ...(caseRecord.notes || []).map(n => `<li><b>${escHtml(n.author)}</b> (${escHtml(dates.format(new Date(n.at)))}): ${escHtml(n.text)}</li>`),
      ...(run?.reviews || []).map(r => `<li><b>Examiner Review</b> (${escHtml(dates.format(new Date(r.at)))}): ${escHtml(r.note)}</li>`),
      ...(run?.findingReviews || [])
        .filter(fr => includedSet.has(fr.evidenceId))
        .map(fr => {
          const evName = includedEvidence.find(e => e.id === fr.evidenceId)?.name || fr.evidenceId;
          return `<li><b>Finding Review · ${escHtml(evName)} · ${escHtml(fr.findingId)}</b> (${escHtml(FINDING_DECISION_LABEL[fr.decision])}, ${escHtml(dates.format(new Date(fr.at)))}${fr.reviewer ? `, ${escHtml(fr.reviewer)}` : ''}): ${escHtml(fr.rationale)}</li>`;
        }),
    ].join('');
    const manifestRows = allManifestArtifacts.map(({ item, artifact }) => `<tr><td>${escHtml(item)} · ${escHtml(artifact.name)}</td><td>${escHtml(artifact.kind)}</td><td>${formatSize(artifact.size)}</td><td><code>${escHtml(artifact.sha256)}</code></td></tr>`).join('');

    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';"><title>${escHtml(reportId)}</title>
    <style>body{font:12.5px/1.55 'Segoe UI',sans-serif;color:#0f2942;margin:24px}h1{font-size:20px;margin:0 0 6px}h2{font-size:14px;border-bottom:1px solid #cbd5e1;padding-bottom:4px;margin:18px 0 8px;color:#1e3a8a}h3{font-size:13px;margin:0 0 6px}h4{font-size:12.5px;margin:8px 0 4px}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{border:1px solid #dbe4ef;padding:6px 8px;text-align:left;font-size:11.5px;vertical-align:top}th{background:#f1f5f9}.note{background:#eff6ff;border-left:3px solid #2563eb;padding:8px 11px;margin:10px 0}.banner,.assessment-summary{background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #2563eb;padding:8px 10px;margin:8px 0}.scope{font-size:11px;color:#475569}.ev-card,.ex,.sub{border:1px solid #dbe4ef;padding:10px;border-radius:6px;margin-bottom:10px;break-inside:avoid}.ex img{max-height:220px;max-width:100%;margin-top:6px}.kf-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px}.kf{border:1px solid #dbe4ef;padding:4px;font-size:10px}.kf img{width:100%;max-height:80px;object-fit:cover}code{font-family:Consolas,monospace;font-size:10px;word-break:break-all}</style></head>
    <body>
      <h1>KalDrishti · ${escHtml(isQuick ? 'Quick Screening Report' : 'Digital Forensic Examination Report')}</h1>
      <table>
        <tr><th>Report ID</th><td>${escHtml(reportId)}</td><th>Mode</th><td>${escHtml(isQuick ? 'Quick Screening' : 'Case Examination')}</td></tr>
        <tr><th>Case ID</th><td>${escHtml(caseCode)}</td><th>Case Title</th><td>${escHtml(caseRecord.title)}</td></tr>
        <tr><th>Included Evidence</th><td>${includedEvidence.length} of ${caseRecord.evidence.length}</td><th>Report State</th><td>${escHtml(reviewStatus === 'reviewed' ? `REVIEWED · ${DISPOSITION_LABEL[disposition]}` : 'DRAFT — REVIEW REQUIRED')}</td></tr>
      </table>
      <div class="note">Machine-generated observations are screening indicators, not a standalone legal determination.</div>
      <h2>1. Executive Summary</h2><p>${escHtml(effectiveExecSummary)}</p>
      <h2>2. Scope &amp; Questions</h2><ul>
        <li>Verify SHA-256 preservation integrity and C2PA provenance credentials across included evidence items.</li>
        <li>Evaluate spatial manipulation, synthesis signals, face/temporal consistency, or audio/document indicators applicable to each media type.</li>
        <li>Record reproducible quantitative outputs, methodological limits, and examiner disposition.</li>
      </ul>
      <h2>3. Evidence Register</h2>${excludedCount > 0 ? `<p><i>${excludedCount} evidence item(s) excluded by examiner report selection.</i></p>` : ''}<table><thead><tr><th>File &amp; Evidence ID</th><th>Type &amp; Role</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${evRows || '<tr><td colspan="4">No evidence items included.</td></tr>'}</tbody></table>
      <h2>4. Acquisition &amp; Chain of Custody</h2><p>Case opened ${escHtml(dates.format(new Date(caseRecord.createdAt)))}. Originals were copied into local workspace storage with pre/post SHA-256 verification and zero external upload.</p>${sidecarCustodyHtml ? `<ul>${sidecarCustodyHtml}</ul>` : ''}
      <h2>5. Examination Methods</h2><table><thead><tr><th>Evidence</th><th>Method &amp; Task ID</th><th>Status</th><th>Result / Score</th><th>Time</th></tr></thead><tbody>${methodRows || '<tr><td colspan="5">No tasks executed for included evidence.</td></tr>'}</tbody></table>${unavailableHtml}
      <h2>6. Findings &amp; Supporting Exhibits</h2>${evidenceSections.join('') || '<p>No evidence items included in this report.</p>'}
      <h2>7. Limitations &amp; Alternative Explanations</h2><ul>
        <li>Whole-image neural scores are uncalibrated screening logits evaluated on resized crops.</li>
        <li>Video screening samples keyframes and tracked face crops; sub-second edits outside sampled frames may not be captured.</li>
        <li>Audio scores depend on codec, background noise, and stated method cutoffs; held checks (such as AASIST) do not emit automatic verdicts.</li>
        <li>Recompression, platform transcoding, or ordinary editing can elevate localization residuals on authentic media.</li>
      </ul>
      <h2>8. Examiner Review &amp; Disposition</h2><p><b>Disposition:</b> ${escHtml(DISPOSITION_LABEL[disposition])}</p>${dispositionNote ? `<p><b>Rationale:</b> ${escHtml(dispositionNote)}</p>` : ''}<ul>${noteItems || '<li>No additional examiner notes entered.</li>'}</ul>
      <h2>9. Package Manifest</h2><table><thead><tr><th>Artifact</th><th>Kind</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${manifestRows || '<tr><td colspan="4">No artifacts for included evidence.</td></tr>'}</tbody></table>
    </body></html>`;
  };

  const handleExportPdf = async () => {
    if (!includedEvidence.length) {
      onNotify('Select at least one evidence item to include before exporting PDF.', true);
      return;
    }
    try {
      const html = await buildPdfHtml();
      const saved = await api.exportPdf(caseRecord.id, `${caseCode}-${reportId}`, html);
      if (saved) onNotify(`Saved PDF report to ${saved}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const scrollToSection = (sectionId: DocSectionKey) => {
    setDocPage(sectionId);
    docRefs.current[sectionId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const verifiedIntegrityCount = includedEvidence.filter(ev =>
    includedTasks.some(t => t.evidenceId === ev.id && t.check === 'inspect' && t.state === 'completed'),
  ).length;
  const recordedObservationsCount = includedTasks.filter(t => t.observation).length;
  const unavailableChecks = profiles.filter(p => !p.available);

  return <div className="page er-page" onClick={() => menuOpen && setMenuOpen(false)}>
    <div className="er-topbar-card panel">
      <div className="er-head-left">
        <span className={`er-head-badge${isQuick ? ' is-quick' : ''}`} aria-hidden="true">
          {isQuick ? <Zap size={21} /> : <FileText size={21} />}
        </span>
        <div>
          <div className="er-title-row">
            <h1>{isQuick ? 'Quick Screening Report' : 'Digital Forensic Examination Report'}</h1>
            <span className={`er-mode-badge${isQuick ? ' is-quick' : ''}`}>
              {isQuick ? 'Quick Screening' : 'Case Examination'}
            </span>
            <span className={`qa-pill tone-${reviewStatus === 'reviewed' ? 'green' : 'amber'}`}>
              {reviewStatus === 'reviewed' ? `REVIEWED · ${DISPOSITION_LABEL[disposition].toUpperCase()}` : 'DRAFT — REVIEW REQUIRED'}
            </span>
          </div>
          <p>{caseRecord.title} · <code>{caseCode}</code> · Report <code>{reportId}</code>{run ? <> · Run <code>{short(run.id)}</code></> : null}</p>
        </div>
      </div>

      <div className="actions">
        <button type="button" className="secondary" onClick={onBackToFindings}>
          <ArrowLeft size={15} /> {isQuick ? 'Back to Quick Analysis' : 'Back to Findings'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void saveReportState('draft')}>
          <Save size={15} /> Save Draft
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || !run || run.state === 'running'}
          title={!run ? 'Run analysis before exporting a verified package' : run.state === 'running' ? 'Wait for run completion' : 'Export verified report folder & manifest'}
          onClick={onExportPackage}
        >
          <FolderArchive size={15} /> Export Package…
        </button>
        <button type="button" className="primary" disabled={busy || !includedEvidence.length} onClick={() => void handleExportPdf()}>
          <Download size={15} /> Export PDF
        </button>
        <div className="row-menu-wrap" onClick={e => e.stopPropagation()}>
          <button type="button" className="icon secondary" aria-label="More report actions" onClick={() => setMenuOpen(o => !o)}>
            <EllipsisVertical size={16} />
          </button>
          {menuOpen && <div className="row-menu" role="menu">
            <button type="button" onClick={() => { setMenuOpen(false); void saveReportState(reviewStatus === 'reviewed' ? 'draft' : 'reviewed'); }}>
              {reviewStatus === 'reviewed' ? 'Unlock as Draft' : 'Mark Reviewed'}
            </button>
            <button type="button" onClick={() => { setMenuOpen(false); window.print(); }}>
              Print Sheet
            </button>
            {onValidateSidecar && <button type="button" disabled={busy} onClick={() => { setMenuOpen(false); void onValidateSidecar(); }}>
              Validate .c2pa Sidecar
            </button>}
          </div>}
        </div>
      </div>
    </div>

    <div className="er-doc-layout">
      <aside className="panel er-doc-nav">
        <span className="er-rail-kicker">Report Contents</span>
        <nav className="er-doc-toc" aria-label="Report outline">
          {DOC_SECTIONS.map(sec => (
            <button key={sec.id} type="button" className={`er-toc-item${docPage === sec.id ? ' active' : ''}`} onClick={() => scrollToSection(sec.id)}>
              <span className="er-toc-num">{sec.id}</span>
              <span className="er-toc-lbl">{sec.label}</span>
              <small>§{sec.id}</small>
            </button>
          ))}
        </nav>
      </aside>

      <div className="er-doc-center">
        <div className="panel er-doc-toolbar">
          <div className="actions">
            <button type="button" className="icon secondary small" aria-label="Previous section" onClick={() => scrollToSection(Math.max(1, docPage - 1) as DocSectionKey)}><ChevronLeft size={14} /></button>
            <select aria-label="Jump to section" className="er-doc-select" value={docPage} onChange={e => scrollToSection(Number(e.target.value) as DocSectionKey)}>
              {DOC_SECTIONS.map(s => <option key={s.id} value={s.id}>Sec. {s.id}/9 · {s.label}</option>)}
            </select>
            <button type="button" className="icon secondary small" aria-label="Next section" onClick={() => scrollToSection(Math.min(9, docPage + 1) as DocSectionKey)}><ChevronRight size={14} /></button>
          </div>
          <div className="actions">
            <button type="button" className="icon secondary small" aria-label="Zoom out document" onClick={() => setDocZoom(z => Math.max(70, z - 10))}><ZoomOut size={14} /></button>
            <span className="er-zoom-pct">{docZoom}%</span>
            <button type="button" className="icon secondary small" aria-label="Zoom in document" onClick={() => setDocZoom(z => Math.min(130, z + 10))}><ZoomIn size={14} /></button>
            <button type="button" className="secondary small" onClick={() => setDocZoom(100)}><Maximize size={13} /> Fit</button>
            <button type="button" className="secondary small" onClick={() => window.print()}><Printer size={13} /> Print</button>
          </div>
        </div>

        <article className="panel er-paper-sheet" style={{ zoom: `${docZoom}%` }}>
          <header className="er-paper-letterhead">
            <div className="er-lh-brand">
              <img src="./brand/kaldrishti-eye-symbol.png" alt="" className="emblem" />
              <div><b>KalDrishti</b><small>Local Digital Forensics Platform</small></div>
            </div>
            <div className="er-lh-meta">
              <b>{isQuick ? 'Quick Screening Report' : 'Digital Forensic Examination Report'}</b>
              <small>{reportId}</small>
            </div>
          </header>

          <h2 className="er-paper-title">
            {isQuick ? 'QUICK AUTHENTICITY SCREENING REPORT' : 'DIGITAL FORENSIC EXAMINATION REPORT'}
          </h2>

          <table className="er-paper-meta-table">
            <tbody>
              <tr><th>Report ID</th><td>{reportId}</td><th>Generated</th><td>{dates.format(new Date(run?.createdAt || caseRecord.updatedAt))}</td></tr>
              <tr><th>Case ID</th><td>{caseCode}</td><th>Run Mode</th><td>{isQuick ? 'Quick Screening' : 'Case Forensic Examination'}</td></tr>
              <tr><th>Case Title</th><td>{caseRecord.title}</td><th>Evidence Included</th><td>{includedEvidence.length} of {caseRecord.evidence.length} item(s)</td></tr>
              <tr><th>Report State</th><td>{reviewStatus === 'reviewed' ? `Reviewed · ${DISPOSITION_LABEL[disposition]}` : 'Draft — Review Required'}</td><th>Disposition</th><td>{DISPOSITION_LABEL[disposition]}</td></tr>
            </tbody>
          </table>

          <section ref={el => { docRefs.current[1] = el; }} className="er-doc-sec">
            <h3><span>1</span> Executive Summary</h3>
            <p>{effectiveExecSummary}</p>
            <div className="er-doc-callout">
              <Info size={15} />
              <span>Machine-generated observations are screening indicators, not a standalone forensic or legal determination.</span>
            </div>
          </section>

          <section ref={el => { docRefs.current[2] = el; }} className="er-doc-sec">
            <h3><span>2</span> Scope &amp; Questions</h3>
            <ul>
              <li>Verify SHA-256 preservation integrity and offline C2PA Content Credentials across included evidence items.</li>
              {isQuick ? (
                <li>Run rapid local screening checks applicable to the submitted item without fabricating missing specialist modalities.</li>
              ) : (
                <li>Evaluate included evidence items under <b>{caseRecord.category || 'General Forensics'}</b> for spatial synthesis, local editing, facial/temporal anomalies, audio manipulation, or structural inconsistencies.</li>
              )}
              <li>Document reproducible outputs, coverage limits, exact evidence/task/artifact references, and examiner disposition.</li>
            </ul>
          </section>

          <section ref={el => { docRefs.current[3] = el; }} className="er-doc-sec">
            <h3><span>3</span> Evidence Register</h3>
            {excludedCount > 0 && <div className="er-doc-callout is-warn">
              <AlertTriangle size={14} />
              <span>{excludedCount} case evidence item(s) excluded from this report edition via Evidence Inclusion controls.</span>
            </div>}
            <table className="er-doc-table">
              <thead><tr><th>Evidence / ID</th><th>Type &amp; Format</th><th>Role</th><th>Size</th><th>SHA-256 Digest</th><th className="er-no-print">Inspect</th></tr></thead>
              <tbody>
                {includedEvidence.length ? includedEvidence.map(ev => (
                  <tr key={ev.id}>
                    <td><b>{ev.name}</b><br /><small><code>{ev.id}</code></small></td>
                    <td>{mediaKindOf(ev).toUpperCase()} ({ev.format})</td>
                    <td>{ev.role}</td>
                    <td>{formatSize(ev.size)}</td>
                    <td><code title={ev.sha256}>{ev.sha256}</code></td>
                    <td className="er-no-print">
                      <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id)}>
                        Inspect <ArrowUpRight size={11} />
                      </button>
                    </td>
                  </tr>
                )) : <tr><td colSpan={6}>No evidence items included. Enable at least one item in Evidence Inclusion.</td></tr>}
              </tbody>
            </table>
          </section>

          <section ref={el => { docRefs.current[4] = el; }} className="er-doc-sec">
            <h3><span>4</span> Acquisition &amp; Chain of Custody</h3>
            <p>
              Case opened <b>{dates.format(new Date(caseRecord.createdAt))}</b> by {(caseRecord.team?.[0]?.name || 'KalDrishti Examiner')}.
              Preserved originals were copied into isolated local workspace storage with pre- and post-copy SHA-256 verification and zero cloud transmission.
              {run ? <> Run <code>{run.id}</code> ({run.mode}) started {dates.format(new Date(run.createdAt))} and is currently <b>{displayState(run.state)}</b>.</> : null}
            </p>
            {(() => {
              const allSidecars = includedEvidence.flatMap(ev =>
                effectiveSidecarsFor(ev.id).map(sc => ({ ev, sc })),
              );
              return allSidecars.length > 0 ? <ul>
                {allSidecars.map(({ ev, sc }) => (
                  <li key={sc.id}><b>Sidecar Validation · {ev.name}</b> ({dates.format(new Date(sc.at))}): {sc.result.summary} · Asset <code>{short(sc.assetSha256)}…</code></li>
                ))}
              </ul> : null;
            })()}
          </section>

          <section ref={el => { docRefs.current[5] = el; }} className="er-doc-sec">
            <h3><span>5</span> Examination Methods</h3>
            <table className="er-doc-table">
              <thead><tr><th>Evidence</th><th>Technique / Detector</th><th>Status</th><th>Result / Score</th><th>Duration</th><th className="er-no-print">Inspect</th></tr></thead>
              <tbody>
                {includedTasks.length ? includedTasks.map(t => {
                  const ev = includedEvidence.find(item => item.id === t.evidenceId);
                  return <tr key={t.id}>
                    <td>{ev?.name || t.evidenceId}</td>
                    <td>
                      <b>{t.observation?.methodVersion || techniques[t.check].name}</b>
                      {t.observation?.device ? <small> ({t.observation.device})</small> : null}
                      <br /><small>{techniques[t.check].scope} · <code>{t.id}</code></small>
                    </td>
                    <td><StatusPill value={t.state} /></td>
                    <td>{formatTaskResult(t)}</td>
                    <td>{t.elapsedMs != null ? `${(t.elapsedMs / 1000).toFixed(1)}s` : '—'}</td>
                    <td className="er-no-print">
                      {ev && <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id, t.id)}>
                        Check <ArrowUpRight size={11} />
                      </button>}
                    </td>
                  </tr>;
                }) : <tr><td colSpan={6}>No analysis tasks recorded for the included evidence items.</td></tr>}
              </tbody>
            </table>
            {unavailableChecks.length > 0 && <p>
              <b>Unavailable local profiles at report time:</b> {unavailableChecks.map(p => `${p.name}${p.reason ? ` (${p.reason})` : ''}`).join(' · ')}
            </p>}
          </section>

          <section ref={el => { docRefs.current[6] = el; }} className="er-doc-sec">
            <h3><span>6</span> Findings &amp; Supporting Exhibits</h3>
            {!includedEvidence.length && <p>No evidence items selected for inclusion.</p>}
            {includedEvidence.map(ev => {
              const kind = mediaKindOf(ev);
              const evTasks = includedTasks.filter(t => t.evidenceId === ev.id);
              const credTask = evTasks.find(t => t.check === 'credentials');
              const physTask = evTasks.find(t => t.check === 'physical');
              const inspectTask = evTasks.find(t => t.check === 'inspect');
              const audioTasks = evTasks.filter(t => isAudioCheck(t.check) || t.observation?.metadata?.audioReference === true);
              const assessment = kind === 'image' ? imageAssessments.get(ev.id) : undefined;
              const blends = kind === 'image' ? imageBlendDetails(evTasks) : [];
              const faces = kind === 'image' ? comparedFaces(evTasks) : [];
              const measurements = kind === 'image' ? imageMeasurements(evTasks) : { rows: [], grid: '', status: undefined };
              const timed = kind === 'video' ? collectTimedPoints(evTasks) : { points: [], frameRows: [], segmentRows: [] };
              const visualArtifacts = evTasks.flatMap(t => (t.observation?.artifacts || [])
                .filter(a => (a.kind === 'overlay' || a.kind === 'map') && a.mime.startsWith('image/'))
                .map(a => ({ task: t, artifact: a })));
              const mediaUrl = `kaldrishti-media://case/${caseRecord.id}/${ev.id}`;
              const isHtml5Video = /\.(mp4|webm|mov)$/i.test(ev.name);
              const linkedSources = effectiveSourcesFor(ev.id).filter(s => s.candidates.length > 0);
              const covTasks = evTasks.filter(t => t.observation?.coverage || t.observation?.coverageStats);

              return <article key={ev.id} className="er-ev-finding-card">
                <header className="er-ev-finding-head">
                  <div className="er-ev-finding-title">
                    <MediaIcon kind={kind} size={18} />
                    <div>
                      <h4>{ev.name}</h4>
                      <small>{kind.toUpperCase()} · {ev.role} · ID <code>{ev.id}</code></small>
                    </div>
                  </div>
                  <div className="er-ev-finding-actions">
                    <span className={`qa-pill tone-${inspectTask?.state === 'completed' ? 'green' : 'slate'}`}>
                      {inspectTask?.state === 'completed' ? 'Integrity verified' : displayState(inspectTask?.state || 'pending')}
                    </span>
                    <span className={`qa-pill tone-${credentialBadge(credTask).tone}`}>
                      {credentialBadge(credTask).label}
                    </span>
                    <button type="button" className="er-exact-link er-no-print" onClick={() => inspectLink(ev.id)}>
                      Inspect Evidence <ArrowUpRight size={12} />
                    </button>
                  </div>
                </header>

                <dl className="er-kv-grid">
                  {evidenceTelemetryRows(ev).map(([label, val]) => (
                    <div key={label}><dt>{label}</dt><dd>{val}</dd></div>
                  ))}
                </dl>

                {kind === 'image' && assessment && <>
                  <div className={`er-assessment-banner tone-${assessment.tone}`}>
                    <b>Shared Image Assessment · {assessment.title}{assessment.score != null ? ` · W4 ${(assessment.score * 100).toFixed(1)}% (${assessment.score.toFixed(3)})` : ''}</b>
                    <p>{assessment.summary}</p>
                    {assessment.sceneLead && assessment.sceneReleased && assessment.sceneSummary && (
                      <p><b>{assessment.sceneTitle}:</b> {assessment.sceneSummary}</p>
                    )}
                  </div>

                  {!!assessment.assessment?.findings.length && <>
                    <h5 className="er-sub-heading">Assessed Findings &amp; Reviewer Decisions ({assessment.assessment.findings.length})</h5>
                    <div className="er-findings-list">
                      {assessment.assessment.findings.map(finding => {
                        const fKey = `${ev.id}:${finding.id}`;
                        const op = resolveFindingOpEvidence(finding, effectiveSourcesFor(ev.id));
                        const isEditingFinding = editingFindingKey === fKey;
                        const statusTone = finding.status === 'flagged' ? 'rose' : finding.status === 'clear' ? 'green' : finding.status === 'inconclusive' ? 'amber' : 'slate';
                        return <div key={finding.id} className="er-finding-row">
                          <div className="er-finding-top">
                            <div className="er-finding-title">
                              <span className={`qa-pill tone-${statusTone}`}>{finding.status}</span>
                              <b>{finding.scope} · {finding.title}</b>
                            </div>
                            <div className="er-finding-btns er-no-print">
                              {(finding.taskId || finding.artifactId || finding.regionId) && (
                                <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id, finding.taskId, finding.artifactId)}>
                                  Inspect <ArrowUpRight size={11} />
                                </button>
                              )}
                              {run && run.state !== 'running' && op.supported && !isEditingFinding && (
                                <button
                                  type="button"
                                  className="er-exact-link"
                                  onClick={() => {
                                    setEditingFindingKey(fKey);
                                    setFindingDecision(finding.review?.decision || 'confirm');
                                    setFindingRationale(finding.review?.rationale || '');
                                    setFindingError(null);
                                  }}
                                >
                                  {finding.review ? 'Update review' : 'Review finding'}
                                </button>
                              )}
                            </div>
                          </div>
                          <p>{finding.summary}</p>
                          {finding.limitation && <small className="er-finding-limit">Limitation: {finding.limitation}</small>}
                          {(finding.taskId || finding.regionId || finding.referenceId || finding.artifactId) && (
                            <small className="er-finding-refs">
                              {[
                                finding.taskId ? `Task ${short(finding.taskId)}` : '',
                                finding.regionId ? `Region ${finding.regionId}` : '',
                                finding.referenceId ? `Reference ${short(finding.referenceId)}` : '',
                                finding.artifactId ? `Artifact ${short(finding.artifactId)}` : '',
                              ].filter(Boolean).join(' · ')}
                            </small>
                          )}
                          {finding.review && (
                            <div className="er-finding-review-note" role="note">
                              <b>Examiner Review · {FINDING_DECISION_LABEL[finding.review.decision]}</b>
                              <span> — {finding.review.rationale}</span>
                              <small>
                                {finding.review.reviewer ? ` (${finding.review.reviewer} · ` : ' ('}
                                {dates.format(new Date(finding.review.at))})
                              </small>
                            </div>
                          )}
                          {isEditingFinding && (
                            <div className="er-finding-review-form er-no-print">
                              <label className="er-field-label">
                                Decision
                                <select value={findingDecision} onChange={e => setFindingDecision(e.target.value as FindingReviewDecision)}>
                                  {FINDING_DECISION_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                  ))}
                                </select>
                              </label>
                              <label className="er-field-label">
                                Rationale
                                <textarea
                                  rows={2}
                                  className="er-textarea"
                                  value={findingRationale}
                                  onChange={e => setFindingRationale(e.target.value)}
                                  placeholder="Document finding-specific corroboration or rationale..."
                                />
                              </label>
                              {findingError && <p role="alert" style={{ color: '#b91c1c' }}>{findingError}</p>}
                              <div className="actions">
                                <button type="button" className="primary small" disabled={savingFindingReview} onClick={() => void submitFindingReview(ev, finding)}>
                                  Save Finding Review
                                </button>
                                <button type="button" className="secondary small" disabled={savingFindingReview} onClick={() => setEditingFindingKey(null)}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>;
                      })}
                    </div>
                  </>}

                  {blends.length > 0 && <>
                    <h5 className="er-sub-heading">Synthesis Blends</h5>
                    <table className="er-doc-table">
                      <thead><tr><th>Blend</th><th>Score</th><th>Inputs</th></tr></thead>
                      <tbody>{blends.map(b => (
                        <tr key={b.id}><td><b>{b.id} · {b.label}</b></td><td>{b.value}</td><td>{b.inputs.join(' · ')}</td></tr>
                      ))}</tbody>
                    </table>
                  </>}

                  {faces.length > 0 && <>
                    <h5 className="er-sub-heading">Paired Face-Crop Scores</h5>
                    <table className="er-doc-table">
                      <thead><tr><th>Face Crop</th><th>DFD-HR</th><th>SBI</th></tr></thead>
                      <tbody>{faces.map(f => (
                        <tr key={f.id}><td>{f.id}</td><td>{f.dfd != null ? f.dfd.toFixed(3) : 'Unavailable'}</td><td>{f.sbi != null ? f.sbi.toFixed(3) : 'Unavailable'}</td></tr>
                      ))}</tbody>
                    </table>
                  </>}

                  {measurements.rows.length > 0 && <>
                    <h5 className="er-sub-heading">Physical Pixel Measurements ({measurements.grid})</h5>
                    <dl className="er-kv-grid">
                      {measurements.rows.map(r => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}
                    </dl>
                  </>}
                </>}

                {kind === 'video' && <>
                  <h5 className="er-sub-heading">Video Stream &amp; Timed Temporal Analysis</h5>
                  {isHtml5Video && <div className="er-media-player-box er-no-print">
                    <video controls src={mediaUrl} preload="metadata" />
                  </div>}
                  {covTasks.length > 0 && <ul>
                    {covTasks.map(t => {
                      const cs = t.observation?.coverageStats;
                      return <li key={t.id}>
                        <b>{techniques[t.check].name}:</b> {t.observation?.coverage || ''}
                        {cs ? ` (sampled ${cs.sampledFrames ?? '—'} of ${cs.totalFrames ?? '—'} frames${cs.examinedRatio != null ? `, ${(cs.examinedRatio * 100).toFixed(1)}%` : ''})` : ''}
                      </li>;
                    })}
                  </ul>}
                  {timed.points.length > 0 ? <TimedSignalSvg points={timed.points} /> : (
                    <p>No per-frame or temporal segment scores were recorded for this video item.</p>
                  )}
                  {timed.frameRows.length > 0 && <table className="er-doc-table">
                    <thead><tr><th>Frame</th><th>Timestamp</th><th>PTS</th><th>Check</th><th>Status</th><th>Score</th><th className="er-no-print">Inspect</th></tr></thead>
                    <tbody>{timed.frameRows.slice(0, 40).map(({ task, frame }) => (
                      <tr key={`${task.id}-${frame.frameIndex}-${frame.timeSec}`}>
                        <td>#{frame.frameIndex}</td>
                        <td>{frame.timeSec.toFixed(2)}s</td>
                        <td>{frame.pts ?? '—'}</td>
                        <td>{techniques[task.check].name}</td>
                        <td>{frame.status}</td>
                        <td>{frame.score != null ? frame.score.toFixed(3) : '—'}</td>
                        <td className="er-no-print">
                          <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id, task.id)}>
                            Inspect <ArrowUpRight size={11} />
                          </button>
                        </td>
                      </tr>
                    ))}</tbody>
                  </table>}
                  {timed.frameRows.length === 0 && timed.segmentRows.length > 0 && <table className="er-doc-table">
                    <thead><tr><th>Segment</th><th>Window</th><th>Check</th><th>Status</th><th>Score</th><th className="er-no-print">Inspect</th></tr></thead>
                    <tbody>{timed.segmentRows.map(({ task, segment }) => (
                      <tr key={`${task.id}-${segment.index}`}>
                        <td>{segment.label}</td>
                        <td>{segment.startSec != null && segment.endSec != null ? `${segment.startSec.toFixed(2)}–${segment.endSec.toFixed(2)}s` : '—'}</td>
                        <td>{techniques[task.check].name}</td>
                        <td>{segment.status}</td>
                        <td>{segment.score.toFixed(3)}</td>
                        <td className="er-no-print">
                          <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id, task.id)}>
                            Inspect <ArrowUpRight size={11} />
                          </button>
                        </td>
                      </tr>
                    ))}</tbody>
                  </table>}
                  {!!ev.keyFrames?.length && <>
                    <h5 className="er-sub-heading">Sampled Keyframes ({ev.keyFrames.length})</h5>
                    <div className="er-kf-grid">
                      {ev.keyFrames.slice(0, 16).map(kf => (
                        <KeyframeCard
                          key={kf.artifact.id}
                          api={api}
                          caseId={caseRecord.id}
                          artifact={kf.artifact}
                          label={`${kf.timeSec.toFixed(2)}s${kf.pts != null ? ` · PTS ${kf.pts}` : ''}`}
                          onInspect={() => inspectLink(ev.id, physTask?.id, kf.artifact.id)}
                        />
                      ))}
                    </div>
                  </>}
                </>}

                {kind === 'audio' && <>
                  <h5 className="er-sub-heading">Audio Playback &amp; Timed Speech Findings</h5>
                  <div className="er-media-player-box er-no-print">
                    <audio
                      ref={el => { audioRefs.current[ev.id] = el; }}
                      controls
                      src={mediaUrl}
                    />
                  </div>
                  <AudioResults
                    tasks={evTasks}
                    onSeek={time => {
                      const el = audioRefs.current[ev.id];
                      if (el) el.currentTime = time;
                    }}
                    onSelect={taskId => inspectLink(ev.id, taskId)}
                  />
                </>}

                {kind !== 'audio' && audioTasks.length > 0 && <>
                  <h5 className="er-sub-heading">Embedded Audio Stream Checks</h5>
                  <AudioResults
                    tasks={audioTasks}
                    onSelect={taskId => inspectLink(ev.id, taskId)}
                  />
                </>}

                {kind === 'document' && <>
                  <h5 className="er-sub-heading">Document Integrity &amp; Structural Findings</h5>
                  <p><b>File Integrity:</b> {inspectTask?.observation?.summary || inspectTask?.reason || displayState(inspectTask?.state || 'unavailable')}</p>
                  {physTask && <p><b>Structural Inspection:</b> {physTask.observation?.summary || physTask.reason || displayState(physTask.state)}{physTask.observation?.detail ? ` — ${physTask.observation.detail}` : ''}</p>}
                </>}

                {credTask && <>
                  <h5 className="er-sub-heading">Content Credentials (C2PA)</h5>
                  <p>{credTask.observation?.summary || credTask.reason || displayState(credTask.state)}</p>
                  <CredentialDetails value={credTask.observation?.metadata} />
                </>}

                <h5 className="er-sub-heading">Supporting Exhibits</h5>
                <div className="er-doc-exhibits-grid">
                  {ev.preview && <ExhibitCard
                    api={api}
                    caseId={caseRecord.id}
                    artifact={ev.preview}
                    label={`Preserved Preview (${ev.name})`}
                    onInspect={() => inspectLink(ev.id, inspectTask?.id, ev.preview.id)}
                  />}
                  {visualArtifacts.map(({ task, artifact }) => (
                    <ExhibitCard
                      key={artifact.id}
                      api={api}
                      caseId={caseRecord.id}
                      artifact={artifact}
                      label={`${techniques[task.check].name} · ${artifact.name}`}
                      onInspect={() => inspectLink(ev.id, task.id, artifact.id)}
                    />
                  ))}
                </div>
                {visualArtifacts.length === 0 && kind !== 'audio' && kind !== 'document' && (
                  <p>No diagnostic overlay or localization map artifacts were produced for this evidence item.</p>
                )}

                {linkedSources.length > 0 && <>
                  <h5 className="er-sub-heading">Recorded Corroborating Sources</h5>
                  <ul>{linkedSources.flatMap((res, rIdx) => res.candidates.slice(0, 5).map(c => (
                    <li key={`${rIdx}-${c.url}`}><b>{res.provider}:</b> {c.title} — <code>{c.url}</code></li>
                  )))}</ul>
                </>}
              </article>;
            })}
          </section>

          <section ref={el => { docRefs.current[7] = el; }} className="er-doc-sec">
            <h3><span>7</span> Limitations &amp; Alternative Explanations</h3>
            <ul>
              <li>Whole-image neural screening models (such as Smaug, SwinV2, Detectra, Community Forensics, dima806 ViT) evaluate resized crops and emit uncalibrated screening logits rather than probability guarantees.</li>
              <li>Video screening evaluates sampled keyframes and tracked face crops; rapid sub-second edits outside sampled frames may not be represented.</li>
              <li>Audio detectors operate within their stated method scope and codec assumptions; held models (such as AASIST) remain disabled for automatic verdicts.</li>
              <li>Recompression, social-media transcoding, denoising, or ordinary photography/editing pipelines can elevate local residual or frequency responses on authentic media.</li>
            </ul>
          </section>

          <section ref={el => { docRefs.current[8] = el; }} className="er-doc-sec">
            <h3><span>8</span> Examiner Review &amp; Disposition</h3>
            <div className="er-doc-disp-box">
              <p><b>Status:</b> {reviewStatus === 'reviewed' ? 'Reviewed & Signed-Off' : 'Draft — Review Required'}{activeDraft?.updatedAt ? ` (${dates.format(new Date(activeDraft.updatedAt))})` : ''}</p>
              <p><b>Examiner Disposition:</b> {DISPOSITION_LABEL[disposition]}</p>
              <p><b>Examiner Rationale:</b> {dispositionNote.trim() || 'No written disposition rationale entered yet.'}</p>
            </div>
            {(!!caseRecord.notes?.length || !!run?.reviews?.length || !!run?.findingReviews?.some(fr => includedSet.has(fr.evidenceId))) && <ul>
              {(caseRecord.notes || []).map(n => <li key={n.id}><b>{n.author}</b> ({dates.format(new Date(n.at))}): {n.text}</li>)}
              {(run?.reviews || []).map(r => <li key={r.id}><b>Task Review</b> ({dates.format(new Date(r.at))}): {r.note}</li>)}
              {(run?.findingReviews || [])
                .filter(fr => includedSet.has(fr.evidenceId))
                .map(fr => {
                  const evName = includedEvidence.find(e => e.id === fr.evidenceId)?.name || fr.evidenceId;
                  return <li key={fr.id}>
                    <b>Finding Review · {evName} · {fr.findingId}</b> ({FINDING_DECISION_LABEL[fr.decision]} · {dates.format(new Date(fr.at))}{fr.reviewer ? ` · ${fr.reviewer}` : ''}): {fr.rationale}
                  </li>;
                })}
            </ul>}
          </section>

          <section ref={el => { docRefs.current[9] = el; }} className="er-doc-sec">
            <h3><span>9</span> Package Manifest</h3>
            <table className="er-doc-table">
              <thead><tr><th>Artifact</th><th>Kind</th><th>Size</th><th>SHA-256 Digest</th><th className="er-no-print">Inspect</th></tr></thead>
              <tbody>
                {allManifestArtifacts.length ? allManifestArtifacts.map((row, idx) => (
                  <tr key={`${row.artifact.id}-${idx}`}>
                    <td>{row.item} · <b>{row.artifact.name}</b><br /><small><code>{row.artifact.id}</code></small></td>
                    <td>{row.artifact.kind}</td>
                    <td>{formatSize(row.artifact.size)}</td>
                    <td><code title={row.artifact.sha256}>{row.artifact.sha256}</code></td>
                    <td className="er-no-print">
                      <button type="button" className="er-exact-link" onClick={() => inspectLink(row.evidenceId, row.taskId, row.artifact.id)}>
                        Inspect <ArrowUpRight size={11} />
                      </button>
                    </td>
                  </tr>
                )) : <tr><td colSpan={5}>No artifacts for included evidence items.</td></tr>}
              </tbody>
            </table>
          </section>
        </article>
      </div>

      <aside className="er-doc-right">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><FileCheck size={16} /> EXAMINER DISPOSITION</h2></div>
          <div className="er-disp-pills" role="radiogroup" aria-label="Examiner disposition">
            {([
              ['not_reviewed', 'Not reviewed'],
              ['confirm', 'Confirm'],
              ['reject', 'Reject'],
              ['inconclusive', 'Inconclusive'],
              ['needs_examination', 'Needs further examination'],
            ] as const).map(([val, lbl]) => (
              <button key={val} type="button" role="radio" aria-checked={disposition === val} className={`er-disp-opt${disposition === val ? ' active' : ''}`} onClick={() => setDisposition(val)}>
                <i className="wiz-radio-dot">{disposition === val && <CheckIcon size={10} strokeWidth={3} />}</i>
                <span>{lbl}</span>
              </button>
            ))}
          </div>
          <label className="er-field-label" htmlFor="er-disp-note">Disposition Rationale</label>
          <textarea id="er-disp-note" rows={2} value={dispositionNote} onChange={e => setDispositionNote(e.target.value)} placeholder="Add examiner disposition rationale..." className="er-textarea" />
          <label className="er-field-label" htmlFor="er-exec-override">Executive Summary Override (optional)</label>
          <textarea id="er-exec-override" rows={2} value={execSummaryDraft} onChange={e => setExecSummaryDraft(e.target.value)} placeholder="Optional custom executive summary text..." className="er-textarea" />
          <div className="actions">
            <button type="button" className="secondary small" disabled={busy} onClick={() => void saveReportState('draft')}>Save Draft</button>
            <button type="button" className="primary small" disabled={busy} onClick={() => void saveReportState('reviewed')}>Confirm &amp; Mark Reviewed</button>
          </div>
          {onAddCaseNote && <form className="cw-note-form" onSubmit={async e => { e.preventDefault(); if (!caseNoteText.trim()) return; await onAddCaseNote(caseNoteText); setCaseNoteText(''); }}>
            <label className="er-field-label" htmlFor="er-case-note">Append Case Note</label>
            <textarea id="er-case-note" rows={2} value={caseNoteText} onChange={e => setCaseNoteText(e.target.value)} placeholder="Add official observation to case record..." className="er-textarea" />
            <div className="actions"><button type="submit" className="secondary small" disabled={!caseNoteText.trim() || busy}>Add Note</button></div>
          </form>}
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2><Layers size={16} /> EVIDENCE INCLUSION</h2>
            <button type="button" className="text-button" onClick={() => updateIncludedIds(caseRecord.evidence.map(e => e.id))}>Include all</button>
          </div>
          <div className="er-inclusion-list">
            {caseRecord.evidence.map(ev => {
              const checked = includedSet.has(ev.id);
              return <label key={ev.id} className={`er-inclusion-row${checked ? '' : ' is-excluded'}`}>
                <input type="checkbox" checked={checked} onChange={() => toggleEvidenceInclusion(ev.id)} />
                <ThumbTile api={api} caseId={caseRecord.id} evidence={ev} />
                <div className="cw-ev-mini-copy">
                  <b title={ev.name}>{ev.name}</b>
                  <small>{mediaKindOf(ev).toUpperCase()} · {ev.role} · {formatSize(ev.size)}</small>
                </div>
              </label>;
            })}
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2><ShieldCheck size={16} /> REPORT VALIDATION</h2></div>
          <dl className="er-val-list">
            <div><dt>Included evidence</dt><dd><span className={`qa-pill tone-${includedEvidence.length ? 'green' : 'rose'}`}>{includedEvidence.length} / {caseRecord.evidence.length}</span></dd></div>
            <div><dt>SHA-256 verified</dt><dd><span className={`qa-pill tone-${includedEvidence.length && verifiedIntegrityCount === includedEvidence.length ? 'green' : 'amber'}`}>{verifiedIntegrityCount} / {includedEvidence.length}</span></dd></div>
            <div><dt>Run state</dt><dd><span className={`qa-pill tone-${run?.state === 'complete' ? 'green' : 'amber'}`}>{run ? displayState(run.state) : 'No run'}</span></dd></div>
            <div><dt>Recorded findings</dt><dd><span className="qa-pill tone-blue">{recordedObservationsCount} checks</span></dd></div>
            <div><dt>Examiner disposition</dt><dd><span className={`qa-pill tone-${disposition !== 'not_reviewed' ? 'green' : 'slate'}`}>{disposition !== 'not_reviewed' ? 'Entered' : 'Not set'}</span></dd></div>
            <div><dt>Manifest artifacts</dt><dd><span className="qa-pill tone-blue">{allManifestArtifacts.length} items</span></dd></div>
          </dl>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Activity size={16} /> EXACT EVIDENCE LINKS</h2></div>
          <div className="er-linked-ev-list">
            {caseRecord.evidence.map(ev => (
              <div key={ev.id} className="er-linked-ev-row">
                <ThumbTile api={api} caseId={caseRecord.id} evidence={ev} />
                <div className="cw-ev-mini-copy">
                  <b title={ev.name}>{ev.name}</b>
                  <small>{ev.id === evidenceId ? 'Current selection · ' : ''}{mediaKindOf(ev).toUpperCase()}</small>
                </div>
                <button type="button" className="er-exact-link" onClick={() => inspectLink(ev.id)}>
                  Inspect <ArrowUpRight size={12} />
                </button>
              </div>
            ))}
          </div>
          <div className="wiz-next-tip"><Info size={14} /><p>Final export remains draft until required examiner review and disposition are confirmed.</p></div>
        </section>
      </aside>
    </div>
  </div>;
}

export const CanonicalReportView = CaseReportView;
