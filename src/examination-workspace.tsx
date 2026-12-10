import { useEffect, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowRight, Check as CheckIcon, Copy, Download, FileAudio,
  FileCheck, FileImage, FileText, FolderPlus, LoaderCircle, Plus, RotateCcw, ScanLine,
  Search, ShieldCheck, SplitSquareHorizontal, Upload, Video, Zap
} from 'lucide-react';
import { AudioResults } from './audio-results';
import { CredentialDetails } from './credential-details';
import { EvidenceInspector } from './evidence-inspector';
import { assessImage } from './examination';
import { ImageFindings } from './image-findings';
import { MatrixPulse } from './matrix-loader';
import { imageFinding } from './image-routing';
import { techniques } from './analysis-catalog';
import {
  checkLabels,
  type Artifact,
  type CaseRecord,
  type Evidence,
  type Face,
  type PreparedSearch,
  type Run,
  type SearchKind,
  type SearchProvider,
  type SearchResult,
  type SidecarCheck,
  type Task,
  type WorkspaceAPI,
} from './contracts';
import './examination-workspace.css';

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;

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

export interface InspectExhibitState {
  task: Task;
  artifact?: Artifact;
  face?: Face;
}

export function normalizeInspectExhibit(finding: unknown, tasks: Task[]): InspectExhibitState | undefined {
  if (!finding || typeof finding !== 'object') return undefined;
  const f = finding as Record<string, unknown>;
  const taskObj =
    (f.task && typeof f.task === 'object' ? (f.task as Task) : undefined) ||
    (typeof f.taskId === 'string' ? tasks.find(t => t.id === f.taskId) : undefined) ||
    (typeof f.check === 'string' ? tasks.find(t => t.check === f.check) : undefined) ||
    (typeof f.id === 'string' ? tasks.find(t => t.id === f.id) : undefined);
  if (!taskObj) return undefined;
  const artifactObj =
    (f.artifact && typeof f.artifact === 'object' ? (f.artifact as Artifact) : undefined) ||
    (typeof f.artifactId === 'string'
      ? taskObj.observation?.artifacts?.find(a => a.id === f.artifactId) ||
        tasks.flatMap(t => t.observation?.artifacts || []).find(a => a.id === f.artifactId)
      : undefined);
  const faceObj =
    (f.face && typeof f.face === 'object' ? (f.face as Face) : undefined) ||
    (typeof f.regionId === 'string'
      ? taskObj.observation?.faces?.find(face => face.id === f.regionId) ||
        tasks.flatMap(t => t.observation?.faces || []).find(face => face.id === f.regionId)
      : undefined);
  return { task: taskObj, artifact: artifactObj, face: faceObj };
}

export interface NormalizedAssessment {
  title: string;
  summary: string;
  tone: 'slate' | 'amber' | 'rose' | 'blue';
  flagged: boolean;
  inconclusive: boolean;
  score?: number;
}

