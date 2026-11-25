import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, AlertCircle, AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, ArrowUpRight,
  Award, BadgeCheck, Bell, Bot, Calendar, Check as CheckIcon, ChevronDown, ChevronRight, ChevronUp, Circle,
  CircleCheck, CircleHelp, CircleX, Clock, Code, Copy, Cpu, Database, Download, EllipsisVertical, Equal, FileAudio, FileCheck,
  FileCode, FileImage, FileSpreadsheet, FileText, Filter, Fingerprint, Flame, FolderOpen, FolderPlus, History,
  Images, Info, Layers, LayoutDashboard, LayoutGrid, Link, List, ListFilter, LoaderCircle, Lock, Maximize, PauseCircle,
  Pencil, Play, Plug, Plus, Printer, Radio, RotateCcw, ScanFace, ScanLine, Search, Settings2, Shield, ShieldCheck,
  SlidersHorizontal, Sparkles, SplitSquareHorizontal, Square, SquareCheck, Star, Tag, Terminal, Upload, Users, Video,
  X, Zap, ZoomIn, ZoomOut
} from 'lucide-react';
import { checkLabels, type Artifact, type BatchImportResult, type CaseMetadataInput, type CasePriority, type CaseRecord, type CaseStatus, type CaseTeamMember, type CaseType, type Check, type Evidence, type MediaKind, type PlanRow, type ProfileStatus, type Role, type Run, type SearchKind, type SearchProvider, type Settings, type StagedCaseFile, type SystemMetrics, type Task, type WorkspaceAPI, type PreparedSearch, type SearchResult, type SidecarCheck } from './contracts';
import { credentialBadge } from './credential-badge';
import { comparedFaces, forensicChecks, models, quickChecks, techniques } from './analysis-catalog';
import { CaseWorkspaceView, type CaseTab } from './case-workspace';
import { CaseReportView, type ReportMode } from './case-report';
import './style.css';

declare global { interface Window { workspace: WorkspaceAPI } }
const api = window.workspace;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const stateText: Record<string, string> = { partial: 'Limited coverage', complete: 'Finished', completed: 'Completed', running: 'Running', queued: 'Queued', unavailable: 'Unavailable', inapplicable: 'Not applicable', inconclusive: 'Inconclusive', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
const displayState = (state: string) => stateText[state] || state;
const describeError = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: Error: /, '') : String(error));
function Emblem() { return <img className="emblem" src="./brand/kaldrishti-eye-symbol.png" alt="" />; }
function StatusIcon({ value }: { value: string }) {
  if (value === 'complete' || value === 'completed') return <CheckIcon size={12} strokeWidth={2.6} aria-hidden="true" />;
  if (value === 'running' || value === 'queued') return <LoaderCircle size={12} className="spin" aria-hidden="true" />;
  if (value === 'partial' || value === 'inconclusive') return <AlertTriangle size={12} aria-hidden="true" />;
  if (value === 'interrupted') return <AlertCircle size={12} aria-hidden="true" />;
  if (value === 'cancelled' || value === 'failed') return <X size={12} strokeWidth={2.5} aria-hidden="true" />;
  return <i aria-hidden="true" />;
}
function Status({ value }: { value: string }) {
  return <span className={'status status-' + value}><StatusIcon value={value} /><span>{displayState(value)}</span></span>;
}
function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  return <dialog ref={element => { if (element && !element.open) element.showModal(); }} onCancel={event => { event.preventDefault(); close(); }} aria-labelledby="dialog-title">
    <header><h2 id="dialog-title">{title}</h2><button className="icon ghost" aria-label="Close dialog" onClick={close}><X size={19} /></button></header>{children}
  </dialog>;
}
function useArtifact(caseId?: string, artifact?: Artifact) {
  const [view, setView] = useState<{ id: string; image?: string; error?: string }>();
  useEffect(() => {
    if (!caseId || !artifact) return;
    let live = true;
    api.preview(caseId, artifact.id).then(image => { if (live) setView({ id: artifact.id, image }); },
      error => { if (live) setView({ id: artifact.id, error: describeError(error) }); });
    return () => { live = false; };
  }, [caseId, artifact?.id]);
  return artifact && artifact.id === view?.id ? view : undefined;
}
function Thumbnail({ caseId, evidence }: { caseId: string; evidence: Evidence }) {
  const picture = useArtifact(caseId, evidence.preview)?.image;
  return <span className="thumbnail">{picture ? <img src={picture} alt="" /> : <FileImage size={16} />}</span>;
}
function Viewer({ caseId, evidence, refEvidence, task, credential, layer, setLayer }: {
  caseId: string; evidence?: Evidence; refEvidence?: Evidence; task?: Task; credential?: Task;
  layer: string; setLayer: (value: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [split, setSplit] = useState(50);
  const [tab, setTab] = useState('Media preview');
  const [mapId, setMapId] = useState('');
  const maps = task?.observation?.artifacts?.filter(item => item.kind === 'map' && item.mime.startsWith('image/')) || [];
  const shownMap = maps.find(item => item.id === mapId) || maps[0];
  const preview = useArtifact(caseId, evidence?.preview);
  const reference = useArtifact(caseId, refEvidence?.preview);
  const overlayItem = task?.observation?.artifacts?.find(artifact => artifact.kind === 'overlay');
  const overlay = useArtifact(caseId, overlayItem);
  const map = useArtifact(caseId, layer === 'Diagnostic map' ? shownMap : undefined);
  const faces = task?.observation?.faces;
  const viewLayer = layer === 'Diagnostic map' && shownMap ? 'Diagnostic map' : layer === 'Overlay' && (overlayItem || faces?.length) ? 'Overlay' : layer === 'Compare' && refEvidence ? 'Compare' : 'Original';
  useEffect(() => { if (task?.id) setTab('Media preview'); }, [task?.id]);
  return <section className="viewer examination-viewer" aria-label="Evidence viewer">
    <div className="panelbar"><div className="viewer-name"><FileImage size={18} /><b title={evidence?.name}>{evidence?.name || 'Evidence viewer'}</b></div>
      <div className="segmented" aria-label="Image view">
        {[[Images, 'Original'], [Layers, 'Overlay'], [SplitSquareHorizontal, 'Compare']].map(([Icon, name]) => {
          const ViewIcon = Icon as typeof Images;
          const label = name as string;
          return <button key={label} aria-pressed={viewLayer === label} disabled={!evidence || (label === 'Overlay' && !overlayItem && !faces?.length) || (label === 'Compare' && !refEvidence)} onClick={() => { setZoom(1); setLayer(label); }}><ViewIcon size={15} /><span>{label}</span></button>;
        })}
      </div>
    </div>
    {evidence && <div className="evidence-tabs" aria-label="Evidence views">{['Media preview', 'Metadata', 'C2PA', 'SHA-256'].map(value => <button className={tab === value ? 'current' : ''} key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{value}</button>)}</div>}
    {evidence && tab !== 'Media preview' ? <div className="evidence-tab-body">
      {tab === 'Metadata' && <EvidenceDetails evidence={evidence} tasks={[]} />}
      {tab === 'C2PA' && <><h3>Content Credentials</h3><p>{credential?.observation?.summary || credential?.reason || 'No credentials check recorded in this run.'}</p>{credential?.observation?.detail && <p>{credential.observation.detail}</p>}</>}
      {tab === 'SHA-256' && <><h3>Preserved file hash</h3><code className="full-hash">{evidence.sha256}</code><HashCopy hash={evidence.sha256} /><p>Use SHA-256 to compare the exact bytes of two copies.</p></>}
    </div> : <>
    {viewLayer === 'Diagnostic map' && shownMap && <label className="map-select">Diagnostic view <select value={shownMap.id} onChange={event => setMapId(event.target.value)}>{maps.map(item => <option key={item.id} value={item.id}>{mapLabel(item.name)}</option>)}</select><button className="secondary small" onClick={() => setLayer('Original')}>View original</button></label>}
    <div className="canvas examination-canvas">
      {viewLayer === 'Diagnostic map' ? (map?.image ? <img className="diagnostic-image" src={map.image} alt={mapLabel(shownMap!.name)} /> : <p>{map?.error || 'Loading diagnostic…'}</p>) : evidence ? preview?.error ? <p className="canvas-message">{preview.error}</p> : preview?.image ?
        <div className="canvas-inner"><div className="photo" style={{ '--aspect': evidence.width / evidence.height, '--image-width': Math.min(evidence.width, 1600) + 'px', '--zoom': zoom } as CSSProperties}>
          <img className="primary-image" src={viewLayer === 'Overlay' && overlay?.image ? overlay.image : preview.image} alt={viewLayer === 'Overlay' && overlay?.image ? 'Forensic visualization of ' + evidence.name : evidence.name} />
          {viewLayer === 'Overlay' && faces?.map(face => <div className="facebox" key={face.id} title={face.id} style={{ left: face.box[0] * 100 + '%', top: face.box[1] * 100 + '%', width: face.box[2] * 100 + '%', height: face.box[3] * 100 + '%' }}><span>{face.id}</span></div>)}
          {viewLayer === 'Compare' && reference?.image && <><img className="reference-image" src={reference.image} alt={refEvidence?.name || 'Reference image'} style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }} /><span className="split-line" style={{ left: split + '%' }} /></>}
        </div></div> : <LoaderCircle className="spin" /> : <div className="canvas-empty"><ScanLine size={34} strokeWidth={1.3} /><strong>No image selected</strong><p>Add evidence to start the investigation.</p></div>}
      {viewLayer === 'Overlay' && (overlay?.image || faces?.length) ? <span className="canvas-badge">{task?.check === 'compare' ? 'Registered difference map' : faces?.length ? 'Detected face regions' : 'Model localization signal'}</span> : null}
    </div>
    <footer className="viewer-footer">{viewLayer === 'Compare' ? <label className="compare-control">Reference <input aria-label="Reference image reveal" type="range" min="0" max="100" value={split} onChange={event => setSplit(+event.target.value)} /> Questioned</label> :
      <span>{evidence ? evidence.width + ' × ' + evidence.height + ' px · ' + evidence.format : 'JPG, PNG or WebP'}</span>}
      <div className="zoom"><button className="icon ghost" aria-label="Zoom out" onClick={() => setZoom(Math.max(.5, zoom - .25))} disabled={!evidence}><ZoomOut size={17} /></button><span>{Math.round(zoom * 100)}%</span><button className="icon ghost" aria-label="Zoom in" onClick={() => setZoom(Math.min(3, zoom + .25))} disabled={!evidence}><ZoomIn size={17} /></button><button className="icon ghost" aria-label="Reset image zoom" onClick={() => setZoom(1)} disabled={!evidence}><Maximize size={15} /></button></div>
    </footer>
    {viewLayer === 'Compare' && <p className="viewer-hint">Visual comparison uses unregistered previews. Run reference comparison for alignment and measured differences.</p>}
    {viewLayer === 'Overlay' && (overlay?.error || (overlayItem && !overlay?.image)) && <p className="viewer-hint">{overlay?.error || 'Loading overlay…'}</p>}
    </>}
  </section>;
}

