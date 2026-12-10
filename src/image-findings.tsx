import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity, AlertTriangle, ChevronDown, Circle, CircleCheck, CircleX,
  Fingerprint, Images, ScanLine, ShieldCheck, Tag, Terminal,
} from 'lucide-react';
import { MatrixPulse, centerElementInContainer, type MatrixTone } from './matrix-loader';
import { comparedFaces, techniques } from './analysis-catalog';
import { CredentialDetails } from './credential-details';
import { credentialStateBadge } from './credential-badge';
import { assessImage, findingStatusLabel } from './examination';
import { imageBlendDetails, imageFinding, imageMeasurements } from './image-routing';
import type {
  Evidence,
  WorkspaceAPI,
  FindingReviewDecision,
  ImageAssessmentFinding,
  Run,
  SaveFindingReviewInput,
  SearchResult,
  SidecarCheck,
  Task,
  TaskLiveStage,
} from './contracts';

const liveClock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function liveStageLabel(stage?: TaskLiveStage): string {
  switch (stage) {
    case 'verifying': return 'Verifying';
    case 'starting': return 'Starting worker';
    case 'preparing': return 'Preparing';
    case 'warming': return 'Warming model';
    case 'processing': return 'Processing';
    case 'inference': return 'Running inference';
    case 'postprocess': return 'Post-processing';
    case 'aggregating': return 'Aggregating';
    default: return 'Running';
  }
}

function matrixToneForStage(stage?: TaskLiveStage): MatrixTone {
  if (stage === 'warming') return 'amber';
  if (stage === 'postprocess' || stage === 'aggregating') return 'violet';
  return 'blue';
}

function stageShimmerClass(stage?: TaskLiveStage): string {
  return stage === 'warming' ? 'kd-shimmer-amber' : 'kd-shimmer-text';
}

function taskStateLabel(state: Task['state']): string {
  switch (state) {
    case 'completed': return 'Completed';
    case 'running': return 'Running';
    case 'queued': return 'Queued';
    case 'failed': return 'Failed';
    case 'cancelled': return 'Cancelled';
    case 'inconclusive': return 'Inconclusive';
    case 'unavailable': return 'Unavailable';
    case 'inapplicable': return 'Skipped';
    default: return String(state);
  }
}

const DECISION_OPTIONS: Array<{ value: FindingReviewDecision; label: string }> = [
  { value: 'confirm', label: 'Confirm' },
  { value: 'reject', label: 'Reject' },
  { value: 'inconclusive', label: 'Inconclusive' },
  { value: 'needs_examination', label: 'Needs examination' },
];

function modelSignalTone(score?: number | null): 'high' | 'elevated' | 'low' | 'unavailable' {
  if (score == null) return 'unavailable';
  if (score >= 0.5) return 'high';
  if (score >= 0.15) return 'elevated';
  return 'low';
}