export function readImageAssessment(
  assessment: unknown,
  fallbackTasks: Task[],
  sceneReleased?: boolean,
): NormalizedAssessment {
  const fallback = imageFinding(fallbackTasks, sceneReleased);
  if (!assessment || typeof assessment !== 'object') {
    return {
      title: fallback.title,
      summary: fallback.summary,
      tone: fallback.tone === 'amber' ? 'amber' : 'slate',
      flagged: fallback.title === 'Review suggested',
      inconclusive: fallback.title === 'Inconclusive',
    };
  }
  const obj = assessment as Record<string, unknown>;
  const rawTitle = [obj.title, obj.headline, obj.label, obj.statusLabel].find(
    v => typeof v === 'string' && v.trim(),
  ) as string | undefined;
  const rawSummary = [obj.summary, obj.rationale, obj.reason, obj.detail].find(
    v => typeof v === 'string' && v.trim(),
  ) as string | undefined;
  const rawTone = [obj.tone, obj.severity].find(v => typeof v === 'string') as string | undefined;
  const rawScore = typeof obj.score === 'number' && Number.isFinite(obj.score) ? obj.score : undefined;
  const statusStr =
    typeof obj.outcome === 'string'
      ? obj.outcome
      : typeof obj.status === 'string'
        ? obj.status
        : typeof obj.verdict === 'string'
          ? obj.verdict
          : '';
  const flagged = Boolean(
    obj.flagged === true ||
      obj.reviewSuggested === true ||
      statusStr === 'flagged' ||
      statusStr === 'review_suggested' ||
      rawTitle === 'Review suggested',
  );
  const inconclusive = Boolean(
    !flagged && (statusStr === 'inconclusive' || statusStr === 'partial' || rawTitle === 'Inconclusive'),
  );
  const tone: 'slate' | 'amber' | 'rose' | 'blue' =
    rawTone === 'rose' || rawTone === 'red'
      ? 'rose'
      : rawTone === 'amber' || rawTone === 'yellow'
        ? 'amber'
        : rawTone === 'blue' || statusStr === 'running'
          ? 'blue'
          : rawTone === 'green' || statusStr === 'clear'
            ? 'slate'
            : flagged || inconclusive
              ? 'amber'
              : 'slate';
  return {
    title: rawTitle || fallback.title,
    summary: rawSummary || fallback.summary,
    tone,
    flagged,
    inconclusive,
    score: rawScore,
  };
}

function mediaKindOf(ev?: Evidence): 'image' | 'video' | 'audio' | 'document' {
  if (!ev) return 'image';
  if (ev.mediaKind) return ev.mediaKind;
  const low = ev.name.toLowerCase();
  if (/\.(mp4|mov|avi|mkv|webm)$/i.test(low)) return 'video';
  if (/\.(wav|mp3|flac|ogg|m4a)$/i.test(low)) return 'audio';
  if (/\.(pdf|docx|txt|md)$/i.test(low)) return 'document';
  return 'image';
}

function StatusChip({ value }: { value: string }) {
  return (
    <span className={`status status-${value}`}>
      {value === 'completed' || value === 'complete' ? (
        <CheckIcon size={12} strokeWidth={2.6} aria-hidden="true" />
      ) : value === 'running' || value === 'queued' ? (
        <LoaderCircle size={12} className="spin" aria-hidden="true" />
      ) : (
        <AlertTriangle size={12} aria-hidden="true" />
      )}
      <span>{displayState(value)}</span>
    </span>
  );
}

function QuickThumb({ api, caseId, evidence }: { api: WorkspaceAPI; caseId?: string; evidence?: Evidence }) {
  const [src, setSrc] = useState<string>();
  const artifactId = evidence?.preview?.id;
  useEffect(() => {
    if (!caseId || !artifactId) {
      setSrc(undefined);
      return;
    }
    let live = true;
    api.preview(caseId, artifactId).then(img => {
      if (live) setSrc(img);
    }, () => {});
    return () => {
      live = false;
    };
  }, [api, caseId, artifactId]);
  const kind = mediaKindOf(evidence);
  return (
    <span className="run-thumb">
      {src ? (
        <img src={src} alt="" />
      ) : kind === 'audio' ? (
        <FileAudio size={18} />
      ) : kind === 'video' ? (
        <Video size={18} />
      ) : kind === 'document' ? (
        <FileText size={18} />
      ) : (
        <FileImage size={18} />
      )}
      {evidence?.format && <span className="run-thumb-badge">{evidence.format.toUpperCase()}</span>}
    </span>
  );
}