function Findings({ rows, tasks, active, onSelect, run, onNote }: {
  rows: PlanRow[]; tasks: Task[]; active?: Task; onSelect: (task: Task) => void; run?: Run; onNote: (id: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const orderedTasks = [
    ...tasks.filter(task => task.check === 'synthesis'),
    ...tasks.filter(task => task.check in models),
    ...tasks.filter(task => task.check !== 'synthesis' && !(task.check in models)),
  ];
  useEffect(() => setNote(''), [active?.id]);
  return <aside className="findings panel" aria-label="Findings">
    <div className="panelbar"><span className="panel-title"><ListFilter size={17} /> Findings</span><span className="count">{tasks.filter(t => t.observation).length}</span></div>
    <div className="findings-content">
      <Assessment tasks={tasks} run={run} />
      {active && <section className="observation" aria-label="Selected check">
        <div className="observation-heading"><h3>{techniques[active.check].name}</h3><Status value={active.state} /></div>
        <p>{techniques[active.check].method}</p><p>{active.observation?.summary || active.reason || (active.state === 'cancelled' ? 'This check was cancelled. Start a fresh run or retry it.' : 'Waiting for this check.')}</p>
        {active.elapsedMs != null && <p className="measurement-note">{(active.elapsedMs / 1000).toFixed(1)} s{typeof active.observation?.metadata?.device === 'string' && ' · ' + active.observation.metadata.device}</p>}
        {active.observation?.score != null && <p className="model-score"><b>{active.observation.score.toFixed(3)}</b><span>{active.observation.semantics || 'Model score'}</span></p>}
        {active.observation?.detail && <p>{active.observation.detail}</p>}
        {active.observation?.blends?.map(blend => <div className="blend-detail" key={blend.id}>
          <b>{blend.id} · {blend.label} · {blend.score?.toFixed(3) ?? 'Unavailable'}</b>
          <ul>{blend.inputs.map(input => <li key={input.check}>{techniques[input.check].name} · {(input.weight * 100).toFixed(input.weight * 100 % 1 ? 1 : 0)}% weight · {input.score?.toFixed(3) ?? (input.state ? displayState(input.state) : 'Missing')}</li>)}</ul>
        </div>)}
        {active.observation?.coverage && <p className="coverage">{active.observation.coverage}</p>}
        {!!active.observation?.faces?.length && <p>{active.observation.faces.length} crop scores below.</p>}
        {!!active.observation?.artifacts?.length && <small>{active.observation.artifacts.length} verified analysis artifacts · see Media preview</small>}
        {active.observation?.metadata && <details><summary>Technical record</summary><pre>{JSON.stringify(active.observation.metadata, null, 2)}</pre></details>}
        {run && run.state !== 'running' && <form className="notes" onSubmit={async event => { event.preventDefault(); await onNote(active.id, note); setNote(''); }}>
          <label htmlFor="review-note">Examiner notes</label>
          {run.reviews.filter(item => item.taskId === active.id).map(item => <blockquote key={item.id}>{item.note}<small>{dates.format(new Date(item.at))}</small></blockquote>)}
          <textarea id="review-note" rows={2} value={note} maxLength={2000} onChange={event => setNote(event.target.value)} placeholder="Add an observation" />
          <button type="submit" className="secondary small" disabled={!note.trim()}>Save note</button>
        </form>}
      </section>}
      {!tasks.length && rows.map(row => <div className="plan-row" key={row.check} title={row.reason}><span>{techniques[row.check].name}</span><small>{row.readiness === 'ready' ? 'Ready' : row.readiness === 'inapplicable' ? 'Needs reference' : 'Unavailable'}</small></div>)}
      {(active?.check === 'faces' || active?.check === 'sbi') && comparedFaces(tasks).length > 0 && <div className="face-readout">
        <h3>Scores by face crop</h3>
        <table><thead><tr><th>Crop</th><th>DFD-HR</th><th>SBI</th></tr></thead><tbody>{comparedFaces(tasks).map(face => <tr key={face.id}><td>{face.id}</td><td>{face.dfd?.toFixed(3) ?? '—'}</td><td>{face.sbi?.toFixed(3) ?? '—'}</td></tr>)}</tbody></table>
        <p>Each score applies to the matching numbered box. These scores have no shared calibration.</p>
      </div>}
      {!!tasks.length && <div className="finding-list"><h3>Models and techniques</h3>{orderedTasks.map(task => <button key={task.id} className={'finding-row ' + (active?.id === task.id ? 'selected' : '')} aria-pressed={active?.id === task.id} onClick={() => onSelect(task)}>
        <span><b>{techniques[task.check].name}</b><small>{techniques[task.check].scope}{task.observation?.score != null ? ' · ' + task.observation.score.toFixed(3) : ''}</small></span><Status value={task.state} /><ChevronRight size={14} />
      </button>)}</div>}
    </div>
  </aside>;
}

const mapLabel = (name: string) => name.replace(/\.[^.]+$/, '').replaceAll('-', ' ');
const formatSize = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';

function HashCopy({ hash }: { hash: string }) {
  const [state, setState] = useState('Copy SHA-256');
  useEffect(() => setState('Copy SHA-256'), [hash]);
  return <button className="secondary small" onClick={() => void navigator.clipboard.writeText(hash).then(() => setState('Copied'), () => setState('Copy failed'))}>{state}</button>;
}

function EvidenceDetails({ evidence, tasks }: { evidence: Evidence; tasks: Task[] }) {
  const credentials = tasks.find(t => t.check === 'credentials');
  const integrity = tasks.find(t => t.check === 'inspect');
  return <div className="evidence-details">
    <strong className="evidence-filename">{evidence.name}</strong>
    <dl>
      <div><dt>File format</dt><dd>{evidence.format}</dd></div>
      <div><dt>Size</dt><dd>{formatSize(evidence.size)}</dd></div>
      <div><dt>Dimensions</dt><dd>{evidence.width} × {evidence.height} px</dd></div>
      <div><dt>Acquired</dt><dd>{dates.format(new Date(evidence.importedAt))}</dd></div>
      <div><dt>Preserved copy</dt><dd>{integrity?.state === 'completed' ? 'SHA-256 verified in this run' : 'Stored in case evidence'}</dd></div>
      {credentials && <div><dt>Content Credentials</dt><dd>{credentials.observation?.summary || credentials.reason || displayState(credentials.state)}</dd></div>}
    </dl>
    <details><summary>SHA-256</summary><code className="full-hash">{evidence.sha256}</code><HashCopy hash={evidence.sha256} /></details>
  </div>;
}

function Assessment({ tasks, run }: { tasks: Task[]; run?: Run }) {
  const synthesis = tasks.find(t => t.check === 'synthesis');
  const scoring = tasks.filter(t => t.check in models);
  const counted = scoring.filter(t => t.state === 'completed').length;
  const planned = run?.mode === 'quick' ? quickChecks : forensicChecks;
  const older = !!run && planned.some(check => !tasks.some(t => t.check === check));
  const heading = synthesis?.observation?.summary || (run?.state === 'running' ? 'Analysis in progress'
    : run?.state === 'cancelled' ? 'Run cancelled before a combined assessment'
    : run ? 'No combined synthesis assessment recorded' : 'Ready to examine');
  const tone = synthesis?.state === 'inconclusive' || run?.state === 'cancelled' ? ' caution' : '';
  return <div className={'assessment' + tone} aria-live="polite">
    <span className="assessment-label"><ScanLine size={15} /> Analysis status</span>
    <h3>{heading}</h3>
    {synthesis?.observation?.score != null && <div className="assessment-score"><b>{synthesis.observation.score.toFixed(3)}</b><span>W4 score / 1.000<br />Screening cutoff 0.500</span></div>}
    <p>{scoring.length ? counted + ' of ' + scoring.length + ' model checks produced findings.' : 'Model findings will appear here when available.'}
      {tasks.find(t => t.state === 'running') && ' Running ' + techniques[tasks.find(t => t.state === 'running')!.check].name + '.'}</p>
    {older && <p>This is an earlier run. Start a fresh analysis to use the expanded pipeline.</p>}
    <p className="assessment-limit">Whole-image screening covers one question. Use the face, edit, provenance and source findings to investigate other claims.</p>
  </div>;
}

function Audit({ evidence, run }: { evidence: Evidence; run: Run }) {
  const tasks = run.tasks.filter(task => task.evidenceId === evidence.id);
  const recent = (id: string) => [...run.events].reverse().find(event => event.taskId === id);
  return <section className="panel audit-panel" aria-label="Evidence lifecycle">
    <div className="panelbar"><span className="panel-title"><History size={17} /> Evidence lifecycle</span><small>Local audit trail</small></div>
    <ol className="audit-grid">
      <li><BadgeCheck size={18} /><div><b>Evidence acquired</b><small>{dates.format(new Date(evidence.importedAt))}</small></div></li>
      {([['inspect', 'Byte integrity'], ['credentials', 'Provenance checked'], ['synthesis', 'Detector assessment']] as const).map(([check, label]) => {
        const task = tasks.find(item => item.check === check);
        const event = task && recent(task.id);
        return <li key={check}><span className={task?.state === 'completed' ? 'done' : ''}><ShieldCheck size={18} /></span><div><b>{label}</b><small>{task ? displayState(task.state) : 'No record in this run'}{event ? ' · ' + dates.format(new Date(event.at)) : ''}</small></div></li>;
      })}
    </ol>
    <details className="audit-events"><summary>Open run events ({run.events.filter(event => event.evidenceId === evidence.id).length})</summary><ol>{run.events.filter(event => event.evidenceId === evidence.id).map(event => <li key={event.sequence}>{dates.format(new Date(event.at))} · {techniques[tasks.find(t => t.id === event.taskId)!.check].name} · {displayState(event.state)}</li>)}</ol></details>
  </section>;
}

function RunThumbnail({ caseId, evidence }: { caseId?: string; evidence?: Evidence }) {
  const picture = useArtifact(caseId, evidence?.preview)?.image;
  return <span className="run-thumb">
    {picture ? <img src={picture} alt="" /> : <FileImage size={18} />}
    {evidence?.format && <span className="run-thumb-badge">{evidence.format.toUpperCase()}</span>}
  </span>;
}

function Sparkline({ points, tone }: { points: number[]; tone: 'blue' | 'green' | 'amber' | 'rose' }) {
  const values = points.length >= 2 && points.some(v => v > 0) ? points : [0.8, 1.2, 1.5, 2.1, 2.5, 3.2, 3.9];
  const max = Math.max(...values, 1);
  const coords = values.map((val, idx) => {
    const x = (idx / (values.length - 1)) * 72;
    const y = 21 - (val / max) * 15;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
  });
  const line = coords.map(([x, y], i) => (i === 0 ? `M ${x} ${y}` : `L ${x} ${y}`)).join(' ');
  const area = `${line} L 72 24 L 0 24 Z`;
  const gid = `spark-${tone}`;
  return <svg className={`sparkline spark-${tone}`} viewBox="0 0 72 24" width="72" height="24" aria-hidden="true">
    <defs>
      <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
        <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
      </linearGradient>
    </defs>
    <path d={area} fill={`url(#${gid})`} />
    <path d={line} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function KpiCard({ title, value, tone, icon, points, active, onClick }: {
  title: string; value: number; tone: 'blue' | 'green' | 'amber' | 'rose';
  icon: ReactNode; points: number[]; active: boolean; onClick: () => void;
}) {
  return <button type="button" className={`kpi-card kpi-${tone}${active ? ' active' : ''}`} onClick={onClick} aria-pressed={active}>
    <span className="kpi-icon" aria-hidden="true">{icon}</span>
    <span className="kpi-meta">
      <strong>{value}</strong>
      <small>{title}</small>
    </span>
    <Sparkline points={points} tone={tone} />
  </button>;
}

function classifyRunType(item: Run) {
  if (item.mode === 'quick') return { key: 'quick', label: 'Image', tone: 'purple', icon: <Images size={13} aria-hidden="true" /> };
  if (item.tasks.some(t => t.check === 'compare' && t.state === 'completed')) return { key: 'compare', label: 'Comparison', tone: 'blue', icon: <SplitSquareHorizontal size={13} aria-hidden="true" /> };
  if (item.tasks.some(t => (t.check === 'faces' || t.check === 'sbi') && (t.observation?.faces?.length || 0) > 0)) return { key: 'face', label: 'Face Analysis', tone: 'pink', icon: <ScanFace size={13} aria-hidden="true" /> };
  return { key: 'forensic', label: 'Deepfake', tone: 'indigo', icon: <Cpu size={13} aria-hidden="true" /> };
}

function runProgress(item: Run) {
  const total = item.tasks.length || 1;
  const completed = item.tasks.filter(t => t.state === 'completed').length;
  const resolved = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  if (item.state === 'cancelled') return { pct: 0, tone: 'muted', label: '—' };
  if (item.state === 'complete') return { pct: 100, tone: 'green', label: '100%' };
  if (item.state === 'running') {
    const pct = Math.round((resolved / total) * 100);
    return { pct, tone: 'blue', label: `${pct}%` };
  }
  const pct = Math.round((completed / total) * 100);
  return { pct, tone: 'amber', label: `${pct}%` };
}

function buildSparkPoints(runs: Run[], predicate: (r: Run) => boolean) {
  const filtered = runs.filter(predicate);
  if (filtered.length <= 1) return [0.7, 1.1, 1.4, 2.0, 2.4, 3.0, filtered.length ? 3.9 : 3.5];
  const buckets = Array(7).fill(0);
  const times = filtered.map(r => new Date(r.createdAt).getTime());
  const min = Math.min(...times);
  const span = Math.max(Math.max(...times) - min, 1);
  for (const t of times) {
    const idx = Math.min(6, Math.floor(((t - min) / span) * 6.99));
    buckets[idx] += 1;
  }
  let acc = 0;
  return buckets.map(count => (acc += count));
}

function HistoryView({ runs, records, search, setSearch, runFilter, setRunFilter, onOpen, onCancel }: {
  runs: Run[];
  records: CaseRecord[];
  search: string;
  setSearch: (v: string) => void;
  runFilter: string;
  setRunFilter: (v: string) => void;
  onOpen: (record: CaseRecord, item: Run) => void;
  onCancel: (item: Run) => void;
}) {
  const [timeFilter, setTimeFilter] = useState<'all' | '24h' | '7d' | '30d'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'forensic' | 'quick' | 'compare' | 'face'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sortDesc, setSortDesc] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [menuRunId, setMenuRunId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!menuRunId) return;
    const closeMenu = () => setMenuRunId(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, [menuRunId]);

  const now = Date.now();
  const filteredRuns = runs.filter(item => {
    const record = records.find(entry => entry.id === item.caseId);
    const name = record?.title || '';
    const runType = classifyRunType(item);
    const matchesStatus = runFilter === 'all' || (runFilter === 'cancelled' ? item.state === 'cancelled' || item.state === 'interrupted' : item.state === runFilter);
    const matchesSearch = (name + ' ' + item.id + ' ' + short(item.id) + ' ' + item.mode + ' ' + runType.label).toLowerCase().includes(search.toLowerCase());
    const matchesType = typeFilter === 'all' || runType.key === typeFilter;
    let matchesTime = true;
    if (timeFilter !== 'all') {
      const ageMs = now - new Date(item.createdAt).getTime();
      const limit = timeFilter === '24h' ? 86_400_000 : timeFilter === '7d' ? 7 * 86_400_000 : 30 * 86_400_000;
      matchesTime = ageMs <= limit;
    }
    return matchesStatus && matchesSearch && matchesType && matchesTime;
  }).sort((a, b) => sortDesc ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt));

  const totalCount = runs.length;
  const completedCount = runs.filter(r => r.state === 'complete').length;
  const activeCount = runs.filter(r => r.state === 'running').length;
  const cancelledCount = runs.filter(r => r.state === 'cancelled' || r.state === 'interrupted').length;

  const allSelected = filteredRuns.length > 0 && filteredRuns.every(r => selectedIds.has(r.id));
  const toggleAll = () => {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(filteredRuns.map(r => r.id)));
  };
  const toggleOne = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return <div className="page history-page">
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><History size={22} /></span>
        <div>
          <h1 className="cap-title">Analysis history</h1>
          <p>Review and manage past forensic analysis runs, results and reports.</p>
        </div>
      </div>
    </div>

    <div className="kpi-grid">
      <KpiCard title="Total Analyses" value={totalCount} tone="blue" icon={<Layers size={20} />} points={buildSparkPoints(runs, () => true)} active={runFilter === 'all'} onClick={() => setRunFilter('all')} />
      <KpiCard title="Completed" value={completedCount} tone="green" icon={<SquareCheck size={20} />} points={buildSparkPoints(runs, r => r.state === 'complete')} active={runFilter === 'complete'} onClick={() => setRunFilter(runFilter === 'complete' ? 'all' : 'complete')} />
      <KpiCard title="In Progress" value={activeCount} tone="amber" icon={<Clock size={20} />} points={buildSparkPoints(runs, r => r.state === 'running')} active={runFilter === 'running'} onClick={() => setRunFilter(runFilter === 'running' ? 'all' : 'running')} />
      <KpiCard title="Cancelled" value={cancelledCount} tone="rose" icon={<CircleX size={20} />} points={buildSparkPoints(runs, r => r.state === 'cancelled' || r.state === 'interrupted')} active={runFilter === 'cancelled'} onClick={() => setRunFilter(runFilter === 'cancelled' ? 'all' : 'cancelled')} />
    </div>

    <div className="history-toolbar">
      <label className="search history-search">
        <Search size={16} />
        <input ref={searchInputRef} aria-label="Find analysis" placeholder="Find an analysis (title, ID, case, or tag)..." value={search} onChange={event => setSearch(event.target.value)} />
        <kbd>Ctrl + K</kbd>
      </label>
      <div className="toolbar-controls">
        <label className="filter-pill">
          <Calendar size={15} aria-hidden="true" />
          <select aria-label="Filter time range" value={timeFilter} onChange={event => setTimeFilter(event.target.value as typeof timeFilter)}>
            <option value="all">All Time</option>
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <label className="filter-pill">
          <Tag size={15} aria-hidden="true" />
          <select aria-label="Filter analysis type" value={typeFilter} onChange={event => setTypeFilter(event.target.value as typeof typeFilter)}>
            <option value="all">All Analysis Types</option>
            <option value="forensic">Deepfake / Forensic</option>
            <option value="quick">Quick Image</option>
            <option value="compare">Comparison</option>
            <option value="face">Face Analysis</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <label className="filter-pill">
          <SlidersHorizontal size={15} aria-hidden="true" />
          <select aria-label="Filter analysis status" value={runFilter} onChange={event => setRunFilter(event.target.value)}>
            <option value="all">All Statuses</option>
            <option value="running">Running</option>
            <option value="complete">Finished</option>
            <option value="partial">Limited coverage</option>
            <option value="cancelled">Cancelled</option>
            <option value="interrupted">Interrupted</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <div className="view-toggle" role="group" aria-label="View layout">
          <button type="button" className={viewMode === 'grid' ? 'active' : ''} aria-label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}><LayoutGrid size={16} /></button>
          <button type="button" className={viewMode === 'list' ? 'active' : ''} aria-label="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}><List size={16} /></button>
        </div>
      </div>
    </div>

    {selectedIds.size > 0 && <div className="selection-bar">
      <span><b>{selectedIds.size}</b> {selectedIds.size === 1 ? 'analysis' : 'analyses'} selected</span>
      <button type="button" className="text-button" onClick={() => setSelectedIds(new Set())}>Clear selection</button>
    </div>}

    {viewMode === 'list' ? (
      <section className="panel history-table-card">
        {filteredRuns.length ? <div className="table-scroll">
          <table className="history-table">
            <thead>
              <tr>
                <th className="col-check"><input type="checkbox" aria-label="Select all analysis runs" checked={allSelected} onChange={toggleAll} /></th>
                <th>ANALYSIS RUN</th>
                <th>TYPE</th>
                <th>CHECKS</th>
                <th>STATUS</th>
                <th>PROGRESS</th>
                <th>
                  <button type="button" className="sort-header" onClick={() => setSortDesc(v => !v)}>
                    <span>CREATED AT</span>
                    {sortDesc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                  </button>
                </th>
                <th className="col-actions"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {filteredRuns.map(item => {
                const record = records.find(entry => entry.id === item.caseId);
                const done = item.tasks.filter(task => !['queued', 'running'].includes(task.state)).length;
                const primaryEvidence = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
                const runType = classifyRunType(item);
                const progress = runProgress(item);
                const isSelected = selectedIds.has(item.id);
                return <tr key={item.id} className={isSelected ? 'selected-row' : ''}>
                  <td className="col-check"><input type="checkbox" aria-label={`Select ${record?.title || short(item.caseId)}`} checked={isSelected} onChange={() => toggleOne(item.id)} /></td>
                  <td>
                    <div className="run-cell">
                      <RunThumbnail caseId={record?.id} evidence={primaryEvidence} />
                      <div className="run-cell-text">
                        <b>{record?.title || short(item.caseId)}</b>
                        <small>ID: KD-{short(item.id).slice(0, 6)} · {item.mode === 'quick' ? 'Quick' : 'Forensic'}</small>
                      </div>
                    </div>
                  </td>
                  <td><span className={`type-pill type-${runType.tone}`}>{runType.icon}<span>{runType.label}</span></span></td>
                  <td className="checks-cell"><b>{done} / {item.tasks.length}</b></td>
                  <td><Status value={item.state} /></td>
                  <td>
                    <div className="progress-cell">
                      <div className="progress-track"><span className={`progress-fill fill-${progress.tone}`} style={{ width: `${progress.pct}%` }} /></div>
                      <span className="progress-pct">{progress.label}</span>
                    </div>
                  </td>
                  <td className="date-cell"><Calendar size={14} aria-hidden="true" /><span>{dates.format(new Date(item.createdAt))}</span></td>
                  <td className="col-actions">
                    <div className="row-actions">
                      {item.state === 'running' && <button type="button" className="secondary small" onClick={() => onCancel(item)}>Cancel</button>}
                      <button type="button" className="open-btn" disabled={!record} onClick={() => record && onOpen(record, item)}>Open <ArrowRight size={14} /></button>
                      <div className="row-menu-wrap">
                        <button type="button" className="icon ghost row-more" aria-label="More actions" onClick={event => { event.stopPropagation(); setMenuRunId(menuRunId === item.id ? null : item.id); }}><EllipsisVertical size={16} /></button>
                        {menuRunId === item.id && <div className="row-menu" role="menu" onClick={event => event.stopPropagation()}>
                          <button type="button" role="menuitem" disabled={!record} onClick={() => { setMenuRunId(null); if (record) onOpen(record, item); }}>Open in Workbench</button>
                          <button type="button" role="menuitem" onClick={() => { void navigator.clipboard.writeText(item.id); setMenuRunId(null); }}>Copy Run ID</button>
                          {item.state === 'running' && <button type="button" role="menuitem" onClick={() => { setMenuRunId(null); onCancel(item); }}>Cancel Run</button>}
                        </div>}
                      </div>
                    </div>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div> : <div className="empty-list"><div className="empty-icon"><History size={28} /></div><h3>No matching analysis runs</h3><p>Adjust your search or filters, or run a new analysis from Quick Analysis or Cases.</p></div>}
      </section>
    ) : (
      <section className="history-grid">
        {filteredRuns.length ? filteredRuns.map(item => {
          const record = records.find(entry => entry.id === item.caseId);
          const done = item.tasks.filter(task => !['queued', 'running'].includes(task.state)).length;
          const primaryEvidence = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
          const runType = classifyRunType(item);
          const progress = runProgress(item);
          return <article key={item.id} className="panel history-card">
            <div className="history-card-top">
              <div className="run-cell">
                <RunThumbnail caseId={record?.id} evidence={primaryEvidence} />
                <div className="run-cell-text">
                  <b>{record?.title || short(item.caseId)}</b>
                  <small>ID: KD-{short(item.id).slice(0, 6)} · {item.mode === 'quick' ? 'Quick' : 'Forensic'}</small>
                </div>
              </div>
              <Status value={item.state} />
            </div>
            <div className="history-card-mid">
              <span className={`type-pill type-${runType.tone}`}>{runType.icon}<span>{runType.label}</span></span>
              <span className="checks-cell"><b>{done} / {item.tasks.length}</b> checks</span>
            </div>
            <div className="progress-cell">
              <div className="progress-track"><span className={`progress-fill fill-${progress.tone}`} style={{ width: `${progress.pct}%` }} /></div>
              <span className="progress-pct">{progress.label}</span>
            </div>
            <div className="history-card-foot">
              <span className="date-cell"><Calendar size={13} aria-hidden="true" /><span>{dates.format(new Date(item.createdAt))}</span></span>
              <div className="row-actions">
                {item.state === 'running' && <button type="button" className="secondary small" onClick={() => onCancel(item)}>Cancel</button>}
                <button type="button" className="open-btn" disabled={!record} onClick={() => record && onOpen(record, item)}>Open <ArrowRight size={14} /></button>
              </div>
            </div>
          </article>;
        }) : <div className="panel empty-list"><div className="empty-icon"><History size={28} /></div><h3>No matching analysis runs</h3><p>Adjust your search or filters, or run a new analysis from Quick Analysis or Cases.</p></div>}
      </section>
    )}
  </div>;
}

function SegmentedProgress({ tasks, label = 'Screening progress' }: { tasks: Task[]; label?: string }) {
  const resolved = tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  return <div className="seg-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={resolved}>
    {tasks.map(t => {
      const cls = t.state === 'completed' ? 'done'
        : t.state === 'running' ? 'running'
        : t.state === 'queued' ? 'queued'
        : t.state === 'cancelled' || t.state === 'failed' ? 'bad'
        : 'warn';
      return <span key={t.id} className={`seg-part seg-${cls}`} title={`${techniques[t.check].name} · ${displayState(t.state)}`} />;
    })}
  </div>;
}

const checkIcons: Record<Check, ReactNode> = {
  inspect: <Shield size={16} />,
  credentials: <Award size={16} />,
  screen: <Bot size={16} />,
  swin: <Sparkles size={16} />,
  detectra: <Search size={16} />,
  commfor: <Users size={16} />,
  dima: <Cpu size={16} />,
  generative: <Layers size={16} />,
  tamper: <ScanLine size={16} />,
  mvss: <Activity size={16} />,
  faces: <ScanFace size={16} />,
  sbi: <Fingerprint size={16} />,
  physical: <SlidersHorizontal size={16} />,
  compare: <SplitSquareHorizontal size={16} />,
  synthesis: <BadgeCheck size={16} />,
};

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function LiveView({ runs, records, settings, onOpen, onCancel, onQuick, onCases }: {
  runs: Run[];
  records: CaseRecord[];
  settings?: Settings;
  onOpen: (record: CaseRecord, item: Run) => void;
  onCancel: (item: Run) => void;
  onQuick: () => void;
  onCases: () => void;
}) {
  const [selectedRunId, setSelectedRunId] = useState('');
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics>();
  const logRef = useRef<HTMLDivElement>(null);

  const item = runs.find(r => r.id === selectedRunId) || runs[0];

  useEffect(() => {
    let alive = true;
    const poll = () => {
      void api.metrics().then(next => { if (alive) setMetrics(next); }, () => {});
    };
    poll();
    const id = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [item?.events.length]);

  const record = item ? records.find(entry => entry.id === item.caseId) : undefined;
  const primaryEvidence = item && record
    ? (record.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record.evidence.find(e => e.role === 'questioned') || record.evidence[0])
    : undefined;

  const done = item ? item.tasks.filter(task => !['queued', 'running'].includes(task.state)).length : 0;
  const total = item?.tasks.length || 0;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const current = item?.tasks.find(task => task.state === 'running');
  const synthesisTask = item?.tasks.find(task => task.check === 'synthesis');

  // 4-step pipeline progress derived directly from task states
  const startedAny = !!item && item.tasks.some(t => t.state !== 'queued');
  const allNonSynthesisResolved = !!item && item.tasks.filter(t => t.check !== 'synthesis').every(t => !['queued', 'running'].includes(t.state));
  const stepStates: Array<'done' | 'active' | 'pending'> = !item ? ['pending', 'pending', 'pending', 'pending'] : [
    item.tasks.length > 0 ? 'done' : 'active',
    startedAny ? 'done' : 'active',
    allNonSynthesisResolved ? 'done' : startedAny ? 'active' : 'pending',
    item.state !== 'running' ? 'done' : (synthesisTask?.state === 'running' || allNonSynthesisResolved) ? 'active' : 'pending',
  ];

  // Build chronological log lines strictly from run creation + real RunEvents
  const logLines = item ? [
    { at: item.createdAt, text: `Starting ${item.mode === 'quick' ? 'quick' : 'forensic'} pipeline (${total} checks)`, tone: 'info' },
    ...item.events.map(ev => {
      const task = item.tasks.find(t => t.id === ev.taskId);
      const name = task ? techniques[task.check].name : 'Check';
      if (ev.state === 'running') return { at: ev.at, text: `Running ${name}…`, tone: 'active' };
      if (ev.state === 'completed') {
        const dur = task?.elapsedMs != null ? ` (${(task.elapsedMs / 1000).toFixed(1)}s)` : '';
        return { at: ev.at, text: `${name} completed${dur}`, tone: 'ok' };
      }
      return { at: ev.at, text: `${name}: ${displayState(ev.state).toLowerCase()}`, tone: 'warn' };
    }),
  ] : [];

  return <div className="page live-page">
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><Radio size={22} /></span>
        <div>
          <h1 className="cap-title">Live analysis</h1>
          <p>Monitor running checks and manage active forensic analysis.</p>
        </div>
      </div>
      {runs.length > 1 && <label className="filter-pill">
        <Activity size={15} aria-hidden="true" />
        <select aria-label="Select active run" value={item?.id || ''} onChange={event => setSelectedRunId(event.target.value)}>
          {runs.map(r => <option key={r.id} value={r.id}>{records.find(c => c.id === r.caseId)?.title || short(r.caseId)} · {short(r.id)}</option>)}
        </select>
        <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
      </label>}
    </div>

    {item ? <div className="live-layout">
      <section className="panel live-main-card">
        <div className="live-run-banner">
          <div className="live-banner-left">
            <span className="live-banner-thumb">
              <RunThumbnail caseId={record?.id} evidence={primaryEvidence} />
            </span>
            <div className="live-banner-meta">
              <h2>{record?.title || short(item.caseId)}</h2>
              <div className="live-banner-tags">
                <span><Images size={14} aria-hidden="true" /> Image ({primaryEvidence?.format?.toUpperCase() || 'IMG'})</span>
                <span><Fingerprint size={14} aria-hidden="true" /> {item.mode === 'quick' ? 'Quick' : 'Forensic'}</span>
                <span><Layers size={14} aria-hidden="true" /> {current ? techniques[current.check].scope : 'Whole-image synthesis'}</span>
              </div>
            </div>
          </div>
          <div className="live-banner-actions">
            {item.state === 'running'
              ? <button type="button" className="cancel-run-btn" onClick={() => onCancel(item)}><Square size={14} /> Cancel Run</button>
              : <Status value={item.state} />}
            <button type="button" className="open-btn" disabled={!record} onClick={() => record && onOpen(record, item)}>Open <ArrowRight size={14} /></button>
          </div>
        </div>

        <ol className="live-stepper" aria-label="Pipeline stages">
          {[
            { label: 'Planning', sub: 'Setup checks and models', state: stepStates[0] },
            { label: 'Preparing', sub: 'Load models and assets', state: stepStates[1] },
            { label: 'Analyzing', sub: 'Run forensic checks', state: stepStates[2] },
            { label: 'Reviewing', sub: 'Aggregate results', state: stepStates[3] },
          ].map((step, index) => <li key={step.label} className={`live-step step-${step.state} step-idx-${index}`}>
            <span className="step-icon" aria-hidden="true">
              {step.state === 'done' ? <CircleCheck size={18} />
                : step.state === 'active' ? <LoaderCircle size={18} className="spin" />
                : <FileText size={16} />}
            </span>
            <span className="step-copy">
              <b>{step.label}</b>
              <small>{step.sub}</small>
            </span>
          </li>)}
        </ol>

        <div className="live-progress-row">
          <div className="live-progress-label">
            <span>Checks resolved</span>
            <b>{done} / {total}</b>
          </div>
          <SegmentedProgress tasks={item.tasks} label="Checks resolved" />
          <b className="live-progress-pct">{pct}%</b>
        </div>

        <div className="table-scroll">
          <table className="live-checks-table">
            <thead>
              <tr>
                <th className="col-step-dot"><span className="sr-only">State</span></th>
                <th>CHECK</th>
                <th>STATUS</th>
                <th>TIME</th>
                <th className="col-expand"><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody>
              {item.tasks.map(task => {
                const isExpanded = expandedTaskId === task.id;
                const evName = record?.evidence.find(entry => entry.id === task.evidenceId)?.name || short(task.evidenceId);
                return <Fragment key={task.id}>
                  <tr className={`live-task-row${isExpanded ? ' expanded' : ''}`} onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}>
                    <td className="col-step-dot">
                      {task.state === 'completed' ? <CircleCheck size={18} className="task-dot-done" />
                        : task.state === 'running' ? <LoaderCircle size={18} className="spin task-dot-run" />
                        : task.state === 'cancelled' || task.state === 'failed' ? <CircleX size={18} className="task-dot-bad" />
                        : <Circle size={18} className="task-dot-wait" />}
                    </td>
                    <td>
                      <div className="live-check-cell">
                        <span className="live-check-icon" aria-hidden="true">{checkIcons[task.check]}</span>
                        <div className="live-check-copy">
                          <b>{techniques[task.check].name}</b>
                          <small>{techniques[task.check].method}</small>
                        </div>
                      </div>
                    </td>
                    <td><Status value={task.state} /></td>
                    <td className="live-time-cell">{task.elapsedMs != null ? (task.elapsedMs / 1000).toFixed(1) + ' sec' : '—'}</td>
                    <td className="col-expand">
                      <button type="button" className="icon ghost small-chevron" aria-expanded={isExpanded} aria-label={`Inspect ${techniques[task.check].name}`}>
                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    </td>
                  </tr>
                  {isExpanded && <tr className="live-task-detail-row">
                    <td colSpan={5}>
                      <div className="live-task-detail">
                        <span><b>Evidence:</b> {evName}</span>
                        <span><b>Scope:</b> {techniques[task.check].scope}</span>
                        {task.observation?.score != null && <span><b>Score:</b> {task.observation.score.toFixed(3)}</span>}
                        {(task.observation?.summary || task.reason) && <p>{task.observation?.summary || task.reason}</p>}
                      </div>
                    </td>
                  </tr>}
                </Fragment>;
              })}
            </tbody>
          </table>
        </div>
      </section>

      <aside className="live-side-col" aria-label="Run telemetry and details">
        <section className="panel live-side-card">
          <div className="live-side-head"><FileText size={16} aria-hidden="true" /><h3>Run Details</h3></div>
          <dl className="live-details-list">
            <div><dt>Run ID</dt><dd className="mono-id">KD-{short(item.id).slice(0, 6)}</dd></div>
            <div><dt>Started</dt><dd>{dates.format(new Date(item.createdAt))}</dd></div>
            <div><dt>Type</dt><dd><span className="type-pill type-blue">{item.mode === 'quick' ? 'Quick' : 'Forensic'}</span></dd></div>
            <div><dt>Forensics Mode</dt><dd><span className="type-pill type-indigo">{item.mode === 'quick' ? 'Quick Screening' : 'Image Forensics'}</span></dd></div>
            <div><dt>Checks</dt><dd className="checks-cell"><b>{done} / {total}</b></dd></div>
          </dl>
        </section>

        <section className="panel live-side-card">
          <div className="live-side-head"><Cpu size={16} aria-hidden="true" /><h3>Resource Usage</h3></div>
          <div className="hw-chips">
            <span className="hw-chip" title={metrics?.cpuModel}><b>CPU</b> {metrics?.cpuModel ? metrics.cpuModel.replace(/with Radeon.*$/i, '').slice(0, 22) : 'System CPU'}</span>
            <span className="hw-chip hw-chip-gpu" title={metrics?.gpuName || (settings?.useGpu ? 'GPU enabled' : 'CPU fallback')}><b>GPU</b> {metrics?.gpuName ? metrics.gpuName.slice(0, 22) : (settings?.useGpu ? 'CUDA Ready' : 'CPU Mode')}</span>
          </div>
          <div className="res-bars">
            <div className="res-row">
              <span>CPU</span>
              <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.cpuPercent ?? 0}%` }} /></div>
              <b>{metrics ? `${metrics.cpuPercent}%` : '—'}</b>
            </div>
            <div className="res-row">
              <span>GPU</span>
              <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.gpuPercent ?? 0}%` }} /></div>
              <b>{metrics?.gpuPercent != null ? `${metrics.gpuPercent}%` : 'N/A'}</b>
            </div>
            <div className="res-row">
              <span>VRAM</span>
              <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.vramTotalGb ? Math.round((metrics.vramUsedGb! / metrics.vramTotalGb) * 100) : 0}%` }} /></div>
              <b>{metrics?.vramTotalGb != null ? `${metrics.vramUsedGb} / ${metrics.vramTotalGb} GB` : '—'}</b>
            </div>
            <div className="res-row">
              <span>Memory</span>
              <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.memoryTotalGb ? Math.round((metrics.memoryUsedGb / metrics.memoryTotalGb) * 100) : 0}%` }} /></div>
              <b>{metrics ? `${metrics.memoryUsedGb} / ${metrics.memoryTotalGb} GB` : '—'}</b>
            </div>
          </div>
        </section>

        <section className="panel live-side-card">
          <div className="live-side-head live-log-head">
            <span><Terminal size={16} aria-hidden="true" /><h3>Live Log</h3></span>
            <span className={`stream-pill ${item.state === 'running' ? 'live' : 'idle'}`}>
              <i aria-hidden="true" />{item.state === 'running' ? 'Streaming' : displayState(item.state)}
            </span>
          </div>
          <div className="live-terminal" ref={logRef} role="log" aria-live="polite">
            {logLines.map((line, i) => <div key={i} className={`log-line log-${line.tone}`}>
              <span className="log-ts">[{timeOnly.format(new Date(line.at))}]</span>
              <span>{line.text}</span>
            </div>)}
          </div>
        </section>
      </aside>
    </div> : <section className="panel empty-list live-empty">
      <div className="empty-icon"><Radio size={28} /></div>
      <h3>No analysis is running.</h3>
      <p>Start a Quick Analysis or launch a Forensic run from Cases to watch checks execute in real time.</p>
      <div className="actions"><button type="button" className="secondary" onClick={onQuick}><Zap size={16} /> Quick analysis</button><button type="button" className="primary" onClick={onCases}><FolderOpen size={16} /> Open Cases</button></div>
    </section>}
  </div>;
}

const shortDate = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short' });
const shortTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