export function ComparisonEvidenceDetails({ evidence }: { evidence: ImageAssessmentFinding['comparisonEvidence'] }) {
  if (!evidence) return null;
  return <div className="comparison-evidence">
    <p><b>Where</b> · {evidence.where}</p>
    <p><b>How we know</b> · {evidence.basis}</p>
    <ul aria-label="Processing controls">{evidence.controls.map((line, index) => <li key={index}>{line}</li>)}</ul>
    <details><summary>Technical details</summary>
      <ul>{evidence.method.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </details>
  </div>;
}

export interface ImageFindingsProps {
  evidence?: Evidence;
  api?: WorkspaceAPI;
  caseId?: string;
  run?: Run;
  tasks: Task[];
  mediaSlot?: ReactNode;
  onSelect?: (task: Task) => void;
  showDetails?: boolean;
  references?: Evidence[];
  sources?: SearchResult[];
  sidecars?: SidecarCheck[];
  onInspect?: (finding: ImageAssessmentFinding) => void;
  onReview?: (input: SaveFindingReviewInput, finding: ImageAssessmentFinding) => void | Promise<void>;
  onCompare?: (finding: ImageAssessmentFinding, referenceId?: string) => void;
}

function resolveFindingOperationEvidence(
  finding: ImageAssessmentFinding,
  sources?: SearchResult[],
): {
  supported: boolean;
  sidecarId?: string;
  sourceUrl?: string;
} {
  if (finding.id.startsWith('provenance:sidecar:')) {
    const sidecarId = finding.id.slice('provenance:sidecar:'.length);
    return { supported: Boolean(sidecarId), sidecarId };
  }
  if (finding.scope === 'source') {
    const sourceUrl = sources?.flatMap(search => search.candidates || []).find(candidate => Boolean(candidate.url))?.url;
    return { supported: Boolean(sourceUrl), sourceUrl };
  }
  if (finding.scope === 'comparison') {
    return { supported: Boolean(finding.taskId && finding.referenceId) };
  }
  return { supported: Boolean(finding.taskId) };
}

function ExhibitPreview({ api, caseId, id, title, onOpen }: {
  api: WorkspaceAPI; caseId: string; id: string; title: string; onOpen: () => void;
}) {
  const [preview, setPreview] = useState<{ id: string; url: string }>();
  useEffect(() => {
    let ignore = false;
    api.preview(caseId, id).then(url => { if (!ignore) setPreview({ id, url }); }, () => {});
    return () => { ignore = true; };
  }, [api, caseId, id]);
  if (preview?.id !== id) return null;
  return <button type="button" className="finding-preview" onClick={onOpen} aria-label={`Open exhibit for ${title}`}>
    <img src={preview.url} alt="" loading="lazy" /><span>Open exhibit</span>
  </button>;
}

export function ImageFindings({
  evidence, api, caseId,
  run,
  tasks,
  mediaSlot,
  onSelect,
  showDetails = false,
  references,
  sources,
  sidecars,
  onInspect,
  onReview,
  onCompare,
}: ImageFindingsProps) {
  const [editingFindingId, setEditingFindingId] = useState<string | null>(null);
  const [decision, setDecision] = useState<FindingReviewDecision>('confirm');
  const [rationale, setRationale] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [savingReview, setSavingReview] = useState(false);
  const [modelResponsesOpen, setModelResponsesOpen] = useState(true);
  const [exhibitsOpen, setExhibitsOpen] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const liveLogRef = useRef<HTMLDivElement>(null);
  const liveChecksRef = useRef<HTMLUListElement>(null);
  const activeCheckRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    setModelResponsesOpen(true);
    setExhibitsOpen(true);
  }, [evidence?.id, run?.id]);

  const isRunActive = run?.state === 'running';
  useEffect(() => {
    if (!isRunActive) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [isRunActive]);

  useEffect(() => {
    if (liveLogRef.current) liveLogRef.current.scrollTop = liveLogRef.current.scrollHeight;
  }, [run?.liveUpdates?.length, run?.events?.length]);

  const activeTaskSignature = tasks.filter(t => t.state === 'running').map(t => t.id).join(',');
  useEffect(() => {
    if (!isRunActive || !activeTaskSignature) return;
    const raf = window.requestAnimationFrame(() => {
      centerElementInContainer(liveChecksRef.current, activeCheckRef.current);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isRunActive, activeTaskSignature]);

  const legacyFinding = imageFinding(tasks, run?.sceneReleased);
  const assessment = evidence && run ? assessImage({ evidence, run, references, sources, sidecars }) : undefined;
  const synthesis = tasks.find(task => task.check === 'synthesis');
  const selectedRecipe = synthesis?.observation?.blends?.find(blend => blend.id === synthesis.observation?.metadata?.recipeId);
  const fallback = synthesis?.observation?.metadata?.fallback === true;
  const recipeDecision = selectedRecipe?.score != null && selectedRecipe.cutoff != null
    ? selectedRecipe.score >= selectedRecipe.cutoff : undefined;
  const findings = assessment?.findings || [];
  const primaryFindings = findings.filter(finding => (finding.id !== 'synthesis' || !selectedRecipe) && (finding.status === 'flagged' || !!finding.comparisonEvidence));
  const exhibitsFirst = findings.filter(finding => finding.artifactId && !primaryFindings.includes(finding)).slice(0, 3);
  const featured = [...new Set([...primaryFindings, ...exhibitsFirst])];
  const additional = findings.filter(finding => !featured.includes(finding));
  const measurements = imageMeasurements(tasks);
  const blends = imageBlendDetails(tasks);
  const faces = comparedFaces(tasks);
  const active = tasks.filter(task => task.state === 'running');
  const running = run?.state === 'running';
  const done = tasks.filter(task => !['running', 'queued'].includes(task.state)).length;
  const primaryActive = active[0];
  const liveTaskIds = new Set(tasks.map(task => task.id));
  const synthesisRunning = tasks.some(task => task.check === 'synthesis' && task.state === 'running');
  const allNonSynthesisDone = tasks.filter(t => t.check !== 'synthesis').every(t => !['queued', 'running'].includes(t.state));
  const activeStage = primaryActive?.liveStage;
  const inWarmupStage = activeStage === 'verifying' || activeStage === 'starting' || activeStage === 'preparing' || activeStage === 'warming';
  const inProcessingStage = activeStage === 'processing' || activeStage === 'inference' || activeStage === 'postprocess';
  const liveStepper: Array<{ label: string; state: 'done' | 'active' | 'pending' }> = [
    { label: 'Queued', state: tasks.some(t => t.state !== 'queued') ? 'done' : 'active' },
    { label: 'Warming', state: allNonSynthesisDone || synthesisRunning || inProcessingStage ? 'done' : inWarmupStage || active.length > 0 ? 'active' : 'pending' },
    { label: 'Running', state: allNonSynthesisDone ? 'done' : inProcessingStage ? 'active' : 'pending' },
    { label: 'Scoring', state: synthesisRunning || activeStage === 'aggregating' ? 'active' : done === tasks.length && tasks.length > 0 ? 'done' : 'pending' },
  ];
  const liveEntries = run ? [
    { at: run.createdAt, seq: 0, text: `Pipeline initialized (${tasks.length} scheduled checks)`, tone: 'info' as const },
    ...run.events
      .filter(ev => liveTaskIds.has(ev.taskId) && ev.state !== 'queued')
      .map((ev, idx) => {
        const task = tasks.find(t => t.id === ev.taskId);
        const name = task ? techniques[task.check].name : 'Check';
        if (ev.state === 'running') {
          return { at: ev.at, seq: idx + 1, text: `Started ${name}`, tone: 'active' as const };
        }
        const dur = task?.elapsedMs != null ? ` (${(task.elapsedMs / 1000).toFixed(1)}s)` : '';
        return {
          at: ev.at,
          seq: idx + 1,
          text: `${name} ${taskStateLabel(ev.state).toLowerCase()}${dur}`,
          tone: ev.state === 'completed' ? 'ok' as const : 'warn' as const,
        };
      }),
    ...(run.liveUpdates || [])
      .filter(upd => liveTaskIds.has(upd.taskId))
      .map((upd, idx) => ({
        at: upd.at,
        seq: 1000 + idx,
        text: `${techniques[upd.check].name} · ${upd.detail}`,
        tone: 'active' as const,
      })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq).slice(-14) : [];
  const route = evidence && run?.imageRoutes?.[evidence.id];
  const exhibits = legacyFinding.followUps.filter(task =>
    (task.observation?.faces?.length || task.observation?.artifacts?.some(item => ['overlay', 'map'].includes(item.kind))));
  const credentials = tasks.find(task => task.check === 'credentials');
  const alternatives = legacyFinding.scene?.observation?.metadata?.alternatives;
  const sceneDetails = Array.isArray(alternatives) ? alternatives.filter(item => typeof item === 'string').join(' · ') : '';

  const headerTitle = tasks.length ? (assessment?.title || legacyFinding.title) : 'Ready to analyze';
  const headerTone = assessment
    ? assessment.outcome === 'clear'
      ? 'slate'
      : 'amber'
    : legacyFinding.tone;
  const headerSummary = tasks.length ? (assessment?.summary || legacyFinding.summary) : 'Run analysis to see findings for this image.';
  const modelInputs = selectedRecipe?.inputs.filter(input => input.check !== 'physical') || [];
  const pixelInputs = selectedRecipe?.inputs.filter(input => input.check === 'physical') || [];
  const scored = modelInputs.filter(input => input.score != null).length;
  const fileCheck = tasks.find(task => task.check === 'inspect');
  const fileStatus = fileCheck?.state === 'completed' ? 'Inspected'
    : fileCheck?.state === 'failed' ? 'Inspection failed' : 'Unavailable';
  const credentialState = credentials?.observation?.metadata?.state;
  const credentialStatus = credentialStateBadge(credentialState, 'Unavailable');
  const measuredInputs = pixelInputs.filter(input => input.score != null).length;
  const coverageText = [
    `${scored} of ${modelInputs.length} models scored`,
    ...(pixelInputs.length ? [`${measuredInputs} of ${pixelInputs.length} pixel measurements`] : []),
  ].join(' · ');
  const sceneType = legacyFinding.scene?.observation?.metadata?.imageType;
  const sceneLabel = sceneType === 'photo-like' ? 'Photo-like' : sceneType === 'artwork' ? 'Artwork'
    : sceneType === 'screenshot' ? 'Screenshot' : undefined;
  const scoreTone = recipeDecision === true ? 'flagged' : recipeDecision === false && !fallback ? 'below' : 'neutral';
  const titleTone = running
    ? 'running'
    : scoreTone === 'neutral' && headerTone === 'amber'
      ? 'amber'
      : scoreTone;

  const openReviewForm = (finding: ImageAssessmentFinding) => {
    setEditingFindingId(finding.id);
    setDecision(finding.review?.decision || 'confirm');
    setRationale(finding.review?.rationale || '');
    setReviewError(null);
  };

  const submitReview = async (finding: ImageAssessmentFinding) => {
    if (!onReview || !evidence) return;
    const trimmed = rationale.trim();
    if (!trimmed) {
      setReviewError('Enter a rationale before saving the finding review.');
      return;
    }
    const op = resolveFindingOperationEvidence(finding, sources);
    if (!op.supported) {
      setReviewError('Operation-specific evidence is required to review this finding.');
      return;
    }
    const input: SaveFindingReviewInput = {
      evidenceId: evidence.id,
      findingId: finding.id,
      decision,
      rationale: trimmed,
      ...(finding.taskId ? { taskId: finding.taskId } : {}),
      ...(finding.artifactId ? { artifactId: finding.artifactId } : {}),
      ...(finding.regionId ? { regionId: finding.regionId } : {}),
      ...(finding.referenceId ? { referenceId: finding.referenceId } : {}),
      ...(op.sidecarId ? { sidecarId: op.sidecarId } : {}),
      ...(op.sourceUrl ? { sourceUrl: op.sourceUrl } : {}),
    };
    setSavingReview(true);
    setReviewError(null);
    try {
      await onReview(input, finding);
      setEditingFindingId(null);
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Could not save finding review.');
    } finally {
      setSavingReview(false);
    }
  };

  const otherReferences = (references || []).filter(item => item.id !== evidence?.id);

  const renderFindingItem = (finding: ImageAssessmentFinding, isFeatured: boolean) => {
    const op = resolveFindingOperationEvidence(finding, sources);
    const taskForFinding = finding.taskId ? tasks.find(task => task.id === finding.taskId) : undefined;
    const canInspect = Boolean((onInspect && (finding.taskId || finding.artifactId || finding.regionId)) || (onSelect && taskForFinding && exhibits.includes(taskForFinding)));
    const canCompare = Boolean(
      onCompare && (
        finding.id === 'comparison:available' ||
        (finding.scope === 'comparison' && taskForFinding?.state !== 'completed') ||
        (finding.scope === 'source' && otherReferences.length > 0)
      ),
    );
    const isEditing = editingFindingId === finding.id;
    const statusTone =
      finding.status === 'flagged' ? 'rose'
        : finding.status === 'clear' ? 'green'
          : finding.status === 'inconclusive' ? 'amber'
            : finding.status === 'info' ? 'blue'
              : 'slate';
    const artifact = taskForFinding?.observation?.artifacts?.find(item => item.id === finding.artifactId && item.mime.startsWith('image/'));
    const heading = <><b>{finding.title}</b><span className={`qa-pill tone-${statusTone}`}>{findingStatusLabel(finding)}</span></>;
    const content = <>
      {artifact && api && caseId && onInspect && <ExhibitPreview api={api} caseId={caseId} id={artifact.id} title={finding.title} onOpen={() => onInspect(finding)} />}
      {finding.id !== 'synthesis' || !selectedRecipe ? <p>{finding.summary}</p> : null}
      <ComparisonEvidenceDetails evidence={finding.comparisonEvidence} />
      {finding.limitation && <small className="finding-exhibit-note">{finding.limitation}</small>}
      {finding.review && <p className="image-finding-review-note" role="note">
        <b>Review · {finding.review.decision}</b> · {finding.review.rationale}
      </p>}
      {(canInspect || canCompare || (onReview && evidence && op.supported && !isEditing)) && (
        <div className="image-finding-actions">
          {canInspect && !(artifact && api && caseId && onInspect) && finding.id !== 'synthesis' && <button type="button" className="secondary small" onClick={() => {
            if (onInspect) onInspect(finding);
            else if (onSelect && taskForFinding) onSelect(taskForFinding);
          }}>Inspect finding</button>}
          {canCompare && <button type="button" className="secondary small" onClick={() => {
            onCompare?.(finding, finding.referenceId || otherReferences[0]?.id);
          }}>Compare reference</button>}
          {onReview && evidence && op.supported && !isEditing && <button type="button" className="secondary small" onClick={() => openReviewForm(finding)}>
            {finding.review ? 'Update review' : 'Review finding'}
          </button>}
        </div>
      )}
      {isEditing && <div className="image-finding-review-form">
        <label>
          <span>Decision</span>
          <select value={decision} onChange={event => setDecision(event.target.value as FindingReviewDecision)}>
            {DECISION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>
          <span>Rationale</span>
          <textarea rows={2} value={rationale} onChange={event => setRationale(event.target.value)} placeholder="Explain the basis for this finding review" />
        </label>
        {reviewError && <p role="alert">{reviewError}</p>}
        <div className="image-finding-actions">
          <button type="button" className="primary small" disabled={savingReview} onClick={() => void submitReview(finding)}>Save review</button>
          <button type="button" className="secondary small" disabled={savingReview} onClick={() => setEditingFindingId(null)}>Cancel</button>
        </div>
      </div>}
    </>;
    return <li key={finding.id} className={isFeatured ? 'finding-featured finding-exhibit-card' : 'finding-secondary'}>
      {isFeatured
        ? <><div className="image-finding-head">{heading}</div>{content}</>
        : <details open={isEditing || undefined}><summary className="image-finding-head">{heading}</summary>{content}</details>}
    </li>;
  };

  const flaggedFeaturedCount = featured.filter(item => item.status === 'flagged').length;
  const reviewedFeaturedCount = featured.filter(item => Boolean(item.review)).length;
  const hasLegacyFollowUps = !running && !assessment?.findings.length && legacyFinding.followUps.length > 0;
  const exhibitCount = featured.length || (hasLegacyFollowUps ? legacyFinding.followUps.length : 0);

  const exhibitsDrawer = !running && exhibitCount > 0 ? (
    <details
      className="panel finding-exhibits-disclosure"
      open={exhibitsOpen}
      onToggle={(event) => setExhibitsOpen(event.currentTarget.open)}
    >
      <summary className="finding-exhibits-summary">
        <span className="finding-exhibits-summary-left">
          <span className="finding-exhibits-icon" aria-hidden="true"><Images size={16} /></span>
          <b>Evidence to inspect</b>
          <span className="finding-exhibits-pill">{exhibitCount} {exhibitCount === 1 ? 'exhibit' : 'exhibits'}</span>
          {flaggedFeaturedCount > 0 && <span className="finding-exhibits-pill tone-flagged">{flaggedFeaturedCount} flagged</span>}
          {reviewedFeaturedCount > 0 && <span className="finding-exhibits-pill tone-reviewed">{reviewedFeaturedCount} reviewed</span>}
        </span>
        <span className="finding-exhibits-summary-right">
          <small>{exhibitsOpen ? 'Hide exhibits' : 'Show exhibits'}</small>
          <ChevronDown size={16} className="finding-exhibits-chevron" aria-hidden="true" />
        </span>
      </summary>
      <div className="image-finding-exhibits">
        {featured.length > 0 ? (
          <ul className={`finding-exhibits-horizontal${featured.length === 1 ? ' single-exhibit' : ''}`}>
            {featured.map(finding => renderFindingItem(finding, true))}
          </ul>
        ) : (
          <ul className={`finding-exhibits-horizontal${legacyFinding.followUps.length === 1 ? ' single-exhibit' : ''}`}>
            {legacyFinding.followUps.map(task => (
              <li key={task.id} className="finding-featured finding-exhibit-card">
                <div className="image-finding-head">
                  <b>{techniques[task.check].name}</b>
                  <span className="qa-pill tone-blue">{techniques[task.check].scope}</span>
                </div>
                <p>{task.observation?.summary}</p>
                {onSelect && exhibits.includes(task) && (
                  <div className="image-finding-actions">
                    <button type="button" className="secondary small" onClick={() => onSelect(task)}>
                      View {techniques[task.check].scope.toLowerCase()} exhibit
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  ) : null;

  const summaryBody = <>
    <div className={`image-finding-title result-title result-title-${titleTone}`}>
      <span className={'image-finding-icon tone-' + headerTone}>{running ? <MatrixPulse size={18} tone={matrixToneForStage(activeStage)} /> : headerTone === 'amber' ? <AlertTriangle size={19} /> : <ScanLine size={19} />}</span>
      <div>
        <h2>{running ? <span className="kd-shimmer-text">Analyzing image</span> : headerTitle}</h2>
        <p role="status">{running ? active.length ? active.map(task => techniques[task.check].name).join(' · ')
          : 'Preparing next checks' : recipeDecision === true && headerTitle === 'AI generation likely'
            ? (fallback ? 'Quick screening flagged the image. Some Forensic checks were unavailable.' : 'The whole-image score passed the AI screening cutoff.')
            : headerSummary}</p>
        {running && primaryActive?.liveDetail && (
          <div className={`finding-live-status-pill${primaryActive.liveStage === 'warming' ? ' tone-warming' : ''}`} aria-live="polite">
            <div className="finding-live-status-head">
              <span className="finding-live-status-stage">
                <MatrixPulse size={12} tone={matrixToneForStage(primaryActive.liveStage)} />
                <b className={stageShimmerClass(primaryActive.liveStage)}>{liveStageLabel(primaryActive.liveStage)}</b>
              </span>
              {primaryActive.startedAt && (
                <span className="kd-live-timer">
                  {Math.max(0, (nowMs - Date.parse(primaryActive.startedAt)) / 1000).toFixed(1)}s
                </span>
              )}
            </div>
            <span className="finding-live-status-detail">{primaryActive.liveDetail}</span>
          </div>
        )}
        {running && (
          <small className="finding-live-counter">
            {done} of {tasks.length} scheduled checks resolved
            {typeof run?.observedEtaSec === 'number' && run.observedEtaSec > 0 ? ` · ~${run.observedEtaSec}s remaining` : ''}
          </small>
        )}
      </div>
    </div>
    {running && <progress className="finding-progress" max={tasks.length || 1} value={done} aria-label="Resolved analysis checks" />}
    {running && tasks.length > 0 && (
      <div className="finding-live-panel" aria-label="Live analysis progress">
        <ol className="finding-live-stepper" aria-label="Execution stages">
          {liveStepper.map(step => (
            <li key={step.label} className={`finding-live-step step-${step.state}`}>
              <span className="finding-live-step-dot" aria-hidden="true">
                {step.state === 'done' ? <CircleCheck size={13} /> : step.state === 'active' ? <MatrixPulse size={12} tone="white" /> : <Circle size={12} />}
              </span>
              <span className={step.state === 'active' ? 'kd-shimmer-inverse' : undefined}>{step.label}</span>
            </li>
          ))}
        </ol>

        <div className="finding-live-card">
          <div className="finding-live-card-head">
            <span><Activity size={14} aria-hidden="true" /> Live Check Pipeline</span>
            <b>{done}/{tasks.length}</b>
          </div>
          <ul className="finding-live-checks" ref={liveChecksRef}>
            {tasks.map(task => {
              const liveSec = task.state === 'running' && task.startedAt
                ? Math.max(0, (nowMs - Date.parse(task.startedAt)) / 1000)
                : undefined;
              const tone = matrixToneForStage(task.liveStage);
              const subText = task.state === 'running'
                ? (task.liveDetail || techniques[task.check].method)
                : task.state === 'completed' && typeof task.observation?.score === 'number'
                  ? `Scored ${task.observation.score.toFixed(3)}`
                  : task.state === 'completed'
                    ? (task.observation?.summary || techniques[task.check].scope)
                    : task.state === 'queued'
                      ? `Queued · ${techniques[task.check].scope}`
                      : (task.reason || taskStateLabel(task.state));
              return (
                <li
                  key={task.id}
                  ref={task.id === primaryActive?.id ? activeCheckRef : undefined}
                  className={`finding-live-row state-${task.state}${task.state === 'running' ? ` glow-${tone}` : ''}`}
                >
                  <span className="finding-live-row-icon" aria-hidden="true">
                    {task.state === 'completed' ? <CircleCheck size={15} />
                      : task.state === 'running' ? <MatrixPulse size={14} tone={matrixToneForStage(task.liveStage)} />
                      : task.state === 'queued' ? <Circle size={14} />
                      : <CircleX size={15} />}
                  </span>
                  <div className="finding-live-row-copy">
                    <div className="finding-live-row-top">
                      <b>{techniques[task.check].name}</b>
                      <span className="finding-live-row-meta">
                        {task.state === 'running' && (
                          <span className={`live-stage-pill stage-${task.liveStage || 'preparing'}`}>
                            <span className={stageShimmerClass(task.liveStage)}>{liveStageLabel(task.liveStage)}</span>
                          </span>
                        )}
                        {task.state !== 'running' && task.elapsedMs != null && (
                          <span className="finding-live-time">{(task.elapsedMs / 1000).toFixed(1)}s</span>
                        )}
                        {task.state === 'running' && liveSec != null && (
                          <span className="finding-live-time kd-live-timer">{liveSec.toFixed(1)}s</span>
                        )}
                      </span>
                    </div>
                    <small>{subText}</small>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="finding-live-card">
          <div className="finding-live-card-head">
            <span><Terminal size={14} aria-hidden="true" /> Live Activity</span>
            <span className="stream-pill live"><i aria-hidden="true" />Streaming</span>
          </div>
          <div className="finding-live-log" ref={liveLogRef} role="log" aria-live="polite">
            {liveEntries.map((entry, idx) => (
              <div key={idx} className={`log-line log-${entry.tone}`}>
                <span className="log-ts">[{liveClock.format(new Date(entry.at))}]</span>
                <span>{entry.text}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    )}
    {!running && !assessment?.findings.length && legacyFinding.sceneLead && legacyFinding.sceneReleased && <div className="image-scene">
      <h3>{legacyFinding.sceneTitle}</h3><p>{legacyFinding.sceneSummary}</p>{sceneDetails && <small>Possible explanations · {sceneDetails}</small>}
    </div>}
    {!running && !assessment?.findings.length && legacyFinding.scene && legacyFinding.scene.state === 'unavailable' && <p className="image-scene-note">Scene review unavailable</p>}
    {!running && selectedRecipe && <section className={`finding-recipe result-score-card result-score-${scoreTone}`} aria-label="Whole-image AI screening">
      <div className="result-score-head">
        <div><span>AI generation score</span><strong>{selectedRecipe.score?.toFixed(3) ?? 'Unavailable'}</strong></div>
        <div className="result-score-context">
          <b>{recipeDecision === undefined ? 'Score unavailable' : recipeDecision ? 'Above cutoff' : 'Below cutoff'}</b>
          <span>{selectedRecipe.label}</span>
          {fallback && <span>Quick coverage only</span>}
        </div>
      </div>
      {selectedRecipe.score != null && selectedRecipe.cutoff != null && <>
        <div className="finding-score-track" role="img" aria-label={`Score ${selectedRecipe.score.toFixed(3)} on a zero to one scale. Decision cutoff ${selectedRecipe.cutoff.toFixed(3)}.`}>
          <span style={{ width: `${selectedRecipe.score * 100}%` }} />
          <i style={{ left: `${selectedRecipe.cutoff * 100}%` }} />
        </div>
        <div className="result-score-axis" aria-hidden="true"><span>0</span><span>Decision cutoff {selectedRecipe.cutoff.toFixed(3)}</span><span>1</span></div>
      </>}
      <dl className="result-evidence-status">
        <div><dt><Fingerprint size={16} aria-hidden="true" /> File integrity</dt><dd>{fileStatus}</dd></div>
        <div><dt><ShieldCheck size={16} aria-hidden="true" /> Content Credentials</dt><dd className={`result-evidence-${credentialStatus.tone}`}>{credentialStatus.label}</dd></div>
        <div><dt><Activity size={16} aria-hidden="true" /> Detection coverage</dt><dd>{coverageText}</dd></div>
        {sceneLabel && <div><dt><Tag size={16} aria-hidden="true" /> Scene appearance</dt><dd>{sceneLabel}</dd></div>}
      </dl>
      <details
        className="finding-model-disclosure"
        open={modelResponsesOpen}
        onToggle={(event) => setModelResponsesOpen(event.currentTarget.open)}
      >
        <summary>Model responses <small>{scored} scored</small></summary>
        <div className="finding-mini-chart">
          {modelInputs.map(input => (
            <div key={input.feature || input.check} className={`finding-mini-row finding-mini-row-${modelSignalTone(input.score)}`}>
              <span>{techniques[input.check].name}</span>
              <meter min={0} max={1} value={input.score ?? 0} aria-label={`${techniques[input.check].name} model response`} hidden={input.score == null} />
              <b>{input.score?.toFixed(3) ?? 'Unavailable'}</b>
            </div>
          ))}
        </div>
        <small className="finding-model-note">The ensemble score uses a 0–1 screening scale. Individual model responses have their own score distributions.</small>
        {fallback && <p className="finding-coverage-note">{(() => {
          const missing = synthesis?.observation?.blends?.[0]?.inputs.filter(input => input.score == null) || [];
          const checks = [...new Set(missing.map(input => input.check))];
          return checks.length ? 'Full Forensic inputs unavailable: ' + checks.map(check => techniques[check].name).join(', ') + '.' : 'Full Forensic recipe unavailable.';
        })()}</p>}
      </details>
    </section>}
    {!running && additional.length > 0 && <div className="image-finding-other">
      <details className="finding-check-disclosure">
        <summary>All other findings <small>{additional.length}</small></summary>
        <ul>{additional.map(finding => renderFindingItem(finding, false))}</ul>
      </details>
    </div>}
    <details className="image-finding-details" open={showDetails || undefined}>
      <summary>Methods and coverage</summary>
      {legacyFinding.scene && (!assessment?.findings.some(f => f.scope === 'scene') || !!sceneDetails) && <div className="image-scene">
        <h3>{legacyFinding.sceneLead ? legacyFinding.sceneTitle + ' · preliminary observation' : 'Scene review'}</h3>
        <p>{legacyFinding.sceneSummary}</p>{sceneDetails && <small>Possible explanations · {sceneDetails}</small>}
      </div>}
      {route && <><h3>Selected checks</h3><ul>{route.choices.map(choice => <li key={choice.check}>
        <b>{techniques[choice.check].name}</b> · {choice.selected ? 'Selected' : 'Skipped'} · {choice.reason}
      </li>)}</ul></>}
      {!!blends.length && <><h3>Whole-image recipes</h3>
        {blends.map(blend => <div key={blend.id}><b>{blend.id} · {blend.label} · {blend.value}</b>
          <ul>{blend.inputs.map(input => <li key={input}>{input}</li>)}</ul></div>)}
      </>}
      {!!faces.length && <><h3>Scores on matched face crops</h3><div className="table-scroll"><table className="history-table">
        <thead><tr><th>Crop</th><th>DFD-HR</th><th>SBI</th><th>GenD</th></tr></thead>
        <tbody>{faces.map(face => <tr key={face.id}><td>{face.id}</td>
          <td>{face.dfd?.toFixed(3) || 'Unavailable'}</td><td>{face.sbi?.toFixed(3) || 'Unavailable'}</td><td>{face.gend?.toFixed(3) || 'Unavailable'}</td></tr>)}</tbody>
      </table></div></>}
      {!!measurements.rows.length && <><h3>Physical image measurements</h3><p>Working grid {measurements.grid}. These values describe the image’s pixel structure.</p>
        <dl className="qa-meta-list credential-details">{measurements.rows.map(row =>
          <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></>}
      {typeof measurements.status === 'string' && <p>{measurements.status}</p>}
      <h3>Methods</h3>
      <ul>{tasks.filter(task => task.check !== 'scene' && task.check !== 'credentials').map(task => <li key={task.id}>
        <b>{techniques[task.check].name}</b> · {task.state}
        {task.observation?.score != null && <> · Score {task.observation.score.toFixed(3)}{task.check === 'synthesis' && typeof task.observation.metadata?.cutoff === 'number' && ` · cutoff ${task.observation.metadata.cutoff.toFixed(3)}`}</>}
        <p>{task.observation?.summary || task.reason || techniques[task.check].scope}</p>
        {task.gpuBatch && <small>Parallel GPU batch · {task.gpuBatch.freeMiB} MiB free at admission</small>}
        {task.attempts > 1 && <small> · Attempt {task.attempts}</small>}
        {task.memoryRetries?.map(retry => <p key={retry.attempt}>Attempt {retry.attempt} · {retry.reason} · Retried on {retry.nextDevice}</p>)}
        {task.observation?.coverage && <small> · {task.observation.coverage}</small>}
      </li>)}</ul>
      {credentials && <><h3>Content Credentials</h3><p>{credentials.observation?.summary || credentials.reason || credentials.state}</p>
        <CredentialDetails value={credentials.observation?.metadata} /></>}
      {!!sidecars?.length && <><h3>C2PA sidecars</h3><ul>{sidecars.map(sidecar => <li key={sidecar.id}>
        <b>{sidecar.result.state}</b> · {sidecar.result.summary}
      </li>)}</ul></>}
      {!!sources?.length && <><h3>Source searches</h3><ul>{sources.map((search, index) => <li key={search.id || index}>
        <b>{search.provider}</b> · {search.candidates.length} candidate(s)
      </li>)}</ul></>}
      {!!otherReferences.length && <><h3>Compatible references</h3><ul>{otherReferences.map(reference => <li key={reference.id}>
        <b>{reference.name}</b> · {reference.format}
      </li>)}</ul></>}
      {evidence && <p className="image-sha">SHA-256 <code>{evidence.sha256}</code></p>}
      {!!run?.events.length && <details><summary>Audit events</summary><ol>
        {run.events.filter(event => event.evidenceId === evidence?.id).map(event =>
          <li key={event.sequence}>{new Date(event.at).toLocaleTimeString()} · {techniques[tasks.find(task => task.id === event.taskId)?.check || 'inspect'].name} · {event.state}</li>)}
      </ol></details>}
    </details>
  </>;

  if (mediaSlot) {
    return (
      <section className="image-findings-root" aria-label="Image findings">
        <div className="cw-findings-shared-grid">
          {mediaSlot}
          <div className="ew-side-col">
            <div className="panel image-findings">{summaryBody}</div>
          </div>
        </div>
        {exhibitsDrawer}
      </section>
    );
  }

  return (
    <section className="panel image-findings" aria-label="Image findings">
      {summaryBody}
      {exhibitsDrawer}
    </section>
  );
}