export function ExaminationWorkspaceView({
  api,
  caseRecord,
  run,
  evidence,
  tasks,
  references,
  reference,
  setReferenceId,
  active,
  credential,
  sidecars,
  sourceResults,
  query,
  setQuery,
  prepared,
  manualUrl,
  setManualUrl,
  manualNote,
  setManualNote,
  busy,
  running,
  quickRuns,
  records,
  initialArtifactId,
  onChooseFile,
  onRerun,
  onCancel,
  onOpenCase,
  onOpenReport,
  onExport,
  onSelectTask,
  onRunUpdated,
  onAddReference,
  onAnalyzeWithReference,
  onValidateSidecar,
  onPrepareSearch,
  onSubmitSearch,
  onCancelSearch,
  onOpenSource,
  onAddManualSource,
  onLinkSource,
  onOpenQuickResult,
  onViewAllReports,
  onNotify,
}: {
  api: WorkspaceAPI;
  caseRecord?: CaseRecord;
  run?: Run;
  evidence?: Evidence;
  tasks: Task[];
  references: Evidence[];
  reference?: Evidence;
  setReferenceId: (id: string) => void;
  active?: Task;
  credential?: Task;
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
  running: boolean;
  quickRuns: Run[];
  records: CaseRecord[];
  initialArtifactId?: string;
  onChooseFile: () => void;
  onRerun: () => void;
  onCancel: () => void;
  onOpenCase: () => void;
  onOpenReport: (record: CaseRecord, item: Run) => void;
  onExport: () => void;
  onSelectTask: (task: Task) => void;
  onRunUpdated: (run: Run) => void;
  onAddReference: () => void;
  onAnalyzeWithReference: (refId?: string) => void;
  onValidateSidecar: () => Promise<void>;
  onPrepareSearch: (kind: SearchKind, options?: { provider?: SearchProvider; gl?: string; hl?: string; num?: number }) => Promise<void>;
  onSubmitSearch: (id: string) => Promise<void>;
  onCancelSearch: (id: string) => Promise<void>;
  onOpenSource: (url: string) => Promise<void>;
  onAddManualSource: () => Promise<void>;
  onLinkSource: (searchId: string, url: string) => Promise<void>;
  onOpenQuickResult: (record: CaseRecord, item: Run) => void;
  onViewAllReports: () => void;
  onNotify: (msg: { text: string; bad?: boolean }) => void;
}) {
  const quickAudio = useRef<HTMLAudioElement>(null);
  const [inspectedExhibit, setInspectedExhibit] = useState<InspectExhibitState | undefined>();
  const [copiedSha, setCopiedSha] = useState(false);
  const [searchProvider, setSearchProvider] = useState<'serper' | 'brave'>('serper');
  const [searchMode, setSearchMode] = useState<'text' | 'news'>('text');
  const [searchGl, setSearchGl] = useState('us');
  const [searchHl, setSearchHl] = useState('en');
  const [nonImgPreviewSrc, setNonImgPreviewSrc] = useState<string>();

  useEffect(() => {
    const previewId = caseRecord?.id && evidence?.preview?.id;
    const kind = mediaKindOf(evidence);
    if (!caseRecord?.id || !previewId || kind === 'image' || kind === 'audio') {
      setNonImgPreviewSrc(undefined);
      return;
    }
    let live = true;
    api.preview(caseRecord.id, previewId).then(img => {
      if (live) setNonImgPreviewSrc(img);
    }, () => {
      if (live) setNonImgPreviewSrc(undefined);
    });
    return () => {
      live = false;
    };
  }, [api, caseRecord?.id, evidence?.id, evidence?.preview?.id]);

  useEffect(() => {
    if (!active) {
      setInspectedExhibit(undefined);
      return;
    }
    const matchedArtifact = initialArtifactId
      ? active.observation?.artifacts?.find(a => a.id === initialArtifactId)
      : undefined;
    setInspectedExhibit(prev =>
      prev?.task.id === active.id && (!initialArtifactId || prev.artifact?.id === initialArtifactId)
        ? prev
        : { task: active, artifact: matchedArtifact },
    );
  }, [active?.id, initialArtifactId]);

  if (!caseRecord || !run || !evidence) {
    return (
      <div className="page ew-page">
        <div className="history-hero ew-hero">
          <div className="hero-title-group">
            <span className="hero-badge" aria-hidden="true"><Zap size={22} /></span>
            <div>
              <h1 className="cap-title">Quick analysis</h1>
              <p>Run a fast, local screening to check file integrity, credentials, and authenticity signals.</p>
            </div>
          </div>
          <button type="button" className="primary" aria-label="Choose image" disabled={busy || running} onClick={onChooseFile}>
            <Upload size={16} /> Analyze file
          </button>
        </div>

        <section className="panel empty-list live-empty">
          <div className="empty-icon"><Zap size={28} /></div>
          <h3>Start a local screening</h3>
          <p>Choose a JPG, PNG, or WebP to screen an image, or select an audio recording to screen speech. KalDrishti preserves a verified copy in Case History.</p>
          <button type="button" className="primary" disabled={busy || running} onClick={onChooseFile}>
            <FileImage size={16} /> Choose File
          </button>
        </section>

        <section className="panel qa-recent-reports">
          <div className="table-top">
            <h2><FileText size={16} aria-hidden="true" /> Recent Quick Reports <span className="count">{quickRuns.length}</span></h2>
            {quickRuns.length > 0 && (
              <button type="button" className="text-button" onClick={onViewAllReports}>
                View all reports <ArrowRight size={14} />
              </button>
            )}
          </div>
          {quickRuns.length ? (
            <div className="qa-recent-list">
              {quickRuns.slice(0, 6).map(item => {
                const record = records.find(c => c.id === item.caseId);
                const ev =
                  record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) ||
                  record?.evidence.find(e => e.role === 'questioned') ||
                  record?.evidence[0];
                const evRefs = record?.evidence.filter(e => e.role === 'reference') || [];
                const kind = mediaKindOf(ev);
                const assessment =
                  ev && kind === 'image'
                    ? readImageAssessment(
                        assessImage({ evidence: ev, run: item, references: evRefs }),
                        item.tasks.filter(t => t.evidenceId === ev.id),
                        item.sceneReleased,
                      )
                    : undefined;
                const tone = kind === 'audio' ? 'slate' : item.state === 'running' ? 'blue' : assessment?.tone || 'slate';
                const verdictLabel =
                  kind === 'audio'
                    ? 'Speech screening'
                    : item.state === 'running'
                      ? 'In progress'
                      : assessment?.title || displayState(item.state);
                const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
                return (
                  <div key={item.id} className="qa-recent-row">
                    <div className="run-cell">
                      <QuickThumb api={api} caseId={record?.id} evidence={ev} />
                      <div className="run-cell-text">
                        <b>{record?.title || short(item.caseId)}</b>
                        <small>KD-RPT-{short(item.id).slice(0, 6)} · {dates.format(new Date(item.createdAt))} · {done}/{item.tasks.length} checks</small>
                      </div>
                    </div>
                    <div className="qa-recent-badges">
                      <span className={`qa-pill tone-${tone}`}>{verdictLabel}</span>
                      <StatusChip value={item.state} />
                    </div>
                    <div className="row-actions">
                      <button type="button" className="secondary small" disabled={!record} onClick={() => record && onOpenQuickResult(record, item)}>
                        Open Result
                      </button>
                      <button
                        type="button"
                        className="qa-full-report-btn small"
                        disabled={!record || item.state === 'running'}
                        onClick={() => record && onOpenReport(record, item)}
                      >
                        Open Report <ArrowRight size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="dashboard-empty">No recent quick analysis reports yet. Choose a file above to run your first screening.</p>
          )}
        </section>
      </div>
    );
  }

  const evKind = mediaKindOf(evidence);
  const finished = tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const totalSec = (tasks.reduce((sum, t) => sum + (t.elapsedMs || 0), 0) / 1000).toFixed(1);
  const isRunning = run.state === 'running';

  if (evKind === 'audio') {
    return (
      <div className="page ew-page">
        <div className="history-hero ew-hero">
          <div className="hero-title-group">
            <span className="hero-badge" aria-hidden="true"><FileAudio size={22} /></span>
            <div>
              <h1 className="cap-title">Quick audio analysis</h1>
              <p>{evidence.name} · {displayState(run.state)}</p>
            </div>
          </div>
          <div className="ew-hero-actions">
            {isRunning && <button type="button" className="secondary" onClick={onCancel}>Cancel run</button>}
            <button type="button" className="secondary" onClick={onOpenCase}>Open case</button>
            <button type="button" className="secondary" disabled={isRunning} onClick={() => onOpenReport(caseRecord, run)}>
              Open Report <ArrowRight size={14} />
            </button>
            <button type="button" className="secondary" disabled={isRunning} onClick={onExport}>Export report</button>
            <button type="button" className="primary" aria-label="Choose image" disabled={busy || running} onClick={onChooseFile}>
              Choose another file
            </button>
          </div>
        </div>

        <section className={`audio-run-banner ${isRunning ? 'is-running' : ''}`} aria-live="polite">
          <div className="audio-run-icon">{isRunning ? <LoaderCircle className="spin" size={22} /> : <FileCheck size={22} />}</div>
          <div>
            <strong>{isRunning ? 'Audio analysis in progress' : `Audio analysis ${displayState(run.state).toLowerCase()}`}</strong>
            <p>
              {finished} of {tasks.length} checks resolved ·{' '}
              {isRunning
                ? tasks.find(t => t.state === 'running')
                  ? `${techniques[tasks.find(t => t.state === 'running')!.check].name} is running locally`
                  : 'Preparing local checks'
                : 'Review the individual results below'}
            </p>
          </div>
          {isRunning && <div className="audio-activity" aria-label="Processing"><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>}
        </section>

        <section className="panel cw-card audio-recording">
          <div className="cw-card-head"><h2><FileAudio size={17} /> Preserved recording</h2></div>
          <audio ref={quickAudio} controls src={`kaldrishti-media://case/${caseRecord.id}/${evidence.id}`} className="cw-audio-bar" />
          <p className="cw-muted-p">SHA-256 <code>{evidence.sha256}</code></p>
          {tasks.filter(task => task.check === 'inspect' || task.check === 'credentials').map(task => (
            <p key={task.id}>
              <b>{checkLabels[task.check]}</b> · {task.observation?.summary || task.reason || displayState(task.state)}
            </p>
          ))}
        </section>

        {credential?.observation?.metadata && (
          <section className="panel cw-card">
            <h2>Content Credentials</h2>
            <CredentialDetails value={credential.observation.metadata} />
          </section>
        )}

        <AudioResults
          tasks={tasks}
          onSeek={time => {
            if (quickAudio.current) quickAudio.current.currentTime = time;
          }}
        />
      </div>
    );
  }

  const selectedReference = reference || references.find(r => r.id === run.imageReferenceId);
  const compareTask = tasks.find(
    t => t.check === 'compare' && (!selectedReference || !t.referenceId || t.referenceId === selectedReference.id),
  );
  const activeExhibit: InspectExhibitState | undefined =
    inspectedExhibit || (active && active.check !== "inspect" ? { task: active } : undefined);

  const imageAssessment =
    evKind === 'image'
      ? readImageAssessment(
          assessImage({
            evidence,
            run,
            references,
            sources: sourceResults,
            sidecars,
          }),
          tasks,
          run.sceneReleased,
        )
      : undefined;

  const bannerTone: 'slate' | 'amber' | 'rose' | 'blue' = isRunning
    ? 'blue'
    : run.state === 'cancelled'
      ? 'rose'
      : imageAssessment
        ? imageAssessment.tone
        : run.state === 'partial'
          ? 'amber'
          : 'slate';

  const copyHash = () => {
    void navigator.clipboard.writeText(evidence.sha256).then(() => {
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1600);
    }, () => {
      onNotify({ text: 'Could not copy SHA-256 to clipboard.', bad: true });
    });
  };

  return (
    <div className="page ew-page">
      <header className="history-hero ew-hero">
        <div className="hero-title-group">
          <span className="hero-badge" aria-hidden="true"><Zap size={22} /></span>
          <div>
            <h1 className="cap-title">{isRunning ? 'Quick analysis' : 'Quick Results'}</h1>
            <p>{evidence.name} · {displayState(run.state)} · KD-RPT-{short(run.id).slice(0, 6)}</p>
          </div>
        </div>
        <div className="ew-hero-actions">
          <button type="button" className="secondary" aria-label="Choose image" disabled={busy || running} onClick={onChooseFile}>
            <Upload size={15} /> Choose image
          </button>
          {!isRunning && run.tasks.some(t => ['cancelled', 'failed', 'interrupted'].includes(t.state)) && (
            <button type="button" className="secondary" disabled={busy || running} onClick={onRerun}>
              <RotateCcw size={15} /> Retry unfinished
            </button>
          )}
          <button type="button" className="secondary" onClick={onOpenCase}>
            <FolderPlus size={15} /> Open in Case
          </button>
          {isRunning ? (
            <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          ) : (
            <>
              <button type="button" className="secondary" disabled={busy} onClick={onExport}>
                <Download size={15} /> Export report
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => onOpenReport(caseRecord, run)}>
                <FileText size={15} /> Open Report <ArrowRight size={14} />
              </button>
            </>
          )}
        </div>
      </header>

      {evKind !== 'image' && <section className={`ew-assessment-banner tone-${bannerTone}`} aria-live="polite" aria-label="Quick screening assessment">
        <div className="ew-assessment-main">
          <span className={`ew-assessment-icon tone-${bannerTone}`} aria-hidden="true">
            {isRunning ? (
              <MatrixPulse size={18} tone="blue" />
            ) : bannerTone === 'amber' || bannerTone === 'rose' ? (
              <AlertTriangle size={20} />
            ) : (
              <ScanLine size={20} />
            )}
          </span>
          <div className="ew-assessment-copy">
            <small>{isRunning ? 'LOCAL SCREENING RUNNING' : 'ASSESSMENT SUMMARY'}</small>
            <strong>
              {isRunning
                ? <span className="kd-shimmer-text">Analyzing preserved evidence</span>
                : imageAssessment
                  ? imageAssessment.title
                  : displayState(run.state)}
            </strong>
            <p>
              {isRunning
                ? tasks.find(t => t.state === 'running')
                  ? `Running ${techniques[tasks.find(t => t.state === 'running')!.check].name}`
                  : 'Preparing next check'
                : imageAssessment
                  ? imageAssessment.summary
                  : `Completed ${finished} of ${tasks.length} scheduled checks.`}
            </p>
            {isRunning && (
              <div className="ew-progress-indeterminate" role="progressbar" aria-label="Analysis in progress">
                <span />
              </div>
            )}
          </div>
        </div>
        <div className="ew-assessment-meta">
          <div className="ew-stat-chip">
            <small>Checks</small>
            <b>{finished} / {tasks.length}</b>
          </div>
          <div className="ew-stat-chip">
            <small>Runtime</small>
            <b>{totalSec}s</b>
          </div>
          <StatusChip value={run.state} />
        </div>
      </section>}

      {evKind === 'image' ? (
        <>
          <ImageFindings
            mediaSlot={
              <div className="ew-main-col">
                <EvidenceInspector
                  api={api}
                  caseId={caseRecord.id}
                  evidence={evidence}
                  reference={selectedReference}
                  comparison={compareTask}
                  exhibit={activeExhibit}
                  onAnalyzeWithReference={() => {
                    const targetRef = selectedReference?.id;
                    if (targetRef) onAnalyzeWithReference(targetRef);
                    else onAddReference();
                  }}
                  busy={busy || running}
                />

                <details className="panel ew-tool-disclosure" open={!!selectedReference || undefined}>
                  <summary><SplitSquareHorizontal size={16} aria-hidden="true" /> Compare with a reference</summary>
                  <div className="ew-tool-content">
                  <div className="ew-ref-controls">
                    <label>
                      <SplitSquareHorizontal size={15} aria-hidden="true" />
                      <span>Reference copy</span>
                      <select
                        aria-label="Select reference image"
                        value={selectedReference?.id || ''}
                        onChange={event => setReferenceId(event.target.value)}
                      >
                        <option value="">None selected</option>
                        {references.map(refItem => (
                          <option key={refItem.id} value={refItem.id}>
                            {refItem.name} ({short(refItem.sha256)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="secondary small" disabled={busy || running} onClick={onAddReference}>
                      <Plus size={14} /> Add reference copy
                    </button>
                  </div>
                  {selectedReference && (
                    <button
                      type="button"
                      className="secondary small"
                      disabled={busy || running}
                      onClick={() => onAnalyzeWithReference(selectedReference.id)}
                    >
                      <SplitSquareHorizontal size={14} /> Run comparison with reference
                    </button>
                  )}
                  </div>
                </details>

                <details className="panel ew-tools-panel" open={!!prepared || undefined}>
                  <summary>
                    <ShieldCheck size={16} aria-hidden="true" /> File and source tools
                  </summary>
                  <div className="ew-tools-body">
                    <details className="ew-subcard">
                      <summary><FileCheck size={15} aria-hidden="true" /> File fingerprint</summary>
                      <code className="full-hash">{evidence.sha256}</code>
                      <div className="actions">
                        <button type="button" className="secondary small" onClick={copyHash}>
                          {copiedSha ? <CheckIcon size={14} /> : <Copy size={14} />} {copiedSha ? 'Copied SHA-256' : 'Copy SHA-256'}
                        </button>
                      </div>
                    </details>

                    <div className="ew-tools-split">
                      <div className="ew-subcard">
                        <h3><ShieldCheck size={15} aria-hidden="true" /> Content Credentials Sidecar</h3>
                        <p className="cw-muted-p">Check a separate <code>.c2pa</code> file against this image.</p>
                        <div className="actions">
                          <button type="button" className="secondary small" disabled={busy} onClick={() => void onValidateSidecar()}>
                            Select and validate sidecar
                          </button>
                        </div>
                        {sidecars.map(check => (
                          <details key={check.id} className="qa-tech-details">
                            <summary>{check.result.summary} · {dates.format(new Date(check.at))}</summary>
                            <CredentialDetails value={check.result} />
                          </details>
                        ))}
                      </div>

                      <div className="ew-subcard">
                        <h3><Search size={15} aria-hidden="true" /> Online Source Verification</h3>
                        <p className="cw-muted-p">Review the request before sending it.</p>
                        <div className="actions">
                          <select
                            aria-label="Search provider"
                            value={`${searchProvider}:${searchMode}`}
                            onChange={e => {
                              const [prov, mode] = e.target.value.split(':') as ['serper' | 'brave', 'text' | 'news'];
                              setSearchProvider(prov);
                              setSearchMode(mode);
                            }}
                          >
                            <option value="serper:text">Serper · Web (Primary)</option>
                            <option value="serper:news">Serper · News (Primary)</option>
                            <option value="brave:text">Brave Search · Web</option>
                          </select>
                          {searchProvider === 'serper' && (
                            <>
                              <input className="cw-inline-input" style={{ width: 64 }} aria-label="Search region gl" placeholder="gl" value={searchGl} onChange={e => setSearchGl(e.target.value)} maxLength={2} />
                              <input className="cw-inline-input" style={{ width: 64 }} aria-label="Search language hl" placeholder="hl" value={searchHl} onChange={e => setSearchHl(e.target.value)} maxLength={8} />
                            </>
                          )}
                        </div>
                        <div className="actions">
                          <input className="cw-inline-input" aria-label="Text search query" placeholder="Enter a claim or search terms" value={query} onChange={e => setQuery(e.target.value)} />
                          <button
                            type="button"
                            className="secondary small"
                            disabled={busy || !query.trim()}
                            onClick={() => void onPrepareSearch(searchProvider === 'serper' ? searchMode : 'text', { provider: searchProvider, gl: searchGl, hl: searchHl })}
                          >
                            Prepare text search
                          </button>
                          <button type="button" className="secondary small" disabled={busy} onClick={() => void onPrepareSearch('image')}>
                            Prepare image search
                          </button>
                        </div>
                        {prepared && prepared.caseId === caseRecord.id && prepared.evidenceId === evidence.id && (
                          <div className="search-consent">
                            <b>Review request to {prepared.provider}</b>
                            <p>Type: <b>{prepared.requestType || 'web'}</b>{prepared.locale ? <> · Locale: <b>{prepared.locale}</b></> : null} · Destination: <code>{prepared.destination}</code></p>
                            <p>Payload SHA-256: <code>{prepared.sha256}</code></p>
                            <p>Outgoing payload: <code>{prepared.payload}</code></p>
                            {prepared.note && <small>{prepared.note}</small>}
                            <div className="actions">
                              <button type="button" className="secondary small" onClick={() => void onCancelSearch(prepared.id)}>Cancel</button>
                              <button type="button" className="primary small" disabled={busy} onClick={() => void onSubmitSearch(prepared.id)}>Send search request</button>
                            </div>
                          </div>
                        )}
                        <details className="qa-tech-details">
                          <summary>Add a candidate source manually</summary>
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
                        {sourceResults.map((res, idx) => (
                          <div key={res.at + idx} className="cw-src-list">
                            <b>{res.provider}{res.requestType ? ` (${res.requestType})` : ''}{res.locale ? ` · ${res.locale}` : ''} · {dates.format(new Date(res.at))}</b>
                            {res.candidates.length === 0 && <p className="cw-muted-p">No candidate URLs returned for this query.</p>}
                            {res.candidates.map(c => (
                              <div key={c.url} className="cw-src-row">
                                <div><b>{c.title}</b><small>{c.url}{c.source ? ` · ${c.source}` : ''}{c.date ? ` · ${c.date}` : ''}</small></div>
                                <div className="actions">
                                  <button type="button" className="secondary small" onClick={() => void onOpenSource(c.url)}>Open source</button>
                                  <button type="button" className="secondary small" disabled={!selectedReference || !res.id || busy} onClick={() => res.id && void onLinkSource(res.id, c.url)}>Link reference</button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </details>
              </div>
            }
            api={api}
            caseId={caseRecord.id}
            evidence={evidence}
            run={run}
            tasks={tasks}
            references={references}
            sources={sourceResults}
            sidecars={sidecars}
            onSelect={task => {
              onSelectTask(task);
              setInspectedExhibit({ task });
            }}
            onInspect={finding => {
              if (finding.referenceId) setReferenceId(finding.referenceId);
              const next = normalizeInspectExhibit(finding, tasks);
              if (next) {
                onSelectTask(next.task);
                setInspectedExhibit(next);
              }
            }}
            onReview={async input => {
              const nextRun = await api.saveFindingReview(caseRecord.id, run.id, input);
              onRunUpdated(nextRun);
            }}
            onCompare={(_finding, refId) => {
              const targetRef = refId || selectedReference?.id;
              if (targetRef) {
                setReferenceId(targetRef);
                onAnalyzeWithReference(targetRef);
              } else {
                onAddReference();
              }
            }}
          />
        </>
      ) : (
        <div className="ew-grid">
          <section className="panel ew-media-stage">
            <div className="cw-card-head">
              <h2>{evKind === 'video' ? <Video size={16} /> : <FileText size={16} />} Preserved {evKind}</h2>
              <span>{formatSize(evidence.size)} · {evidence.format}</span>
            </div>
            {evKind === 'video' && /\.(mp4|webm|mov)$/i.test(evidence.name) ? (
              <video controls poster={nonImgPreviewSrc} src={`kaldrishti-media://case/${caseRecord.id}/${evidence.id}`} />
            ) : nonImgPreviewSrc ? (
              <img src={nonImgPreviewSrc} alt={evidence.name} style={{ width: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 10, background: '#0f172a' }} />
            ) : (
              <p className="cw-muted-p">Open in Case Workspace for full multi-frame and structural inspection.</p>
            )}
            <code className="full-hash">{evidence.sha256}</code>
          </section>
          <section className="panel cw-card">
            <div className="cw-card-head"><h2><Activity size={16} /> Screening Checks</h2><span className="count">{tasks.length}</span></div>
            <div className="cw-checks-list">
              {tasks.map(t => (
                <div key={t.id} className="qa-check-row">
                  <div style={{ minWidth: 0, display: 'grid', gap: 2 }}>
                    <span className="qa-check-name">{techniques[t.check].name}</span>
                    {(t.observation?.summary || t.reason) && (
                      <small style={{ color: '#526775', fontSize: 12 }}>{t.observation?.summary || t.reason}</small>
                    )}
                  </div>
                  <StatusChip value={t.state} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