function DashboardView({ records, runs, settings, busy, running, onNewCase, onQuick, onOpenCase, onOpenRun, onNavigate, onExportLatest, onOpenLegacy }: {
  records: CaseRecord[];
  runs: Run[];
  settings?: Settings;
  busy: boolean;
  running: boolean;
  onNewCase: () => void;
  onQuick: () => void;
  onOpenCase: (record: CaseRecord) => void;
  onOpenRun: (record: CaseRecord, item: Run) => void;
  onNavigate: (target: 'cases' | 'history' | 'evidence' | 'live') => void;
  onExportLatest: (record: CaseRecord, item: Run) => void;
  onOpenLegacy: () => void;
}) {
  const [range, setRange] = useState<'7d' | '30d' | 'all'>('7d');
  const [metrics, setMetrics] = useState<SystemMetrics>();

  useEffect(() => {
    let alive = true;
    const poll = () => { void api.metrics().then(next => { if (alive) setMetrics(next); }, () => {}); };
    poll();
    const id = window.setInterval(poll, 3000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  const now = Date.now();
  const windowDays = range === '7d' ? 7 : range === '30d' ? 30 : 30;
  const cutoff = range === 'all' ? 0 : now - windowDays * 86_400_000;

  const allEvidence = records.flatMap(r => r.evidence);
  const totalEvidence = allEvidence.length;
  const totalBytes = allEvidence.reduce((sum, e) => sum + e.size, 0);
  const storageQuotaBytes = 5 * 1024 ** 3;
  const storagePct = Math.min(100, Number(((totalBytes / storageQuotaBytes) * 100).toFixed(1)));

  const recentCasesCount = records.filter(r => new Date(r.createdAt).getTime() >= cutoff).length;
  const recentEvidenceCount = allEvidence.filter(e => new Date(e.importedAt).getTime() >= cutoff).length;
  const recentRunsCount = runs.filter(r => new Date(r.createdAt).getTime() >= cutoff).length;
  const completedRuns = runs.filter(r => r.state === 'complete').length;
  const completionPct = runs.length ? ((completedRuns / runs.length) * 100).toFixed(1) : '0.0';

  // Daily activity series (7 buckets across selected window)
  const dayCount = 7;
  const bucketSpanMs = range === '7d' ? 86_400_000 : range === '30d' ? (30 * 86_400_000) / 7 : Math.max(86_400_000, (now - Math.min(...runs.map(r => new Date(r.createdAt).getTime()), now - 6 * 86_400_000)) / 6);
  const activityBuckets = Array.from({ length: dayCount }, (_, idx) => {
    const end = now - (dayCount - 1 - idx) * bucketSpanMs;
    const start = end - bucketSpanMs;
    const count = runs.filter(r => {
      const t = new Date(r.createdAt).getTime();
      return idx === 0 && range === 'all' ? t <= end : t > start && t <= end;
    }).length;
    return { label: shortDate.format(new Date(end)), count };
  });
  const maxAct = Math.max(...activityBuckets.map(b => b.count), 4);
  const chartW = 330;
  const chartH = 98;
  const actPoints = activityBuckets.map((b, i) => ({
    x: 24 + (i / (dayCount - 1)) * (chartW - 38),
    y: 12 + (1 - b.count / maxAct) * (chartH - 28),
    ...b,
  }));
  const linePath = actPoints.map((p, i) => (i === 0 ? `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}` : `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)).join(' ');
  const areaPath = `${linePath} L ${actPoints[actPoints.length - 1].x.toFixed(1)} ${chartH - 14} L ${actPoints[0].x.toFixed(1)} ${chartH - 14} Z`;
  const peakPoint = actPoints.reduce((best, cur) => (cur.count >= best.count ? cur : best), actPoints[0]);

  // Evidence breakdown donut
  const evCounts = {
    image: allEvidence.filter(e => classifyEvidenceKind(e) === 'image').length,
    video: allEvidence.filter(e => classifyEvidenceKind(e) === 'video').length,
    document: allEvidence.filter(e => classifyEvidenceKind(e) === 'document').length,
    other: allEvidence.filter(e => classifyEvidenceKind(e) === 'other').length,
  };
  const donutSegments = [
    { key: 'Images', count: evCounts.image, color: '#2563eb' },
    { key: 'Videos', count: evCounts.video, color: '#7c3aed' },
    { key: 'Documents', count: evCounts.document, color: '#f59e0b' },
    { key: 'Others', count: evCounts.other, color: '#94a3b8' },
  ];
  const radius = 38;
  const circ = 2 * Math.PI * radius;
  let offset = 0;

  // Case status helper from real runs
  const caseBadge = (record: CaseRecord) => {
    const caseRuns = runs.filter(r => r.caseId === record.id);
    const latest = caseRuns[0];
    if (!latest) return { label: 'Ready', tone: 'slate' };
    if (latest.state === 'running') return { label: 'Ongoing', tone: 'blue' };
    if (latest.state === 'complete') return { label: 'Completed', tone: 'green' };
    return { label: 'In Review', tone: 'amber' };
  };

  // Activity timeline milestones driven by latest evidence & latest run
  const latestRun = runs[0];
  const latestEv = [...allEvidence].sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0];
  const latestCase = records[0];
  const tlNodes: Array<{ label: string; time: string; state: 'done' | 'active' | 'pending' }> = [
    { label: 'Evidence Added', time: latestEv ? shortTime.format(new Date(latestEv.importedAt)) : '—', state: latestEv ? 'done' : 'pending' },
    { label: 'Analysis Started', time: latestRun ? shortTime.format(new Date(latestRun.createdAt)) : '—', state: latestRun ? 'done' : 'pending' },
    { label: latestRun?.state === 'running' ? 'Analysis Running' : 'Checks Executed', time: latestRun ? shortTime.format(new Date(latestRun.events[latestRun.events.length - 1]?.at || latestRun.createdAt)) : '—', state: !latestRun ? 'pending' : latestRun.state === 'running' ? 'active' : 'done' },
    { label: 'Report Generation', time: latestRun && latestRun.state !== 'running' && latestRun.state !== 'cancelled' ? shortTime.format(new Date(latestRun.events[latestRun.events.length - 1]?.at || latestRun.createdAt)) : '—', state: latestRun && (latestRun.state === 'complete' || latestRun.state === 'partial') ? 'done' : 'pending' },
    { label: 'Completed', time: latestRun?.state === 'complete' ? shortTime.format(new Date(latestRun.events[latestRun.events.length - 1]?.at || latestRun.createdAt)) : '—', state: latestRun?.state === 'complete' ? 'done' : 'pending' },
  ];

  const completedOrPartialRun = runs.find(r => r.state === 'complete' || r.state === 'partial');
  const exportableRecord = completedOrPartialRun ? records.find(c => c.id === completedOrPartialRun.caseId) : undefined;

  return <div className="page dash-page">
    <div className="page-heading dash-head">
      <div>
        <span className="page-kicker">WORKSPACE OVERVIEW</span>
        <h1>Dashboard</h1>
        <p>Your cases, evidence and forensic analysis activity in one place.</p>
      </div>
      <div className="actions">
        <label className="filter-pill">
          <Calendar size={14} aria-hidden="true" />
          <select aria-label="Dashboard timeframe" value={range} onChange={event => setRange(event.target.value as typeof range)}>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
            <option value="all">All Time</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <button type="button" className="secondary" onClick={onQuick} disabled={busy || running}><Zap size={16} /> <span className="cap-label">Quick analysis</span></button>
        <button type="button" className="primary" onClick={onNewCase}><Plus size={16} /> New Case</button>
      </div>
    </div>

    <div className="dash-layout">
      <div className="dash-main-col">
        <div className="dash-kpi-grid">
          <button type="button" className="ev-kpi ev-kpi-total" onClick={() => onNavigate('cases')}>
            <span className="kpi-icon" aria-hidden="true"><FolderOpen size={19} /></span>
            <span className="ev-kpi-body">
              <small>Total Cases</small>
              <span className="ev-kpi-val"><strong>{records.length}</strong><span className="ev-new-pill">+{recentCasesCount} ({range === 'all' ? 'all' : range})</span></span>
            </span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-videos" onClick={() => onNavigate('evidence')}>
            <span className="kpi-icon" aria-hidden="true"><Layers size={19} /></span>
            <span className="ev-kpi-body">
              <small>Total Evidence</small>
              <span className="ev-kpi-val"><strong>{totalEvidence}</strong><span className="ev-new-pill">+{recentEvidenceCount}</span></span>
            </span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-docs" onClick={() => onNavigate('history')}>
            <span className="kpi-icon" aria-hidden="true"><Play size={18} /></span>
            <span className="ev-kpi-body">
              <small>Analysis Runs</small>
              <span className="ev-kpi-val"><strong>{runs.length}</strong><span className="ev-new-pill">+{recentRunsCount}</span></span>
            </span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-images" onClick={() => onNavigate('history')}>
            <span className="kpi-icon" aria-hidden="true"><ShieldCheck size={19} /></span>
            <span className="ev-kpi-body">
              <small>Completed</small>
              <span className="ev-kpi-val"><strong>{completedRuns}</strong><span className="ev-new-pill">{completionPct}%</span></span>
            </span>
          </button>
        </div>

        <div className="dash-analytics-row">
          <section className="panel dash-card dash-activity-card">
            <div className="dash-card-head">
              <h2>Analysis Activity <Info size={14} className="muted-info" aria-hidden="true" /></h2>
            </div>
            <div className="dash-activity-body">
              <div className="activity-chart-wrap">
                <svg className="activity-svg" viewBox={`0 0 ${chartW} ${chartH + 18}`} aria-label="Analysis activity trend">
                  <defs>
                    <linearGradient id="dashActFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563eb" stopOpacity="0.26" />
                      <stop offset="100%" stopColor="#2563eb" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>
                  {[0, 0.33, 0.66, 1].map((t, idx) => {
                    const y = 12 + t * (chartH - 28);
                    const val = Math.round(maxAct * (1 - t));
                    return <g key={idx}>
                      <line x1="22" y1={y} x2={chartW - 8} y2={y} stroke="#edf2f7" strokeWidth="1" />
                      <text x="16" y={y + 3} textAnchor="end" fontSize="9" fill="#7a8da1">{val}</text>
                    </g>;
                  })}
                  <path d={areaPath} fill="url(#dashActFill)" />
                  <path d={linePath} fill="none" stroke="#2563eb" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                  {actPoints.map((p, idx) => <g key={idx}>
                    <circle cx={p.x} cy={p.y} r={p === peakPoint && p.count > 0 ? 4.5 : 3} fill={p === peakPoint && p.count > 0 ? '#2563eb' : '#fff'} stroke="#2563eb" strokeWidth="1.8" />
                    <text x={p.x} y={chartH + 10} textAnchor="middle" fontSize="9" fill="#64798e">{p.label}</text>
                  </g>)}
                </svg>
              </div>
              <div className="donut-wrap">
                <div className="donut-box">
                  <svg viewBox="0 0 100 100" className="donut-svg" aria-hidden="true">
                    <circle cx="50" cy="50" r={radius} fill="none" stroke="#e9eef5" strokeWidth="12" />
                    {totalEvidence > 0 && donutSegments.map(seg => {
                      if (!seg.count) return null;
                      const len = (seg.count / totalEvidence) * circ;
                      const dash = `${len} ${circ - len}`;
                      const curOffset = -offset;
                      offset += len;
                      return <circle key={seg.key} cx="50" cy="50" r={radius} fill="none" stroke={seg.color} strokeWidth="12" strokeDasharray={dash} strokeDashoffset={curOffset} transform="rotate(-90 50 50)" />;
                    })}
                  </svg>
                  <div className="donut-center">
                    <strong>{totalEvidence}</strong>
                    <small>Evidence</small>
                  </div>
                </div>
                <ul className="donut-legend">
                  {donutSegments.map(seg => {
                    const pct = totalEvidence ? ((seg.count / totalEvidence) * 100).toFixed(1) : '0.0';
                    return <li key={seg.key}>
                      <span className="legend-dot" style={{ background: seg.color }} />
                      <span className="legend-name">{seg.key}</span>
                      <b>{seg.count} <small>({pct}%)</small></b>
                    </li>;
                  })}
                </ul>
              </div>
            </div>
          </section>

          <section className="panel dash-card dash-sys-card">
            <div className="dash-card-head">
              <h2>System Status</h2>
              <span className="stream-pill live"><i aria-hidden="true" />Healthy</span>
            </div>
            <div className="res-bars dash-res-bars">
              <div className="res-row">
                <span className="sys-lbl"><Cpu size={13} /> CPU</span>
                <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.cpuPercent ?? 0}%` }} /></div>
                <b>{metrics ? `${metrics.cpuPercent}%` : '—'}</b>
              </div>
              <div className="res-row">
                <span className="sys-lbl" title={metrics?.gpuName}><Sparkles size={13} /> GPU</span>
                <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.gpuPercent ?? 0}%` }} /></div>
                <b>{metrics?.gpuPercent != null ? `${metrics.gpuPercent}%` : (settings?.useGpu ? 'Ready' : 'CPU')}</b>
              </div>
              <div className="res-row">
                <span className="sys-lbl"><Database size={13} /> Memory</span>
                <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.memoryTotalGb ? Math.round((metrics.memoryUsedGb / metrics.memoryTotalGb) * 100) : 0}%` }} /></div>
                <b>{metrics ? `${metrics.memoryUsedGb} / ${metrics.memoryTotalGb} GB` : '—'}</b>
              </div>
              <div className="res-row">
                <span className="sys-lbl"><Layers size={13} /> VRAM</span>
                <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.vramTotalGb ? Math.round((metrics.vramUsedGb! / metrics.vramTotalGb) * 100) : 0}%` }} /></div>
                <b>{metrics?.vramTotalGb != null ? `${metrics.vramUsedGb} / ${metrics.vramTotalGb} GB` : '—'}</b>
              </div>
            </div>
          </section>
        </div>

        <div className="dashboard-columns dash-lists-row">
          <section className="panel dashboard-section dash-list-card">
            <div className="table-top"><h2>Recent cases</h2><button type="button" className="text-button" onClick={() => onNavigate('cases')}>View all <ArrowRight size={15} /></button></div>
            {records.length ? records.slice(0, 4).map(record => {
              const badge = caseBadge(record);
              return <button type="button" className="dashboard-row dash-case-row" key={record.id} onClick={() => onOpenCase(record)}>
                <span className="dash-row-icon" aria-hidden="true"><FolderOpen size={18} /></span>
                <span><b>{record.title}</b><small>{record.evidence.length} evidence · {dates.format(new Date(record.updatedAt))}</small></span>
                <span className={`case-pill case-pill-${badge.tone}`}><i aria-hidden="true" />{badge.label}</span>
                <ChevronRight size={16} className="row-chev" />
              </button>;
            }) : <p className="dashboard-empty">Create a case to begin an investigation.</p>}
          </section>

          <section className="panel dashboard-section dash-list-card">
            <div className="table-top"><h2>Recent analysis</h2><button type="button" className="text-button" onClick={() => onNavigate('history')}>View history <ArrowRight size={15} /></button></div>
            {runs.length ? runs.slice(0, 4).map(item => {
              const record = records.find(entry => entry.id === item.caseId);
              const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
              const runType = classifyRunType(item);
              return <button type="button" className="dashboard-row dash-run-row" key={item.id} disabled={!record} onClick={() => record && onOpenRun(record, item)}>
                <span className="dash-mini-thumb"><RunThumbnail caseId={record?.id} evidence={ev} /></span>
                <span><b>{record?.title || short(item.caseId)}</b><small>{runType.label} · {dates.format(new Date(item.createdAt))}</small></span>
                <Status value={item.state} />
                <ChevronRight size={16} className="row-chev" />
              </button>;
            }) : <p className="dashboard-empty">Analysis runs will appear here.</p>}
          </section>
        </div>

        <section className="panel dash-card dash-timeline-card" aria-label="Activity Timeline">
          <div className="dash-timeline-wrap">
            <div className="dash-tl-title"><Clock size={16} aria-hidden="true" /><h3>Activity Timeline</h3></div>
            <ol className="dash-tl-steps">
              {tlNodes.map((node, i) => <li key={node.label} className={`tl-node tl-${node.state}`}>
                {i > 0 && <span className={`tl-line${node.state !== 'pending' ? ' lit' : ''}`} aria-hidden="true" />}
                <span className="tl-dot" aria-hidden="true">
                  {node.state === 'done' ? <CheckIcon size={12} strokeWidth={2.8} /> : node.state === 'active' ? <span className="tl-pulse" /> : <span className="tl-hollow" />}
                </span>
                <b>{node.label}</b>
                <small>{node.time}</small>
              </li>)}
            </ol>
          </div>
        </section>
      </div>

      <aside className="dash-side-col" aria-label="Quick actions and workspace storage">
        <section className="panel dash-card dash-qa-card">
          <div className="dash-card-head"><h2><Zap size={16} aria-hidden="true" /> Quick Actions</h2></div>
          <div className="qa-list">
            <button type="button" className="qa-btn" onClick={onQuick} disabled={busy || running}>
              <span className="qa-icon"><Play size={15} /></span><span>Run Quick Analysis</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => onNavigate('evidence')}>
              <span className="qa-icon"><FileCheck size={15} /></span><span>Verify File Integrity</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => onNavigate('evidence')}>
              <span className="qa-icon"><Code size={15} /></span><span>Extract Metadata</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => latestCase ? onOpenCase(latestCase) : onNavigate('cases')}>
              <span className="qa-icon"><SplitSquareHorizontal size={15} /></span><span>Compare Evidence</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => exportableRecord && completedOrPartialRun ? onExportLatest(exportableRecord, completedOrPartialRun) : onOpenLegacy()}>
              <span className="qa-icon"><FileSpreadsheet size={15} /></span><span>Generate Report</span><ChevronRight size={15} />
            </button>
          </div>
        </section>

        <section className="panel dash-card dash-storage-card">
          <div className="dash-card-head"><h2><Database size={16} aria-hidden="true" /> Workspace Storage</h2></div>
          <div className="storage-numbers">
            <span><strong>{formatSize(totalBytes)}</strong> <small>/ 5 GB</small></span>
            <b>{storagePct}%</b>
          </div>
          <div className="progress-track storage-track"><span className="progress-fill fill-blue" style={{ width: `${Math.max(storagePct, totalBytes > 0 ? 4 : 0)}%` }} /></div>
          {settings?.storage && <small className="storage-path" title={settings.storage}>{settings.storage}</small>}
        </section>
      </aside>
    </div>
  </div>;
}

function QuickEvidencePanel({ evidence, credential }: { evidence: Evidence; credential?: Task }) {
  const [copied, setCopied] = useState(false);
  const copySha = () => {
    void navigator.clipboard.writeText(evidence.sha256).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  const credState = credential?.state;
  const credSummary = credential?.observation?.summary || credential?.reason || (credState === 'running' || credState === 'queued' ? 'Checking embedded C2PA or content credentials…' : 'No embedded C2PA or content credentials found.');
  const credHasValid = credentialBadge(credential).tone === 'green';

  return <div className="qa-left-col">
    <section className="panel qa-card">
      <div className="qa-card-head"><FileText size={16} aria-hidden="true" /><h2>Evidence Details</h2></div>
      <dl className="qa-meta-list">
        <div><dt>File Name</dt><dd title={evidence.name}>{evidence.name}</dd></div>
        <div><dt>Type</dt><dd><span className="type-pill type-blue"><Images size={12} aria-hidden="true" /><span>Image ({evidence.format})</span></span></dd></div>
        <div><dt>Size</dt><dd>{formatSize(evidence.size)}</dd></div>
        <div><dt>Dimensions</dt><dd>{evidence.width} × {evidence.height} px</dd></div>
        <div><dt>Acquired</dt><dd>{dates.format(new Date(evidence.importedAt))}</dd></div>
        <div>
          <dt>Hash (SHA-256)</dt>
          <dd className="qa-hash-dd">
            <code title={evidence.sha256}>{short(evidence.sha256)}…{evidence.sha256.slice(-6).toUpperCase()}</code>
            <button type="button" className="icon ghost ev-copy-btn" aria-label="Copy SHA-256" onClick={copySha}>
              {copied ? <CheckIcon size={14} className="copied-check" /> : <Copy size={14} />}
            </button>
          </dd>
        </div>
      </dl>
    </section>

    <section className="panel qa-card">
      <div className="qa-card-head"><ShieldCheck size={16} aria-hidden="true" /><h2>Content Credentials</h2><Info size={13} className="muted-info" aria-hidden="true" /></div>
      <div className={`qa-cred-box${credHasValid ? ' valid' : ''}`}>
        {credState === 'running' || credState === 'queued'
          ? <LoaderCircle size={16} className="spin" aria-hidden="true" />
          : credHasValid ? <CircleCheck size={16} className="task-dot-done" aria-hidden="true" />
          : <CircleX size={16} className="cred-none-icon" aria-hidden="true" />}
        <p>{credSummary}</p>
      </div>
    </section>
  </div>;
}

function quickTaskBadge(task: Task) {
  if (task.state === 'running') return { label: 'Running', tone: 'blue' };
  if (task.state === 'queued') return { label: 'Queued', tone: 'slate' };
  if (task.state === 'unavailable') return { label: 'Unavailable', tone: 'slate' };
  if (task.state === 'inconclusive') return { label: 'Inconclusive', tone: 'amber' };
  if (task.state === 'cancelled' || task.state === 'failed') return { label: displayState(task.state), tone: 'rose' };
  if (task.check === 'credentials') return credentialBadge(task);
  if (task.check === 'inspect') return { label: 'Passed', tone: 'green' };
  if (task.observation?.score != null) {
    return task.observation.score >= 0.5 ? { label: 'Flagged', tone: 'rose' } : { label: 'Clear', tone: 'green' };
  }
  return { label: 'Completed', tone: 'green' };
}

function QuickArtifactThumb({ caseId, artifact, label, active, onClick }: {
  caseId: string; artifact?: Artifact; label: string; active: boolean; onClick: () => void;
}) {
  const view = useArtifact(caseId, artifact);
  return <button type="button" className={`qa-vis-thumb${active ? ' active' : ''}`} onClick={onClick}>
    <span className="qa-vis-frame">{view?.image ? <img src={view.image} alt={label} /> : <FileImage size={18} />}</span>
    <small>{label}</small>
  </button>;
}

function FullReportView({ caseRecord, run, evidence, tasks, active, credential, layer, setLayer, profiles, busy, onBack, onOpenCase, onExport, onNote, onSelectTask }: {
  caseRecord: CaseRecord;
  run: Run;
  evidence: Evidence;
  tasks: Task[];
  active?: Task;
  credential?: Task;
  layer: string;
  setLayer: (v: string) => void;
  profiles: ProfileStatus[];
  busy: boolean;
  onBack: () => void;
  onOpenCase: () => void;
  onExport: () => void;
  onNote: (taskId: string, note: string) => Promise<void>;
  onSelectTask: (task: Task) => void;
}) {
  const [reportTab, setReportTab] = useState<'overview' | 'findings' | 'models' | 'metadata' | 'technical' | 'audit'>('overview');
  const [copiedId, setCopiedId] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [findingNote, setFindingNote] = useState('');
  const [previewMode, setPreviewMode] = useState<'Original' | 'Overlay' | 'Metadata' | 'SHA-256'>('Original');
  const reportId = `KD-RPT-${short(run.id).slice(0, 6)}`;
  const synthesis = tasks.find(t => t.check === 'synthesis');
  const inspectTask = tasks.find(t => t.check === 'inspect');
  const modelTasks = tasks.filter(t => t.check === 'screen' || t.check === 'swin');
  const orderedReportTasks = [
    ...(synthesis ? [synthesis] : []),
    ...modelTasks,
    ...tasks.filter(t => t.check !== 'synthesis' && t.check !== 'screen' && t.check !== 'swin'),
  ];
  const selectedFinding = (active && tasks.find(t => t.id === active.id)) || orderedReportTasks[0];
  useEffect(() => setFindingNote(''), [selectedFinding?.id]);
  const score = synthesis?.observation?.score;
  const scorePct = score != null ? Number((score * 100).toFixed(1)) : undefined;
  const flagged = score != null && score >= 0.5;
  const verdictTone = flagged ? 'rose' : synthesis?.state === 'completed' ? 'green' : 'amber';
  const verdictTitle = flagged ? 'Synthetic Signal Flagged' : synthesis?.state === 'completed' ? 'Not Flagged at Cutoff' : displayState(synthesis?.state || run.state);
  const verdictSummary = synthesis?.observation?.summary || (run.state === 'cancelled' ? 'Run was cancelled before synthesis assessment.' : 'Combined screening requires both Smaug and SwinV2 outputs.');
  const totalSec = (tasks.reduce((s, t) => s + (t.elapsedMs || 0), 0) / 1000).toFixed(1);
  const passedCount = tasks.filter(t => t.state === 'completed').length;
  const flaggedCount = tasks.filter(t => (t.observation?.score ?? 0) >= 0.5).length;
  const unavailableCount = tasks.filter(t => ['unavailable', 'inconclusive', 'cancelled', 'failed'].includes(t.state)).length;
  const overlayArtifact = tasks.flatMap(t => t.observation?.artifacts || []).find(a => a.kind === 'overlay');
  const mapArtifacts = tasks.flatMap(t => t.observation?.artifacts || []).filter(a => a.kind === 'map' && a.mime.startsWith('image/'));
  const previewImg = useArtifact(caseRecord.id, evidence.preview)?.image;
  const overlayImg = useArtifact(caseRecord.id, overlayArtifact)?.image;

  const copyReportId = () => {
    void navigator.clipboard.writeText(reportId).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1500);
    });
  };

  const downloadJson = () => {
    const payload = JSON.stringify({ reportId, generatedAt: run.createdAt, case: { id: caseRecord.id, title: caseRecord.title }, evidence, run }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const keyFindings = [
    {
      title: 'Whole-Image Screening',
      desc: synthesis?.observation?.summary || 'Synthesis assessment unavailable without local screening models.',
      pill: flagged ? 'Flagged' : synthesis?.state === 'completed' ? 'Clear' : displayState(synthesis?.state || run.state),
      tone: verdictTone,
      icon: <Bot size={16} />,
    },
    {
      title: 'Model Coverage',
      desc: `${modelTasks.filter(t => t.state === 'completed').length} of ${modelTasks.length} screening models completed on preserved pixels.`,
      pill: modelTasks.every(t => t.state === 'completed') ? 'Full' : 'Partial',
      tone: modelTasks.every(t => t.state === 'completed') ? 'green' : 'amber',
      icon: <Layers size={16} />,
    },
    {
      title: 'File Integrity',
      desc: inspectTask?.state === 'completed' ? 'SHA-256 hash verified against preserved evidence copy.' : displayState(inspectTask?.state || 'unavailable'),
      pill: inspectTask?.state === 'completed' ? 'Passed' : displayState(inspectTask?.state || 'unavailable'),
      tone: inspectTask?.state === 'completed' ? 'green' : 'amber',
      icon: <ShieldCheck size={16} />,
    },
    {
      title: 'Content Credentials (C2PA)',
      desc: credential?.observation?.summary || credential?.reason || 'No verifiable provenance or content credentials.',
      pill: credentialBadge(credential).label,
      tone: credentialBadge(credential).tone,
      icon: <Award size={16} />,
    },
  ];

  const diagnosticBullets = [
    ...tasks.filter(t => t.observation?.detail || t.observation?.coverage).slice(0, 4).map(t => `${techniques[t.check].name}: ${t.observation?.coverage || t.observation?.detail}`),
    ...tasks.filter(t => t.reason).slice(0, 3).map(t => `${techniques[t.check].name}: ${t.reason}`),
  ];

  return <div className="page qa-report-page">
    <div className="qa-report-head qa-screening-hero">
      <div className="hero-title-group">
        <span className="hero-badge qa-badge-quick" aria-hidden="true"><Zap size={22} /></span>
        <div>
          <span className="hero-kicker qa-kicker-teal"><Zap size={11} /> QUICK SCREENING REPORT</span>
          <h1>Quick Screening Report</h1>
          <p>Whole-image W4 screening (Smaug + SwinV2) and Content Credentials check for <b>{evidence.name}</b>.</p>
        </div>
      </div>
      <div className="qa-report-meta">
        <div>
          <small>Report ID:</small> <b>{reportId}</b>
          <button type="button" className="icon ghost ev-copy-btn" aria-label="Copy Report ID" onClick={copyReportId}>{copiedId ? <CheckIcon size={13} className="copied-check" /> : <Copy size={13} />}</button>
        </div>
        <div><Calendar size={13} aria-hidden="true" /> <small>Generated:</small> <b>{dates.format(new Date(run.createdAt))}</b></div>
      </div>
      <div className="actions">
        <button type="button" className="secondary" onClick={onBack}><ArrowLeft size={15} /> Back</button>
        <button type="button" className="secondary" onClick={onOpenCase}><FolderPlus size={15} /> Add to Case</button>
        <button type="button" className="primary" disabled={busy} onClick={onExport}><Download size={15} /> Export Report</button>
      </div>
    </div>

    <div className={`panel qa-verdict-banner tone-${verdictTone}`}>
      <div className="qa-verdict-left">
        <span className={`qa-verdict-icon tone-${verdictTone}`} aria-hidden="true">
          {verdictTone === 'rose' ? <Bot size={20} /> : verdictTone === 'green' ? <CircleCheck size={20} /> : <AlertTriangle size={20} />}
        </span>
        <div>
          <small>Final Assessment</small>
          <strong>{verdictTitle}</strong>
        </div>
      </div>
      <p className="qa-verdict-desc">{verdictSummary}</p>
      <div className="qa-verdict-score">
        <div><small>W4 Score</small><strong>{scorePct != null ? `${scorePct}%` : '—'}</strong></div>
        <div className="progress-track"><span className={`progress-fill fill-${verdictTone === 'rose' ? 'rose' : verdictTone === 'green' ? 'green' : 'amber'}`} style={{ width: `${scorePct ?? 0}%` }} /></div>
      </div>
    </div>

    <div className="qa-report-tabs" role="tablist" aria-label="Report sections">
      {([
        ['overview', 'Overview', <LayoutGrid key="ov" size={14} />],
        ['findings', 'Detailed Findings', <FileCheck key="df" size={14} />],
        ['models', 'Model Results', <Cpu key="mr" size={14} />],
        ['metadata', 'Metadata & Provenance', <ShieldCheck key="mp" size={14} />],
        ['technical', 'Technical Report', <FileCode key="tr" size={14} />],
        ['audit', 'Audit Trail', <History key="at" size={14} />],
      ] as const).map(([key, label, icon]) => (
        <button key={key} type="button" role="tab" aria-selected={reportTab === key} className={`qa-report-tab${reportTab === key ? ' active' : ''}`} onClick={() => setReportTab(key)}>
          {icon}<span>{label}</span>
        </button>
      ))}
    </div>

    {reportTab === 'overview' && <div className="qa-report-grid">
      <div className="qa-rpt-top">
        <section className="panel qa-card">
          <div className="qa-card-head"><Images size={16} aria-hidden="true" /><h2>Evidence Preview</h2></div>
          <div className="qa-rpt-img-box">
            {previewMode === 'Metadata' ? <EvidenceDetails evidence={evidence} tasks={tasks} />
              : previewMode === 'SHA-256' ? <div className="qa-rpt-hash"><h3>Preserved file hash</h3><code className="full-hash">{evidence.sha256}</code><HashCopy hash={evidence.sha256} /></div>
              : (previewMode === 'Overlay' && overlayImg) ? <img src={overlayImg} alt={`Forensic overlay of ${evidence.name}`} />
              : previewImg ? <img src={previewImg} alt={evidence.name} /> : <LoaderCircle className="spin" />}
          </div>
          <div className="qa-rpt-preview-pills">
            {(['Original', 'Overlay', 'Metadata', 'SHA-256'] as const).map(mode => (
              <button key={mode} type="button" disabled={mode === 'Overlay' && !overlayArtifact} className={previewMode === mode ? 'active' : ''} onClick={() => setPreviewMode(mode)}>{mode}</button>
            ))}
          </div>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><ScanLine size={16} aria-hidden="true" /><h2>Key Findings</h2></div>
          <div className="qa-key-findings">
            {keyFindings.map(f => <div key={f.title} className="qa-finding-item">
              <span className={`qa-fi-icon tone-${f.tone}`} aria-hidden="true">{f.icon}</span>
              <div><b>{f.title}</b><small>{f.desc}</small></div>
              <span className={`qa-pill tone-${f.tone}`}>{f.pill}</span>
            </div>)}
          </div>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><h2>Analysis Checks</h2><span className="count">{tasks.length}</span></div>
          <div className="qa-check-list">
            {tasks.map(t => {
              const badge = quickTaskBadge(t);
              return <button key={t.id} type="button" className="qa-check-row" onClick={() => { onSelectTask(t); setReportTab('findings'); }}>
                <span className="qa-check-dot" aria-hidden="true">
                  {t.state === 'completed' ? <CircleCheck size={16} className="task-dot-done" />
                    : t.state === 'inconclusive' || t.state === 'unavailable' ? <AlertTriangle size={16} className="task-dot-warn" />
                    : <CircleX size={16} className="task-dot-bad" />}
                </span>
                <span className="qa-check-name">{techniques[t.check].name}</span>
                <span className={`qa-pill tone-${badge.tone}`}>{badge.label}</span>
              </button>;
            })}
          </div>
        </section>
      </div>

      <div className="qa-rpt-mid">
        <section className="panel qa-card">
          <div className="qa-card-head"><Flame size={16} aria-hidden="true" /><h2>Visual Analysis</h2></div>
          <div className="qa-vis-strip">
            <QuickArtifactThumb caseId={caseRecord.id} artifact={evidence.preview} label="Original" active={previewMode === 'Original'} onClick={() => setPreviewMode('Original')} />
            {overlayArtifact && <QuickArtifactThumb caseId={caseRecord.id} artifact={overlayArtifact} label="Forensic Overlay" active={previewMode === 'Overlay'} onClick={() => setPreviewMode('Overlay')} />}
            {mapArtifacts.slice(0, 2).map(m => <QuickArtifactThumb key={m.id} caseId={caseRecord.id} artifact={m} label={mapLabel(m.name)} active={false} onClick={() => { setLayer('Diagnostic map'); onBack(); }} />)}
          </div>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><Cpu size={16} aria-hidden="true" /><h2>Model Scores (Unnormalized)</h2></div>
          <div className="qa-model-bars">
            {[...modelTasks, ...(synthesis ? [synthesis] : [])].map(t => {
              const sc = t.observation?.score;
              const pct = sc != null ? Number((sc * 100).toFixed(1)) : undefined;
              const tone = sc != null && sc >= 0.5 ? 'rose' : sc != null ? 'green' : 'muted';
              return <div key={t.id} className="qa-mb-row">
                <span className={t.check === 'synthesis' ? 'bold-lbl' : ''}>{techniques[t.check].name}</span>
                <div className="progress-track"><span className={`progress-fill fill-${tone}`} style={{ width: `${pct ?? 0}%` }} /></div>
                <b>{pct != null ? `${pct}%` : displayState(t.state)}</b>
              </div>;
            })}
          </div>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><Activity size={16} aria-hidden="true" /><h2>Forensic Diagnostics &amp; Limits</h2></div>
          <ul className="qa-diag-list">
            {(diagnosticBullets.length ? diagnosticBullets : ['No diagnostic notes recorded in this run.']).slice(0, 5).map((line, idx) => <li key={idx}>{line}</li>)}
          </ul>
        </section>
      </div>

      <div className="qa-rpt-bot">
        <section className="panel qa-card">
          <div className="qa-card-head"><FileText size={16} aria-hidden="true" /><h2>Evidence Metadata</h2></div>
          <dl className="qa-meta-list compact">
            <div><dt>File Name</dt><dd title={evidence.name}>{evidence.name}</dd></div>
            <div><dt>File Type</dt><dd>Image ({evidence.format})</dd></div>
            <div><dt>File Size</dt><dd>{formatSize(evidence.size)}</dd></div>
            <div><dt>Dimensions</dt><dd>{evidence.width} × {evidence.height} px</dd></div>
            <div><dt>Acquired</dt><dd>{dates.format(new Date(evidence.importedAt))}</dd></div>
            <div><dt>SHA-256</dt><dd><code>{short(evidence.sha256)}…</code></dd></div>
          </dl>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><SlidersHorizontal size={16} aria-hidden="true" /><h2>Technical Summary</h2></div>
          <dl className="qa-meta-list compact">
            <div><dt>Total Checks</dt><dd><b>{tasks.length}</b></dd></div>
            <div><dt>Checks Completed</dt><dd><b>{passedCount}</b></dd></div>
            <div><dt>Checks Flagged</dt><dd><b>{flaggedCount}</b></dd></div>
            <div><dt>Unavailable / Limited</dt><dd><b>{unavailableCount}</b></dd></div>
            <div><dt>Processing Time</dt><dd><b>{totalSec} seconds</b></dd></div>
            <div><dt>Models Ready</dt><dd><b>{profiles.filter(p => p.available).length} of {profiles.length}</b></dd></div>
          </dl>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><Clock size={16} aria-hidden="true" /><h2>Analysis Timeline</h2></div>
          <ol className="qa-rpt-timeline">
            <li><CircleCheck size={15} className="task-dot-done" /><span>Evidence Preserved</span><small>{shortTime.format(new Date(evidence.importedAt))}</small></li>
            <li><CircleCheck size={15} className="task-dot-done" /><span>Screening Started</span><small>{shortTime.format(new Date(run.createdAt))}</small></li>
            {run.events.filter(e => e.state === 'completed' || e.state === 'inconclusive').slice(-3).map(ev => {
              const t = tasks.find(x => x.id === ev.taskId);
              return <li key={ev.sequence}><CircleCheck size={15} className={ev.state === 'completed' ? 'task-dot-done' : 'task-dot-warn'} /><span>{t ? techniques[t.check].name : 'Check'}</span><small>{shortTime.format(new Date(ev.at))}</small></li>;
            })}
          </ol>
        </section>

        <section className="panel qa-card">
          <div className="qa-card-head"><Zap size={16} aria-hidden="true" /><h2>Report Actions</h2></div>
          <div className="qa-actions-col">
            <button type="button" className="primary" disabled={busy} onClick={onExport}><Download size={15} /> Export Package</button>
            <button type="button" className="secondary" onClick={downloadJson}><FileCode size={15} /> Export as JSON</button>
            <button type="button" className="secondary" onClick={copyReportId}><Link size={15} /> {copiedId ? 'Copied Report ID' : 'Copy Report ID'}</button>
            <button type="button" className="secondary" onClick={() => window.print()}><Printer size={15} /> Print Report</button>
          </div>
        </section>
      </div>
    </div>}

    {reportTab === 'findings' && <div className="qa-findings-layout">
      <section className="panel qa-card qa-findings-nav">
        <div className="qa-card-head"><ListFilter size={16} aria-hidden="true" /><h2>Checks &amp; Synthesis</h2><span className="count">{orderedReportTasks.length}</span></div>
        <div className="qa-check-list">
          {orderedReportTasks.map(t => {
            const badge = quickTaskBadge(t);
            const isSelected = selectedFinding?.id === t.id;
            const sc = t.observation?.score;
            return <button key={t.id} type="button" className={`qa-check-row${isSelected ? ' selected' : ''}`} aria-pressed={isSelected} onClick={() => onSelectTask(t)}>
              <span className="qa-check-dot" aria-hidden="true">
                {t.state === 'completed' ? <CircleCheck size={16} className="task-dot-done" />
                  : t.state === 'inconclusive' || t.state === 'unavailable' ? <AlertTriangle size={16} className="task-dot-warn" />
                  : <CircleX size={16} className="task-dot-bad" />}
              </span>
              <span className="qa-finding-btn-copy">
                <span className="qa-check-name">{techniques[t.check].name}</span>
                <small>{techniques[t.check].scope}{sc != null ? ` · ${(sc * 100).toFixed(1)}%` : ''}</small>
              </span>
              <span className={`qa-pill tone-${badge.tone}`}>{badge.label}</span>
            </button>;
          })}
        </div>
      </section>

      <section className="panel qa-card qa-finding-detail">
        {selectedFinding ? <>
          <div className="qa-finding-detail-head">
            <div>
              <span className="qa-finding-scope">{techniques[selectedFinding.check].scope}</span>
              <h2>{techniques[selectedFinding.check].name}</h2>
              <p>{techniques[selectedFinding.check].method}</p>
            </div>
            <div className="qa-finding-head-right">
              {selectedFinding.elapsedMs != null && <span className="qa-meta-chip">{(selectedFinding.elapsedMs / 1000).toFixed(1)}s{typeof selectedFinding.observation?.metadata?.device === 'string' ? ` · ${selectedFinding.observation.metadata.device}` : ''}</span>}
              <Status value={selectedFinding.state} />
            </div>
          </div>

          <div className={`qa-finding-callout tone-${quickTaskBadge(selectedFinding).tone === 'rose' ? 'rose' : quickTaskBadge(selectedFinding).tone === 'green' ? 'green' : 'amber'}`}>
            <b>Finding Summary</b>
            <p>{selectedFinding.observation?.summary || selectedFinding.reason || (selectedFinding.state === 'cancelled' ? 'This check was cancelled before completion.' : 'No observation recorded.')}</p>
            {selectedFinding.observation?.detail && <p className="qa-finding-subdetail">{selectedFinding.observation.detail}</p>}
          </div>

          {selectedFinding.observation?.score != null && <div className="qa-finding-score-card">
            <div className="qa-finding-score-top">
              <div>
                <small>{selectedFinding.observation.semantics || 'Screening Score (0–1 Scale)'}</small>
                <div className="qa-finding-score-nums">
                  <strong>{(selectedFinding.observation.score * 100).toFixed(1)}%</strong>
                  <span>Raw {selectedFinding.observation.score.toFixed(3)} · Cutoff 0.500</span>
                </div>
              </div>
              <span className={`qa-pill tone-${selectedFinding.observation.score >= 0.5 ? 'rose' : 'green'}`}>
                {selectedFinding.observation.score >= 0.5 ? 'Above Cutoff' : 'Below Cutoff'}
              </span>
            </div>
            <div className="progress-track">
              <span className={`progress-fill fill-${selectedFinding.observation.score >= 0.5 ? 'rose' : 'green'}`} style={{ width: `${Math.min(100, Math.max(0, selectedFinding.observation.score * 100))}%` }} />
            </div>
          </div>}

          {!!selectedFinding.observation?.blends?.length && <div className="qa-blend-grid">
            {selectedFinding.observation.blends.map(blend => <div key={blend.id} className="qa-blend-card">
              <div className="qa-blend-head">
                <b>{blend.id} · {blend.label}</b>
                <strong>{blend.score != null ? `${(blend.score * 100).toFixed(1)}% (${blend.score.toFixed(3)})` : 'Unavailable'}</strong>
              </div>
              <div className="qa-blend-inputs">
                {blend.inputs.map(input => <div key={input.check} className="qa-blend-input-row">
                  <span>{techniques[input.check].name}</span>
                  <span className="qa-meta-chip">{(input.weight * 100).toFixed(input.weight * 100 % 1 ? 1 : 0)}% weight</span>
                  <b>{input.score != null ? input.score.toFixed(3) : (input.state ? displayState(input.state) : 'Missing')}</b>
                </div>)}
              </div>
            </div>)}
          </div>}

          {selectedFinding.observation?.coverage && <div className="qa-coverage-note">
            <Info size={14} aria-hidden="true" />
            <span>{selectedFinding.observation.coverage}</span>
          </div>}

          {selectedFinding.observation?.metadata && <details className="qa-tech-details">
            <summary>Technical Record</summary>
            <pre className="qa-code-block">{JSON.stringify(selectedFinding.observation.metadata, null, 2)}</pre>
          </details>}

          {run.state !== 'running' && <form className="qa-notes-card" onSubmit={async event => { event.preventDefault(); await onNote(selectedFinding.id, findingNote); setFindingNote(''); }}>
            <div className="qa-notes-head">
              <label htmlFor="report-review-note">Examiner Notes</label>
              <small>Saved locally to this check</small>
            </div>
            {run.reviews.filter(item => item.taskId === selectedFinding.id).map(item => <blockquote key={item.id} className="qa-note-quote">
              <p>{item.note}</p>
              <small>{dates.format(new Date(item.at))}</small>
            </blockquote>)}
            <textarea id="report-review-note" rows={3} value={findingNote} maxLength={2000} onChange={event => setFindingNote(event.target.value)} placeholder="Add an examiner observation or verification note..." />
            <div className="qa-notes-foot">
              <button type="submit" className="primary small" disabled={!findingNote.trim()}>Save Note</button>
            </div>
          </form>}
        </> : <p>Select a check from the left to inspect its detailed output.</p>}
      </section>
    </div>}

    {reportTab === 'models' && <div className="qa-models-page">
      <section className="panel qa-card">
        <div className="qa-card-head"><Cpu size={16} aria-hidden="true" /><h2>Screening Models &amp; Synthesis Blends</h2><span className="count">{modelTasks.length + (synthesis ? 1 : 0)}</span></div>
        <div className="qa-models-detail">
          {[...modelTasks, ...(synthesis ? [synthesis] : [])].map(t => {
            const sc = t.observation?.score;
            const pct = sc != null ? Number((sc * 100).toFixed(1)) : undefined;
            const tone = sc != null && sc >= 0.5 ? 'rose' : sc != null ? 'green' : 'muted';
            return <div key={t.id} className="qa-model-detail-row">
              <div className="qa-model-detail-copy">
                <div className="qa-model-title-row">
                  <b>{techniques[t.check].name}</b>
                  <span className="qa-meta-chip">{techniques[t.check].scope}</span>
                  {t.elapsedMs != null && <span className="qa-meta-chip">{(t.elapsedMs / 1000).toFixed(1)}s</span>}
                </div>
                <p>{techniques[t.check].method}</p>
                {t.observation?.summary && <p className="qa-model-summary">{t.observation.summary}</p>}
                {t.observation?.coverage && <small className="qa-model-cov">{t.observation.coverage}</small>}
                {t.reason && <p>{t.reason}</p>}
              </div>
              <div className="qa-model-detail-right">
                <Status value={t.state} />
                <strong>{pct != null ? `${pct}%` : '—'}</strong>
                {sc != null && <small>Raw {sc.toFixed(3)}</small>}
                {pct != null && <div className="progress-track qa-model-track"><span className={`progress-fill fill-${tone}`} style={{ width: `${pct}%` }} /></div>}
              </div>
            </div>;
          })}
        </div>
      </section>
    </div>}

    {reportTab === 'metadata' && <div className="qa-rpt-meta-split">
      <section className="panel qa-card">
        <div className="qa-card-head"><FileText size={16} aria-hidden="true" /><h2>Evidence File &amp; Integrity</h2></div>
        <dl className="qa-meta-list">
          <div><dt>File Name</dt><dd title={evidence.name}>{evidence.name}</dd></div>
          <div><dt>Format</dt><dd>{evidence.format.toUpperCase()}</dd></div>
          <div><dt>File Size</dt><dd>{formatSize(evidence.size)}</dd></div>
          <div><dt>Dimensions</dt><dd>{evidence.width} × {evidence.height} px</dd></div>
          <div><dt>Acquired</dt><dd>{dates.format(new Date(evidence.importedAt))}</dd></div>
          <div><dt>Preserved Copy</dt><dd>{inspectTask?.state === 'completed' ? 'SHA-256 verified in this run' : 'Stored in case evidence'}</dd></div>
        </dl>
        <div className="qa-rpt-hash-box">
          <small>Preserved SHA-256 Digest</small>
          <code className="full-hash">{evidence.sha256}</code>
          <HashCopy hash={evidence.sha256} />
        </div>
      </section>
      <section className="panel qa-card">
        <div className="qa-card-head"><ShieldCheck size={16} aria-hidden="true" /><h2>Content Credentials (C2PA)</h2><span className={`qa-pill tone-${keyFindings[3].tone}`}>{keyFindings[3].pill}</span></div>
        <div className={`qa-cred-box${keyFindings[3].tone === 'green' ? ' valid' : ''}`}>
          {keyFindings[3].tone === 'green' ? <BadgeCheck size={16} /> : <AlertTriangle size={16} className="cred-none-icon" />}
          <p>{credential?.observation?.summary || credential?.reason || 'No credentials check recorded in this run.'}</p>
        </div>
        {credential?.observation?.detail && <p className="qa-finding-subdetail">{credential.observation.detail}</p>}
        {credential?.observation?.coverage && <div className="qa-coverage-note"><Info size={14} aria-hidden="true" /><span>{credential.observation.coverage}</span></div>}
      </section>
    </div>}

    {reportTab === 'technical' && <section className="panel qa-card">
      <div className="qa-card-head">
        <FileCode size={16} aria-hidden="true" />
        <h2>Technical Records</h2>
        <button type="button" className="secondary small qa-head-action" onClick={() => {
          const payload = JSON.stringify(tasks.map(t => ({ check: t.check, state: t.state, elapsedMs: t.elapsedMs, observation: t.observation, reason: t.reason })), null, 2);
          void navigator.clipboard.writeText(payload).then(() => { setCopiedJson(true); window.setTimeout(() => setCopiedJson(false), 1500); });
        }}><Copy size={13} /> {copiedJson ? 'Copied JSON' : 'Copy JSON'}</button>
      </div>
      <pre className="qa-code-block large">{JSON.stringify(tasks.map(t => ({ check: t.check, state: t.state, elapsedMs: t.elapsedMs, observation: t.observation, reason: t.reason })), null, 2)}</pre>
    </section>}

    {reportTab === 'audit' && <div className="qa-audit-stack">
      <section className="panel qa-card">
        <div className="qa-card-head"><History size={16} aria-hidden="true" /><h2>Evidence Lifecycle Milestones</h2></div>
        <ol className="audit-grid qa-audit-cards">
          <li className="done"><BadgeCheck size={18} /><div><b>Evidence Acquired</b><small>{dates.format(new Date(evidence.importedAt))}</small></div></li>
          {([['inspect', 'Byte Integrity'], ['credentials', 'Provenance Checked'], ['synthesis', 'Detector Assessment']] as const).map(([check, label]) => {
            const t = tasks.find(item => item.check === check);
            const ev = t && [...run.events].reverse().find(event => event.taskId === t.id);
            return <li key={check} className={t?.state === 'completed' ? 'done' : ''}>
              <ShieldCheck size={18} />
              <div><b>{label}</b><small>{t ? displayState(t.state) : 'No record in this run'}{ev ? ` · ${dates.format(new Date(ev.at))}` : ''}</small></div>
            </li>;
          })}
        </ol>
      </section>
      <section className="panel qa-card">
        <div className="qa-card-head"><Clock size={16} aria-hidden="true" /><h2>Run Execution Events</h2><span className="count">{run.events.filter(event => event.evidenceId === evidence.id).length}</span></div>
        <div className="qa-audit-events-list">
          {run.events.filter(event => event.evidenceId === evidence.id).map(event => {
            const t = tasks.find(x => x.id === event.taskId);
            return <div key={event.sequence} className="qa-audit-event-row">
              <span className="qa-audit-seq">#{event.sequence}</span>
              <b>{t ? techniques[t.check].name : 'Check'}</b>
              <Status value={event.state} />
              <small>{dates.format(new Date(event.at))}</small>
            </div>;
          })}
        </div>
      </section>
    </div>}
  </div>;
}

function CaseReportsView({ runs, records, busy, running, onNewCase, onOpenFindings, onViewReport }: {
  runs: Run[];
  records: CaseRecord[];
  busy: boolean;
  running: boolean;
  onNewCase: () => void;
  onOpenFindings: (record: CaseRecord, run: Run) => void;
  onViewReport: (record: CaseRecord, run: Run, initialMode: ReportMode) => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [reviewFilter, setReviewFilter] = useState<'all' | 'draft' | 'reviewed'>('all');
  const [verdictFilter, setVerdictFilter] = useState('all');

  const evaluated = runs.map(item => {
    const record = records.find(c => c.id === item.caseId);
    const draft = record?.reportDraftsByRun?.[item.id] ?? (Object.keys(record?.reportDraftsByRun || {}).length ? undefined : record?.reportDraft);
    const revState = draft?.status || 'draft';
    const peak = Math.max(0, ...item.tasks.map(t => t.observation?.score ?? 0));
    const hasScore = item.tasks.some(t => t.observation?.score != null);
    const flagged = hasScore && peak >= 0.5;
    return { item, record, draft, revState, peak, hasScore, flagged };
  });

  const q = queryText.trim().toLowerCase();
  const filtered = evaluated.filter(({ item, record, revState, flagged }) => {
    if (reviewFilter !== 'all' && revState !== reviewFilter) return false;
    if (verdictFilter === 'flagged' && !flagged) return false;
    if (verdictFilter === 'clear' && flagged) return false;
    if (!q) return true;
    return `KD-RPT-${short(item.id)}`.toLowerCase().includes(q)
      || (record?.code || '').toLowerCase().includes(q)
      || (record?.title || '').toLowerCase().includes(q)
      || (record?.evidence.some(e => e.name.toLowerCase().includes(q)) ?? false);
  });

  const reviewedCount = evaluated.filter(x => x.revState === 'reviewed').length;
  const draftCount = evaluated.filter(x => x.revState !== 'reviewed').length;
  const flaggedCount = evaluated.filter(x => x.flagged).length;

  return <div className="page cr-registry-page">
    <div className="cr-registry-hero">
      <div className="cr-registry-hero-copy">
        <span className="cr-hero-badge" aria-hidden="true"><ShieldCheck size={24} /></span>
        <div>
          <span className="cr-kicker"><Layers size={11} /> FORMAL CASE EXAMINATIONS · COURT &amp; LAB DOSSIERS</span>
          <h1>Case Examination Reports</h1>
          <p>Multi-evidence forensic investigation dossiers with SHA-256 chain of custody, examiner disposition sign-off, and A4 PDF export.</p>
        </div>
      </div>
      <div className="cr-registry-actions">
        <button type="button" className="primary" disabled={busy || running} onClick={onNewCase}>
          <Plus size={16} /> New Case
        </button>
      </div>
    </div>

    <div className="cr-kpi-strip">
      <div className="cr-kpi-tile">
        <div><small>Examination Dossiers</small><strong>{evaluated.length}</strong></div>
        <span className="cr-kpi-ico tone-indigo"><FolderOpen size={18} /></span>
      </div>
      <div className="cr-kpi-tile">
        <div><small>Reviewed &amp; Signed-Off</small><strong>{reviewedCount}</strong></div>
        <span className="cr-kpi-ico tone-green"><CircleCheck size={18} /></span>
      </div>
      <div className="cr-kpi-tile">
        <div><small>Drafts Awaiting Review</small><strong>{draftCount}</strong></div>
        <span className="cr-kpi-ico tone-amber"><Clock size={18} /></span>
      </div>
      <div className="cr-kpi-tile">
        <div><small>Flagged Anomalies</small><strong>{flaggedCount}</strong></div>
        <span className="cr-kpi-ico tone-rose"><AlertTriangle size={18} /></span>
      </div>
    </div>

    <div className="history-toolbar">
      <label className="search history-search">
        <Search size={16} />
        <input aria-label="Search case reports" placeholder="Search case ID, report ID, title, or exhibit..." value={queryText} onChange={event => setQueryText(event.target.value)} />
      </label>
      <div className="toolbar-controls">
        <label className="filter-pill">
          <SlidersHorizontal size={14} aria-hidden="true" />
          <select aria-label="Filter report review state" value={reviewFilter} onChange={event => setReviewFilter(event.target.value as 'all' | 'draft' | 'reviewed')}>
            <option value="all">All Review States</option>
            <option value="draft">Draft — Review Required</option>
            <option value="reviewed">Reviewed &amp; Signed-Off</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <label className="filter-pill">
          <Tag size={14} aria-hidden="true" />
          <select aria-label="Filter case report assessment" value={verdictFilter} onChange={event => setVerdictFilter(event.target.value)}>
            <option value="all">All Verdicts</option>
            <option value="flagged">Signal Flagged</option>
            <option value="clear">Not Flagged</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
      </div>
    </div>

    {filtered.length ? <div className="cr-dossier-grid">
      {filtered.map(({ item, record, draft, revState, peak, hasScore, flagged }) => {
        const caseCode = record?.code || `KD-CASE-${short(item.caseId)}`;
        const rptCode = `KD-RPT-${short(item.id).slice(0, 6)}`;
        const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
        const lead = record?.team?.[0]?.name || 'KalDrishti Examiner';
        const excerpt = draft?.dispositionNote || draft?.executiveSummary || record?.description || 'Forensic pipeline complete. Open Documentation or Inspection Studio to record examiner disposition and export A4 PDF.';
        const exhibits = record?.evidence || [];
        return <article key={item.id} className={`cr-dossier-card${flagged ? ' is-flagged' : revState === 'reviewed' ? ' is-reviewed' : ''}`}>
          <div className="cr-dossier-top">
            <div className="cr-dossier-ids">
              <span className="cr-dossier-code">{caseCode}</span>
              <span className="cr-dossier-rpt">{rptCode}</span>
              {record?.category && <span className="case-cat cat-indigo">{record.category}</span>}
              {record?.priority && <span className={`case-pri pri-${record.priority}`}>{record.priority}</span>}
            </div>
            <span className={`qa-pill tone-${revState === 'reviewed' ? 'green' : 'amber'}`}>
              {revState === 'reviewed' ? 'Reviewed · Signed-Off' : 'Draft — Review Required'}
            </span>
          </div>

          <div className="cr-dossier-head">
            <h2>{record?.title || short(item.caseId)}</h2>
            <div className="cr-dossier-meta">
              <span><Users size={13} /> Lead: {lead}</span>
              <span><Calendar size={13} /> {dates.format(new Date(draft?.updatedAt || item.createdAt))}</span>
              <span><CheckIcon size={13} /> {done} / {item.tasks.length} checks</span>
            </div>
          </div>

          <p className="cr-dossier-excerpt">{excerpt}</p>

          <div className="cr-dossier-exhibits">
            <div className="cr-dossier-thumbs">
              {exhibits.slice(0, 3).map(ev => (
                <div key={ev.id} className="cr-exhibit-chip" title={`${ev.name} (${ev.role})`}>
                  <RunThumbnail caseId={record?.id} evidence={ev} />
                  <small>{ev.name}</small>
                </div>
              ))}
              {exhibits.length > 3 && <span className="qa-meta-chip">+{exhibits.length - 3} more</span>}
            </div>
            <div className="cr-dossier-signal">
              <span className={`qa-pill tone-${flagged ? 'rose' : hasScore ? 'green' : 'slate'}`}>
                {hasScore ? `${flagged ? 'Anomaly Flagged' : 'Clear'} · ${(peak * 100).toFixed(1)}%` : displayState(item.state)}
              </span>
            </div>
          </div>

          <div className="cr-dossier-foot">
            <div className="actions">
              <button type="button" className="secondary small" disabled={!record} onClick={() => record && onOpenFindings(record, item)}>
                Open Findings
              </button>
              <button type="button" className="secondary small" disabled={!record || item.state === 'running'} onClick={() => record && onViewReport(record, item, 'inspection')}>
                <Search size={13} /> Inspection Studio
              </button>
            </div>
            <button type="button" className="primary small" disabled={!record || item.state === 'running'} onClick={() => record && onViewReport(record, item, 'documentation')}>
              <FileText size={13} /> Open Documentation
            </button>
          </div>
        </article>;
      })}
    </div> : <section className="panel"><div className="empty-list"><div className="empty-icon"><ShieldCheck size={28} /></div><h3>No case examination reports yet</h3><p>Open a Case Workspace and run Forensic Analysis to populate formal investigation dossiers here.</p></div></section>}
  </div>;
}

function QuickReportsView({ runs, records, busy, running, onNewQuick, onOpenResult, onViewReport }: {
  runs: Run[];
  records: CaseRecord[];
  busy: boolean;
  running: boolean;
  onNewQuick: () => void;
  onOpenResult: (record: CaseRecord, item: Run) => void;
  onViewReport: (record: CaseRecord, item: Run) => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [verdictFilter, setVerdictFilter] = useState('all');
  const quickRuns = runs.filter(r => r.mode === 'quick');
  const filtered = quickRuns.filter(item => {
    const record = records.find(c => c.id === item.caseId);
    const syn = item.tasks.find(t => t.check === 'synthesis');
    const score = syn?.observation?.score;
    const verdict = score != null && score >= 0.5 ? 'flagged' : syn?.state === 'completed' ? 'clear' : 'inconclusive';
    const matchesSearch = ((record?.title || '') + ' ' + item.id + ' ' + short(item.id)).toLowerCase().includes(queryText.toLowerCase());
    const matchesStatus = statusFilter === 'all' || item.state === statusFilter;
    const matchesVerdict = verdictFilter === 'all' || verdict === verdictFilter;
    return matchesSearch && matchesStatus && matchesVerdict;
  });

  return <div className="page qa-page">
    <div className="history-hero qa-screening-hero">
      <div className="hero-title-group">
        <span className="hero-badge qa-badge-quick" aria-hidden="true"><Zap size={22} /></span>
        <div>
          <span className="hero-kicker qa-kicker-teal"><Zap size={11} /> RAPID SINGLE-IMAGE SCREENING LOG</span>
          <h1>Quick Screening Reports</h1>
          <p>Lightweight whole-image W4 screening (Smaug + SwinV2) and Content Credentials logs. Formal multi-evidence dossiers live under Cases → Case Reports.</p>
        </div>
      </div>
      <button type="button" className="primary" disabled={busy || running} onClick={onNewQuick}><Zap size={16} /> New Quick Screening</button>
    </div>

    <div className="history-toolbar">
      <label className="search history-search">
        <Search size={16} />
        <input aria-label="Search quick reports" placeholder="Search screening ID, filename, or image..." value={queryText} onChange={event => setQueryText(event.target.value)} />
      </label>
      <div className="toolbar-controls">
        <label className="filter-pill">
          <SlidersHorizontal size={14} aria-hidden="true" />
          <select aria-label="Filter report status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="all">All Run States</option>
            <option value="complete">Finished</option>
            <option value="partial">Limited coverage</option>
            <option value="running">Running</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <label className="filter-pill">
          <Tag size={14} aria-hidden="true" />
          <select aria-label="Filter report assessment" value={verdictFilter} onChange={event => setVerdictFilter(event.target.value)}>
            <option value="all">All Verdicts</option>
            <option value="flagged">Signal Flagged</option>
            <option value="clear">Not Flagged</option>
            <option value="inconclusive">Inconclusive</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
      </div>
    </div>

    <section className="panel history-table-card">
      {filtered.length ? <div className="table-scroll">
        <table className="history-table">
          <thead>
            <tr>
              <th>IMAGE / SCREENING RUN</th>
              <th>W4 VERDICT</th>
              <th>SYNTHESIS SCORE</th>
              <th>SCREENING CHECKS</th>
              <th>RUN STATE</th>
              <th>SCREENED AT</th>
              <th className="col-actions"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map(item => {
              const record = records.find(c => c.id === item.caseId);
              const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
              const syn = item.tasks.find(t => t.check === 'synthesis');
              const sc = syn?.observation?.score;
              const flagged = sc != null && sc >= 0.5;
              const tone = flagged ? 'rose' : syn?.state === 'completed' ? 'green' : 'amber';
              const verdictLabel = flagged ? 'Signal Flagged' : syn?.state === 'completed' ? 'Not Flagged' : displayState(syn?.state || item.state);
              const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
              return <tr key={item.id}>
                <td>
                  <div className="run-cell">
                    <RunThumbnail caseId={record?.id} evidence={ev} />
                    <div className="run-cell-text">
                      <b>{ev?.name || record?.title || short(item.caseId)}</b>
                      <small>Screening KD-RPT-{short(item.id).slice(0, 6)}</small>
                    </div>
                  </div>
                </td>
                <td><span className={`qa-pill tone-${tone}`}>{verdictLabel}</span></td>
                <td className="checks-cell"><b>{sc != null ? `${(sc * 100).toFixed(1)}%` : '—'}</b></td>
                <td className="checks-cell"><b>{done} / {item.tasks.length}</b></td>
                <td><Status value={item.state} /></td>
                <td className="date-cell"><Calendar size={14} aria-hidden="true" /><span>{dates.format(new Date(item.createdAt))}</span></td>
                <td className="col-actions">
                  <div className="row-actions">
                    <button type="button" className="secondary small" disabled={!record} onClick={() => record && onOpenResult(record, item)}>Result</button>
                    <button type="button" className="qa-full-report-btn small" disabled={!record || item.state === 'running'} onClick={() => record && onViewReport(record, item)}>Quick Report <ArrowRight size={13} /></button>
                  </div>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div> : <div className="empty-list"><div className="empty-icon"><Zap size={28} /></div><h3>No quick screening reports yet</h3><p>Run Quick Analysis on a single image to review W4 synthesis scores here.</p></div>}
    </section>
  </div>;
}

function QuickAnalysisView({ caseRecord, run, evidence, tasks, active, credential, layer, setLayer, profiles, busy, running, fullReport, setFullReport, quickRuns, records, onChooseFile, onRerun, onCancel, onOpenCase, onExport, onSelectTask, onNote, onOpenQuickResult, onViewQuickReport, onViewAllReports }: {
  caseRecord?: CaseRecord;
  run?: Run;
  evidence?: Evidence;
  tasks: Task[];
  active?: Task;
  credential?: Task;
  layer: string;
  setLayer: (v: string) => void;
  profiles: ProfileStatus[];
  busy: boolean;
  running: boolean;
  fullReport: boolean;
  setFullReport: (v: boolean) => void;
  quickRuns: Run[];
  records: CaseRecord[];
  onChooseFile: () => void;
  onRerun: () => void;
  onCancel: () => void;
  onOpenCase: () => void;
  onExport: () => void;
  onSelectTask: (task: Task) => void;
  onNote: (taskId: string, note: string) => Promise<void>;
  onOpenQuickResult: (record: CaseRecord, item: Run) => void;
  onViewQuickReport: (record: CaseRecord, item: Run) => void;
  onViewAllReports: () => void;
}) {
  if (!caseRecord || !run || !evidence) {
    return <div className="page qa-page">
      <div className="history-hero">
        <div className="hero-title-group">
          <span className="hero-badge" aria-hidden="true"><Zap size={22} /></span>
          <div>
            <h1 className="cap-title">Quick analysis</h1>
            <p>Run a fast, local analysis to check file integrity and content authenticity.</p>
          </div>
        </div>
        <button type="button" className="primary" aria-label="Choose image" disabled={busy || running} onClick={onChooseFile}><Upload size={16} /> Choose File</button>
      </div>
      <section className="panel empty-list live-empty">
        <div className="empty-icon"><Zap size={28} /></div>
        <h3>Start a local screening</h3>
        <p>Choose a JPG, PNG, or WebP. KalDrishti stores a verified copy in Cases.</p>
        <button type="button" className="primary" disabled={busy || running} onClick={onChooseFile}><FileImage size={16} /> Choose File</button>
      </section>

      <section className="panel qa-recent-reports">
        <div className="table-top">
          <h2><FileText size={16} aria-hidden="true" /> Recent Quick Reports <span className="count">{quickRuns.length}</span></h2>
          {quickRuns.length > 0 && <button type="button" className="text-button" onClick={onViewAllReports}>View all reports <ArrowRight size={14} /></button>}
        </div>
        {quickRuns.length ? <div className="qa-recent-list">
          {quickRuns.slice(0, 6).map(item => {
            const record = records.find(c => c.id === item.caseId);
            const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
            const syn = item.tasks.find(t => t.check === 'synthesis');
            const sc = syn?.observation?.score;
            const flagged = sc != null && sc >= 0.5;
            const tone = flagged ? 'rose' : syn?.state === 'completed' ? 'green' : 'amber';
            const verdictLabel = flagged ? 'Signal Flagged' : syn?.state === 'completed' ? 'Not Flagged' : displayState(syn?.state || item.state);
            const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
            return <div key={item.id} className="qa-recent-row">
              <div className="run-cell">
                <RunThumbnail caseId={record?.id} evidence={ev} />
                <div className="run-cell-text">
                  <b>{record?.title || short(item.caseId)}</b>
                  <small>KD-RPT-{short(item.id).slice(0, 6)} · {dates.format(new Date(item.createdAt))} · {done}/{item.tasks.length} checks</small>
                </div>
              </div>
              <div className="qa-recent-badges">
                <span className={`qa-pill tone-${tone}`}>{verdictLabel}</span>
                {sc != null && <b className="qa-recent-score">{(sc * 100).toFixed(1)}%</b>}
                <Status value={item.state} />
              </div>
              <div className="row-actions">
                <button type="button" className="secondary small" disabled={!record} onClick={() => record && onOpenQuickResult(record, item)}>Open Result</button>
                <button type="button" className="qa-full-report-btn small" disabled={!record || item.state === 'running'} onClick={() => record && onViewQuickReport(record, item)}>View Report <ArrowRight size={13} /></button>
              </div>
            </div>;
          })}
        </div> : <p className="dashboard-empty">No recent quick analysis reports yet. Choose a file above to run your first screening.</p>}
      </section>
    </div>;
  }

  if (fullReport && run.state !== 'running') {
    return <FullReportView
      caseRecord={caseRecord}
      run={run}
      evidence={evidence}
      tasks={tasks}
      active={active}
      credential={credential}
      layer={layer}
      setLayer={setLayer}
      profiles={profiles}
      busy={busy}
      onBack={() => setFullReport(false)}
      onOpenCase={onOpenCase}
      onExport={onExport}
      onNote={onNote}
      onSelectTask={onSelectTask}
    />;
  }

  const finished = tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const completedCount = tasks.filter(t => t.state === 'completed').length;
  const total = tasks.length || 1;
  const pct = Math.round((finished / total) * 100);
  const totalSec = (tasks.reduce((s, t) => s + (t.elapsedMs || 0), 0) / 1000).toFixed(1);
  const isRunning = run.state === 'running';
  const synthesis = tasks.find(t => t.check === 'synthesis');
  const inspectTask = tasks.find(t => t.check === 'inspect');
  const modelTasks = tasks.filter(t => t.check === 'screen' || t.check === 'swin');
  const score = synthesis?.observation?.score;
  const scorePct = score != null ? Number((score * 100).toFixed(1)) : undefined;
  const flagged = score != null && score >= 0.5;
  const resultTone = flagged ? 'rose' : synthesis?.state === 'completed' ? 'green' : 'amber';
  const resultTitle = flagged ? 'Synthetic Signal Flagged' : synthesis?.state === 'completed' ? 'Not Flagged at Cutoff' : displayState(synthesis?.state || run.state);

  const credBadge = credential ? quickTaskBadge(credential) : { label: 'Checking…', tone: 'slate' };
  const integrityBadge = inspectTask ? quickTaskBadge(inspectTask) : { label: 'Checking…', tone: 'slate' };
  const manipLabel = flagged ? 'Flagged' : synthesis?.state === 'completed' ? 'Clear' : synthesis ? displayState(synthesis.state) : '—';

  return <div className="page qa-page">
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><Zap size={22} /></span>
        <div>
          <h1 className="cap-title">{isRunning ? 'Quick analysis' : 'Quick Analysis — Results'}</h1>
          <p>{isRunning ? 'Run a fast, local analysis to check file integrity and content authenticity.' : 'Forensic analysis completed for the selected evidence.'}</p>
        </div>
      </div>
      <div className="actions">
        {!isRunning && <button type="button" className="secondary" disabled={busy || running} onClick={onRerun}><RotateCcw size={15} /> Re-run Analysis</button>}
        {!isRunning && <button type="button" className="secondary" onClick={onOpenCase}><FolderPlus size={15} /> Add to Case</button>}
        <button type="button" className={isRunning ? 'primary' : 'secondary'} aria-label="Choose image" disabled={busy || running} onClick={onChooseFile}><Upload size={16} /> Choose File</button>
        {!isRunning && <button type="button" className="primary" disabled={busy} onClick={onExport}><Download size={15} /> Export Report</button>}
      </div>
    </div>

    {isRunning ? (
      <div className="panel qa-run-banner">
        <div className="qa-run-banner-left">
          <span className="run-symbol"><ScanLine size={19} /></span>
          <div><b>Local Screening</b><small>{completedCount} completed · {finished} of {tasks.length} checks resolved</small></div>
        </div>
        <SegmentedProgress tasks={tasks} label="Local screening progress" />
        <b className="live-progress-pct">{pct}%</b>
        <Status value={run.state} />
        <button type="button" className="secondary small" onClick={onCancel}>Cancel</button>
      </div>
    ) : (
      <div className={`panel qa-result-banner tone-${run.state === 'complete' ? 'green' : 'amber'}`}>
        <div className="qa-result-left">
          <span className={`qa-res-icon tone-${run.state === 'complete' ? 'green' : 'amber'}`} aria-hidden="true">
            {run.state === 'complete' ? <CircleCheck size={20} /> : <AlertTriangle size={20} />}
          </span>
          <div>
            <b>{run.state === 'complete' ? 'Analysis Completed' : 'Analysis Finished'}</b>
            <small>{finished} of {tasks.length} checks finished · Processed in {totalSec} seconds</small>
          </div>
          <Status value={run.state} />
        </div>
        <div className="qa-result-mid">
          <small>Final Assessment</small>
          <span className={`qa-pill tone-${resultTone}`}>{resultTitle}</span>
        </div>
        <div className="qa-result-right">
          <small>W4 Score <Info size={12} aria-hidden="true" /></small>
          <strong>{scorePct != null ? `${scorePct}%` : '—'}</strong>
        </div>
      </div>
    )}

    <div className="qa-grid">
      <QuickEvidencePanel evidence={evidence} credential={credential} />

      <Viewer key={evidence.id} caseId={caseRecord.id} evidence={evidence} task={active} credential={credential} layer={layer} setLayer={setLayer} />

      <div className="qa-right-col">
        {isRunning ? <>
          <section className="panel qa-card">
            <div className="qa-card-head"><Layers size={16} aria-hidden="true" /><h2>Analysis Pipeline</h2><span className="count">{finished} / {tasks.length}</span></div>
            <div className="qa-pipe-list">
              {tasks.map(t => {
                const isCur = t.state === 'running';
                return <button key={t.id} type="button" className={`qa-pipe-row${active?.id === t.id ? ' selected' : ''}`} onClick={() => onSelectTask(t)}>
                  <span className="qa-pipe-dot" aria-hidden="true">
                    {t.state === 'completed' ? <CircleCheck size={17} className="task-dot-done" />
                      : isCur ? <LoaderCircle size={17} className="spin task-dot-run" />
                      : <Circle size={17} className="task-dot-wait" />}
                  </span>
                  <div className="qa-pipe-copy">
                    <b>{techniques[t.check].name}</b>
                    {isCur && <div className="progress-track qa-pipe-track"><span className="progress-fill fill-blue" style={{ width: '55%' }} /></div>}
                  </div>
                  <small>{t.elapsedMs != null ? `${(t.elapsedMs / 1000).toFixed(1)} sec` : displayState(t.state)}</small>
                </button>;
              })}
            </div>
          </section>

          <section className="panel qa-card">
            <div className="qa-card-head"><Cpu size={16} aria-hidden="true" /><h2>Models in Use</h2></div>
            <div className="qa-models-mini">
              {modelTasks.map(t => <div key={t.id} className="qa-model-mini-row">
                <div><b>{techniques[t.check].name}</b><small>{techniques[t.check].scope}</small></div>
                <Status value={t.state} />
              </div>)}
            </div>
          </section>
        </> : (
          <section className="panel qa-card qa-result-panel">
            <div className="qa-card-head"><Layers size={16} aria-hidden="true" /><h2>Analysis Result</h2></div>
            <div className={`qa-verdict-card tone-${resultTone}`}>
              <span className={`qa-verdict-icon tone-${resultTone}`} aria-hidden="true">
                {resultTone === 'rose' ? <Bot size={18} /> : resultTone === 'green' ? <CircleCheck size={18} /> : <AlertTriangle size={18} />}
              </span>
              <div>
                <b>{resultTitle}</b>
                <p>{synthesis?.observation?.summary || 'Model scores unavailable for this run.'}</p>
              </div>
            </div>
            <div className="qa-score-block">
              <div className="qa-score-head"><span>W4 Score</span><b>{scorePct != null ? `${scorePct}%` : 'Unavailable'}</b></div>
              <div className="progress-track"><span className={`progress-fill fill-${resultTone === 'rose' ? 'rose' : resultTone === 'green' ? 'green' : 'amber'}`} style={{ width: `${scorePct ?? 0}%` }} /></div>
            </div>
            <div className="qa-checks-subhead"><b>Analysis Checks</b><span>({finished} / {tasks.length})</span></div>
            <div className="qa-check-list">
              {tasks.map(t => {
                const badge = quickTaskBadge(t);
                return <button key={t.id} type="button" className={`qa-check-row${active?.id === t.id ? ' selected' : ''}`} onClick={() => onSelectTask(t)}>
                  <span className="qa-check-dot" aria-hidden="true">
                    {t.state === 'completed' ? <CircleCheck size={16} className="task-dot-done" />
                      : t.state === 'inconclusive' || t.state === 'unavailable' ? <AlertTriangle size={16} className="task-dot-warn" />
                      : <CircleX size={16} className="task-dot-bad" />}
                  </span>
                  <span className="qa-check-name">{techniques[t.check].name}</span>
                  <span className={`qa-pill tone-${badge.tone}`}>{badge.label}</span>
                </button>;
              })}
            </div>
            {active && <div className="qa-active-note">
              <b>{techniques[active.check].name}</b>
              <p>{active.observation?.summary || active.reason || techniques[active.check].method}</p>
            </div>}
          </section>
        )}
      </div>
    </div>

    <div className="panel qa-bottom-strip">
      <div className="qa-bottom-title">
        <span className="qa-bottom-icon" aria-hidden="true"><Activity size={17} /></span>
        <div><b>{isRunning ? 'Analysis Summary' : 'Evidence Summary'}</b><small>{isRunning ? 'Quick insights from the running analysis.' : 'Key findings from the analysis.'}</small></div>
      </div>
      <div className="qa-bottom-metrics">
        <div className="qa-bm">
          <span className="qa-bm-icon tone-blue" aria-hidden="true"><ShieldCheck size={15} /></span>
          <div><small>Integrity</small><b>{inspectTask?.state === 'completed' ? 'Verified' : integrityBadge.label}</b></div>
        </div>
        <div className="qa-bm">
          <span className="qa-bm-icon tone-indigo" aria-hidden="true"><Layers size={15} /></span>
          <div><small>Credentials</small><b>{credBadge.label}</b></div>
        </div>
        <div className="qa-bm">
          <span className={`qa-bm-icon tone-${resultTone}`} aria-hidden="true"><Activity size={15} /></span>
          <div><small>Synthesis</small><b>{manipLabel}</b></div>
        </div>
      </div>
      {!isRunning && <button type="button" className="qa-full-report-btn" onClick={() => setFullReport(true)}>View Full Report <ArrowRight size={15} /></button>}
    </div>
  </div>;
}

type EvidenceCategory = 'image' | 'video' | 'document' | 'other';

function classifyEvidenceKind(item: Evidence): EvidenceCategory {
  const fmt = item.format.toLowerCase();
  const ext = item.name.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'avif'].includes(fmt) || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'].includes(fmt) || ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'].includes(ext)) return 'video';
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'json', 'csv', 'rtf'].includes(fmt) || ['pdf', 'doc', 'docx', 'txt', 'md', 'json', 'csv', 'rtf'].includes(ext)) return 'document';
  return 'other';
}

function EvidenceView({ records, search, setSearch, onSelectEvidence }: {
  records: CaseRecord[];
  search: string;
  setSearch: (value: string) => void;
  onSelectEvidence: (record: CaseRecord, item: Evidence) => void;
}) {
  const [category, setCategory] = useState<'all' | EvidenceCategory>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | Role>('all');
  const [formatFilter, setFormatFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'largest' | 'name'>('newest');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const allItems = records.flatMap(record => record.evidence.map(item => ({
    record,
    item,
    kind: classifyEvidenceKind(item),
  })));

  const counts = {
    all: allItems.length,
    image: allItems.filter(e => e.kind === 'image').length,
    video: allItems.filter(e => e.kind === 'video').length,
    document: allItems.filter(e => e.kind === 'document').length,
    other: allItems.filter(e => e.kind === 'other').length,
  };
  const recentCount = allItems.filter(e => (Date.now() - new Date(e.item.importedAt).getTime()) <= 86_400_000).length;
  const totalBytes = allItems.reduce((sum, e) => sum + e.item.size, 0);
  const formats = Array.from(new Set(allItems.map(e => e.item.format.toUpperCase()))).sort();

  const filtered = allItems.filter(({ record, item, kind }) => {
    const matchesCat = category === 'all' || kind === category;
    const matchesRole = roleFilter === 'all' || item.role === roleFilter;
    const matchesFmt = formatFilter === 'all' || item.format.toUpperCase() === formatFilter;
    const matchesSearch = (record.title + ' ' + item.name + ' ' + item.sha256 + ' ' + item.format).toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesRole && matchesFmt && matchesSearch;
  }).sort((a, b) => {
    if (sortBy === 'oldest') return a.item.importedAt.localeCompare(b.item.importedAt);
    if (sortBy === 'largest') return b.item.size - a.item.size;
    if (sortBy === 'name') return a.item.name.localeCompare(b.item.name);
    return b.item.importedAt.localeCompare(a.item.importedAt);
  });

  const allSelected = filtered.length > 0 && filtered.every(e => selectedIds.has(e.item.id));
  const toggleAll = () => {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(filtered.map(e => e.item.id)));
  };
  const toggleOne = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const copyHash = (id: string, sha: string) => {
    void navigator.clipboard.writeText(sha).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(cur => (cur === id ? null : cur)), 1600);
    });
  };

  const typeBadge = (kind: EvidenceCategory) => {
    if (kind === 'image') return <span className="type-pill type-blue"><Images size={13} aria-hidden="true" /><span>Image</span></span>;
    if (kind === 'video') return <span className="type-pill type-purple"><Video size={13} aria-hidden="true" /><span>Video</span></span>;
    if (kind === 'document') return <span className="type-pill type-amber"><FileText size={13} aria-hidden="true" /><span>Document</span></span>;
    return <span className="type-pill type-slate"><LayoutGrid size={13} aria-hidden="true" /><span>Other</span></span>;
  };

  return <div className="page evidence-page">
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><Database size={22} /></span>
        <div>
          <span className="page-kicker">CASE MATERIAL</span>
          <h1 className="cap-title">Evidence inventory</h1>
          <p>Search and review images, videos, documents, and other files preserved across your cases.</p>
        </div>
      </div>
    </div>

    <div className="ev-kpi-grid">
      <button type="button" className={`ev-kpi ev-kpi-total${category === 'all' ? ' active' : ''}`} onClick={() => setCategory('all')}>
        <span className="kpi-icon" aria-hidden="true"><Database size={18} /></span>
        <span className="ev-kpi-body">
          <small>Total Evidence</small>
          <span className="ev-kpi-val"><strong>{counts.all}</strong>{recentCount > 0 && <span className="ev-new-pill">+{recentCount} new</span>}</span>
        </span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-images${category === 'image' ? ' active' : ''}`} onClick={() => setCategory(category === 'image' ? 'all' : 'image')}>
        <span className="kpi-icon" aria-hidden="true"><Images size={18} /></span>
        <span className="ev-kpi-body"><small>Images</small><strong>{counts.image}</strong></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-videos${category === 'video' ? ' active' : ''}`} onClick={() => setCategory(category === 'video' ? 'all' : 'video')}>
        <span className="kpi-icon" aria-hidden="true"><Video size={18} /></span>
        <span className="ev-kpi-body"><small>Videos</small><strong>{counts.video}</strong></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-docs${category === 'document' ? ' active' : ''}`} onClick={() => setCategory(category === 'document' ? 'all' : 'document')}>
        <span className="kpi-icon" aria-hidden="true"><FileText size={18} /></span>
        <span className="ev-kpi-body"><small>Documents</small><strong>{counts.document}</strong></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-others${category === 'other' ? ' active' : ''}`} onClick={() => setCategory(category === 'other' ? 'all' : 'other')}>
        <span className="kpi-icon" aria-hidden="true"><LayoutGrid size={18} /></span>
        <span className="ev-kpi-body"><small>Others</small><strong>{counts.other}</strong></span>
      </button>
      <div className="ev-kpi ev-kpi-size">
        <span className="kpi-icon" aria-hidden="true"><Layers size={18} /></span>
        <span className="ev-kpi-body"><small>Total Size</small><strong>{formatSize(totalBytes)}</strong></span>
      </div>
    </div>

    <section className="panel ev-main-card">
      <div className="ev-toolbar">
        <div className="ev-tabs" role="tablist" aria-label="Evidence file categories">
          {([
            ['all', 'All', counts.all, <LayoutGrid key="a" size={14} aria-hidden="true" />],
            ['image', 'Images', counts.image, <Images key="i" size={14} aria-hidden="true" />],
            ['video', 'Videos', counts.video, <Video key="v" size={14} aria-hidden="true" />],
            ['document', 'Documents', counts.document, <FileText key="d" size={14} aria-hidden="true" />],
            ['other', 'Others', counts.other, <LayoutGrid key="o" size={14} aria-hidden="true" />],
          ] as const).map(([key, label, count, icon]) => (
            <button key={key} type="button" role="tab" aria-selected={category === key} className={`ev-tab${category === key ? ' active' : ''}`} onClick={() => setCategory(key)}>
              {icon}<span>{label}</span><span className="ev-tab-count">{count}</span>
            </button>
          ))}
        </div>
        <div className="ev-controls">
          <label className="search ev-search">
            <Search size={15} />
            <input aria-label="Find evidence" placeholder="Search name, case or hash..." value={search} onChange={event => setSearch(event.target.value)} />
          </label>
          <button type="button" className={`filter-pill ev-filter-btn${showFilters || roleFilter !== 'all' || formatFilter !== 'all' ? ' active' : ''}`} aria-expanded={showFilters} onClick={() => setShowFilters(v => !v)}>
            <Filter size={14} aria-hidden="true" /><span>Filters</span>
          </button>
          <label className="filter-pill">
            <ArrowUpDown size={14} aria-hidden="true" />
            <select aria-label="Sort evidence" value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)}>
              <option value="newest">Sort: Newest</option>
              <option value="oldest">Sort: Oldest</option>
              <option value="largest">Sort: Largest</option>
              <option value="name">Sort: Name</option>
            </select>
            <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
          </label>
          <div className="view-toggle" role="group" aria-label="Evidence view layout">
            <button type="button" className={viewMode === 'list' ? 'active' : ''} aria-label="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}><List size={15} /></button>
            <button type="button" className={viewMode === 'grid' ? 'active' : ''} aria-label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}><LayoutGrid size={15} /></button>
          </div>
        </div>
      </div>

      {showFilters && <div className="ev-filter-drawer">
        <label>Role
          <select aria-label="Filter evidence role" value={roleFilter} onChange={event => setRoleFilter(event.target.value as 'all' | Role)}>
            <option value="all">All Roles</option>
            <option value="questioned">Questioned</option>
            <option value="reference">Reference</option>
          </select>
        </label>
        <label>Format
          <select aria-label="Filter evidence format" value={formatFilter} onChange={event => setFormatFilter(event.target.value)}>
            <option value="all">All Formats</option>
            {formats.map(f => <option key={f} value={f}>{f}</option>)}
          </select>
        </label>
        {(roleFilter !== 'all' || formatFilter !== 'all') && <button type="button" className="text-button" onClick={() => { setRoleFilter('all'); setFormatFilter('all'); }}>Reset filters</button>}
      </div>}

      {selectedIds.size > 0 && <div className="ev-selection-bar">
        <span><b>{selectedIds.size}</b> {selectedIds.size === 1 ? 'item' : 'items'} selected</span>
        <button type="button" className="text-button" onClick={() => setSelectedIds(new Set())}>Clear selection</button>
      </div>}

      {filtered.length ? (viewMode === 'list' ? (
        <div className="table-scroll">
          <table className="ev-table">
            <thead>
              <tr>
                <th className="col-check"><input type="checkbox" aria-label="Select all evidence" checked={allSelected} onChange={toggleAll} /></th>
                <th>EVIDENCE</th>
                <th>FILE TYPE</th>
                <th>CASE</th>
                <th>ROLE</th>
                <th>SIZE</th>
                <th>SHA-256</th>
                <th className="col-actions"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ record, item, kind }) => {
                const isSelected = selectedIds.has(item.id);
                return <tr key={item.id} className={isSelected ? 'selected-row' : ''} onClick={() => onSelectEvidence(record, item)}>
                  <td className="col-check" onClick={event => event.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${item.name}`} checked={isSelected} onChange={() => toggleOne(item.id)} />
                  </td>
                  <td>
                    <div className="run-cell">
                      <RunThumbnail caseId={record.id} evidence={item} />
                      <div className="run-cell-text">
                        <b title={item.name}>{item.name}</b>
                        <small>{item.width} × {item.height} · {dates.format(new Date(item.importedAt))}</small>
                      </div>
                    </div>
                  </td>
                  <td>{typeBadge(kind)}</td>
                  <td><span className="ev-case-cell"><FolderOpen size={14} aria-hidden="true" /><span>{record.title}</span></span></td>
                  <td><span className={`role-pill role-${item.role}`}>{item.role}</span></td>
                  <td className="ev-size-cell">{formatSize(item.size)}</td>
                  <td><code className="ev-hash-code" title={item.sha256}>{short(item.sha256)}…</code></td>
                  <td className="col-actions" onClick={event => event.stopPropagation()}>
                    <div className="ev-row-actions">
                      <button type="button" className="icon ghost ev-copy-btn" aria-label={`Copy SHA-256 for ${item.name}`} title={copiedId === item.id ? 'Copied' : 'Copy SHA-256'} onClick={() => copyHash(item.id, item.sha256)}>
                        {copiedId === item.id ? <CheckIcon size={15} className="copied-check" /> : <Copy size={15} />}
                      </button>
                      <button type="button" className="icon ghost" aria-label={`Open ${item.name}`} onClick={() => onSelectEvidence(record, item)}>
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ev-grid">
          {filtered.map(({ record, item, kind }) => (
            <article key={item.id} className="ev-grid-card" onClick={() => onSelectEvidence(record, item)}>
              <div className="ev-grid-top">
                <RunThumbnail caseId={record.id} evidence={item} />
                <div className="ev-grid-badges">{typeBadge(kind)}<span className={`role-pill role-${item.role}`}>{item.role}</span></div>
              </div>
              <b title={item.name}>{item.name}</b>
              <small>{item.width} × {item.height} px · {formatSize(item.size)}</small>
              <div className="ev-grid-foot">
                <span className="ev-case-cell"><FolderOpen size={13} aria-hidden="true" /><span>{record.title}</span></span>
                <code className="ev-hash-code">{short(item.sha256)}…</code>
              </div>
            </article>
          ))}
        </div>
      )) : <div className="empty-list"><div className="empty-icon"><Database size={28} /></div><h3>No matching evidence</h3><p>Add an image to a case or adjust your search and filters.</p></div>}
    </section>
  </div>;
}

