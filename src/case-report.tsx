import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertCircle, AlertTriangle, ArrowLeft, ArrowRight, ArrowUpRight, Award,
  BadgeCheck, Calendar, Check as CheckIcon, ChevronDown, ChevronLeft, ChevronRight, Circle,
  CircleCheck, CircleX, Clock, Copy, Cpu, Database, Download, EllipsisVertical, Eye, FileAudio,
  FileCheck, FileCode, FileImage, FileText, Filter, Flame, FolderOpen, Hash, History,
  Images, Info, Layers, ListFilter, LoaderCircle, Lock, Maximize, MessageSquare, PauseCircle,
  Play, Plus, Printer, Save, ScanFace, ScanLine, Search, Shield, ShieldCheck, SlidersHorizontal,
  Sparkles, SplitSquareHorizontal, Tag, Target, Upload, Users, Video, X, Zap, ZoomIn, ZoomOut
} from 'lucide-react';
import type {
  Artifact, CaseMetadataInput, CaseRecord, CaseReportDraft, Check, Evidence, Face,
  PreparedSearch, ProfileStatus, RegionFinding, ReportDisposition, Role, Run, SearchKind,
  SearchProvider, SearchResult, SidecarCheck, Task, TemporalSegment, WorkspaceAPI
} from './contracts';
import { comparedFaces, models, techniques } from './analysis-catalog';

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const formatSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;
const formatDuration = (sec?: number) => {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const stateText: Record<string, string> = {
  partial: 'Limited coverage', complete: 'Finished', completed: 'Completed', running: 'Running',
  queued: 'Queued', unavailable: 'Unavailable', inapplicable: 'Not applicable', inconclusive: 'Inconclusive',
  failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted',
};
const displayState = (state: string) => stateText[state] || state;
const escHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

const DISPOSITION_LABEL: Record<ReportDisposition, string> = {
  not_reviewed: 'Not reviewed',
  confirm: 'Confirmed — Authentic / Anomaly Verified',
  reject: 'Rejected — False Signal / Benigned',
  inconclusive: 'Inconclusive',
  needs_examination: 'Needs further examination',
};

function mediaKindOf(ev?: Evidence): 'image' | 'video' | 'audio' | 'document' {
  if (!ev) return 'image';
  if (ev.mediaKind) return ev.mediaKind;
  const low = ev.name.toLowerCase();
  if (/\.(mp4|mov|avi|mkv|webm)$/i.test(low)) return 'video';
  if (/\.(wav|mp3|flac|ogg|m4a)$/i.test(low)) return 'audio';
  if (/\.(pdf|docx|txt|md)$/i.test(low)) return 'document';
  return 'image';
}

function MediaIcon({ kind, size = 15 }: { kind: 'image' | 'video' | 'audio' | 'document'; size?: number }) {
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
          : value === 'cancelled' || value === 'failed' ? <X size={12} strokeWidth={2.5} aria-hidden="true" />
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

function ExhibitImage({ api, caseId, artifact, label }: { api: WorkspaceAPI; caseId: string; artifact?: Artifact; label: string }) {
  const src = useArtifactData(api, caseId, artifact);
  return <figure className="cr-doc-exhibit">
    <div className="cr-doc-exhibit-frame">{src ? <img src={src} alt={label} /> : <FileImage size={24} />}</div>
    <figcaption>{label}</figcaption>
  </figure>;
}

function MiniVisualCard({ api, caseId, artifact, label, onClick }: {
  api: WorkspaceAPI; caseId: string; artifact: Artifact; label: string; onClick: () => void;
}) {
  const src = useArtifactData(api, caseId, artifact);
  return <button type="button" className="cr-mini-vis-card" onClick={onClick}>
    <span className="cr-mini-vis-img">{src ? <img src={src} alt={label} /> : <FileImage size={20} />}</span>
    <small>{label}</small>
  </button>;
}

function KFrameButton({ api, caseId, artifact, label, active, onClick }: {
  api: WorkspaceAPI; caseId: string; artifact: Artifact; label: string; active: boolean; onClick: () => void;
}) {
  const src = useArtifactData(api, caseId, artifact);
  return <button type="button" className={`cw-kf-card${active ? ' active' : ''}`} onClick={onClick}>
    <span className="cw-kf-frame">{src ? <img src={src} alt="" /> : <FileImage size={15} />}</span>
    <small>{label}</small>
  </button>;
}

function ConsistencySvg({ segments, height = 76 }: { segments: TemporalSegment[]; height?: number }) {
  const pts = segments.length ? segments : [{ index: 0, label: '0s', score: 0.1, status: 'clear' as const }, { index: 1, label: 'End', score: 0.1, status: 'clear' as const }];
  const w = 240;
  const coords = pts.map((seg, idx) => {
    const x = pts.length === 1 ? w / 2 : 12 + (idx / (pts.length - 1)) * (w - 24);
    const y = (height - 14) - Math.min(1, Math.max(0, seg.score)) * (height - 24);
    return { x, y, seg };
  });
  const pathStr = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const cutoffY = (height - 14) - 0.5 * (height - 24);
  return (
    <svg className="cr-consistency-svg" viewBox={`0 0 ${w} ${height}`} aria-label="Temporal consistency signal chart">
      <line x1="10" y1={cutoffY} x2={w - 10} y2={cutoffY} stroke="#ef4444" strokeDasharray="3 3" strokeWidth="1" opacity="0.6" />
      <path d={pathStr} fill="none" stroke="#2563eb" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      {coords.map(c => (
        <circle key={c.seg.index} cx={c.x} cy={c.y} r="3.4" fill={c.seg.score >= 0.5 ? '#ef4444' : c.seg.score >= 0.3 ? '#f59e0b' : '#16a34a'} stroke="#fff" strokeWidth="1.2" />
      ))}
    </svg>
  );
}

type DocSectionKey = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export type ReportMode = 'documentation' | 'inspection';
export type InspectionTab = 'viewer' | 'frames' | 'regions' | 'layers' | 'comparison' | 'metadata' | 'ai-traces' | 'annotations';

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

export function CaseReportView({
  api, caseRecord, run, profiles, evidenceId, setEvidenceId, referenceId, setReferenceId,
  sidecars, sourceResults, query, setQuery, prepared, manualUrl, setManualUrl, manualNote, setManualNote,
  busy, initialMode, onBackToFindings, onAddEvidence, onSaveMeta, onReviewTask, onAddCaseNote, onExportPackage,
  onValidateSidecar, onPrepareSearch, onSubmitSearch, onCancelSearch, onOpenSource, onAddManualSource, onLinkSource, onNotify,
}: {
  api: WorkspaceAPI;
  caseRecord: CaseRecord;
  run?: Run;
  profiles: ProfileStatus[];
  evidenceId: string;
  setEvidenceId: (id: string) => void;
  referenceId: string;
  setReferenceId: (id: string) => void;
  sidecars: SidecarCheck[];
  sourceResults: SearchResult[];
  query: string;
  setQuery: (v: string) => void;
  prepared?: PreparedSearch;
  manualUrl: string;
  setManualUrl: (v: string) => void;
  manualNote: string;
  setManualNote: (v: string) => void;
  busy: boolean;
  initialMode?: ReportMode;
  onBackToFindings: () => void;
  onAddEvidence: (role: Role) => void;
  onSaveMeta: (patch: CaseMetadataInput) => Promise<void>;
  onReviewTask: (taskId: string, note: string) => Promise<void>;
  onAddCaseNote: (text: string) => Promise<void>;
  onExportPackage: () => void;
  onValidateSidecar: () => Promise<void>;
  onPrepareSearch: (kind: SearchKind, options?: { provider?: SearchProvider; gl?: string; hl?: string; num?: number }) => Promise<void>;
  onSubmitSearch: (id: string) => Promise<void>;
  onCancelSearch: (id: string) => Promise<void>;
  onOpenSource: (url: string) => Promise<void>;
  onAddManualSource: () => Promise<void>;
  onLinkSource: (searchId: string, url: string) => Promise<void>;
  onNotify: (text: string, bad?: boolean) => void;
}) {
  const [mode, setMode] = useState<ReportMode>(initialMode || 'inspection');
  const [inspectTab, setInspectTab] = useState<InspectionTab>('viewer');
  const [miniTab, setMiniTab] = useState<'details' | 'models' | 'visuals' | 'metadata' | 'observations'>('details');
  const [docPage, setDocPage] = useState<DocSectionKey>(1);
  const [docZoom, setDocZoom] = useState(100);
  const [evSearch, setEvSearch] = useState('');
  const [evKindFilter, setEvKindFilter] = useState<'all' | 'image' | 'video' | 'audio' | 'document'>('all');
  const [selectedKfIdx, setSelectedKfIdx] = useState<number | null>(null);
  const [selectedLayerIdx, setSelectedLayerIdx] = useState(0);
  const [blendAlpha, setBlendAlpha] = useState(75);
  const [splitReveal, setSplitReveal] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [showOverlay, setShowOverlay] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [examinerNote, setExaminerNote] = useState('');
  const [caseNoteText, setCaseNoteText] = useState('');
  const [disposition, setDisposition] = useState<ReportDisposition>(caseRecord.reportDraft?.disposition || 'not_reviewed');
  const [dispositionNote, setDispositionNote] = useState(caseRecord.reportDraft?.dispositionNote || '');
  const [execSummaryDraft, setExecSummaryDraft] = useState(caseRecord.reportDraft?.executiveSummary || '');
  const [reviewStatus, setReviewStatus] = useState<'draft' | 'reviewed'>(caseRecord.reportDraft?.status || 'draft');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const docRefs = useRef<Record<number, HTMLElement | null>>({});

  useEffect(() => {
    if (initialMode) setMode(initialMode);
  }, [caseRecord.id, run?.id, initialMode]);

  useEffect(() => {
    setDisposition(caseRecord.reportDraft?.disposition || 'not_reviewed');
    setDispositionNote(caseRecord.reportDraft?.dispositionNote || '');
    setExecSummaryDraft(caseRecord.reportDraft?.executiveSummary || '');
    setReviewStatus(caseRecord.reportDraft?.status || 'draft');
  }, [caseRecord.id]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
  }, [playbackRate, evidenceId]);

  const caseCode = caseRecord.code || `KD-CASE-${short(caseRecord.id)}`;
  const reportId = run ? `KD-RPT-${short(run.id).slice(0, 6)}` : `KD-RPT-DRAFT-${short(caseRecord.id).slice(0, 4)}`;
  const questioned = caseRecord.evidence.filter(e => e.role === 'questioned');
  const references = caseRecord.evidence.filter(e => e.role === 'reference');
  const currentEv = caseRecord.evidence.find(e => e.id === evidenceId) || questioned[0] || caseRecord.evidence[0];
  const currentRef = references.find(e => e.id === referenceId) || references[0];
  const evKind = mediaKindOf(currentEv);
  const mediaUrl = currentEv ? `kaldrishti-media://case/${caseRecord.id}/${currentEv.id}` : '';
  const isHtml5Video = !!currentEv && /\.(mp4|webm|mov)$/i.test(currentEv.name);

  const filteredEv = caseRecord.evidence.filter(item => {
    const q = evSearch.trim().toLowerCase();
    const mk = mediaKindOf(item);
    return (!q || item.name.toLowerCase().includes(q) || item.sha256.toLowerCase().includes(q)) && (evKindFilter === 'all' || mk === evKindFilter);
  });

  const tasks = run?.tasks.filter(t => t.evidenceId === currentEv?.id) || [];
  const inspectTask = tasks.find(t => t.check === 'inspect');
  const credTask = tasks.find(t => t.check === 'credentials');
  const physTask = tasks.find(t => t.check === 'physical');
  const synTask = tasks.find(t => t.check === 'synthesis');
  const compTask = tasks.find(t => t.check === 'compare' && (!currentRef || t.referenceId === currentRef.id));

  const faceComparisons = comparedFaces(tasks);
  const rawRegions = (physTask?.observation?.metadata?.regions as RegionFinding[] | undefined) || [];
  const regions: RegionFinding[] = rawRegions.length ? rawRegions : faceComparisons.map(f => ({
    id: f.id,
    label: `${f.id} (${f.dfd != null ? 'DFD-HR' : 'SBI'})`,
    box: f.box,
    score: f.dfd ?? f.sbi ?? 0,
    kind: 'face',
  }));

  const segments: TemporalSegment[] = (() => {
    const fromPhys = physTask?.observation?.metadata?.temporalSegments as TemporalSegment[] | undefined;
    if (Array.isArray(fromPhys) && fromPhys.length) return fromPhys;
    const fromSyn = tasks.find(t => Array.isArray(t.observation?.metadata?.temporalSegments))?.observation?.metadata?.temporalSegments as TemporalSegment[] | undefined;
    if (Array.isArray(fromSyn) && fromSyn.length) return fromSyn;
    return tasks.filter(t => t.observation?.score != null).map((t, i) => {
      const s = t.observation!.score!;
      return { index: i, label: techniques[t.check].name, score: Number(s.toFixed(3)), status: s >= 0.5 ? 'flagged' : s >= 0.3 ? 'caution' : 'clear' };
    });
  })();

  const modelTasks = tasks.filter(t => t.check in models || t.check === 'synthesis');
  const scoreMap: Array<{ label: string; score?: number; statusText: string; check?: Check }> = [
    { label: 'Whole-Image / Keyframe Synthesis (W4)', score: synTask?.observation?.score, statusText: synTask ? displayState(synTask.state) : 'Pending', check: 'synthesis' },
    { label: 'Face Manipulation (DFD-HR / SBI)', score: faceComparisons.length ? Math.max(...faceComparisons.map(f => Math.max(f.dfd ?? 0, f.sbi ?? 0))) : tasks.find(t => t.check === 'faces')?.observation?.score, statusText: tasks.find(t => t.check === 'faces' || t.check === 'sbi') ? displayState(tasks.find(t => t.check === 'faces' || t.check === 'sbi')!.state) : 'Pending', check: 'faces' },
    { label: 'Local Tampering (TruFor / MVSS)', score: tasks.find(t => t.check === 'tamper')?.observation?.score ?? tasks.find(t => t.check === 'mvss')?.observation?.score, statusText: tasks.find(t => t.check === 'tamper') ? displayState(tasks.find(t => t.check === 'tamper')!.state) : 'Pending', check: 'tamper' },
    { label: 'Temporal / Physical Signal', score: physTask?.observation?.score, statusText: physTask ? displayState(physTask.state) : 'Pending', check: 'physical' },
    { label: 'Media Integrity (SHA-256)', score: inspectTask?.state === 'completed' ? 1 : undefined, statusText: inspectTask?.state === 'completed' ? 'Verified Copy' : 'Pending', check: 'inspect' },
    { label: 'C2PA / Provenance', score: credTask?.observation?.summary?.toLowerCase().includes('valid') ? 1 : undefined, statusText: credTask?.observation?.summary?.toLowerCase().includes('valid') ? 'Valid' : 'Not Found', check: 'credentials' },
  ];

  const primaryScore = evKind === 'audio' || evKind === 'document'
    ? physTask?.observation?.score
    : (synTask?.observation?.score ?? physTask?.observation?.score ?? scoreMap.map(x => x.score).find(v => v != null));
  const primaryPct = primaryScore != null ? Number((primaryScore * 100).toFixed(1)) : undefined;
  const maxCheckScore = Math.max(0, ...tasks.map(t => t.observation?.score ?? 0));
  const isManipulated = (primaryScore != null && primaryScore >= 0.5) || maxCheckScore >= 0.5;

  const activeKfArtifact = selectedKfIdx != null ? currentEv?.keyFrames?.[selectedKfIdx]?.artifact : undefined;
  const previewSrc = useArtifactData(api, caseRecord.id, activeKfArtifact || currentEv?.preview);
  const refPreviewSrc = useArtifactData(api, caseRecord.id, currentRef?.preview);

  const layerArtifacts = tasks.flatMap(t => (t.observation?.artifacts || []).filter(a => a.kind === 'map' || a.kind === 'overlay').map(a => ({ task: t, artifact: a })));
  const overlayEntry = layerArtifacts.find(x => x.artifact.kind === 'overlay' || x.artifact.name === 'examined-face-crops.jpg') || layerArtifacts[0];
  const overlaySrc = useArtifactData(api, caseRecord.id, overlayEntry?.artifact);
  const diffEntry = layerArtifacts.find(x => x.artifact.name.includes('difference') || x.artifact.name.includes('recompression')) || layerArtifacts[1];
  const diffSrc = useArtifactData(api, caseRecord.id, diffEntry?.artifact);
  const activeLayerEntry = layerArtifacts[selectedLayerIdx] || layerArtifacts[0];
  const activeLayerSrc = useArtifactData(api, caseRecord.id, activeLayerEntry?.artifact);

  const defaultExecSummary = useMemo(() => {
    if (!run) return `Case ${caseCode} (${caseRecord.title}) contains ${caseRecord.evidence.length} preserved evidence item(s). Forensic model execution has not been completed yet.`;
    const completed = run.tasks.filter(t => t.state === 'completed').length;
    const summaryText = synTask?.observation?.summary || physTask?.observation?.summary || `${completed} of ${run.tasks.length} scheduled forensic checks completed.`;
    return `This report records the offline forensic examination of ${caseRecord.evidence.length} evidence item(s) under ${caseCode} (${caseRecord.title}). ${summaryText} Machine-generated detector scores are screening indicators and require examiner corroboration alongside physical and contextual evidence.`;
  }, [caseCode, caseRecord.title, caseRecord.evidence.length, run?.id, synTask?.observation?.summary, physTask?.observation?.summary]);

  const effectiveExecSummary = execSummaryDraft.trim() || defaultExecSummary;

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
    await onSaveMeta({ reportDraft: draft });
    onNotify(nextStatus === 'reviewed' ? 'Report marked Reviewed and saved locally.' : 'Report draft and disposition saved.');
  };

  const buildPdfHtml = async () => {
    const allExhibits: string[] = [];
    for (const ev of caseRecord.evidence) {
      const imgData = ev.preview ? await api.preview(caseRecord.id, ev.preview.id).catch(() => '') : '';
      allExhibits.push(`<div class="ex"><b>${escHtml(ev.name)}</b><p>${escHtml(mediaKindOf(ev).toUpperCase())} · ${escHtml(ev.format)} · ${formatSize(ev.size)} · SHA-256: <code>${escHtml(ev.sha256)}</code></p>${imgData ? `<img src="${imgData}" />` : ''}</div>`);
    }
    const evRows = caseRecord.evidence.map(e => `<tr><td>${escHtml(e.name)}</td><td>${escHtml(mediaKindOf(e).toUpperCase())} (${escHtml(e.format)})</td><td>${formatSize(e.size)}</td><td><code>${escHtml(e.sha256)}</code></td></tr>`).join('');
    const methodRows = (run?.tasks || []).filter(t => t.evidenceId === currentEv?.id).map(t => `<tr><td>${escHtml(techniques[t.check].name)}</td><td>${escHtml(techniques[t.check].scope)}</td><td>${escHtml(displayState(t.state))}</td><td>${t.observation?.score != null ? (t.observation.score * 100).toFixed(1) + '%' : '—'}</td><td>${t.elapsedMs != null ? (t.elapsedMs / 1000).toFixed(1) + 's' : '—'}</td></tr>`).join('');
    const noteItems = [
      ...(caseRecord.notes || []).map(n => `<li><b>${escHtml(n.author)}</b> (${escHtml(dates.format(new Date(n.at)))}): ${escHtml(n.text)}</li>`),
      ...(run?.reviews || []).map(r => `<li><b>Examiner Review</b> (${escHtml(dates.format(new Date(r.at)))}): ${escHtml(r.note)}</li>`),
    ].join('');
    const artifactManifestRows = caseRecord.evidence.flatMap(e => [e.original, e.preview, ...(e.keyFrames || []).map(k => k.artifact)]).map(a => `<tr><td>${escHtml(a.name)}</td><td>${escHtml(a.kind)}</td><td>${formatSize(a.size)}</td><td><code>${escHtml(a.sha256)}</code></td></tr>`).join('');

    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';"><title>${escHtml(reportId)}</title>
    <style>body{font:12.5px/1.55 'Segoe UI',sans-serif;color:#0f2942;margin:24px}h1{font-size:20px;margin:0 0 6px}h2{font-size:14px;border-bottom:1px solid #cbd5e1;padding-bottom:4px;margin:18px 0 8px;color:#1e3a8a}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{border:1px solid #dbe4ef;padding:6px 8px;text-align:left;font-size:11.5px;vertical-align:top}th{background:#f1f5f9}.note{background:#eff6ff;border-left:3px solid #2563eb;padding:8px 11px;margin:10px 0}.ex{border:1px solid #dbe4ef;padding:10px;border-radius:6px;margin-bottom:10px;break-inside:avoid}.ex img{max-height:220px;max-width:100%;margin-top:6px}code{font-family:Consolas,monospace;font-size:10px;word-break:break-all}</style></head>
    <body>
      <h1>KalDrishti · Digital Forensic Examination Report</h1>
      <table><tr><th>Report ID</th><td>${escHtml(reportId)}</td><th>Case ID</th><td>${escHtml(caseCode)}</td></tr>
      <tr><th>Case Title</th><td>${escHtml(caseRecord.title)}</td><th>Report State</th><td>${escHtml(reviewStatus === 'reviewed' ? 'REVIEWED' : 'DRAFT — REVIEW REQUIRED')}</td></tr></table>
      <div class="note">Machine-generated observations are screening indicators, not a standalone legal determination.</div>
      <h2>1. Executive Summary</h2><p>${escHtml(effectiveExecSummary)}</p>
      <h2>2. Scope &amp; Questions</h2><ul><li>Verify SHA-256 preservation integrity and C2PA provenance credentials across attached items.</li><li>Evaluate spatial manipulation, synthesis artifacts, face consistency, or structural revisions appropriate to each media type.</li><li>Document reproducible quantitative scores, coverage limits, and examiner disposition.</li></ul>
      <h2>3. Evidence Register</h2><table><thead><tr><th>File</th><th>Type</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${evRows}</tbody></table>
      <h2>4. Acquisition &amp; Chain of Custody</h2><p>Case opened ${escHtml(dates.format(new Date(caseRecord.createdAt)))}. Preserved inside encrypted local workspace storage with SHA-256 verification before and after copy.</p>
      <h2>5. Examination Methods</h2><table><thead><tr><th>Method</th><th>Scope</th><th>Status</th><th>Score</th><th>Time</th></tr></thead><tbody>${methodRows || '<tr><td colspan="5">No tasks executed yet.</td></tr>'}</tbody></table>
      <h2>6. Findings &amp; Supporting Exhibits</h2>${allExhibits.join('')}
      <h2>7. Limitations &amp; Alternative Explanations</h2><p>Unnormalized detector outputs depend on input crops, compression history, resize scaling, and local model availability. Ordinary editing, re-encoding, or camera scene changes may elevate responses.</p>
      <h2>8. Examiner Review &amp; Disposition</h2><p><b>Disposition:</b> ${escHtml(DISPOSITION_LABEL[disposition])}</p>${dispositionNote ? `<p><b>Rationale:</b> ${escHtml(dispositionNote)}</p>` : ''}<ul>${noteItems || '<li>No additional notes entered.</li>'}</ul>
      <h2>9. Package Manifest</h2><table><thead><tr><th>Artifact</th><th>Kind</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${artifactManifestRows}</tbody></table>
    </body></html>`;
  };

  const handleExportPdf = async () => {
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

  const allManifestArtifacts = caseRecord.evidence.flatMap(e => [
    { item: e.name, artifact: e.original },
    { item: e.name, artifact: e.preview },
    ...(e.keyFrames || []).map(k => ({ item: `${e.name} (${k.timeSec}s)`, artifact: k.artifact })),
    ...(run?.tasks.filter(t => t.evidenceId === e.id).flatMap(t => (t.observation?.artifacts || []).map(a => ({ item: `${e.name} · ${techniques[t.check].name}`, artifact: a }))) || []),
  ]);

  const jumpToTarget = (targetTab: InspectionTab, checkName?: Check) => {
    setMode('inspection');
    setInspectTab(targetTab);
    if (checkName) {
      const idx = layerArtifacts.findIndex(x => x.task.check === checkName);
      if (idx >= 0) setSelectedLayerIdx(idx);
    }
  };

  return <div className="page cr-page" onClick={() => menuOpen && setMenuOpen(false)}>
    <div className="cr-topbar-card panel">
      <div className="cr-head-left">
        <span className="hero-badge" aria-hidden="true"><FileText size={21} /></span>
        <div>
          <div className="cr-title-row">
            <h1>Full Forensic Examination Report</h1>
            <span className={`qa-pill tone-${reviewStatus === 'reviewed' ? 'green' : 'amber'}`}>
              {reviewStatus === 'reviewed' ? `REVIEWED · ${DISPOSITION_LABEL[disposition].toUpperCase()}` : 'DRAFT — REVIEW REQUIRED'}
            </span>
          </div>
          <p>{caseRecord.title} · <code>{caseCode}</code> · Report <code>{reportId}</code></p>
        </div>
      </div>

      <div className="actions">
        <button type="button" className="secondary" onClick={onBackToFindings}><ArrowLeft size={15} /> Back to Findings</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void saveReportState('draft')}><Save size={15} /> Save Draft</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void handleExportPdf()}><Download size={15} /> Export PDF</button>
        <div className="row-menu-wrap" onClick={e => e.stopPropagation()}>
          <button type="button" className="icon secondary cr-more-btn" aria-label="More report actions" onClick={() => setMenuOpen(o => !o)}><EllipsisVertical size={16} /></button>
          {menuOpen && <div className="row-menu" role="menu">
            <button type="button" onClick={() => { setMenuOpen(false); void saveReportState(reviewStatus === 'reviewed' ? 'draft' : 'reviewed'); }}>
              {reviewStatus === 'reviewed' ? 'Unlock as Draft' : 'Mark Reviewed'}
            </button>
            <button type="button" onClick={() => { setMenuOpen(false); setMode('documentation'); window.setTimeout(() => window.print(), 120); }}>Print Sheet</button>
            <button type="button" disabled={!run || run.state === 'running'} onClick={() => { setMenuOpen(false); onExportPackage(); }}>Export Verified Package…</button>
          </div>}
        </div>
      </div>
    </div>

    <div className="cr-mode-bar">
      <div className="cr-mode-tabs" role="tablist" aria-label="Report studio modes">
        <button type="button" role="tab" aria-selected={mode === 'documentation'} className={`cr-mode-tab${mode === 'documentation' ? ' active' : ''}`} onClick={() => setMode('documentation')}>
          <FileText size={15} /><span>Documentation</span>
        </button>
        <button type="button" role="tab" aria-selected={mode === 'inspection'} className={`cr-mode-tab${mode === 'inspection' ? ' active' : ''}`} onClick={() => setMode('inspection')}>
          <Search size={15} /><span>Inspection</span>
        </button>
      </div>

      {mode === 'inspection' && <div className="cr-inspect-pills" role="tablist" aria-label="Inspection workspaces">
        {([
          ['viewer', 'Viewer', <Eye key="v" size={14} />],
          ['frames', 'Frame Analysis', <Images key="fr" size={14} />],
          ['regions', 'Region Analysis', <Target key="rg" size={14} />],
          ['layers', 'Forensic Layers', <Layers key="ly" size={14} />],
          ['comparison', 'Comparison', <SplitSquareHorizontal key="cp" size={14} />],
          ['metadata', 'Metadata', <ShieldCheck key="md" size={14} />],
          ['ai-traces', 'AI Traces', <Cpu key="ai" size={14} />],
          ['annotations', 'Annotations', <MessageSquare key="an" size={14} />],
        ] as Array<[InspectionTab, string, React.ReactNode]>).map(([k, lbl, ico]) => (
          <button key={k} type="button" role="tab" aria-selected={inspectTab === k} className={`cr-sub-pill${inspectTab === k ? ' active' : ''}`} onClick={() => setInspectTab(k)}>
            {ico}<span>{lbl}</span>
          </button>
        ))}
      </div>}
    </div>

    {mode === 'documentation' && <div className="cr-doc-layout">
      <aside className="panel cr-doc-nav">
        <span className="cr-rail-kicker">REPORT CONTENTS</span>
        <nav className="cr-doc-toc" aria-label="Report outline">
          {DOC_SECTIONS.map(sec => (
            <button key={sec.id} type="button" className={`cr-toc-item${docPage === sec.id ? ' active' : ''}`} onClick={() => scrollToSection(sec.id)}>
              <span className="cr-toc-num">{sec.id}</span>
              <span className="cr-toc-lbl">{sec.label}</span>
              <small>p. {sec.id}</small>
            </button>
          ))}
        </nav>
      </aside>

      <div className="cr-doc-center">
        <div className="panel cr-doc-toolbar">
          <div className="actions">
            <button type="button" className="icon secondary small" aria-label="Previous section" onClick={() => scrollToSection(Math.max(1, docPage - 1) as DocSectionKey)}><ChevronLeft size={14} /></button>
            <select aria-label="Jump to section" className="cr-doc-select" value={docPage} onChange={e => scrollToSection(Number(e.target.value) as DocSectionKey)}>
              {DOC_SECTIONS.map(s => <option key={s.id} value={s.id}>Sec. {s.id}/9 · {s.label}</option>)}
            </select>
            <button type="button" className="icon secondary small" aria-label="Next section" onClick={() => scrollToSection(Math.min(9, docPage + 1) as DocSectionKey)}><ChevronRight size={14} /></button>
          </div>
          <div className="actions">
            <button type="button" className="icon secondary small" aria-label="Zoom out document" onClick={() => setDocZoom(z => Math.max(70, z - 10))}><ZoomOut size={14} /></button>
            <span className="cr-zoom-pct">{docZoom}%</span>
            <button type="button" className="icon secondary small" aria-label="Zoom in document" onClick={() => setDocZoom(z => Math.min(130, z + 10))}><ZoomIn size={14} /></button>
            <button type="button" className="secondary small" onClick={() => setDocZoom(100)}><Maximize size={13} /> Fit to Page</button>
            <button type="button" className="secondary small" onClick={() => window.print()}><Printer size={13} /> Print</button>
          </div>
        </div>

        <article className="panel cr-paper-sheet" style={{ zoom: `${docZoom}%` }}>
          <header className="cr-paper-letterhead">
            <div className="cr-lh-brand">
              <img src="./brand/kaldrishti-eye-symbol.png" alt="" className="emblem" />
              <div><b>KalDrishti</b><small>Digital Forensics Platform</small></div>
            </div>
            <div className="cr-lh-meta"><b>Digital Forensic Examination Report</b><small>{reportId}</small></div>
          </header>

          <h2 className="cr-paper-title">DIGITAL FORENSIC EXAMINATION REPORT</h2>

          <table className="cr-paper-meta-table">
            <tbody>
              <tr><th>Report ID</th><td>{reportId}</td><th>Generated</th><td>{dates.format(new Date(run?.createdAt || caseRecord.updatedAt))}</td></tr>
              <tr><th>Case ID</th><td>{caseCode}</td><th>Case Title</th><td>{caseRecord.title}</td></tr>
              <tr><th>Report State</th><td>{reviewStatus === 'reviewed' ? `Reviewed · ${DISPOSITION_LABEL[disposition]}` : 'Pending examiner review (Draft)'}</td><th>Disposition</th><td>{DISPOSITION_LABEL[disposition]}</td></tr>
            </tbody>
          </table>

          <section ref={el => { docRefs.current[1] = el; }} className="cr-doc-sec">
            <h3><span>1</span> Executive Summary</h3>
            <p>{effectiveExecSummary}</p>
            <div className="cr-doc-callout"><Info size={15} /><span>Machine-generated detector observations are screening indicators, not a standalone forensic conclusion.</span></div>
          </section>

          <section ref={el => { docRefs.current[2] = el; }} className="cr-doc-sec">
            <h3><span>2</span> Scope &amp; Questions</h3>
            <ul>
              <li>Assess file byte integrity via SHA-256 preservation hashes and validate available C2PA Content Credentials.</li>
              <li>Evaluate evidence items under <b>{caseRecord.category || 'General Forensics'}</b> for manipulation, synthesis, tampering, or structural revisions.</li>
              <li>Document reproducible quantitative outputs, methodological bounds, and final examiner disposition.</li>
            </ul>
          </section>

          <section ref={el => { docRefs.current[3] = el; }} className="cr-doc-sec">
            <h3><span>3</span> Evidence Register</h3>
            <table className="cr-doc-table">
              <thead><tr><th>Evidence / File Name</th><th>Type &amp; Format</th><th>Role</th><th>Size</th><th>SHA-256 Digest</th></tr></thead>
              <tbody>{caseRecord.evidence.map(e => (
                <tr key={e.id}><td><b>{e.name}</b></td><td>{mediaKindOf(e).toUpperCase()} ({e.format})</td><td>{e.role}</td><td>{formatSize(e.size)}</td><td><code>{short(e.sha256)}…</code></td></tr>
              ))}</tbody>
            </table>
          </section>

          <section ref={el => { docRefs.current[4] = el; }} className="cr-doc-sec">
            <h3><span>4</span> Acquisition &amp; Chain of Custody</h3>
            <p>Case opened <b>{dates.format(new Date(caseRecord.createdAt))}</b> by {(caseRecord.team?.[0]?.name || 'KalDrishti Examiner')}. Originals were copied using pre/post SHA-256 verification into isolated local storage with zero external cloud upload.</p>
          </section>

          <section ref={el => { docRefs.current[5] = el; }} className="cr-doc-sec">
            <h3><span>5</span> Examination Methods</h3>
            <table className="cr-doc-table">
              <thead><tr><th>Technique / Detector</th><th>Scope</th><th>Status</th><th>Score</th><th>Duration</th></tr></thead>
              <tbody>{tasks.length ? tasks.map(t => (
                <tr key={t.id}><td><b>{techniques[t.check].name}</b><br /><small>{techniques[t.check].method}</small></td><td>{techniques[t.check].scope}</td><td>{displayState(t.state)}</td><td>{t.observation?.score != null ? `${(t.observation.score * 100).toFixed(1)}%` : '—'}</td><td>{t.elapsedMs != null ? `${(t.elapsedMs / 1000).toFixed(1)}s` : '—'}</td></tr>
              )) : <tr><td colSpan={5}>Run analysis in Case Workspace to populate execution table.</td></tr>}</tbody>
            </table>
          </section>

          <section ref={el => { docRefs.current[6] = el; }} className="cr-doc-sec">
            <h3><span>6</span> Findings &amp; Supporting Exhibits</h3>
            <p>Inspecting primary evidence <b>{currentEv?.name || 'None'}</b> — Peak / Composite signal: <b>{primaryPct != null ? `${primaryPct}%` : 'Pending / Partial'}</b>.</p>
            <div className="cr-doc-exhibits-grid">
              {currentEv?.preview && <ExhibitImage api={api} caseId={caseRecord.id} artifact={currentEv.preview} label={`Exhibit A · Preserved Preview (${currentEv.name})`} />}
              {overlayEntry && <ExhibitImage api={api} caseId={caseRecord.id} artifact={overlayEntry.artifact} label={`Exhibit B · ${techniques[overlayEntry.task.check].name}`} />}
              {diffEntry && <ExhibitImage api={api} caseId={caseRecord.id} artifact={diffEntry.artifact} label={`Exhibit C · ${techniques[diffEntry.task.check].name}`} />}
            </div>
          </section>

          <section ref={el => { docRefs.current[7] = el; }} className="cr-doc-sec">
            <h3><span>7</span> Limitations &amp; Alternative Explanations</h3>
            <ul>
              <li>Whole-image neural scores (`W4` / `W1`) are uncalibrated screening logits evaluated on resized crops (`528px` / `384px` / `256px`).</li>
              <li>Video screening samples evenly-spaced keyframes via OpenCV; rapid sub-second splice edits between keyframes require deep stream plugins.</li>
              <li>Recompression, social-media resizing, noise reduction, or low illumination can elevate localization residuals on authentic imagery.</li>
            </ul>
          </section>

          <section ref={el => { docRefs.current[8] = el; }} className="cr-doc-sec">
            <h3><span>8</span> Examiner Review &amp; Disposition</h3>
            <div className="cr-doc-disp-box">
              <p><b>Examiner Disposition:</b> {DISPOSITION_LABEL[disposition]}</p>
              <p><b>Examiner Rationale:</b> {dispositionNote.trim() || 'No written disposition rationale entered yet. Use Inspection → Viewer or Annotations to record examiner sign-off.'}</p>
            </div>
            <label className="cr-doc-edit-label" htmlFor="cr-exec-edit">Edit Executive Summary Override (saved with Draft):</label>
            <textarea id="cr-exec-edit" rows={2} value={execSummaryDraft} onChange={e => setExecSummaryDraft(e.target.value)} placeholder="Optional custom executive summary text..." />
          </section>

          <section ref={el => { docRefs.current[9] = el; }} className="cr-doc-sec">
            <h3><span>9</span> Package Manifest</h3>
            <table className="cr-doc-table">
              <thead><tr><th>Artifact</th><th>Kind</th><th>Size</th><th>SHA-256 Digest</th></tr></thead>
              <tbody>{allManifestArtifacts.slice(0, 12).map((row, i) => (
                <tr key={row.artifact.id + i}><td>{row.item} · <b>{row.artifact.name}</b></td><td>{row.artifact.kind}</td><td>{formatSize(row.artifact.size)}</td><td><code>{short(row.artifact.sha256)}…</code></td></tr>
              ))}</tbody>
            </table>
          </section>
        </article>
      </div>

      <aside className="cr-doc-right">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><ShieldCheck size={16} /> REPORT VALIDATION</h2></div>
          <dl className="cr-val-list">
            <div><dt>Evidence references</dt><dd><span className="qa-pill tone-green">{caseRecord.evidence.length} linked</span></dd></div>
            <div><dt>Hash records</dt><dd><span className={`qa-pill tone-${inspectTask?.state === 'completed' ? 'green' : 'amber'}`}>{inspectTask?.state === 'completed' ? 'Verified' : 'Verify before final'}</span></dd></div>
            <div><dt>Chain of custody</dt><dd><span className={`qa-pill tone-${run ? 'green' : 'amber'}`}>{run ? 'Recorded' : 'Review required'}</span></dd></div>
            <div><dt>Finding links</dt><dd><span className="qa-pill tone-blue">{tasks.filter(t => t.observation).length} recorded</span></dd></div>
            <div><dt>Examiner disposition</dt><dd><span className={`qa-pill tone-${disposition !== 'not_reviewed' ? 'green' : 'slate'}`}>{disposition !== 'not_reviewed' ? 'Entered' : 'Not set'}</span></dd></div>
            <div><dt>Manifest</dt><dd><span className={`qa-pill tone-${allManifestArtifacts.length ? 'blue' : 'slate'}`}>{allManifestArtifacts.length} artifacts</span></dd></div>
          </dl>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Layers size={16} /> LINKED EVIDENCE</h2></div>
          <div className="cr-linked-ev-list">
            {caseRecord.evidence.map(ev => (
              <div key={ev.id} className="cr-linked-ev-row">
                <ThumbTile api={api} caseId={caseRecord.id} evidence={ev} />
                <div className="cw-ev-mini-copy"><b>{ev.name}</b><small>{mediaKindOf(ev).toUpperCase()} · {formatSize(ev.size)}</small></div>
                <button type="button" className="text-button" onClick={() => { setEvidenceId(ev.id); jumpToTarget('viewer'); }}>Open <ArrowUpRight size={12} /></button>
              </div>
            ))}
          </div>
          <div className="wiz-next-tip"><Info size={14} /><p>Final export remains draft until required examiner review and disposition are confirmed.</p></div>
        </section>
      </aside>
    </div>}

    {mode === 'inspection' && inspectTab === 'viewer' && <div className="cr-viewer-layout">
      <div className="cr-col-left">
        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2>Evidence List <small>({caseRecord.evidence.length})</small></h2>
            <button type="button" className="primary small" disabled={busy} onClick={() => onAddEvidence('questioned')}><Plus size={13} /> Add</button>
          </div>
          <div className="cr-ev-filter-row">
            <label className="search cr-ev-search"><Search size={14} /><input placeholder="Search evidence..." value={evSearch} onChange={e => setEvSearch(e.target.value)} /></label>
            <select aria-label="Filter media kind" className="cr-mini-select" value={evKindFilter} onChange={e => setEvKindFilter(e.target.value as typeof evKindFilter)}>
              <option value="all">All</option>
              <option value="video">Video</option>
              <option value="image">Image</option>
              <option value="audio">Audio</option>
              <option value="document">Doc</option>
            </select>
          </div>
          <div className="cr-ev-list">
            {filteredEv.map(ev => (
              <button key={ev.id} type="button" className={`cr-ev-item${ev.id === currentEv?.id ? ' active' : ''}`} onClick={() => { setEvidenceId(ev.id); setSelectedKfIdx(null); }}>
                <ThumbTile api={api} caseId={caseRecord.id} evidence={ev} />
                <div className="cw-ev-mini-copy">
                  <b title={ev.name}>{ev.name}</b>
                  <small>{mediaKindOf(ev).toUpperCase()} · {formatSize(ev.size)}</small>
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2>Evidence Details</h2></div>
          {currentEv && <dl className="qa-meta-list compact">
            <div><dt>File Name</dt><dd title={currentEv.name}>{currentEv.name}</dd></div>
            <div><dt>Format</dt><dd>{currentEv.format} ({evKind})</dd></div>
            <div><dt>Size</dt><dd>{formatSize(currentEv.size)}</dd></div>
            {currentEv.durationSec != null && <div><dt>Duration</dt><dd>{formatDuration(currentEv.durationSec)}</dd></div>}
            <div><dt>Resolution</dt><dd>{currentEv.width} × {currentEv.height}{currentEv.fps ? ` (${currentEv.fps} fps)` : ''}</dd></div>
            <div><dt>SHA-256</dt><dd className="cr-hash-dd"><code>{short(currentEv.sha256)}…</code><button type="button" className="icon ghost" aria-label="Copy SHA-256" onClick={() => { void navigator.clipboard.writeText(currentEv.sha256).then(() => { setCopiedHash(true); window.setTimeout(() => setCopiedHash(false), 1400); }); }}>{copiedHash ? <CheckIcon size={12} className="copied-check" /> : <Copy size={12} />}</button></dd></div>
            <div><dt>Integrity</dt><dd><span className={`qa-pill tone-${inspectTask?.state === 'completed' ? 'green' : 'slate'}`}>{inspectTask?.state === 'completed' ? 'Verified copy' : 'Pending'}</span></dd></div>
            <div><dt>C2PA</dt><dd><span className="qa-pill tone-slate">{credTask?.observation?.summary?.toLowerCase().includes('valid') ? 'Valid' : 'Not found'}</span></dd></div>
          </dl>}
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2>Evidence Actions</h2></div>
          <div className="cr-actions-2col">
            <button type="button" className="secondary small" onClick={() => setInspectTab('metadata')}><FileText size={13} /> View Metadata</button>
            <button type="button" className="secondary small" onClick={() => setInspectTab('frames')}><Images size={13} /> Frame Analysis</button>
            <button type="button" className="secondary small" onClick={() => { if (currentEv) void navigator.clipboard.writeText(currentEv.sha256).then(() => onNotify('Copied full SHA-256 digest.')); }}><Hash size={13} /> Copy Hash</button>
            <button type="button" className="secondary small" disabled={busy} onClick={() => void onValidateSidecar()}><ShieldCheck size={13} /> Verify C2PA</button>
            <button type="button" className="secondary small" onClick={() => setInspectTab('regions')}><Target size={13} /> Region Analysis</button>
            <button type="button" className="secondary small" onClick={() => setInspectTab('annotations')}><MessageSquare size={13} /> Add Annotation</button>
          </div>
        </section>
      </div>

      <div className="cr-col-center">
        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2>{currentEv?.name || 'Media Viewer'}</h2>
            <div className="actions">
              <button type="button" className={`secondary small${showOverlay ? ' cr-toggle-on' : ''}`} onClick={() => setShowOverlay(v => !v)}><Target size={13} /> Regions {showOverlay ? 'On' : 'Off'}</button>
              {evKind === 'video' && isHtml5Video && (
                <select aria-label="Playback speed" className="cr-mini-select" value={playbackRate} onChange={e => setPlaybackRate(Number(e.target.value))}>
                  <option value={0.5}>0.5x</option><option value={1}>1.0x</option><option value={1.5}>1.5x</option><option value={2}>2.0x</option>
                </select>
              )}
              <button type="button" className="icon ghost" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(1, z - 0.25))}><ZoomOut size={14} /></button>
              <button type="button" className="icon ghost" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(2.5, z + 0.25))}><ZoomIn size={14} /></button>
            </div>
          </div>

          <div className="cr-stage">
            {currentEv ? (
              evKind === 'video' && isHtml5Video && selectedKfIdx == null ? (
                <div className="cr-media-wrap">
                  <video ref={videoRef} key={mediaUrl} controls src={mediaUrl} poster={previewSrc} className="cw-media-player" />
                  {showOverlay && regions.map(r => (
                    <div key={r.id} className="cw-region-box" style={{ left: `${r.box[0] * 100}%`, top: `${r.box[1] * 100}%`, width: `${r.box[2] * 100}%`, height: `${r.box[3] * 100}%` }}>
                      <span>{r.label} ({(r.score * 100).toFixed(1)}%)</span>
                    </div>
                  ))}
                </div>
              ) : evKind === 'audio' ? (
                <div className="cw-audio-stage">{previewSrc && <img src={previewSrc} alt="" className="cw-wave-img" />}<audio key={mediaUrl} controls src={mediaUrl} className="cw-audio-bar" /></div>
              ) : (showOverlay && overlaySrc && selectedKfIdx == null) || previewSrc ? (
                <div className="cw-annotated-wrap">
                  <img src={showOverlay && overlaySrc && selectedKfIdx == null ? overlaySrc : previewSrc} alt={currentEv.name} style={{ transform: `scale(${zoom})` }} />
                  {showOverlay && regions.map(r => (
                    <div key={r.id} className="cw-region-box" style={{ left: `${r.box[0] * 100}%`, top: `${r.box[1] * 100}%`, width: `${r.box[2] * 100}%`, height: `${r.box[3] * 100}%` }}>
                      <span>{r.label} ({(r.score * 100).toFixed(1)}%)</span>
                    </div>
                  ))}
                </div>
              ) : <MediaIcon kind={evKind} size={42} />
            ) : <p>No evidence item selected.</p>}
          </div>

          <div className="cr-kf-box">
            <div className="cr-kf-head">
              <b>Timeline &amp; Keyframes</b>
              <div className="cw-tl-legend">
                <span><i className="leg-red" /> Manipulation</span>
                <span><i className="leg-amber" /> Caution / Inconsistency</span>
                <span><i className="leg-green" /> Clear</span>
                {selectedKfIdx != null && <button type="button" className="text-button" onClick={() => setSelectedKfIdx(null)}>Reset view</button>}
              </div>
            </div>
            {segments.length > 0 && <div className="cw-timeline-bars">
              {segments.map(s => (
                <button key={s.index} type="button" className={`cw-tl-seg seg-${s.status}`} title={`${s.label}: ${(s.score * 100).toFixed(1)}%`} onClick={() => { if (currentEv?.keyFrames?.[s.index]) setSelectedKfIdx(s.index); }}>
                  <i style={{ height: `${Math.max(24, Math.round(s.score * 100))}%` }} />
                </button>
              ))}
            </div>}
            {!!currentEv?.keyFrames?.length && <div className="cw-kf-strip">
              {currentEv.keyFrames.map((kf, idx) => (
                <KFrameButton key={kf.artifact.id} api={api} caseId={caseRecord.id} artifact={kf.artifact} label={`${kf.timeSec.toFixed(2)}s`} active={selectedKfIdx === idx} onClick={() => setSelectedKfIdx(idx)} />
              ))}
            </div>}
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cr-mini-tabs">
            {([
              ['details', 'Analysis Details'],
              ['models', 'Model Results'],
              ['visuals', 'Forensic Visuals'],
              ['metadata', 'Metadata'],
              ['observations', 'Observations'],
            ] as const).map(([k, lbl]) => (
              <button key={k} type="button" className={`cr-mini-tab${miniTab === k ? ' active' : ''}`} onClick={() => setMiniTab(k)}>{lbl}</button>
            ))}
          </div>

          {miniTab === 'details' && <div className="cr-mini-details-grid">
            {overlayEntry && <MiniVisualCard api={api} caseId={caseRecord.id} artifact={overlayEntry.artifact} label="Detection Overlay / Heatmap" onClick={() => jumpToTarget('layers', overlayEntry.task.check)} />}
            {diffEntry && <MiniVisualCard api={api} caseId={caseRecord.id} artifact={diffEntry.artifact} label="Frame Difference / Residual" onClick={() => jumpToTarget('layers', diffEntry.task.check)} />}
            {currentEv?.preview && !overlayEntry && <MiniVisualCard api={api} caseId={caseRecord.id} artifact={currentEv.preview} label="Preserved Preview" onClick={() => jumpToTarget('metadata')} />}
            <div className="cr-mini-chart-card" onClick={() => setInspectTab('frames')}>
              <ConsistencySvg segments={segments} height={74} />
              <small>Temporal Consistency ({segments.length} points)</small>
            </div>
          </div>}

          {miniTab === 'models' && <div className="cr-mini-models">
            {modelTasks.map(t => <div key={t.id} className="cr-mini-model-row"><b>{techniques[t.check].name}</b><StatusPill value={t.state} /><b>{t.observation?.score != null ? `${(t.observation.score * 100).toFixed(1)}%` : '—'}</b></div>)}
            {!modelTasks.length && <p className="cw-muted-p">No neural model scores executed for this evidence item.</p>}
          </div>}

          {miniTab === 'visuals' && <div className="cr-mini-details-grid">
            {layerArtifacts.slice(0, 4).map(x => <MiniVisualCard key={x.artifact.id} api={api} caseId={caseRecord.id} artifact={x.artifact} label={x.artifact.name} onClick={() => setInspectTab('layers')} />)}
            {!layerArtifacts.length && <p className="cw-muted-p">No generated heatmap or residual layers yet.</p>}
          </div>}

          {miniTab === 'metadata' && currentEv && <dl className="qa-meta-list compact">
            <div><dt>Full SHA-256</dt><dd><code>{currentEv.sha256}</code></dd></div>
            <div><dt>Geometry / Codec</dt><dd>{currentEv.width} × {currentEv.height} · {currentEv.codec || currentEv.format}</dd></div>
            <div><dt>Acquired</dt><dd>{dates.format(new Date(currentEv.importedAt))}</dd></div>
          </dl>}

          {miniTab === 'observations' && <div className="cw-notes-mini-list">
            {(run?.reviews || []).slice(0, 4).map(r => <blockquote key={r.id} className="qa-note-quote"><p>{r.note}</p><small>{dates.format(new Date(r.at))}</small></blockquote>)}
            {!(run?.reviews.length) && <p className="cw-muted-p">No task observations recorded yet. Switch to Annotations to add examiner notes.</p>}
          </div>}
        </section>
      </div>

      <div className="cr-col-right">
        <section className="panel cw-card">
          <div className="cw-card-head">
            <h2>Forensic Findings</h2>
            <span className={`qa-pill tone-${isManipulated ? 'rose' : run ? 'green' : 'slate'}`}>{isManipulated ? 'Signal Flagged' : run ? (reviewStatus === 'reviewed' ? 'Clear · Reviewed' : 'Not Flagged') : 'Pending'}</span>
          </div>
          <div className={`cr-score-summary tone-${isManipulated ? 'rose' : 'green'}`}>
            <div><small>Confidence Score</small><strong>{primaryPct != null ? `${primaryPct}%` : '—'}</strong></div>
            <div><small>Verdict</small><b>{!run ? 'Pending Analysis' : isManipulated ? `Signal Flagged (${evKind})` : 'No Whole-Frame Tampering Flagged'}</b><p>{synTask?.observation?.summary || physTask?.observation?.summary || 'Screening signals recorded.'}</p></div>
          </div>
          <div className="cr-breakdown-list">
            <small className="cr-sub-kicker">Detection Breakdown</small>
            {scoreMap.map(row => (
              <div key={row.label} className="cr-bd-row">
                <span>{row.label}</span>
                <div className="progress-track"><span className={`progress-fill fill-${row.score != null && row.score >= 0.5 && row.check !== 'inspect' && row.check !== 'credentials' ? 'rose' : row.score === 1 ? 'green' : 'blue'}`} style={{ width: `${row.score != null ? Math.min(100, Math.round(row.score * 100)) : 8}%` }} /></div>
                <b>{row.check === 'inspect' || row.check === 'credentials' ? row.statusText : row.score != null ? `${(row.score * 100).toFixed(1)}%` : row.statusText}</b>
              </div>
            ))}
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2>Examiner Disposition</h2></div>
          <div className="cr-disp-pills" role="radiogroup" aria-label="Examiner disposition">
            {([
              ['not_reviewed', 'Not reviewed'],
              ['confirm', 'Confirm'],
              ['reject', 'Reject'],
              ['inconclusive', 'Inconclusive'],
              ['needs_examination', 'Needs further examination'],
            ] as const).map(([val, lbl]) => (
              <button key={val} type="button" role="radio" aria-checked={disposition === val} className={`cr-disp-opt${disposition === val ? ' active' : ''}`} onClick={() => setDisposition(val)}>
                <i className="wiz-radio-dot">{disposition === val && <CheckIcon size={10} strokeWidth={3} />}</i>
                <span>{lbl}</span>
              </button>
            ))}
          </div>
          <textarea rows={2} value={dispositionNote} onChange={e => setDispositionNote(e.target.value)} placeholder="Add examiner disposition rationale..." className="cr-disp-textarea" />
          <div className="actions">
            <button type="button" className="secondary small" disabled={busy} onClick={() => void saveReportState('draft')}>Save Draft</button>
            <button type="button" className="primary small" disabled={busy} onClick={() => void saveReportState('reviewed')}>Confirm &amp; Mark Reviewed</button>
          </div>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2>Linked Evidence</h2></div>
          <div className="cr-links-list">
            <button type="button" className="cr-link-row" onClick={() => setInspectTab('regions')}><span><ScanFace size={14} /> <b>#F-01</b> Face &amp; Region Analysis ({regions.length})</span><ArrowUpRight size={13} /></button>
            <button type="button" className="cr-link-row" onClick={() => setInspectTab('frames')}><span><Activity size={14} /> <b>#F-02</b> Temporal Consistency ({segments.length})</span><ArrowUpRight size={13} /></button>
            <button type="button" className="cr-link-row" onClick={() => setInspectTab('ai-traces')}><span><Cpu size={14} /> <b>#F-03</b> Neural Synthesis Blends ({modelTasks.length})</span><ArrowUpRight size={13} /></button>
          </div>
        </section>
      </div>
    </div>}

    {mode === 'inspection' && inspectTab === 'frames' && <div className="cr-single-tab-stack">
      <div className="cr-2col-grid">
        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Activity size={16} /> Temporal Consistency &amp; Signal Curve</h2><span className="count">{segments.length} samples</span></div>
          <ConsistencySvg segments={segments} height={140} />
          <p className="cw-muted-p">{physTask?.observation?.detail || 'Normalized anomaly signal across sampled frames/segments. Red points cross the 0.50 screening threshold.'}</p>
        </section>

        <section className="panel cw-card">
          <div className="cw-card-head"><h2><Video size={16} /> Stream &amp; Frame Telemetry</h2></div>
          {currentEv && <dl className="qa-meta-list compact">
            <div><dt>Media Type</dt><dd>{evKind.toUpperCase()} ({currentEv.codec || currentEv.format})</dd></div>
            <div><dt>Resolution</dt><dd>{currentEv.width} × {currentEv.height}</dd></div>
            <div><dt>Frame Rate (FPS)</dt><dd>{currentEv.fps ?? 'Still frame'}</dd></div>
            <div><dt>Total Frames</dt><dd>{currentEv.frameCount ?? 1}</dd></div>
            <div><dt>Duration</dt><dd>{formatDuration(currentEv.durationSec)}</dd></div>
            <div><dt>Sampled Keyframes</dt><dd>{currentEv.keyFrames?.length || segments.length}</dd></div>
          </dl>}
        </section>
      </div>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2>Keyframe &amp; Segment Score Table</h2></div>
        {segments.length ? <div className="table-scroll"><table className="history-table">
          <thead><tr><th>Index</th><th>Timestamp / Check</th><th>Signal Score</th><th>Classification</th><th>Action</th></tr></thead>
          <tbody>{segments.map(seg => (
            <tr key={seg.index}><td>#{seg.index + 1}</td><td><b>{seg.label}</b></td><td><b>{(seg.score * 100).toFixed(1)}%</b></td><td><span className={`qa-pill tone-${seg.status === 'flagged' ? 'rose' : seg.status === 'caution' ? 'amber' : 'green'}`}>{seg.status}</span></td><td>{currentEv?.keyFrames?.[seg.index] ? <button type="button" className="secondary small" onClick={() => { setSelectedKfIdx(seg.index); setInspectTab('viewer'); }}>Inspect Frame</button> : '—'}</td></tr>
          ))}</tbody>
        </table></div> : <p className="cw-muted-p">No segment scores recorded for this evidence item.</p>}
      </section>
    </div>}

    {mode === 'inspection' && inspectTab === 'regions' && <div className="cr-2col-grid">
      <section className="panel cw-card">
        <div className="cw-card-head"><h2><Target size={16} /> Localized Bounding Boxes ({regions.length})</h2></div>
        <div className="cr-stage">
          {previewSrc || overlaySrc ? <div className="cw-annotated-wrap">
            <img src={overlaySrc || previewSrc} alt={currentEv?.name || ''} />
            {regions.map(r => (
              <div key={r.id} className="cw-region-box" style={{ left: `${r.box[0] * 100}%`, top: `${r.box[1] * 100}%`, width: `${r.box[2] * 100}%`, height: `${r.box[3] * 100}%` }}>
                <span>{r.label} · {(r.score * 100).toFixed(1)}%</span>
              </div>
            ))}
          </div> : <p>No preview available.</p>}
        </div>
      </section>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2>ROI &amp; Face Crop Breakdown</h2></div>
        {regions.length ? <div className="cr-regions-cards">
          {regions.map(r => (
            <div key={r.id} className="cr-region-item">
              <div><b>{r.label}</b><small>Box [{r.box.map(v => `${Math.round(v * 100)}%`).join(', ')}]</small></div>
              <span className={`qa-pill tone-${r.score >= 0.5 ? 'rose' : 'green'}`}>{(r.score * 100).toFixed(1)}%</span>
            </div>
          ))}
        </div> : <p className="cw-muted-p">No localized face proposals or anomaly bounding boxes detected in this run.</p>}
      </section>
    </div>}

    {mode === 'inspection' && inspectTab === 'layers' && <section className="panel cw-card">
      <div className="cw-card-head">
        <h2><Layers size={16} /> Forensic Diagnostic Layers ({layerArtifacts.length})</h2>
        <div className="cr-layer-blend"><label htmlFor="cr-blend-range">Overlay Opacity {blendAlpha}%</label><input id="cr-blend-range" type="range" min={10} max={100} value={blendAlpha} onChange={e => setBlendAlpha(Number(e.target.value))} /></div>
      </div>
      {layerArtifacts.length ? <>
        <div className="cw-map-pills-bar">
          {layerArtifacts.map((entry, idx) => (
            <button key={entry.artifact.id} type="button" className={`cw-map-pill${idx === selectedLayerIdx ? ' active' : ''}`} onClick={() => setSelectedLayerIdx(idx)}>
              {techniques[entry.task.check].name} · {entry.artifact.name}
            </button>
          ))}
        </div>
        <div className="cw-tamper-pair">
          <figure className="cw-map-fig"><figcaption>Original / Reference Frame</figcaption>{previewSrc ? <img src={previewSrc} alt="" /> : <MediaIcon kind={evKind} size={28} />}</figure>
          <figure className="cw-map-fig"><figcaption>{activeLayerEntry ? techniques[activeLayerEntry.task.check].name : 'Diagnostic Layer'}</figcaption>{activeLayerSrc ? <img src={activeLayerSrc} alt="Forensic diagnostic map" style={{ opacity: blendAlpha / 100 }} /> : <LoaderCircle size={20} />}</figure>
        </div>
        {activeLayerEntry?.task.observation?.detail && <div className="qa-coverage-note"><Info size={14} /><span>{activeLayerEntry.task.observation.detail}</span></div>}
      </> : <p className="cw-muted-p">No diagnostic heatmaps, FFT spectra, optical-flow, or residual layers generated yet.</p>}
    </section>}

    {mode === 'inspection' && inspectTab === 'comparison' && <section className="panel cw-card">
      <div className="cw-card-head">
        <h2><SplitSquareHorizontal size={16} /> Reference Alignment &amp; Visual Comparison</h2>
        <div className="actions">
          <select aria-label="Select reference copy" className="cr-mini-select" value={currentRef?.id || ''} onChange={e => setReferenceId(e.target.value)}>
            <option value="">Select reference…</option>
            {references.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <button type="button" className="secondary small" disabled={busy} onClick={() => onAddEvidence('reference')}><Plus size={13} /> Add Reference</button>
        </div>
      </div>
      {currentRef && refPreviewSrc && previewSrc ? <>
        <div className="cr-stage">
          <div className="cw-compare-box">
            <img src={previewSrc} alt={currentEv?.name || ''} />
            <img src={refPreviewSrc} alt="Reference copy" style={{ clipPath: `inset(0 ${100 - splitReveal}% 0 0)` }} className="cw-compare-ref" />
            <div className="cw-split-rule" style={{ left: `${splitReveal}%` }} />
          </div>
        </div>
        <div className="cw-compare-slider"><label htmlFor="cr-comp-rng">Swipe reveal ({splitReveal}%)</label><input id="cr-comp-rng" type="range" min={0} max={100} value={splitReveal} onChange={e => setSplitReveal(Number(e.target.value))} /></div>
        {compTask ? <div className="qa-coverage-note"><Info size={14} /><span>{compTask.observation?.summary || compTask.reason || displayState(compTask.state)}{compTask.observation?.detail ? ` · ${compTask.observation.detail}` : ''}</span></div>
          : <div className="qa-coverage-note"><Info size={14} /><span>Comparing {currentEv?.name} (left base) against reference {currentRef.name} (reveal overlay). Run analysis with this reference selected to compute pixel SSIM alignment.</span></div>}
      </> : <p className="cw-muted-p">Add and select a trusted Reference copy above to inspect affine SIFT alignment and pixel differences.</p>}
    </section>}

    {mode === 'inspection' && inspectTab === 'metadata' && <div className="cr-2col-grid">
      <section className="panel cw-card">
        <div className="cw-card-head"><h2><FileText size={16} /> Container, Stream &amp; EXIF Telemetry</h2></div>
        {currentEv && <dl className="qa-meta-list">
          <div><dt>Filename</dt><dd>{currentEv.name}</dd></div>
          <div><dt>Media Kind / Codec</dt><dd>{evKind.toUpperCase()} / {currentEv.codec || currentEv.format}</dd></div>
          <div><dt>File Size</dt><dd>{formatSize(currentEv.size)}</dd></div>
          <div><dt>Dimensions</dt><dd>{currentEv.width} × {currentEv.height}</dd></div>
          {currentEv.durationSec != null && <div><dt>Duration / FPS</dt><dd>{formatDuration(currentEv.durationSec)} ({currentEv.fps || '—'} fps)</dd></div>}
          {currentEv.sampleRate != null && <div><dt>Audio Sample Rate</dt><dd>{currentEv.sampleRate} Hz ({currentEv.channels || 1} channels)</dd></div>}
          {currentEv.pageCount != null && <div><dt>Estimated Pages</dt><dd>{currentEv.pageCount}</dd></div>}
          <div><dt>Imported At</dt><dd>{dates.format(new Date(currentEv.importedAt))}</dd></div>
        </dl>}
        {currentEv && <div className="qa-rpt-hash-box"><small>Preserved SHA-256 Digest</small><code className="full-hash">{currentEv.sha256}</code></div>}
      </section>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2><ShieldCheck size={16} /> Provenance &amp; C2PA Audit</h2><button type="button" className="secondary small" disabled={busy} onClick={() => void onValidateSidecar()}>Validate .c2pa Sidecar</button></div>
        <div className="qa-cred-box"><ShieldCheck size={16} /><p>{credTask?.observation?.summary || credTask?.reason || 'No C2PA credentials verified in run.'}</p></div>
        {credTask?.observation?.metadata && <dl className="qa-meta-list" style={{ marginTop: 8 }}>
          <div><dt>Manifest Presence</dt><dd>{credTask.observation.metadata.manifestPresent ? 'Present' : 'Absent'}</dd></div>
          <div><dt>Signature</dt><dd>{String(credTask.observation.metadata.signatureStatus || '—')}</dd></div>
          <div><dt>Asset Binding</dt><dd>{String(credTask.observation.metadata.assetBindingStatus || '—')}</dd></div>
          <div><dt>Signer Trust</dt><dd>{String(credTask.observation.metadata.signerTrustStatus || '—')}</dd></div>
          <div><dt>Trust Policy</dt><dd>{String(credTask.observation.metadata.trustPolicy || 'SDK default')}</dd></div>
          {typeof credTask.observation.metadata.generatorSummary === 'string' && credTask.observation.metadata.generatorSummary && <div><dt>Generator Signals</dt><dd>{credTask.observation.metadata.generatorSummary}</dd></div>}
        </dl>}
        {credTask?.observation?.detail && <p className="cw-muted-p">{credTask.observation.detail}</p>}
        {sidecars.map(sc => <details key={sc.id} className="qa-tech-details"><summary>{sc.result.summary} · {dates.format(new Date(sc.at))}</summary><pre className="qa-code-block">{JSON.stringify(sc.result, null, 2)}</pre></details>)}
      </section>
    </div>}

    {mode === 'inspection' && inspectTab === 'ai-traces' && <div className="cr-single-tab-stack">
      <section className="panel cw-card">
        <div className="cw-card-head"><h2><Cpu size={16} /> Synthesis Blends &amp; Neural Traces</h2><span className="count">{modelTasks.length} detectors</span></div>
        {synTask?.observation?.blends?.map(b => (
          <div key={b.id} className="qa-blend-card">
            <div className="qa-blend-head"><b>{b.id} · {b.label}</b><strong>{b.score != null ? `${(b.score * 100).toFixed(1)}% (${b.score.toFixed(3)})` : 'Unavailable'}</strong></div>
            <div className="qa-blend-inputs">
              {b.inputs.map(inp => <div key={inp.check} className="qa-blend-input-row"><span>{techniques[inp.check].name}</span><span className="qa-meta-chip">{(inp.weight * 100).toFixed(1)}%</span><b>{inp.score != null ? inp.score.toFixed(3) : (inp.state ? displayState(inp.state) : '—')}</b></div>)}
            </div>
          </div>
        ))}
        <div className="cw-models-cards">
          {modelTasks.map(t => (
            <div key={t.id} className="cw-model-card">
              <div className="cw-model-card-top"><b>{techniques[t.check].name}</b><StatusPill value={t.state} /></div>
              <strong>{t.observation?.score != null ? `${(t.observation.score * 100).toFixed(1)}%` : '—'}</strong>
              <small>{t.observation?.semantics || t.reason || techniques[t.check].scope}</small>
              {typeof t.observation?.metadata?.device === 'string' && <span className="qa-meta-chip">Device: {t.observation.metadata.device}</span>}
              {typeof t.observation?.metadata?.jpegScore === 'number' && <span className="qa-meta-chip">JPEG-75: {(t.observation.metadata.jpegScore * 100).toFixed(1)}%</span>}
            </div>
          ))}
        </div>
      </section>
    </div>}

    {mode === 'inspection' && inspectTab === 'annotations' && <div className="cr-2col-grid">
      <section className="panel cw-card">
        <div className="cw-card-head"><h2><MessageSquare size={16} /> Case &amp; Examiner Notes</h2></div>
        <form className="cw-note-form" onSubmit={async e => { e.preventDefault(); await onAddCaseNote(caseNoteText); setCaseNoteText(''); }}>
          <textarea rows={3} value={caseNoteText} onChange={e => setCaseNoteText(e.target.value)} placeholder="Add official case observation for the final examination report..." />
          <div className="actions"><button type="submit" className="primary small" disabled={!caseNoteText.trim() || busy}>Save Case Note</button></div>
        </form>
        {synTask && run && <form className="cw-note-form" onSubmit={async e => { e.preventDefault(); await onReviewTask(synTask.id, examinerNote); setExaminerNote(''); }}>
          <textarea rows={2} value={examinerNote} onChange={e => setExaminerNote(e.target.value)} placeholder="Add check-level note on synthesis/verdict..." />
          <div className="actions"><button type="submit" className="secondary small" disabled={!examinerNote.trim() || busy}>Attach Check Note</button></div>
        </form>}
        <div className="cw-notes-mini-list">
          {(caseRecord.notes || []).slice().reverse().map(n => <blockquote key={n.id} className="qa-note-quote"><p>{n.text}</p><small>{n.author} · {dates.format(new Date(n.at))}</small></blockquote>)}
          {(run?.reviews || []).map(r => <blockquote key={r.id} className="qa-note-quote"><p>{r.note}</p><small>Check Review · {dates.format(new Date(r.at))}</small></blockquote>)}
        </div>
      </section>

      <section className="panel cw-card">
        <div className="cw-card-head"><h2><Search size={16} /> Corroborating Online Sources</h2></div>
        <div className="actions">
          <input className="cw-inline-input" placeholder="Search claim / terms..." value={query} onChange={e => setQuery(e.target.value)} />
          <button type="button" className="secondary small" disabled={busy || !query.trim()} onClick={() => void onPrepareSearch('text')}>Prepare Search</button>
        </div>
        {prepared && <div className="search-consent">
          <b>Consent check · {prepared.provider}</b>
          <p>{prepared.destination} · {prepared.payload}</p>
          <div className="actions"><button type="button" className="secondary small" onClick={() => void onCancelSearch(prepared.id)}>Cancel</button><button type="button" className="primary small" disabled={busy} onClick={() => void onSubmitSearch(prepared.id)}>Submit Search</button></div>
        </div>}
        <div className="actions">
          <input className="cw-inline-input" placeholder="https://source-url..." value={manualUrl} onChange={e => setManualUrl(e.target.value)} />
          <input className="cw-inline-input" placeholder="Source note" value={manualNote} onChange={e => setManualNote(e.target.value)} />
          <button type="button" className="secondary small" disabled={busy || !manualUrl} onClick={() => void onAddManualSource()}>Add Link</button>
        </div>
        {sourceResults.map((res, idx) => <div key={res.at + idx} className="cw-src-list">
          <b>{res.provider}</b>
          {res.candidates.map(c => <div key={c.url} className="cw-src-row"><div><b>{c.title}</b><small>{c.url}</small></div><div className="actions"><button type="button" className="secondary small" onClick={() => void onOpenSource(c.url)}>Open</button><button type="button" className="secondary small" disabled={!currentRef || !res.id || busy} onClick={() => res.id && void onLinkSource(res.id, c.url)}>Link Ref</button></div></div>)}
        </div>)}
      </section>
    </div>}
  </div>;
}
