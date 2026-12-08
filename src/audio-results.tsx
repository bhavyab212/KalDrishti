import { FileAudio, LoaderCircle, CheckCircle2, AlertCircle } from 'lucide-react';
import { isAudioCheck, techniques } from './analysis-catalog';
import type { AudioFinding, Task } from './contracts';

export function audioTimestamp({ startSec, endSec }: AudioFinding) {
  return startSec === endSec ? `${startSec.toFixed(2)} s` : `${startSec.toFixed(2)}–${endSec.toFixed(2)} s`;
}

export function AudioResults({ tasks, onSeek, onSelect }: {
  tasks: Task[]; onSeek?: (time: number) => void; onSelect?: (taskId: string) => void;
}) {
  const checks = tasks.filter(task => isAudioCheck(task.check) || task.observation?.metadata?.audioReference === true);
  if (!checks.length) return null;
  return <section className="panel cw-card audio-results" aria-label="Audio findings">
    <div className="cw-card-head"><h2><FileAudio size={17} /> Audio findings</h2></div>
    <p className="cw-muted-p">Read each finding within its stated scope. Scores measure the response of each method.</p>
    <div className="audio-results-grid">{checks.map(task => {
      const observation = task.observation;
      const threshold = observation?.metadata?.threshold;
      const flagged = observation?.metadata?.flagged === true;
      const score = observation?.score;
      const pending = task.state === 'running' || task.state === 'queued';
      const unavailable = ['failed', 'unavailable', 'inconclusive', 'cancelled', 'interrupted', 'inapplicable'].includes(task.state);
      return <article key={task.id} className={'audio-finding' + (pending ? ' is-running' : '')}>
        <header><h3>{techniques[task.check].scope}</h3><span className={`qa-pill tone-${flagged ? 'amber' : 'slate'}`}>
          {pending ? (task.state === 'running' ? 'Running' : 'Queued') : flagged ? 'Review lead' : score != null ? 'Scored' : task.state.replace(/^./, c => c.toUpperCase())}
        </span></header>
        <p className="audio-method">{observation?.methodVersion || techniques[task.check].name} · {techniques[task.check].method}</p>
        <div className="audio-finding-summary">
          {pending ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : unavailable || flagged ? <AlertCircle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
          <p>{observation?.summary || task.reason || (task.state === 'running' ? 'The local model is processing this recording.' : task.state === 'queued' ? 'Waiting for this check to start.' : 'No result was recorded for this check.')}</p>
        </div>
        {pending && <div className="audio-processing-track" aria-label="Processing, duration unknown"><span /></div>}
        {score != null && <dl className="audio-score">
          <div><dt>Method score</dt><dd>{score.toPrecision(4)}</dd></div>
          {typeof threshold === 'number' && <div><dt>{task.check === 'audioPartial' ? 'Span start cutoff' : 'Cutoff'}</dt><dd>{threshold}</dd></div>}
          {observation?.device && <div><dt>Device</dt><dd>{observation.device}</dd></div>}
        </dl>}
        {score != null && <p className="audio-score-explainer">This is a method output{typeof threshold === 'number' ? ' compared with the displayed cutoff' : ''}. Interpret it within this check’s scope.</p>}
        {observation?.coverage && <p className="cw-muted-p"><b>Coverage</b> · {observation.coverage}</p>}
        {!!observation?.audioFindings?.length && <details className="audio-exhibits" open={flagged}>
          <summary>{observation.audioFindings.length} sampled or flagged timestamps</summary>
          <ul>{observation.audioFindings.map((finding, i) => <li key={i}>
            {onSeek ? <button type="button" className="secondary small" onClick={() => onSeek(finding.startSec)}>{audioTimestamp(finding)}</button>
              : <b>{audioTimestamp(finding)}</b>}
            <span>{finding.label}{finding.score == null ? '' : ` · ${finding.score.toPrecision(4)}`}</span>
          </li>)}</ul>
        </details>}
        {observation?.detail && <p className="cw-muted-p">{observation.detail}</p>}
        {onSelect && <button type="button" className="secondary small" onClick={() => onSelect(task.id)}>Inspect check and notes</button>}
      </article>;
    })}</div>
  </section>;
}