const CASE_CATEGORIES = [
  'CCTV / Video Forensics',
  'Deepfake Investigation',
  'Document Tampering',
  'Identity Impersonation',
  'Media Verification',
  'General Forensics',
] as const;

const CASE_CATEGORY_META: Record<string, { short: string; tone: string }> = {
  'CCTV / Video Forensics': { short: 'CCTV / Video', tone: 'blue' },
  'Deepfake Investigation': { short: 'Deepfake', tone: 'purple' },
  'Document Tampering': { short: 'Document', tone: 'green' },
  'Identity Impersonation': { short: 'Impersonation', tone: 'indigo' },
  'Media Verification': { short: 'Media Verification', tone: 'violet' },
  'General Forensics': { short: 'Forensics', tone: 'slate' },
};

function resolveCaseMediaCounts(evidence: Evidence[]) {
  const counts: Record<MediaKind, number> = { image: 0, video: 0, audio: 0, document: 0 };
  for (const item of evidence) {
    const kind: MediaKind = item.mediaKind || (
      /\.(mp4|mov|avi|mkv|webm)$/i.test(item.name) ? 'video'
        : /\.(wav|mp3|flac|ogg|m4a)$/i.test(item.name) ? 'audio'
          : /\.(pdf|docx|txt|md)$/i.test(item.name) ? 'document' : 'image'
    );
    counts[kind] += 1;
  }
  return counts;
}

