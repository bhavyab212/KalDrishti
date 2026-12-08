import { useState } from 'react';
import { Activity, AlertTriangle, ScanLine } from 'lucide-react';
import { comparedFaces, techniques } from './analysis-catalog';
import { CredentialDetails } from './credential-details';
import { assessImage } from './examination';
import { imageBlendDetails, imageFinding, imageMeasurements } from './image-routing';
import type {
  Evidence,
  FindingReviewDecision,
  ImageAssessmentFinding,
  Run,
  SaveFindingReviewInput,
  SearchResult,
  SidecarCheck,
  Task,
} from './contracts';

const DECISION_OPTIONS: Array<{ value: FindingReviewDecision; label: string }> = [
  { value: 'confirm', label: 'Confirm' },
  { value: 'reject', label: 'Reject' },
  { value: 'inconclusive', label: 'Inconclusive' },
  { value: 'needs_examination', label: 'Needs examination' },
];

export interface ImageFindingsProps {
  evidence?: Evidence;
  run?: Run;
  tasks: Task[];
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

export function ImageFindings({
  evidence,
  run,
  tasks,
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

  const legacyFinding = imageFinding(tasks, run?.sceneReleased);
  const assessment = evidence && run ? assessImage({ evidence, run, references, sources, sidecars }) : undefined;
  const measurements = imageMeasurements(tasks);
  const blends = imageBlendDetails(tasks);
  const faces = comparedFaces(tasks);
  const active = tasks.filter(task => task.state === 'running');
  const running = run?.state === 'running';
  const done = tasks.filter(task => !['running', 'queued'].includes(task.state)).length;
  const route = evidence && run?.imageRoutes?.[evidence.id];
  const exhibits = legacyFinding.followUps.filter(task =>
    (task.observation?.faces?.length || task.observation?.artifacts?.some(item => ['overlay', 'map'].includes(item.kind))));
  const credentials = tasks.find(task => task.check === 'credentials');
  const alternatives = legacyFinding.scene?.observation?.metadata?.alternatives;
  const sceneDetails = Array.isArray(alternatives) ? alternatives.filter(item => typeof item === 'string').join(' · ') : '';

  const headerTitle = assessment ? assessment.title : legacyFinding.title;
  const headerTone = assessment
    ? assessment.outcome === 'clear'
      ? 'slate'
      : 'amber'
    : legacyFinding.tone;
  const headerSummary = assessment ? assessment.summary : legacyFinding.summary;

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

  return <section className="panel image-findings" aria-label="Image findings">
    <div className="image-finding-title">
      <span className={'image-finding-icon tone-' + headerTone}>{running ? <Activity size={19} /> : headerTone === 'amber' ? <AlertTriangle size={19} /> : <ScanLine size={19} />}</span>
      <div>
        <h2>{running ? 'Analyzing image' : headerTitle}</h2>
        <p role="status">{running ? active.length ? active.map(task => techniques[task.check].name).join(' · ')
          : 'Preparing next checks' : headerSummary}</p>
        {running && <small>{done} of {tasks.length} scheduled checks resolved</small>}
      </div>
    </div>
    {running && <ol className="image-stage-list">
      {tasks.map(task => <li key={task.id}><b>{techniques[task.check].name}</b><span>{task.state}</span></li>)}
    </ol>}
    {!running && !assessment?.findings.length && legacyFinding.sceneLead && legacyFinding.sceneReleased && <div className="image-scene">
      <h3>{legacyFinding.sceneTitle}</h3><p>{legacyFinding.sceneSummary}</p>{sceneDetails && <small>Possible explanations · {sceneDetails}</small>}
    </div>}
    {!running && !assessment?.findings.length && legacyFinding.scene && legacyFinding.scene.state === 'unavailable' && <p className="image-scene-note">Scene review unavailable</p>}
    {!running && !!assessment?.findings.length && <div className="image-finding-exhibits">
      <h3>Assessed findings</h3>
      <ul>{assessment.findings.map(finding => {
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
        return <li key={finding.id}>
          <div className="image-finding-head">
            <b>{finding.scope} · {finding.title}</b>
            <span className={`qa-pill tone-${statusTone}`}>{finding.status}</span>
          </div>
          <p>{finding.summary}</p>
          {finding.limitation && <small>{finding.limitation}</small>}
          {finding.review && <p className="image-finding-review-note" role="note">
            <b>Review · {finding.review.decision}</b> · {finding.review.rationale}
          </p>}
          {(canInspect || canCompare || (onReview && evidence && op.supported && !isEditing)) && (
            <div className="image-finding-actions">
              {canInspect && <button type="button" className="secondary small" onClick={() => {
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
        </li>;
      })}</ul>
    </div>}
    {!running && !assessment?.findings.length && !!legacyFinding.followUps.length && <div className="image-finding-exhibits">
      <h3>Specialist findings</h3>
      <ul>{legacyFinding.followUps.map(task => <li key={task.id}>
        <b>{techniques[task.check].scope} · {techniques[task.check].name}</b>
        <p>{task.observation?.summary}</p>
        {onSelect && exhibits.includes(task) && <button type="button" className="secondary small" onClick={() => onSelect(task)}>View {techniques[task.check].scope.toLowerCase()} exhibit</button>}
      </li>)}</ul>
    </div>}
    <details className="image-finding-details" open={showDetails || undefined}>
      <summary>Details</summary>
      {legacyFinding.scene && (!assessment?.findings.some(f => f.scope === 'scene') || !!sceneDetails) && <div className="image-scene">
        <h3>{legacyFinding.sceneLead ? legacyFinding.sceneTitle + ' · preliminary observation' : 'Scene review'}</h3>
        <p>{legacyFinding.sceneSummary}</p>{sceneDetails && <small>Possible explanations · {sceneDetails}</small>}
      </div>}
      {route && <><h3>Selected checks</h3><ul>{route.choices.map(choice => <li key={choice.check}>
        <b>{techniques[choice.check].name}</b> · {choice.selected ? 'Selected' : 'Skipped'} · {choice.reason}
      </li>)}</ul></>}
      {!!blends.length && <><h3>Synthesis blends</h3>
        {blends.map(blend => <div key={blend.id}><b>{blend.id} · {blend.label} · {blend.value}</b>
          <ul>{blend.inputs.map(input => <li key={input}>{input}</li>)}</ul></div>)}
      </>}
      {!!faces.length && <><h3>Paired face-crop scores</h3><div className="table-scroll"><table className="history-table">
        <thead><tr><th>Crop</th><th>DFD-HR</th><th>SBI</th></tr></thead>
        <tbody>{faces.map(face => <tr key={face.id}><td>{face.id}</td>
          <td>{face.dfd?.toFixed(3) || 'Unavailable'}</td><td>{face.sbi?.toFixed(3) || 'Unavailable'}</td></tr>)}</tbody>
      </table></div></>}
      {!!measurements.rows.length && <><h3>Physical image measurements</h3><p>Working grid {measurements.grid}. These values describe the image’s pixel structure.</p>
        <dl className="qa-meta-list credential-details">{measurements.rows.map(row =>
          <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></>}
      {typeof measurements.status === 'string' && <p>{measurements.status}</p>}
      <h3>Methods</h3>
      <ul>{tasks.filter(task => task.check !== 'scene' && task.check !== 'credentials').map(task => <li key={task.id}>
        <b>{techniques[task.check].name}</b> · {task.state}
        {task.observation?.score != null && <> · Score {task.observation.score.toFixed(3)}{task.check === 'synthesis' && ' / 1 · W4 cutoff 0.500'}</>}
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
  </section>;
}