function CaseMediaIcon({ kind, size = 16 }: { kind: MediaKind; size?: number }) {
  if (kind === 'video') return <Video size={size} aria-hidden="true" />;
  if (kind === 'audio') return <FileAudio size={size} aria-hidden="true" />;
  if (kind === 'document') return <FileText size={size} aria-hidden="true" />;
  return <FileImage size={size} aria-hidden="true" />;
}

function resolveCaseStatus(record: CaseRecord, caseRuns: Run[]): CaseStatus {
  if (record.status) return record.status;
  if (caseRuns.some(r => r.state === 'running')) return 'active';
  if (caseRuns.some(r => r.state === 'complete')) return 'completed';
  return 'active';
}

function resolveCaseProgress(caseRuns: Run[]) {
  const latest = caseRuns.find(r => r.mode === 'case') || caseRuns[0];
  if (!latest || !latest.tasks.length) return { pct: 0, label: 'No analysis run yet', complete: false };
  const resolved = latest.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const pct = Math.round((resolved / latest.tasks.length) * 100);
  const complete = latest.state === 'complete';
  return {
    pct,
    label: complete ? 'All checks completed' : `${resolved} of ${latest.tasks.length} checks completed`,
    complete,
  };
}

function CasesView({ records, runs, search, setSearch, busy, onNewCase, onImportCase, onVerifyLegacy, onOpenCase, onUpdateMeta }: {
  records: CaseRecord[];
  runs: Run[];
  search: string;
  setSearch: (v: string) => void;
  busy: boolean;
  onNewCase: () => void;
  onImportCase: () => void;
  onVerifyLegacy: () => void;
  onOpenCase: (record: CaseRecord) => void;
  onUpdateMeta: (caseId: string, patch: CaseMetadataInput) => Promise<void>;
}) {
  const [tab, setTab] = useState<'all' | 'active' | 'completed' | 'on_hold' | 'starred' | 'high'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'priority' | 'title'>('updated');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [filterOpen, setFilterOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | CasePriority>('all');
  const [menuId, setMenuId] = useState<string | null>(null);

  const enriched = records.map(record => {
    const caseRuns = runs.filter(r => r.caseId === record.id);
    const status = resolveCaseStatus(record, caseRuns);
    const progress = resolveCaseProgress(caseRuns);
    const priority: CasePriority = record.priority || 'medium';
    const category = record.category || 'General Forensics';
    const code = record.code || `KD-CASE-${short(record.id)}`;
    return { record, caseRuns, status, progress, priority, category, code };
  });

  const activeCount = enriched.filter(x => x.status === 'active').length;
  const completedCount = enriched.filter(x => x.status === 'completed').length;
  const onHoldCount = enriched.filter(x => x.status === 'on_hold').length;
  const starredCount = enriched.filter(x => x.record.starred).length;
  const highCount = enriched.filter(x => x.priority === 'high').length;
  const recentMonthCount = enriched.filter(x => Date.now() - new Date(x.record.createdAt).getTime() <= 30 * 86400_000).length;

  const filtered = enriched
    .filter(({ record, status, priority, category, code }) => {
      const q = search.trim().toLowerCase();
      const matchesQ = !q || `${record.title} ${record.id} ${code} ${record.description || ''} ${(record.tags || []).join(' ')}`.toLowerCase().includes(q);
      const matchesTab = tab === 'all' || (tab === 'starred' ? !!record.starred : tab === 'high' ? priority === 'high' : status === tab);
      const matchesCat = categoryFilter === 'all' || category === categoryFilter;
      const matchesPri = priorityFilter === 'all' || priority === priorityFilter;
      return matchesQ && matchesTab && matchesCat && matchesPri;
    })
    .sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'updated') cmp = a.record.updatedAt.localeCompare(b.record.updatedAt);
      else if (sortBy === 'created') cmp = a.record.createdAt.localeCompare(b.record.createdAt);
      else if (sortBy === 'title') cmp = a.record.title.localeCompare(b.record.title);
      else {
        const rank: Record<CasePriority, number> = { high: 3, medium: 2, low: 1 };
        cmp = rank[a.priority] - rank[b.priority];
      }
      return sortDir === 'desc' ? -cmp : cmp;
    });

  const renderPriorityPill = (priority: CasePriority) => (
    <span className={`case-pri pri-${priority}`}>
      {priority === 'high' ? <ChevronsIcon kind="high" /> : priority === 'low' ? <ChevronsIcon kind="low" /> : <Equal size={12} aria-hidden="true" />}
      <span>{priority === 'high' ? 'High' : priority === 'low' ? 'Low' : 'Medium'}</span>
    </span>
  );

  const renderCategoryPill = (category: string) => {
    const meta = CASE_CATEGORY_META[category] || { short: category, tone: 'slate' };
    return <span className={`case-cat cat-${meta.tone}`}>
      {category.includes('Video') || category.includes('Deepfake') ? <Video size={13} aria-hidden="true" />
        : category.includes('Document') ? <FileText size={13} aria-hidden="true" />
          : category.includes('Impersonation') ? <Users size={13} aria-hidden="true" />
            : <Shield size={13} aria-hidden="true" />}
      <span>{meta.short}</span>
    </span>;
  };

  return <div className="page cases-page" onClick={() => { if (menuId) setMenuId(null); if (filterOpen) setFilterOpen(false); }}>
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><FolderOpen size={22} /></span>
        <div>
          <h1>Cases</h1>
          <p>Create, manage and track forensic investigations from a single workspace.</p>
        </div>
      </div>
      <div className="actions">
        <button type="button" className="secondary" disabled={busy} aria-label="Open an existing report package" title="Verify an exported report package offline" onClick={onVerifyLegacy}>
          <BadgeCheck size={15} /> Verify Report Package
        </button>
        <button type="button" className="secondary" disabled={busy} title="Restore a verified case package into workspace" onClick={onImportCase}>
          <Upload size={15} /> Import Case
        </button>
        <button type="button" className="primary" onClick={onNewCase}>
          <Plus size={16} /> New Case
        </button>
      </div>
    </div>

    <div className="cases-kpi-grid">
      <button type="button" className={`ev-kpi ev-kpi-total${tab === 'all' ? ' active' : ''}`} onClick={() => setTab('all')}>
        <span className="kpi-icon" aria-hidden="true"><FolderOpen size={19} /></span>
        <span className="ev-kpi-body"><small>Total Cases</small><span className="ev-kpi-val"><strong>{records.length}</strong><span className="ev-new-pill">+{recentMonthCount} 30d</span></span></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-videos${tab === 'active' ? ' active' : ''}`} onClick={() => setTab(tab === 'active' ? 'all' : 'active')}>
        <span className="kpi-icon" aria-hidden="true"><Play size={18} /></span>
        <span className="ev-kpi-body"><small>Active Cases</small><span className="ev-kpi-val"><strong>{activeCount}</strong></span></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-images${tab === 'completed' ? ' active' : ''}`} onClick={() => setTab(tab === 'completed' ? 'all' : 'completed')}>
        <span className="kpi-icon" aria-hidden="true"><CircleCheck size={19} /></span>
        <span className="ev-kpi-body"><small>Completed</small><span className="ev-kpi-val"><strong>{completedCount}</strong></span></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-docs${tab === 'on_hold' ? ' active' : ''}`} onClick={() => setTab(tab === 'on_hold' ? 'all' : 'on_hold')}>
        <span className="kpi-icon" aria-hidden="true"><PauseCircle size={19} /></span>
        <span className="ev-kpi-body"><small>On Hold</small><span className="ev-kpi-val"><strong>{onHoldCount}</strong></span></span>
      </button>
      <button type="button" className={`ev-kpi ev-kpi-high${tab === 'high' ? ' active' : ''}`} onClick={() => setTab(tab === 'high' ? 'all' : 'high')}>
        <span className="kpi-icon" aria-hidden="true"><Shield size={19} /></span>
        <span className="ev-kpi-body"><small>High Priority</small><span className="ev-kpi-val"><strong>{highCount}</strong></span></span>
      </button>
    </div>

    <div className="cases-toolbar">
      <div className="cases-tabs-wrap">
        <div className="cases-seg-tabs" role="tablist" aria-label="Case status filter">
          {([
            ['all', 'All Cases', records.length],
            ['active', 'Active', activeCount],
            ['completed', 'Completed', completedCount],
            ['on_hold', 'On Hold', onHoldCount],
          ] as const).map(([key, label, count]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className={`cases-seg-btn${tab === key ? ' active' : ''}`} onClick={() => setTab(key)}>
              <span>{label}</span>
              <span className="cases-tab-cnt">{count}</span>
            </button>
          ))}
        </div>
        <button type="button" className={`cases-star-tab${tab === 'starred' ? ' active' : ''}`} onClick={() => setTab(tab === 'starred' ? 'all' : 'starred')}>
          <Star size={14} fill={tab === 'starred' ? '#eab308' : 'none'} className={tab === 'starred' ? 'star-lit' : ''} aria-hidden="true" />
          <span>Starred</span>
          <span className="cases-tab-cnt">{starredCount}</span>
        </button>
      </div>

      <div className="toolbar-controls">
        <label className="search cases-search">
          <Search size={15} />
          <input placeholder="Find a case" aria-label="Find a case" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <div className="cases-filter-wrap" onClick={e => e.stopPropagation()}>
          <button type="button" className={`filter-pill${categoryFilter !== 'all' || priorityFilter !== 'all' ? ' filtered' : ''}`} onClick={() => setFilterOpen(o => !o)}>
            <Filter size={14} aria-hidden="true" />
            <span>Filters</span>
          </button>
          {filterOpen && <div className="cases-filter-popover" role="dialog" aria-label="Case attribute filters">
            <label>
              <span>Category</span>
              <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
                <option value="all">All Categories</option>
                {CASE_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>
              <span>Priority</span>
              <select value={priorityFilter} onChange={e => setPriorityFilter(e.target.value as 'all' | CasePriority)}>
                <option value="all">All Priorities</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </label>
            <button type="button" className="text-button" onClick={() => { setCategoryFilter('all'); setPriorityFilter('all'); setFilterOpen(false); }}>Reset filters</button>
          </div>}
        </div>
        <label className="filter-pill">
          <select aria-label="Sort cases" value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)}>
            <option value="updated">Last Updated</option>
            <option value="created">Date Created</option>
            <option value="priority">Priority</option>
            <option value="title">Title</option>
          </select>
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </label>
        <button type="button" className="icon secondary sort-dir-btn" aria-label="Toggle sort direction" onClick={() => setSortDir(d => d === 'desc' ? 'asc' : 'desc')}>
          <ArrowUpDown size={15} />
        </button>
        <div className="view-toggle" role="group" aria-label="Cases layout view">
          <button type="button" aria-label="List view" className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')}><List size={15} /></button>
          <button type="button" aria-label="Grid view" className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')}><LayoutGrid size={15} /></button>
        </div>
      </div>
    </div>

    <section className="panel history-table-card">
      {filtered.length ? (viewMode === 'list' ? (
        <div className="table-scroll">
          <table className="history-table cases-table">
            <thead>
              <tr>
                <th>CASE / ID</th>
                <th>CATEGORY</th>
                <th>EVIDENCE</th>
                <th>PROGRESS</th>
                <th>PRIORITY</th>
                <th>LAST UPDATED</th>
                <th className="col-actions"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ record, status, progress, priority, category, code }) => {
                const thumbEv = record.evidence[0];
                const mediaCounts = resolveCaseMediaCounts(record.evidence);
                const mediaBadges = ([
                  ['image', mediaCounts.image, 'IMG'],
                  ['video', mediaCounts.video, 'VID'],
                  ['audio', mediaCounts.audio, 'AUD'],
                  ['document', mediaCounts.document, 'DOC'],
                ] as const).filter(([, count]) => count > 0);
                return <tr key={record.id} onClick={() => onOpenCase(record)}>
                  <td>
                    <div className="run-cell cases-title-cell">
                      <RunThumbnail caseId={record.id} evidence={thumbEv} />
                      <div className="run-cell-text">
                        <button type="button" className="case-name cases-row-btn" onClick={e => { e.stopPropagation(); onOpenCase(record); }}>
                          <b>{record.title}</b>
                        </button>
                        <small>{code} · <span className={`case-pill case-pill-${status === 'completed' ? 'green' : status === 'on_hold' ? 'amber' : 'blue'}`}>{status === 'completed' ? 'Completed' : status === 'on_hold' ? 'On Hold' : 'Active'}</span>{record.description ? ` · ${record.description}` : ''}</small>
                      </div>
                    </div>
                  </td>
                  <td>{renderCategoryPill(category)}</td>
                  <td>
                    <span className="cases-ev-counts" title={`${record.evidence.length} preserved items`}>
                      <FileImage size={14} aria-hidden="true" /><b>{record.evidence.length}</b>
                      {mediaBadges.map(([kind, count, label]) => (
                        <span key={kind} className="qa-meta-chip">{count} {label}</span>
                      ))}
                    </span>
                  </td>
                  <td>
                    <div className="cases-prog-cell">
                      <div className="cases-prog-top">
                        <div className="progress-track"><span className={`progress-fill ${progress.complete ? 'fill-green' : 'fill-blue'}`} style={{ width: `${progress.pct}%` }} /></div>
                        {progress.complete && <CircleCheck size={14} className="task-dot-done" aria-hidden="true" />}
                        <b>{progress.pct}%</b>
                      </div>
                      <small>{progress.label}</small>
                    </div>
                  </td>
                  <td>{renderPriorityPill(priority)}</td>
                  <td className="date-cell"><Calendar size={14} aria-hidden="true" /><span>{dates.format(new Date(record.updatedAt))}</span></td>
                  <td className="col-actions" onClick={e => e.stopPropagation()}>
                    <div className="row-actions">
                      <button type="button" className="icon ghost star-btn" aria-label={record.starred ? `Unstar ${record.title}` : `Star ${record.title}`} onClick={() => void onUpdateMeta(record.id, { starred: !record.starred })}>
                        <Star size={15} fill={record.starred ? '#eab308' : 'none'} className={record.starred ? 'star-lit' : 'star-idle'} />
                      </button>
                      <div className="row-menu-wrap">
                        <button type="button" className="icon ghost row-more" aria-label={`Actions for ${record.title}`} onClick={() => setMenuId(menuId === record.id ? null : record.id)}>
                          <EllipsisVertical size={16} />
                        </button>
                        {menuId === record.id && <div className="row-menu" role="menu">
                          <button type="button" onClick={() => { setMenuId(null); onOpenCase(record); }}>Open Case</button>
                          <button type="button" onClick={() => { setMenuId(null); void onUpdateMeta(record.id, { status: 'active' }); }}>Mark Active</button>
                          <button type="button" onClick={() => { setMenuId(null); void onUpdateMeta(record.id, { status: 'completed' }); }}>Mark Completed</button>
                          <button type="button" onClick={() => { setMenuId(null); void onUpdateMeta(record.id, { status: 'on_hold' }); }}>Put On Hold</button>
                          <button type="button" onClick={() => { setMenuId(null); void onUpdateMeta(record.id, { priority: priority === 'high' ? 'medium' : 'high' }); }}>Set Priority: {priority === 'high' ? 'Medium' : 'High'}</button>
                        </div>}
                      </div>
                    </div>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="cases-grid">
          {filtered.map(({ record, status, progress, priority, category, code }) => {
            const mediaCounts = resolveCaseMediaCounts(record.evidence);
            const mediaSummary = ([
              ['IMG', mediaCounts.image],
              ['VID', mediaCounts.video],
              ['AUD', mediaCounts.audio],
              ['DOC', mediaCounts.document],
            ] as const).filter(([, c]) => c > 0).map(([l, c]) => `${c} ${l}`).join(' · ');
            return <article key={record.id} className="cases-grid-card" onClick={() => onOpenCase(record)}>
              <div className="cases-grid-head">
                <RunThumbnail caseId={record.id} evidence={record.evidence[0]} />
                <div className="cases-grid-actions" onClick={e => e.stopPropagation()}>
                  {renderPriorityPill(priority)}
                  <button type="button" className="icon ghost star-btn" aria-label={`Star ${record.title}`} onClick={() => void onUpdateMeta(record.id, { starred: !record.starred })}>
                    <Star size={15} fill={record.starred ? '#eab308' : 'none'} className={record.starred ? 'star-lit' : 'star-idle'} />
                  </button>
                </div>
              </div>
              <div className="cases-grid-body">
                <b>{record.title}</b>
                <small>{code} · {status === 'completed' ? 'Completed' : status === 'on_hold' ? 'On Hold' : 'Active'}</small>
                {record.description && <p>{record.description}</p>}
              </div>
              <div className="cases-grid-mid">
                {renderCategoryPill(category)}
                <span className="cases-ev-counts"><FileImage size={13} /><b>{record.evidence.length}</b>{mediaSummary ? <small>({mediaSummary})</small> : null}</span>
              </div>
              <div className="cases-prog-cell">
                <div className="cases-prog-top">
                  <div className="progress-track"><span className={`progress-fill ${progress.complete ? 'fill-green' : 'fill-blue'}`} style={{ width: `${progress.pct}%` }} /></div>
                  <b>{progress.pct}%</b>
                </div>
                <small>{progress.label}</small>
              </div>
            </article>;
          })}
        </div>
      )) : (
        <div className="empty-list">
          <div className="empty-icon"><FolderOpen size={28} /></div>
          <h3>{records.length ? 'No matching cases' : 'No cases yet'}</h3>
          <p>{records.length ? 'Adjust your search terms or status filters.' : 'Create a case to import the images you want to examine.'}</p>
          {!records.length && <button type="button" className="primary" onClick={onNewCase}><Plus size={16} /> Create a case</button>}
        </div>
      )}
    </section>
  </div>;
}

function ChevronsIcon({ kind }: { kind: 'high' | 'low' }) {
  return <span className={`pri-chev ${kind}`} aria-hidden="true">{kind === 'high' ? '»' : '⌄'}</span>;
}

type StagedEntry = StagedCaseFile & {
  role: Role;
  importStatus?: 'pending' | 'saved' | 'failed';
  importError?: string;
};

function CreateCaseView({ nextSeq, busy, onCancel, onSubmitWizard, onOpenCreated }: {
  nextSeq: number;
  busy: boolean;
  onCancel: () => void;
  onSubmitWizard: (payload: {
    createdCaseId: string | null;
    title: string;
    meta: CaseMetadataInput;
    files: Array<{ path: string; role: Role }>;
  }) => Promise<{ caseRecord: CaseRecord; batch?: BatchImportResult }>;
  onOpenCreated: (record: CaseRecord) => Promise<void>;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [title, setTitle] = useState('');
  const [caseCode] = useState(`KD-CASE-${new Date().getFullYear()}-${String(nextSeq).padStart(4, '0')}`);
  const [copiedCode, setCopiedCode] = useState(false);
  const [category, setCategory] = useState<string>(CASE_CATEGORIES[0]);
  const [priority, setPriority] = useState<CasePriority>('high');
  const [caseType, setCaseType] = useState<CaseType>('Investigation');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [showOptional, setShowOptional] = useState(false);
  const [department, setDepartment] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [accessLevel, setAccessLevel] = useState<'Team Only' | 'Private' | 'Organization'>('Team Only');
  const [team, setTeam] = useState<CaseTeamMember[]>([{ name: 'KalDrishti Examiner', role: 'Owner' }]);
  const [memberDraft, setMemberDraft] = useState('');
  const [memberRole, setMemberRole] = useState<CaseTeamMember['role']>('Investigator');
  const [stagedFiles, setStagedFiles] = useState<StagedEntry[]>([]);
  const [createdCaseRecord, setCreatedCaseRecord] = useState<CaseRecord | null>(null);
  const [batchSummary, setBatchSummary] = useState<{ savedCount: number; failedCount: number } | null>(null);

  const addTag = () => {
    const clean = tagDraft.trim().slice(0, 24);
    if (clean && !tags.includes(clean) && tags.length < 8) setTags([...tags, clean]);
    setTagDraft('');
  };

  const addMember = () => {
    const clean = memberDraft.trim().slice(0, 48);
    if (clean && !team.some(m => m.name.toLowerCase() === clean.toLowerCase())) {
      setTeam([...team, { name: clean, role: memberRole }]);
    }
    setMemberDraft('');
  };

  const pickFiles = async (defaultRole: Role) => {
    const picked = await api.pickImageFiles();
    if (!picked.length) return;
    setStagedFiles(prev => {
      const seen = new Set(prev.map(p => p.path));
      const added: StagedEntry[] = picked.filter(f => !seen.has(f.path)).map(f => ({ ...f, role: defaultRole, importStatus: 'pending' }));
      return [...prev, ...added];
    });
  };

  const submitCase = async () => {
    const meta: CaseMetadataInput = {
      code: caseCode,
      category,
      priority,
      caseType,
      description: description.trim() || undefined,
      tags,
      department: department.trim() || undefined,
      referenceNumber: referenceNumber.trim() || undefined,
      dueDate: dueDate || undefined,
      accessLevel,
      team,
      status: 'active',
    };
    const pendingFiles = stagedFiles.filter(f => f.importStatus !== 'saved').map(f => ({ path: f.path, role: f.role }));
    const res = await onSubmitWizard({
      createdCaseId: createdCaseRecord?.id || null,
      title,
      meta,
      files: pendingFiles,
    });
    setCreatedCaseRecord(res.caseRecord);
    if (res.batch && (res.batch.saved.length > 0 || res.batch.failed.length > 0)) {
      const savedPaths = new Set(res.batch.saved.map(s => `${s.path}::${s.role}`));
      const failedByKey = new Map(res.batch.failed.map(f => [`${f.path}::${f.role}`, f.reason]));
      setStagedFiles(prev => prev.map(item => {
        const key = `${item.path}::${item.role}`;
        if (item.importStatus === 'saved' || savedPaths.has(key)) {
          return { ...item, importStatus: 'saved', importError: undefined };
        }
        if (failedByKey.has(key)) {
          return { ...item, importStatus: 'failed', importError: failedByKey.get(key) };
        }
        return item;
      }));
      setBatchSummary({ savedCount: res.batch.saved.length, failedCount: res.batch.failed.length });
      if (res.batch.failed.length > 0) {
        setStep(4);
        return;
      }
    }
    await onOpenCreated(res.caseRecord);
  };

  const previewCard = (
    <aside className="panel wiz-preview-card">
      <div className="wiz-illustration" aria-hidden="true">
        <span className="wiz-orb wiz-orb-a"><FileImage size={16} /></span>
        <span className="wiz-orb wiz-orb-b"><Video size={16} /></span>
        <span className="wiz-orb wiz-orb-c"><FileText size={16} /></span>
        <span className="wiz-folder-hero"><FolderPlus size={28} /></span>
      </div>
      <div className="wiz-preview-head">
        <h2>Case Preview</h2>
        <p>A quick summary of your case setup.</p>
      </div>
      <dl className="wiz-preview-dl">
        <div><dt><FolderOpen size={13} /> Title</dt><dd>{title.trim() || 'Untitled investigation'}</dd></div>
        <div><dt><Video size={13} /> Category</dt><dd>{category}</dd></div>
        <div><dt><ChevronsIcon kind={priority === 'low' ? 'low' : 'high'} /> Priority</dt><dd><span className={`case-pri pri-${priority}`}>{priority === 'high' ? 'High' : priority === 'low' ? 'Low' : 'Medium'}</span></dd></div>
        <div><dt><Info size={13} /> Type</dt><dd>{caseType}</dd></div>
        {department.trim() && <div><dt><Users size={13} /> Unit</dt><dd>{department.trim()}</dd></div>}
        {referenceNumber.trim() && <div><dt><Tag size={13} /> Ref #</dt><dd>{referenceNumber.trim()}</dd></div>}
        {dueDate && <div><dt><Calendar size={13} /> Due</dt><dd>{dueDate}</dd></div>}
        {tags.length > 0 && <div><dt><Tag size={13} /> Tags</dt><dd className="wiz-preview-tags">{tags.map(t => <span key={t} className="wiz-tag-mini">{t}</span>)}</dd></div>}
        <div><dt><FileText size={13} /> Description</dt><dd className="wiz-preview-desc">{description.trim() || 'Add an optional investigation summary.'}</dd></div>
        {stagedFiles.length > 0 && <div><dt><Images size={13} /> Evidence</dt><dd>{stagedFiles.length} {stagedFiles.length === 1 ? 'file' : 'files'} queued</dd></div>}
      </dl>
      <div className="wiz-next-tip">
        <Info size={15} aria-hidden="true" />
        <div>
          <b>Next Step</b>
          <p>{step === 1 ? 'Add evidence files in the next step and run forensic analysis.' : step === 2 ? 'Assign team labels and case metadata.' : 'Review all details and create the case in Cases.'}</p>
        </div>
      </div>
    </aside>
  );

  return <div className="page cases-page wiz-page">
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><FolderOpen size={22} /></span>
        <div>
          <h1>Create New Case</h1>
          <p>Start a new forensic investigation and add relevant details, evidence and team members.</p>
        </div>
      </div>
      <div className="actions">
        {step < 4 && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
        {step < 4 && <button type="button" className="primary" disabled={!title.trim() || busy} onClick={() => void submitCase()}>
          <CheckIcon size={15} /> Create case
        </button>}
      </div>
    </div>

    <nav className="wiz-stepper" aria-label="Case creation steps">
      {([
        [1, 'Case Details'],
        [2, 'Add Evidence'],
        [3, 'Team & Access'],
        [4, 'Review & Create'],
      ] as const).map(([n, label], idx) => {
        const done = step > n;
        const active = step === n;
        return <Fragment key={n}>
          {idx > 0 && <ChevronRight size={15} className="wiz-step-sep" aria-hidden="true" />}
          <button type="button" className={`wiz-step${active ? ' active' : ''}${done ? ' done' : ''}`} onClick={() => setStep(n)}>
            <span className="wiz-step-num">{done ? <CheckIcon size={13} strokeWidth={2.7} /> : n}</span>
            <span>{label}</span>
          </button>
        </Fragment>;
      })}
    </nav>

    {step === 1 && <div className="wiz-layout">
      <section className="panel wiz-form-card">
        <div className="wiz-card-head">
          <span className="wiz-card-ico" aria-hidden="true"><FolderOpen size={18} /></span>
          <div><h2>Case Details</h2><p>Provide the basic information for this investigation.</p></div>
        </div>

        <div className="wiz-row-2">
          <div className="wiz-field">
            <label htmlFor="case-title-input">Case Title <span className="req">*</span></label>
            <input id="case-title-input" value={title} maxLength={140} onChange={e => setTitle(e.target.value)} placeholder="e.g. ATM Fraud – Video Forensics" />
          </div>
          <div className="wiz-field">
            <label htmlFor="case-id-auto">Case ID (Auto)</label>
            <div className="wiz-id-box">
              <input id="case-id-auto" readOnly value={caseCode} />
              <button type="button" className="icon ghost" aria-label="Copy Case ID" onClick={() => { void navigator.clipboard.writeText(caseCode).then(() => { setCopiedCode(true); window.setTimeout(() => setCopiedCode(false), 1400); }); }}>
                {copiedCode ? <CheckIcon size={14} className="copied-check" /> : <Copy size={14} />}
              </button>
            </div>
          </div>
        </div>

        <div className="wiz-row-2">
          <div className="wiz-field">
            <label htmlFor="case-cat-select">Case Category <span className="req">*</span></label>
            <select id="case-cat-select" value={category} onChange={e => setCategory(e.target.value)}>
              {CASE_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="wiz-field">
            <label htmlFor="case-pri-select">Priority <span className="req">*</span></label>
            <select id="case-pri-select" value={priority} onChange={e => setPriority(e.target.value as CasePriority)}>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
        </div>

        <div className="wiz-field">
          <span className="wiz-label">Case Type</span>
          <div className="wiz-type-grid" role="radiogroup" aria-label="Case type">
            {(['Investigation', 'Verification', 'Analysis Only', 'Training'] as const).map(t => (
              <button key={t} type="button" role="radio" aria-checked={caseType === t} className={`wiz-type-opt${caseType === t ? ' active' : ''}`} onClick={() => setCaseType(t)}>
                <span className="wiz-radio-dot">{caseType === t && <CheckIcon size={11} strokeWidth={3} />}</span>
                <span>{t}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="wiz-row-2">
          <div className="wiz-field">
            <label htmlFor="case-desc-input">Description</label>
            <div className="wiz-textarea-wrap">
              <textarea id="case-desc-input" rows={3} maxLength={500} value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe suspected manipulation, evidence context, or investigative scope..." />
              <small className="wiz-char-count">{description.length} / 500</small>
            </div>
          </div>
          <div className="wiz-field">
            <span className="wiz-label">Tags</span>
            <div className="wiz-tags-box">
              <div className="wiz-tags-list">
                {tags.map(tag => <span key={tag} className="wiz-tag-chip">{tag}<button type="button" aria-label={`Remove ${tag}`} onClick={() => setTags(tags.filter(t => t !== tag))}><X size={11} /></button></span>)}
              </div>
              <div className="wiz-tag-input-row">
                <input value={tagDraft} maxLength={24} placeholder="+ Add tag" onChange={e => setTagDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} />
                {tagDraft.trim() && <button type="button" className="secondary small" onClick={addTag}>Add</button>}
              </div>
            </div>
          </div>
        </div>

        <div className="wiz-accordion">
          <button type="button" className="wiz-acc-btn" aria-expanded={showOptional} onClick={() => setShowOptional(o => !o)}>
            <span><FileText size={15} /> <b>Additional Information</b> <small>(Optional)</small></span>
            {showOptional ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {showOptional && <div className="wiz-acc-body">
            <div className="wiz-field"><label htmlFor="case-dept">Department / Unit</label><input id="case-dept" value={department} onChange={e => setDepartment(e.target.value)} placeholder="e.g. Digital Media Unit" /></div>
            <div className="wiz-field"><label htmlFor="case-refno">Reference #</label><input id="case-refno" value={referenceNumber} onChange={e => setReferenceNumber(e.target.value)} placeholder="External docket or ticket ID" /></div>
            <div className="wiz-field"><label htmlFor="case-due">Due Date</label><input id="case-due" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} /></div>
          </div>}
        </div>

        <div className="wiz-footer">
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" onClick={() => setStep(2)}>Next: Add Evidence <ArrowRight size={15} /></button>
        </div>
      </section>
      {previewCard}
    </div>}

    {step === 2 && <div className="wiz-layout">
      <section className="panel wiz-form-card">
        <div className="wiz-card-head">
          <span className="wiz-card-ico" aria-hidden="true"><Images size={18} /></span>
          <div><h2>Add Evidence</h2><p>Select questioned or reference images to preserve with SHA-256 verification on case creation.</p></div>
        </div>

        <div className="wiz-ev-drop">
          <span className="wiz-ev-icon" aria-hidden="true"><Upload size={22} /></span>
          <b>Select evidence files from this workstation</b>
          <p>Supports images (JPG/PNG/WebP), videos (MP4/MOV/AVI/MKV), audio (WAV/MP3/FLAC), and documents (PDF/DOCX/TXT).</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => void pickFiles('questioned')}><Plus size={15} /> Add Questioned Media</button>
            <button type="button" className="secondary" onClick={() => void pickFiles('reference')}><Plus size={15} /> Add Reference Copies</button>
          </div>
        </div>

        {stagedFiles.length > 0 && <div className="wiz-staged-list">
          {stagedFiles.map(file => <div key={file.path} className="wiz-staged-row">
            <span className="run-thumb">{file.thumbnail ? <img src={file.thumbnail} alt="" /> : <CaseMediaIcon kind={file.mediaKind || 'image'} size={17} />}<span className="run-thumb-badge">{file.format}</span></span>
            <div className="wiz-staged-copy">
              <b title={file.name}>{file.name}</b>
              <small>
                {formatSize(file.size)} · {file.importStatus === 'saved' ? 'Saved in case' : file.importStatus === 'failed' ? `Failed: ${file.importError || 'Import failed'}` : 'Ready for verified SHA-256 import'}
              </small>
            </div>
            <select aria-label={`Role for ${file.name}`} disabled={file.importStatus === 'saved'} value={file.role} onChange={e => setStagedFiles(list => list.map(item => item.path === file.path ? { ...item, role: e.target.value as Role, importStatus: 'pending', importError: undefined } : item))}>
              <option value="questioned">Questioned</option>
              <option value="reference">Reference</option>
            </select>
            {file.importStatus !== 'saved' && <button type="button" className="icon ghost" aria-label={`Remove ${file.name}`} onClick={() => setStagedFiles(list => list.filter(item => item.path !== file.path))}><X size={15} /></button>}
          </div>)}
        </div>}

        <div className="wiz-footer">
          <button type="button" className="secondary" onClick={() => setStep(1)}><ArrowLeft size={15} /> Back to Case Details</button>
          <button type="button" className="primary" onClick={() => setStep(3)}>Next: Team &amp; Access <ArrowRight size={15} /></button>
        </div>
      </section>
      {previewCard}
    </div>}

    {step === 3 && <div className="wiz-layout">
      <section className="panel wiz-form-card">
        <div className="wiz-card-head">
          <span className="wiz-card-ico" aria-hidden="true"><Users size={18} /></span>
          <div><h2>Team &amp; Access</h2><p>Assign examiner labels and metadata for this local case record.</p></div>
        </div>

        <div className="wiz-next-tip" role="note">
          <Info size={15} aria-hidden="true" />
          <div>
            <b>Organizational Metadata Only</b>
            <p>Team roles and access-level labels document assignment in this workstation database; they are not enforced multi-user authentication or OS access controls.</p>
          </div>
        </div>

        <div className="wiz-row-2">
          <div className="wiz-field">
            <label htmlFor="case-access-select">Access Level</label>
            <select id="case-access-select" value={accessLevel} onChange={e => setAccessLevel(e.target.value as typeof accessLevel)}>
              <option value="Team Only">Team Only</option>
              <option value="Private">Private (Owner Only)</option>
              <option value="Organization">Organization Workspace</option>
            </select>
          </div>
          <div className="wiz-field">
            <label htmlFor="case-step3-due">Target Due Date</label>
            <input id="case-step3-due" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
          </div>
        </div>

        <div className="wiz-field">
          <span className="wiz-label">Assigned Members ({team.length})</span>
          <div className="wiz-team-add">
            <input value={memberDraft} maxLength={48} placeholder="Add examiner name..." onChange={e => setMemberDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addMember(); } }} />
            <select aria-label="Member role" value={memberRole} onChange={e => setMemberRole(e.target.value as CaseTeamMember['role'])}>
              <option value="Investigator">Investigator</option>
              <option value="Analyst">Analyst</option>
              <option value="Reviewer">Reviewer</option>
              <option value="Owner">Owner</option>
            </select>
            <button type="button" className="secondary" disabled={!memberDraft.trim()} onClick={addMember}><Plus size={14} /> Add</button>
          </div>
          <div className="wiz-team-list">
            {team.map((member, idx) => <div key={member.name} className="wiz-member-row">
              <span className={`wiz-avatar av-${idx % 4}`}>{member.name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase()}</span>
              <div className="wiz-member-copy"><b>{member.name}</b><small>{member.role}</small></div>
              {team.length > 1 && <button type="button" className="icon ghost" aria-label={`Remove ${member.name}`} onClick={() => setTeam(team.filter(m => m.name !== member.name))}><X size={14} /></button>}
            </div>)}
          </div>
        </div>

        <div className="wiz-footer">
          <button type="button" className="secondary" onClick={() => setStep(2)}><ArrowLeft size={15} /> Back to Add Evidence</button>
          <button type="button" className="primary" onClick={() => setStep(4)}>Next: Review &amp; Create <ArrowRight size={15} /></button>
        </div>
      </section>
      {previewCard}
    </div>}

    {step === 4 && <div className="wiz-layout">
      <section className="panel wiz-form-card">
        <div className="wiz-card-head">
          <span className="wiz-card-ico" aria-hidden="true"><FileCheck size={18} /></span>
          <div><h2>Review &amp; Create</h2><p>Verify all details before creating the case.</p></div>
        </div>

        <div className="wiz-review-block">
          <div className="wiz-review-head">
            <b><FolderOpen size={15} /> Case Details</b>
            <button type="button" className="secondary small" onClick={() => setStep(1)}><Pencil size={12} /> Edit</button>
          </div>
          <div className="wiz-review-grid-4">
            <div><small>Case Title</small><b>{title.trim() || 'Missing title'}</b></div>
            <div><small>Case ID</small><b>{caseCode}</b></div>
            <div><small>Category</small><b>{category}</b></div>
            <div><small>Priority</small><span className={`case-pri pri-${priority}`}>{priority === 'high' ? 'High' : priority === 'low' ? 'Low' : 'Medium'}</span></div>
          </div>
          <div className="wiz-review-grid-3">
            <div><small>Case Type</small><span className="wiz-type-badge"><CheckIcon size={12} /> {caseType}</span></div>
            <div><small>Description</small><p>{description.trim() || 'No description provided.'}</p></div>
            <div><small>Tags</small><div className="wiz-preview-tags">{tags.length ? tags.map(t => <span key={t} className="wiz-tag-mini">{t}</span>) : <small>None</small>}</div></div>
          </div>
          {(department.trim() || referenceNumber.trim() || dueDate) && (
            <div className="wiz-review-grid-3">
              <div><small>Department / Unit</small><p>{department.trim() || '—'}</p></div>
              <div><small>Reference #</small><p>{referenceNumber.trim() || '—'}</p></div>
              <div><small>Due Date</small><p>{dueDate || 'Not set'}</p></div>
            </div>
          )}
        </div>

        {batchSummary && batchSummary.failedCount > 0 && (
          <div className="notice error" role="alert">
            <span>Case created ({createdCaseRecord?.code || caseCode}). {batchSummary.savedCount} file(s) saved, {batchSummary.failedCount} file(s) failed — remove or replace failed items and retry without duplicating saved evidence.</span>
          </div>
        )}

        <div className="wiz-review-block">
          <div className="wiz-review-head">
            <b><FileText size={15} /> Evidence <small>({stagedFiles.length} {stagedFiles.length === 1 ? 'item' : 'items'})</small></b>
            <button type="button" className="secondary small" onClick={() => setStep(2)}><Pencil size={12} /> Edit</button>
          </div>
          <div className="wiz-review-ev-strip">
            {stagedFiles.map(file => <div key={file.path} className="wiz-rev-ev-card">
              <span className="run-thumb">{file.thumbnail ? <img src={file.thumbnail} alt="" /> : <CaseMediaIcon kind={file.mediaKind || 'image'} size={16} />}</span>
              <div className="wiz-rev-ev-copy">
                <b title={file.name}>{file.name}</b>
                <small>{file.role === 'questioned' ? 'Questioned' : 'Reference'} · {formatSize(file.size)}</small>
                {file.importStatus === 'saved' ? (
                  <span className="wiz-ready-pill"><CircleCheck size={12} /> Saved</span>
                ) : file.importStatus === 'failed' ? (
                  <span className="qa-pill tone-rose" title={file.importError}>{file.importError || 'Import failed'}</span>
                ) : (
                  <span className="wiz-ready-pill"><CircleCheck size={12} /> Ready for analysis</span>
                )}
              </div>
              {file.importStatus !== 'saved' && (
                <button type="button" className="icon ghost" aria-label={`Remove ${file.name}`} onClick={() => setStagedFiles(list => list.filter(item => item.path !== file.path))}><X size={14} /></button>
              )}
            </div>)}
            <button type="button" className="wiz-add-more-tile" onClick={() => void pickFiles('questioned')}>
              <Plus size={18} />
              <span>{stagedFiles.length ? 'Add Questioned' : 'Add evidence'}</span>
            </button>
            <button type="button" className="wiz-add-more-tile" onClick={() => void pickFiles('reference')}>
              <Plus size={18} />
              <span>Add Reference</span>
            </button>
          </div>
        </div>

        <div className="wiz-review-block">
          <div className="wiz-review-head">
            <b><Users size={15} /> Team &amp; Access <small>({team.length} {team.length === 1 ? 'member' : 'members'})</small></b>
            <button type="button" className="secondary small" onClick={() => setStep(3)}><Pencil size={12} /> Edit</button>
          </div>
          <div className="wiz-review-team-row">
            <div className="wiz-review-members">
              {team.map((m, idx) => <div key={m.name} className="wiz-rev-member">
                <span className={`wiz-avatar av-${idx % 4}`}>{m.name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase()}</span>
                <div><b>{m.name}</b><small>{m.role}</small></div>
              </div>)}
            </div>
            <div className="wiz-rev-access-meta">
              <div><Lock size={14} /><div><small>Access Level</small><b>{accessLevel}</b></div></div>
              <div><Calendar size={14} /><div><small>Due Date</small><b>{dueDate || 'Not set'}</b></div></div>
            </div>
          </div>
        </div>
      </section>

      <aside className="wiz-side-stack">
        <div className={`panel wiz-ready-banner${title.trim() ? '' : ' warn'}`}>
          <span className="wiz-ready-ico">{title.trim() ? <CircleCheck size={20} /> : <AlertTriangle size={20} />}</span>
          <div>
            <b>{title.trim() ? 'Ready to Create' : 'Case Title Required'}</b>
            <p>{title.trim() ? 'All required information is complete.' : 'Enter a Case Title in Step 1 before creating.'}</p>
          </div>
        </div>

        <section className="panel wiz-checklist-card">
          <h2><FileCheck size={16} aria-hidden="true" /> Final Checklist</h2>
          <ul className="wiz-checklist">
            <li className={title.trim() ? 'done' : ''}>
              {title.trim() ? <CircleCheck size={16} /> : <Circle size={16} />}
              <div><b>Case details added</b><small>Title, category, priority and type</small></div>
            </li>
            <li className="done">
              <CircleCheck size={16} />
              <div><b>Evidence staged</b><small>{stagedFiles.length ? `${stagedFiles.length} item(s) ready for SHA-256 import` : 'Optional — can add inside workbench'}</small></div>
            </li>
            <li className="done">
              <CircleCheck size={16} />
              <div><b>Team and access configured</b><small>{team.length} member(s), {accessLevel.toLowerCase()} access</small></div>
            </li>
            <li className={title.trim() ? 'done' : ''}>
              {title.trim() ? <CircleCheck size={16} /> : <Circle size={16} />}
              <div><b>All required fields complete</b><small>{title.trim() ? 'The case is ready to be created' : 'Title required'}</small></div>
            </li>
          </ul>
          <div className="wiz-next-tip">
            <Info size={15} aria-hidden="true" />
            <p>Once created, the case will be available in the Cases workspace for investigation, analysis and reporting.</p>
          </div>
          <div className="wiz-side-actions">
            <button type="button" className="primary" disabled={!title.trim() || busy} onClick={() => void submitCase()}>
              <CheckIcon size={15} /> {createdCaseRecord ? 'Retry Failed Imports' : 'Create Case'}
            </button>
            {createdCaseRecord && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void onOpenCreated(createdCaseRecord)}>
                Open Case Anyway <ArrowRight size={15} />
              </button>
            )}
            <button type="button" className="secondary" onClick={() => setStep(3)}>
              <ArrowLeft size={15} /> Back to Team &amp; Access
            </button>
          </div>
        </section>
      </aside>
    </div>}
  </div>;
}

const screenTitles: Record<string, string> = {
  dashboard: 'Dashboard',
  history: 'Analysis History',
  live: 'Live Analysis',
  integrations: 'Integrations',
  evidence: 'Evidence Inventory',
  cases: 'Cases',
  'case-reports-list': 'Case Reports',
  'new-case': 'New Case',
  workbench: 'Forensic Workbench',
  'case-report': 'Case Examination Report',
  quick: 'Quick Analysis',
  'quick-reports': 'Quick Reports',
  settings: 'Settings',
};

function App() {
  const [screen, setScreen] = useState<'dashboard' | 'history' | 'live' | 'integrations' | 'evidence' | 'cases' | 'case-reports-list' | 'new-case' | 'workbench' | 'case-report' | 'settings' | 'quick' | 'quick-reports'>('dashboard');
  const [quickFullReport, setQuickFullReport] = useState(false);
  const [createdBanner, setCreatedBanner] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(true);
  const [casesOpen, setCasesOpen] = useState(true);
  const [preferredTab, setPreferredTab] = useState<CaseTab>('overview');
  const [reportMode, setReportMode] = useState<ReportMode>('inspection');
  const [quickOpen, setQuickOpen] = useState(true);
  const [topPopover, setTopPopover] = useState<'notifications' | 'profile' | null>(null);
  const [records, setRecords] = useState<CaseRecord[]>([]);
  const [caseRecord, setCase] = useState<CaseRecord>();
  const [evidenceId, setEvidence] = useState('');
  const [referenceId, setReference] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState('');
  const [taskId, setTask] = useState('');
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [planEvidenceIds, setPlanEvidenceIds] = useState<string[]>([]);
  const [layer, setLayer] = useState('Original');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean }>();
  const [dialog, setDialog] = useState<'new' | 'export' | 'help' | 'legacy'>();
  const [title, setTitle] = useState('');
  const [include, setInclude] = useState(false);
  const [legacy, setLegacy] = useState('');
  const [settings, setSettings] = useState<Settings>();
  const [profiles, setProfiles] = useState<ProfileStatus[]>([]);
  const [selectedCase, setSelectedCase] = useState('');
  const [providerKey, setProviderKey] = useState('');
  const [provider, setProvider] = useState<SearchProvider>('serper');
  const [configuredKeys, setConfiguredKeys] = useState<Record<SearchProvider, boolean>>({ serper: false, brave: false, google: false });
  const [query, setQuery] = useState('');
  const [prepared, setPrepared] = useState<PreparedSearch>();
  const [sourceResults, setSourceResults] = useState<SearchResult[]>([]);
  const [manualUrl, setManualUrl] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [sidecars, setSidecars] = useState<SidecarCheck[]>([]);
  const selectionRef = useRef({ caseId: '', evidenceId: '' });
  selectionRef.current = { caseId: caseRecord?.id || '', evidenceId };
  const [runFilter, setRunFilter] = useState('all');

  const remember = (run: Run) => setRuns(list => {
    const matched = list.find(item => item.id === run.id);
    if (matched && (matched.events.length > run.events.length || (matched.events.length === run.events.length && (matched.reviews.length > run.reviews.length || (matched.state !== 'running' && run.state === 'running'))))) return list;
    return [run, ...list.filter(item => item.id !== run.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
  const errorMessage = (error: unknown) => setMessage({ text: describeError(error), bad: true });
  const refresh = async () => { const overview = await api.overview(); setRecords(overview.cases); setRuns(overview.runs); };
  const config = async () => {
    const [next, readiness, keys] = await Promise.all([api.settings(), api.ready(), api.configuredKeys()]);
    setSettings(next); setProfiles(readiness); setConfiguredKeys(keys);
  };
  async function openCase(record: CaseRecord, target: 'workbench' | 'quick' | 'case-report' = 'workbench', preferred?: string, justCreated = false, initialTab: CaseTab = 'overview') {
    setPrepared(undefined); setSourceResults([]); setCreatedBanner(justCreated); setPreferredTab(initialTab);
    setCase(record); setSelectedCase(record.id); setEvidence(record.evidence.find(item => item.role === 'questioned')?.id || '');
    setPlanEvidenceIds(record.evidence.filter(item => item.role === 'questioned').map(item => item.id));
    setReference(''); setLayer('Original'); setTask(''); setRunId(preferred || ''); setScreen(target);
    if (target === 'case-report') setCasesOpen(true);
    const history = await api.runs(record.id);
    setRuns(list => [...list.filter(item => item.caseId !== record.id || item.state !== 'running' || history.some(row => row.id === item.id)), ...history.filter(row => !list.some(item => item.id === row.id))]
      .map(item => history.find(row => row.id === item.id && row.events.length > item.events.length) || item)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  async function launchQuick() {
    const result = await api.quick();
    if (result) { remember(result.run); await openCase(result.caseRecord, 'quick', result.run.id); await refresh(); }
  }
  useEffect(() => {
    const transfer = async (event: { caseId: string; runId?: string; mode: 'case' | 'quick' | 'pick-quick' }) => {
      if (event.mode === 'pick-quick') return launchQuick();
      const list = await api.cases();
      setRecords(list);
      const record = list.find(item => item.id === event.caseId);
      if (record) await openCase(record, event.mode === 'case' ? 'workbench' : 'quick', event.runId);
    };
    const stopRun = api.onRun(remember);
    const stopHandoff = api.onHandoff(event => { void transfer(event).catch(errorMessage); });
    void Promise.all([refresh(), config(), api.handoff().then(event => event && transfer(event))]).catch(errorMessage);
    return () => { stopRun(); stopHandoff(); };
  }, []);
  useEffect(() => {
    let live = true;
    setRows([]);
    if (caseRecord && screen === 'workbench') {
      const targetIds = planEvidenceIds.length ? planEvidenceIds : undefined;
      void api.plan(caseRecord.id, referenceId || undefined, targetIds).then(next => { if (live) setRows(next); }, error => { if (live) errorMessage(error); });
    }
    return () => { live = false; };
  }, [caseRecord, referenceId, planEvidenceIds.join(','), screen]);
  useEffect(() => {
    let current = true;
    setPrepared(undefined);
    setSourceResults([]);
    setSidecars([]);
    if (caseRecord && evidenceId && (screen === 'workbench' || screen === 'case-report')) void Promise.all([api.listSearches(caseRecord.id, evidenceId), api.sidecarChecks(caseRecord.id, evidenceId)]).then(([items, checks]) => { if (current) { setSourceResults(items); setSidecars(checks); } }).catch(errorMessage);
    return () => { current = false; };
  }, [caseRecord?.id, evidenceId, screen]);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setMessage(undefined);
    try { await action(); } catch (error) { errorMessage(error); } finally { setBusy(false); }
  }
  const history = runs.filter(item => item.caseId === caseRecord?.id && (screen !== 'quick' || item.mode === 'quick'));
  const run = history.find(item => item.id === runId) || history[0];
  const evidence = caseRecord?.evidence.find(item => item.id === evidenceId);
  const question = caseRecord?.evidence.filter(item => item.role === 'questioned') || [];
  const references = caseRecord?.evidence.filter(item => item.role === 'reference') || [];
  const reference = references.find(item => item.id === referenceId);
  const tasks = run?.tasks.filter(item => item.evidenceId === evidenceId) || [];
  const active = tasks.find(item => item.id === taskId);
  const credential = tasks.find(item => item.check === 'credentials');
  const chooseFinding = (task: Task) => {
    setTask(task.id);
    setLayer(task.observation?.artifacts?.some(a => a.kind === 'overlay') || task.observation?.faces?.length ? 'Overlay'
      : task.observation?.artifacts?.some(a => a.kind === 'map') ? 'Diagnostic map' : 'Original');
  };
  const running = runs.find(item => item.state === 'running');
  const quickRuns = runs.filter(item => item.mode === 'quick');
  const caseRuns = runs.filter(item => item.mode === 'case');
  const finished = run?.tasks.filter(item => !['queued', 'running'].includes(item.state)).length || 0;
  const choices = records.filter(record => (record.title + ' ' + record.id).toLowerCase().includes(search.toLowerCase()));
  const visibleRuns = runs.filter(item => {
    if (screen === 'live') return item.state === 'running';
    const name = records.find(entry => entry.id === item.caseId)?.title || '';
    return (runFilter === 'all' || item.state === runFilter) && (name + ' ' + item.id + ' ' + item.mode).toLowerCase().includes(search.toLowerCase());
  });
  const select = (item: Evidence) => { setEvidence(item.id); setLayer('Original'); setTask(''); };
  const close = () => setDialog(undefined);
  const newCase = () => { setScreen('new-case'); };
  const goCases = () => { setScreen('cases'); void refresh().catch(errorMessage); };
  function add(role: Role) {
    if (!caseRecord) return;
    void perform(async () => {
      const batch = await api.importEvidence(caseRecord.id, role);
      const next = batch.caseRecord;
      setCase(next);
      if (!evidenceId) setEvidence(next.evidence.find(item => item.role === 'questioned')?.id || '');
      if (role === 'reference' && !referenceId) setReference(next.evidence.find(item => item.role === 'reference')?.id || '');
      if (batch.failed.length) {
        setMessage({
          text: `${batch.saved.length} saved, ${batch.failed.length} failed: ${batch.failed.map(f => `${f.name} (${f.reason})`).join('; ')}`,
          bad: true,
        });
      }
      await refresh();
    });
  }

  return <div className="app"><a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="rail" aria-label="Navigation">
      <button className="logo-button" aria-label="KalDrishti cases" onClick={goCases}><Emblem /><span className="rail-brand">KalDrishti<small>Digital Forensics Platform</small></span></button>
      <nav>
        <span className="rail-group">WORKSPACE</span>
        <button className={screen === 'dashboard' ? 'nav active' : 'nav'} onClick={() => { setScreen('dashboard'); void refresh().catch(errorMessage); }}><LayoutDashboard size={19} /><span>Dashboard</span></button>
        <button type="button" className={screen === 'history' || screen === 'live' ? 'nav nav-parent active-parent' : 'nav nav-parent'} aria-expanded={analysisOpen} onClick={() => setAnalysisOpen(open => !open)}><Activity size={19} /><span>Analysis</span>{analysisOpen ? <ChevronUp size={15} className="nav-chevron" /> : <ChevronDown size={15} className="nav-chevron" />}</button>
        {analysisOpen && <>
          <button type="button" className="nav nav-sub" onClick={newCase}><Plus size={17} /><span>New Analysis</span></button>
          <button className={screen === 'history' ? 'nav nav-sub active' : 'nav nav-sub'} onClick={() => { setScreen('history'); void refresh().catch(errorMessage); }}><History size={18} /><span>History</span></button>
          <button className={screen === 'live' ? 'nav nav-sub active' : 'nav nav-sub'} onClick={() => { setScreen('live'); void refresh().catch(errorMessage); }}><Radio size={18} /><span className="cap-label">Live analysis</span></button>
        </>}
        <button className={screen === 'integrations' ? 'nav active' : 'nav'} onClick={() => { setScreen('integrations'); void config().catch(errorMessage); }}><Plug size={19} /><span>Integrations</span></button>
        <span className="rail-group">INVESTIGATION</span>
        <button className={screen === 'evidence' ? 'nav active' : 'nav'} onClick={() => { setScreen('evidence'); void refresh().catch(errorMessage); }}><Database size={19} /><span>Evidence</span></button>
        <div className={screen === 'cases' || screen === 'case-reports-list' || screen === 'workbench' || screen === 'case-report' || screen === 'new-case' ? 'nav-split active-group' : 'nav-split'}>
          <button className={screen === 'cases' || screen === 'workbench' || screen === 'new-case' || screen === 'case-report' ? 'nav active' : 'nav'} onClick={goCases} title="Cases"><FolderOpen size={19} /><span>Cases</span></button>
          <button type="button" className="nav-split-toggle" aria-label="Toggle Cases menu" aria-expanded={casesOpen} onClick={() => setCasesOpen(open => !open)}>{casesOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
        </div>
        {casesOpen && <button type="button" className={screen === 'case-reports-list' ? 'nav nav-sub active' : 'nav nav-sub'} onClick={() => { setScreen('case-reports-list'); void refresh().catch(errorMessage); }}><ShieldCheck size={17} /><span>Case Reports</span>{caseRuns.length > 0 && <span className="nav-badge">{caseRuns.length}</span>}</button>}
        <div className={screen === 'quick' || screen === 'quick-reports' ? 'nav-split active-group' : 'nav-split'}>
          <button className={screen === 'quick' ? 'nav active' : 'nav'} onClick={() => { setScreen('quick'); setCase(undefined); setEvidence(''); setQuickFullReport(false); setQuickOpen(true); }} aria-label="Quick analysis"><Zap size={19} /><span className="cap-label">Quick analysis</span></button>
          <button type="button" className="nav-split-toggle" aria-label="Toggle Quick Analysis menu" aria-expanded={quickOpen} onClick={() => setQuickOpen(open => !open)}>{quickOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
        </div>
        {quickOpen && <button type="button" className={screen === 'quick-reports' ? 'nav nav-sub active' : 'nav nav-sub'} onClick={() => { setScreen('quick-reports'); void refresh().catch(errorMessage); }}><FileCheck size={17} /><span>Quick Reports</span>{quickRuns.length > 0 && <span className="nav-badge">{quickRuns.length}</span>}</button>}
      </nav>
      <div className="rail-end"><button className={screen === 'settings' ? 'nav active' : 'nav'} onClick={() => { setScreen('settings'); void config().catch(errorMessage); }} title="Settings"><Settings2 size={19} /><span>Settings</span></button><button className="nav" title="Help & Support" onClick={() => setDialog('help')}><CircleHelp size={19} /><span>Help &amp; Support</span></button></div>
    </aside>
    <main id="main-content" onClick={() => topPopover && setTopPopover(null)}>
      <header className="topbar">
        <div className="breadcrumbs" aria-label="Breadcrumb">
          <button type="button" className="crumb-btn" onClick={() => { setScreen('dashboard'); void refresh().catch(errorMessage); }}>KalDrishti</button>
          <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
          <span className="top-context">Evidence Workstation</span>
          <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
          {(screen === 'quick' && quickFullReport) || screen === 'quick-reports' ? <>
            <button type="button" className="crumb-btn" onClick={() => { setScreen('quick'); setQuickFullReport(false); }}>Quick Analysis</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">{screen === 'quick-reports' ? 'Quick Reports' : 'Quick Screening Report'}</strong>
          </> : screen === 'new-case' ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Cases</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">New Case</strong>
          </> : screen === 'case-reports-list' ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Cases</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">Case Reports</strong>
          </> : screen === 'workbench' && caseRecord ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Cases</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">{caseRecord.code || caseRecord.title}</strong>
          </> : screen === 'case-report' && caseRecord ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Cases</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <button type="button" className="crumb-btn" onClick={() => { setPreferredTab('overview'); setScreen('workbench'); }}>{caseRecord.code || caseRecord.title}</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">Case Examination Report</strong>
          </> : <strong className="crumb-current">{screenTitles[screen]}</strong>}
        </div>
        <div className="topbar-right">
          <span className="local"><i className="local-dot" aria-hidden="true" /> Local Workspace</span>
          <span className="top-divider" />
          <div className="top-popover-wrap" onClick={event => event.stopPropagation()}>
            <button type="button" className="icon ghost top-bell" aria-label="Recent notifications" aria-expanded={topPopover === 'notifications'} onClick={() => setTopPopover(p => p === 'notifications' ? null : 'notifications')}>
              <Bell size={18} />
              {runs.some(r => r.state === 'running') && <span className="bell-dot" aria-hidden="true" />}
            </button>
            {topPopover === 'notifications' && <div className="top-popover" role="dialog" aria-label="Notifications">
              <div className="top-popover-head"><b>Recent Activity</b><button type="button" className="text-button" onClick={() => { setTopPopover(null); setScreen('history'); }}>View all</button></div>
              {runs.length ? runs.slice(0, 4).map(item => {
                const record = records.find(entry => entry.id === item.caseId);
                return <button type="button" key={item.id} className="top-popover-row" disabled={!record} onClick={() => { setTopPopover(null); if (record) void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id)); }}>
                  <span><b>{record?.title || short(item.caseId)}</b><small>{dates.format(new Date(item.createdAt))}</small></span>
                  <Status value={item.state} />
                </button>;
              }) : <p className="top-popover-empty">No recent analysis activity.</p>}
            </div>}
          </div>
          <div className="top-popover-wrap" onClick={event => event.stopPropagation()}>
            <button type="button" className="avatar-btn" aria-label="Workspace profile" aria-expanded={topPopover === 'profile'} onClick={() => setTopPopover(p => p === 'profile' ? null : 'profile')}>KD</button>
            {topPopover === 'profile' && <div className="top-popover" role="dialog" aria-label="Workspace profile">
              <div className="top-popover-head"><b>KalDrishti Workstation</b></div>
              <p className="top-popover-meta">Local offline forensic workspace · {profiles.filter(p => p.available).length} of {profiles.length} models ready</p>
              {settings?.storage && <p className="top-popover-path">{settings.storage}</p>}
              <button type="button" className="secondary small" onClick={() => { setTopPopover(null); setScreen('settings'); void config().catch(errorMessage); }}>Open Settings</button>
            </div>}
          </div>
        </div>
      </header>
      {message && <div className={'notice ' + (message.bad ? 'error' : '')} role={message.bad ? 'alert' : 'status'}><span>{message.text}</span><button className="icon ghost" aria-label="Dismiss message" onClick={() => setMessage(undefined)}><X size={17} /></button></div>}
      {screen === 'dashboard' && <DashboardView
        records={records}
        runs={runs}
        settings={settings}
        busy={busy}
        running={!!running}
        onNewCase={newCase}
        onQuick={() => void perform(launchQuick)}
        onOpenCase={record => void perform(() => openCase(record))}
        onOpenRun={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id))}
        onNavigate={target => { setScreen(target); void refresh().catch(errorMessage); }}
        onExportLatest={(record, item) => void perform(async () => { await openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id); setInclude(false); setDialog('export'); })}
        onOpenLegacy={() => void perform(async () => { const report = await api.openLegacy(); if (report) { setLegacy(report); setDialog('legacy'); } })}
      />}
      {screen === 'history' && <HistoryView
        runs={runs}
        records={records}
        search={search}
        setSearch={setSearch}
        runFilter={runFilter}
        setRunFilter={setRunFilter}
        onOpen={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id))}
        onCancel={item => void perform(async () => { await api.cancel(item.caseId, item.id); })}
      />}
      {screen === 'live' && <LiveView
        runs={visibleRuns}
        records={records}
        settings={settings}
        onOpen={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id))}
        onCancel={item => void perform(async () => { await api.cancel(item.caseId, item.id); })}
        onQuick={() => void perform(launchQuick)}
        onCases={goCases}
      />}
      {screen === 'evidence' && <EvidenceView
        records={records}
        search={search}
        setSearch={setSearch}
        onSelectEvidence={(record, item) => void perform(async () => { await openCase(record); setEvidence(item.id); if (item.role === 'reference') setReference(item.id); })}
      />}
      {screen === 'cases' && <CasesView
        records={records}
        runs={runs}
        search={search}
        setSearch={setSearch}
        busy={busy}
        onNewCase={newCase}
        onVerifyLegacy={() => void perform(async () => { const report = await api.openLegacy(); if (report) { setLegacy(report); setDialog('legacy'); } })}
        onImportCase={() => void perform(async () => {
          const imported = await api.importCasePackage();
          if (imported) {
            await refresh();
            await openCase(imported.caseRecord);
            const warn = imported.warnings.length ? ` (${imported.warnings.join('; ')})` : '';
            setMessage({ text: `Imported case "${imported.caseRecord.title}" · ${imported.restoredRuns} run, ${imported.restoredArtifacts} verified file(s).${warn}` });
          }
        })}
        onOpenCase={record => void perform(() => openCase(record))}
        onUpdateMeta={(caseId, patch) => perform(async () => {
          const updated = await api.updateCaseMeta(caseId, patch);
          setRecords(list => list.map(item => item.id === updated.id ? updated : item));
        })}
      />}
      {screen === 'new-case' && (() => {
        const yearPrefix = `KD-CASE-${new Date().getFullYear()}-`;
        const maxSeq = records.reduce((max, rec) => {
          if (rec.code?.startsWith(yearPrefix)) {
            const n = Number(rec.code.slice(yearPrefix.length));
            if (Number.isInteger(n) && n > max) return n;
          }
          return max;
        }, records.length);
        return <CreateCaseView
          nextSeq={maxSeq + 1}
          busy={busy}
          onCancel={goCases}
          onSubmitWizard={async ({ createdCaseId, title: caseTitle, meta, files }) => {
            setBusy(true);
            setMessage(undefined);
            try {
              const target = createdCaseId ? await api.updateCaseMeta(createdCaseId, meta) : await api.create(caseTitle, meta);
              if (files.length) {
                const batch = await api.importFiles(target.id, files);
                await refresh();
                return { caseRecord: batch.caseRecord, batch };
              }
              await refresh();
              return { caseRecord: target };
            } catch (error) {
              errorMessage(error);
              throw error;
            } finally {
              setBusy(false);
            }
          }}
          onOpenCreated={async created => {
            await openCase(created, 'workbench', undefined, true);
            await refresh();
          }}
        />;
      })()}
      {screen === 'workbench' && caseRecord && <CaseWorkspaceView
        api={api}
        caseRecord={caseRecord}
        runs={runs.filter(item => item.caseId === caseRecord.id)}
        history={history}
        run={run}
        setRunId={setRunId}
        evidenceId={evidenceId}
        setEvidenceId={setEvidence}
        referenceId={referenceId}
        setReferenceId={setReference}
        activeTask={active}
        setTaskId={setTask}
        layer={layer}
        setLayer={setLayer}
        rows={rows.filter(row => row.evidenceId === evidenceId)}
        allPlanRows={rows}
        onSelectedEvidenceChange={setPlanEvidenceIds}
        profiles={profiles}
        sidecars={sidecars}
        sourceResults={sourceResults}
        query={query}
        setQuery={setQuery}
        prepared={prepared}
        setPrepared={setPrepared}
        manualUrl={manualUrl}
        setManualUrl={setManualUrl}
        manualNote={manualNote}
        setManualNote={setManualNote}
        busy={busy}
        running={!!running}
        preferredTab={preferredTab}
        showCreatedBanner={createdBanner}
        onDismissCreatedBanner={() => setCreatedBanner(false)}
        onGoCases={goCases}
        onAddEvidence={role => add(role)}
        onStartRun={evidenceIds => perform(async () => {
          const next = await api.start(caseRecord.id, referenceId || undefined, evidenceIds);
          remember(next);
          setRunId(next.id);
          setTask('');
        })}
        onCancelRun={(cId, rId) => perform(async () => { await api.cancel(cId, rId); })}
        onResumeRun={(cId, rId) => perform(async () => { remember(await api.resume(cId, rId)); })}
        onExportDialog={() => { setInclude(false); setDialog('export'); }}
        onOpenFullReport={runItem => {
          setRunId(runItem.id);
          if (runItem.mode === 'quick') {
            setQuickFullReport(true);
            setQuickOpen(true);
            setScreen('quick');
          } else {
            setQuickFullReport(false);
            setCasesOpen(true);
            setReportMode('inspection');
            setScreen('case-report');
          }
        }}
        onOpenLegacyRun={() => void perform(async () => { const report = await api.openLegacy(); if (report) { setLegacy(report); setDialog('legacy'); } })}
        onReviewTask={(tId, note) => perform(async () => { if (run) remember(await api.review(caseRecord.id, run.id, tId, note)); })}
        onAddCaseNote={(text, link) => perform(async () => {
          const updated = await api.addCaseNote(caseRecord.id, text, undefined, link);
          setCase(updated);
          setRecords(list => list.map(item => item.id === updated.id ? updated : item));
        })}
        onUpdateCaseMeta={patch => perform(async () => {
          const updated = await api.updateCaseMeta(caseRecord.id, patch);
          setCase(updated);
          setRecords(list => list.map(item => item.id === updated.id ? updated : item));
        })}
        onValidateSidecar={() => perform(async () => {
          if (!evidence) return;
          const check = await api.validateSidecar(caseRecord.id, evidence.id);
          if (check && selectionRef.current.caseId === caseRecord.id && selectionRef.current.evidenceId === evidence.id) setSidecars(items => [check, ...items]);
        })}
        onPrepareSearch={(kind, options) => perform(async () => {
          if (!evidence) return;
          setPrepared(await api.prepareSearch(caseRecord.id, evidence.id, kind, kind === 'image' ? '' : query, options));
        })}
        onSubmitSearch={id => perform(async () => {
          const res = await api.submitSearch(id);
          setPrepared(undefined);
          if (selectionRef.current.caseId === caseRecord.id) setSourceResults(items => [res, ...items]);
        })}
        onCancelSearch={async id => { void api.cancelSearch(id).catch(errorMessage); setPrepared(undefined); }}
        onOpenSource={url => perform(() => api.openSource(url))}
        onAddManualSource={() => perform(async () => {
          if (!evidence) return;
          const res = await api.addSource(caseRecord.id, evidence.id, manualUrl, manualNote);
          setSourceResults(items => [res, ...items]);
          setManualUrl('');
          setManualNote('');
        })}
        onLinkSource={(sId, url) => perform(async () => {
          if (!evidence) return;
          const comparison = run?.tasks.find(task => task.check === 'compare' && task.evidenceId === evidence.id && task.referenceId === referenceId && task.state === 'completed');
          const updated = await api.linkSource(caseRecord.id, evidence.id, sId, url, referenceId, comparison?.id);
          setSourceResults(items => items.map(item => item.id === updated.id ? updated : item));
        })}
      />}
      {screen === 'case-report' && caseRecord && (() => {
        const hasPerRunDrafts = !!caseRecord.reportDraftsByRun && Object.keys(caseRecord.reportDraftsByRun).length > 0;
        const projectedDraft = run
          ? (caseRecord.reportDraftsByRun?.[run.id] ?? (hasPerRunDrafts ? undefined : caseRecord.reportDraft))
          : caseRecord.reportDraft;
        const projectedCaseRecord: CaseRecord = { ...caseRecord, reportDraft: projectedDraft };
        return <CaseReportView
          key={`${caseRecord.id}:${run?.id || 'none'}`}
          api={api}
          caseRecord={projectedCaseRecord}
          run={run}
          profiles={profiles}
          evidenceId={evidenceId}
          setEvidenceId={setEvidence}
          referenceId={referenceId}
          setReferenceId={setReference}
          sidecars={sidecars}
          sourceResults={sourceResults}
          query={query}
          setQuery={setQuery}
          prepared={prepared}
          manualUrl={manualUrl}
          setManualUrl={setManualUrl}
          manualNote={manualNote}
          setManualNote={setManualNote}
          busy={busy}
          initialMode={reportMode}
          onBackToFindings={() => { setPreferredTab('findings'); setScreen('workbench'); }}
          onAddEvidence={role => add(role)}
          onSaveMeta={patch => perform(async () => {
            const scopedPatch: CaseMetadataInput = patch.reportDraft && run?.id
              ? {
                ...patch,
                reportDraftsByRun: { ...(caseRecord.reportDraftsByRun || {}), [run.id]: patch.reportDraft },
              }
              : patch;
            const updated = await api.updateCaseMeta(caseRecord.id, scopedPatch);
            setCase(updated);
            setRecords(list => list.map(item => item.id === updated.id ? updated : item));
          })}
          onReviewTask={(tId, note) => perform(async () => { if (run) remember(await api.review(caseRecord.id, run.id, tId, note)); })}
          onAddCaseNote={text => perform(async () => {
            const updated = await api.addCaseNote(caseRecord.id, text);
            setCase(updated);
            setRecords(list => list.map(item => item.id === updated.id ? updated : item));
          })}
          onExportPackage={() => { setInclude(false); setDialog('export'); }}
          onValidateSidecar={() => perform(async () => {
            if (!evidence) return;
            const check = await api.validateSidecar(caseRecord.id, evidence.id);
            if (check && selectionRef.current.caseId === caseRecord.id && selectionRef.current.evidenceId === evidence.id) setSidecars(items => [check, ...items]);
          })}
          onPrepareSearch={(kind, options) => perform(async () => {
            if (!evidence) return;
            setPrepared(await api.prepareSearch(caseRecord.id, evidence.id, kind, kind === 'image' ? '' : query, options));
          })}
          onSubmitSearch={id => perform(async () => {
            const res = await api.submitSearch(id);
            setPrepared(undefined);
            if (selectionRef.current.caseId === caseRecord.id) setSourceResults(items => [res, ...items]);
          })}
          onCancelSearch={async id => { void api.cancelSearch(id).catch(errorMessage); setPrepared(undefined); }}
          onOpenSource={url => perform(() => api.openSource(url))}
          onAddManualSource={() => perform(async () => {
            if (!evidence) return;
            const res = await api.addSource(caseRecord.id, evidence.id, manualUrl, manualNote);
            setSourceResults(items => [res, ...items]);
            setManualUrl('');
            setManualNote('');
          })}
          onLinkSource={(sId, url) => perform(async () => {
            if (!evidence) return;
            const comparison = run?.tasks.find(task => task.check === 'compare' && task.evidenceId === evidence.id && task.referenceId === referenceId && task.state === 'completed');
            const updated = await api.linkSource(caseRecord.id, evidence.id, sId, url, referenceId, comparison?.id);
            setSourceResults(items => items.map(item => item.id === updated.id ? updated : item));
          })}
          onNotify={(text, bad) => setMessage({ text, bad })}
        />;
      })()}
      {screen === 'quick' && <QuickAnalysisView
        caseRecord={caseRecord}
        run={run}
        evidence={evidence}
        tasks={tasks}
        active={active}
        credential={credential}
        layer={layer}
        setLayer={setLayer}
        profiles={profiles}
        busy={busy}
        running={!!running}
        fullReport={quickFullReport}
        setFullReport={setQuickFullReport}
        quickRuns={quickRuns}
        records={records}
        onChooseFile={() => void perform(async () => { setQuickFullReport(false); await launchQuick(); })}
        onRerun={() => void perform(async () => {
          if (caseRecord && run && run.tasks.some(t => ['cancelled', 'failed', 'interrupted', 'unavailable'].includes(t.state))) {
            remember(await api.resume(caseRecord.id, run.id));
          } else {
            await launchQuick();
          }
        })}
        onCancel={() => { if (caseRecord && run) void perform(async () => { await api.cancel(caseRecord.id, run.id); }); }}
        onOpenCase={() => { if (caseRecord && run) void perform(() => openCase(caseRecord, 'workbench', run.id)); }}
        onExport={() => { setInclude(false); setDialog('export'); }}
        onSelectTask={chooseFinding}
        onNote={async (id, note) => { if (caseRecord && run) await perform(async () => { remember(await api.review(caseRecord.id, run.id, id, note)); }); }}
        onOpenQuickResult={(record, item) => void perform(async () => { setQuickFullReport(false); await openCase(record, 'quick', item.id); })}
        onViewQuickReport={(record, item) => void perform(async () => { setQuickFullReport(true); await openCase(record, 'quick', item.id); })}
        onViewAllReports={() => { setScreen('quick-reports'); void refresh().catch(errorMessage); }}
      />}
      {screen === 'case-reports-list' && <CaseReportsView
        runs={caseRuns}
        records={records}
        busy={busy}
        running={!!running}
        onNewCase={newCase}
        onOpenFindings={(record, item) => void perform(() => openCase(record, 'workbench', item.id, false, 'findings'))}
        onViewReport={(record, item, nextMode) => { setReportMode(nextMode); void perform(() => openCase(record, 'case-report', item.id)); }}
      />}
      {screen === 'quick-reports' && <QuickReportsView
        runs={runs}
        records={records}
        busy={busy}
        running={!!running}
        onNewQuick={() => void perform(async () => { setQuickFullReport(false); await launchQuick(); })}
        onOpenResult={(record, item) => void perform(async () => { setQuickFullReport(false); await openCase(record, 'quick', item.id); })}
        onViewReport={(record, item) => void perform(async () => { setQuickFullReport(true); await openCase(record, 'quick', item.id); })}
      />}
      {(screen === 'settings' || screen === 'integrations') && <div className="page secondary-page">
        <div className="page-heading"><div><h1>{screen === 'integrations' ? 'Integrations' : 'Settings'}</h1><p>Manage local runtimes and model availability.</p></div></div>
        <section className="panel settings-card"><h2>Analysis runtime</h2>
          <div className="setting-row"><div><b>Python</b><p>{settings?.python || 'Loading runtime…'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('python'); await config(); })}>Choose executable</button></div>
          <div className="setting-row"><div><b>Prefer GPU</b><p>Use CUDA when this model and runtime support it.</p></div><input type="checkbox" aria-label="Prefer GPU" disabled={busy || !!running} checked={!!settings?.useGpu} onChange={event => { const checked = event.target.checked; void perform(async () => setSettings(await api.setGpu(checked))); }} /></div>
          <div className="setting-row"><div><b>Workspace storage</b><p>{settings?.storage}</p></div></div>
        </section>
        <section className="panel settings-card"><h2>Model library</h2><p>{profiles.filter(p => p.available).length} of {profiles.length} checkpoint profiles present. Quick runs Smaug + SwinV2. Forensic Analysis runs the full applicable pipeline.</p><div className="setting-row"><div><b>Manifest</b><p>{settings?.packPath || 'No library configured'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('pack'); await config(); })}>Choose manifest</button></div>
          <div className="model-inventory">{profiles.map(profile => <div className="setting-row" key={profile.check}><div><b>{profile.name}</b><p>{techniques[profile.check].scope} · {techniques[profile.check].method}</p>{profile.reason && <p>{profile.reason}</p>}</div><span className={'status ' + (profile.available ? 'status-completed' : 'status-unavailable')}><i />{profile.available ? 'Files present' : 'Unavailable'}</span></div>)}</div>
          <h3>Combined techniques</h3><div className="setting-row"><div><b>W4 · Smaug + SwinV2</b><p>Quick and forensic. Weighted synthetic-image screening using both model outputs.</p></div></div>
          <div className="setting-row"><div><b>W1 · Forensic / semantic cross-check</b><p>Forensic. Combines SwinV2, Detectra, Community Forensics and dima806 ViT.</p></div></div>
          <div className="setting-row"><div><b>Physical and robustness diagnostics</b><p>Forensic. SwinV2 JPEG-75 sensitivity, local residual, 2D spectrum and JPEG recompression maps.</p></div></div>
        </section>
        {screen === 'integrations' && <><section className="panel settings-card"><h2>Content Credentials</h2><div className="setting-row"><div><b>Trust anchors</b><p>{settings?.trustAnchors || 'SDK default trust policy'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('trust'); await config(); })}>Choose PEM file</button></div><p>Validation is offline. A trust list determines which signers are recognized.</p></section><section className="panel settings-card"><h2>Online search providers</h2><p>Provider keys are stored using Windows secure storage and never leave the main process.</p><div className="setting-row"><label>Provider <select value={provider} onChange={event => setProvider(event.target.value as SearchProvider)}><option value="serper">Serper · Web &amp; News (Primary){configuredKeys.serper ? ' · Configured' : ''}</option><option value="brave">Brave Search · Web{configuredKeys.brave ? ' · Configured' : ''}</option><option value="google">Google Cloud Vision · Image{configuredKeys.google ? ' · Configured' : ''}</option></select></label><input type="password" aria-label="Provider API key" placeholder="API key" value={providerKey} onChange={event => setProviderKey(event.target.value)} /><button className="secondary small" disabled={!providerKey || busy} onClick={() => void perform(async () => { await api.saveKey(provider, providerKey); setProviderKey(''); await config(); setMessage({ text: 'Provider key saved securely.' }); })}>Save key</button></div><p>Configured: Serper ({configuredKeys.serper ? 'Saved' : 'Not set'}) · Brave ({configuredKeys.brave ? 'Saved' : 'Not set'}) · Google Vision ({configuredKeys.google ? 'Saved' : 'Not set'}). Requests are sent only after you review and submit them in a case.</p></section></>}
      </div>}
    </main>
    {dialog === 'new' && <Dialog title="New case" close={close}><form onSubmit={event => { event.preventDefault(); void perform(async () => { const next = await api.create(title); close(); await openCase(next); await refresh(); }); }}>
      <label htmlFor="case-title">Case title</label><input autoFocus id="case-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={140} placeholder="e.g. Source photo review" required />
      <footer><button type="button" className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy || !title.trim()} type="submit">Create case <ArrowRight size={16} /></button></footer>
    </form></Dialog>}
    {dialog === 'export' && caseRecord && run && <Dialog title="Export report" close={close}><p>The package contains an HTML report, structured JSON and a SHA-256 manifest.</p><label className="check-label"><input type="checkbox" checked={include} onChange={event => setInclude(event.target.checked)} /> Include evidence images, visualizations, case title and examiner notes</label>
      <footer><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy} onClick={() => void perform(async () => { const folder = await api.exportRun(caseRecord.id, run.id, include); if (folder) { close(); setMessage({ text: 'Verified report saved to ' + folder }); } })}>Choose export folder <ArrowRight size={16} /></button></footer></Dialog>}
    {dialog === 'help' && <Dialog title="About this workspace" close={close}><p>Use Quick analysis to screen one image. Open a case to add evidence, select a reference, inspect individual findings, and export a verified package.</p><p>An integrity match confirms that copies have identical bytes. Model scores and visualizations are investigation aids. Review each check’s coverage and limits.</p><footer><button className="primary" onClick={close}>Done</button></footer></Dialog>}
    {dialog === 'legacy' && <Dialog title="Verified report package" close={close}><p className="verified"><BadgeCheck size={18} /> Files match the package manifest.</p><pre className="legacy-json">{legacy}</pre><footer><button className="primary" onClick={close}>Done</button></footer></Dialog>}
  </div>;
}

createRoot(document.getElementById('root')!).render(api ? <App /> : <div className="startup-error"><h1>Open KalDrishti Desktop</h1><p>The local workspace is available inside the installed application.</p></div>);
