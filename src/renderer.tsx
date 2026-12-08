import { assessImage } from './examination';
import { ExaminationWorkspaceView, readImageAssessment } from './examination-workspace';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, AlertCircle, AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown,
  Award, BadgeCheck, Bell, Bot, Calendar, Check as CheckIcon, ChevronDown, ChevronRight, ChevronUp, Circle,
  CircleCheck, CircleHelp, CircleX, Clock, Code, Copy, Cpu, Database, Download, EllipsisVertical, Equal, FileAudio, FileCheck,
  FileImage, FileSpreadsheet, FileText, Filter, Fingerprint, FolderOpen, FolderPlus, History,
  Images, Info, Layers, LayoutGrid, Link, List, LoaderCircle, Lock,
  PauseCircle, Pencil, Play, Plug, Plus, Radio, ScanFace, ScanLine, Search, Settings as SettingsIcon, Shield, ShieldCheck,
  SlidersHorizontal, Sparkles, SplitSquareHorizontal, Square, SquareCheck, Star, Tag, Terminal, Upload, Users, Video,
  X, Zap
} from 'lucide-react';
import { type Artifact, type BatchImportResult, type CaseMetadataInput, type CasePriority, type CaseRecord, type CaseStatus, type CaseTeamMember, type CaseType, type Check, type Evidence, type MediaKind, type MeetingAlertPayload, type MeetingMonitorState, type MeetingSensitivity, type PlanRow, type ProfileStatus, type Role, type Run, type SearchKind, type SearchProvider, type Settings, type StagedCaseFile, type SystemMetrics, type Task, type WorkspaceAPI, type PreparedSearch, type SearchResult, type SidecarCheck } from './contracts';
import { credentialStateBadge } from './credential-badge';
import { CredentialDetails } from './credential-details';
import { techniques } from './analysis-catalog';
import { CaseWorkspaceView, type CaseTab } from './case-workspace';
import { CaseReportView } from './case-report';
import { formatMeetingBridgeBadge, meetingCategoryLabel, meetingPlatformLabel, regionBoxStyle } from './meeting-ui-helpers';
import {
  enrichCases,
  filterAndSortCases,
  filterAndSortRuns,
  runsForCase,
  summarizeRunCounts,
  type CaseSortBy,
  type CaseTabFilter,
  type RunTimeFilter,
  type RunTypeFilter,
} from './case-history-helpers';
import './style.css';

declare global { interface Window { workspace: WorkspaceAPI } }
const api = window.workspace;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const short = (id: string) => id.slice(0, 8).toUpperCase();
const stateText: Record<string, string> = { partial: 'Limited coverage', complete: 'Finished', completed: 'Completed', running: 'Running', queued: 'Queued', unavailable: 'Unavailable', inapplicable: 'Not applicable', inconclusive: 'Inconclusive', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
const displayState = (state: string) => stateText[state] || state;
const describeError = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: Error: /, '') : String(error));
function RailEyeMark() {
  return (
    <svg className="rail-eye" viewBox="0 0 44 28" fill="none" aria-hidden="true">
      <path
        d="M2.5 14C7.2 6.8 14.1 3.2 22 3.2C29.9 3.2 36.8 6.8 41.5 14C36.8 21.2 29.9 24.8 22 24.8C14.1 24.8 7.2 21.2 2.5 14Z"
        fill="#ffffff"
        stroke="#0f172a"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <circle cx="22" cy="14" r="7.4" fill="#52b6e8" stroke="#0f172a" strokeWidth="1.7" />
      <circle cx="22" cy="14" r="3.4" fill="#0f172a" />
      <circle cx="20.1" cy="12.1" r="1.25" fill="#ffffff" />
    </svg>
  );
}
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
const formatSize = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';

function RunThumbnail({ caseId, evidence }: { caseId?: string; evidence?: Evidence }) {
  const picture = useArtifact(caseId, evidence?.preview)?.image;
  return <span className="run-thumb">
    {picture ? <img src={picture} alt="" /> : <FileImage size={18} />}
    {evidence?.format && <span className="run-thumb-badge">{evidence.format.toUpperCase()}</span>}
  </span>;
}

function Sparkline({ points, tone }: { points: number[]; tone: 'blue' | 'green' | 'amber' | 'rose' }) {
  const hasSignal = points.length >= 2 && points.some(v => v > 0);
  const values = hasSignal ? points : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(...values, 1);
  const coords = values.map((val, idx) => {
    const x = (idx / (values.length - 1)) * 72;
    const y = hasSignal ? 21 - (val / max) * 15 : 21;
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

function classifyRunType(item: Run, record?: CaseRecord) {
  const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
  const kind = ev ? classifyEvidenceKind(ev) : 'image';
  if (item.mode === 'quick') {
    if (kind === 'audio') return { key: 'quick', label: 'Quick · Audio', tone: 'purple', icon: <FileAudio size={13} aria-hidden="true" /> };
    return { key: 'quick', label: 'Quick · Image', tone: 'purple', icon: <Images size={13} aria-hidden="true" /> };
  }
  if (item.tasks.some(t => t.check === 'compare' && t.state === 'completed')) return { key: 'compare', label: 'Comparison', tone: 'blue', icon: <SplitSquareHorizontal size={13} aria-hidden="true" /> };
  if (item.tasks.some(t => (t.check === 'faces' || t.check === 'sbi') && (t.observation?.faces?.length || 0) > 0)) return { key: 'face', label: 'Face Analysis', tone: 'pink', icon: <ScanFace size={13} aria-hidden="true" /> };
  if (kind === 'video') return { key: 'forensic', label: 'Forensic · Video', tone: 'indigo', icon: <Video size={13} aria-hidden="true" /> };
  if (kind === 'audio') return { key: 'forensic', label: 'Forensic · Audio', tone: 'indigo', icon: <FileAudio size={13} aria-hidden="true" /> };
  if (kind === 'document') return { key: 'forensic', label: 'Forensic · Document', tone: 'indigo', icon: <FileText size={13} aria-hidden="true" /> };
  return { key: 'forensic', label: 'Forensic · Image', tone: 'indigo', icon: <Cpu size={13} aria-hidden="true" /> };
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
  if (filtered.length === 0) return [0, 0, 0, 0, 0, 0, 0];
  if (filtered.length === 1) return [0, 0, 0, 0, 0, 0, 1];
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
  scene: <ScanLine size={16} />,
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
  mars: <Video size={16} />,
  ftcn: <ScanFace size={16} />,
  syncnet: <FileAudio size={16} />,
  aasist: <AlertCircle size={16} />,
  audioSpeech: <FileAudio size={16} />, audioPartial: <Activity size={16} />,
  audioEdits: <SlidersHorizontal size={16} />, audioMusic: <FileAudio size={16} />,
  audioSinging: <FileAudio size={16} />, audioSound: <Activity size={16} />,
};

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

const DEFAULT_MEETING_STATE: MeetingMonitorState = {
  status: 'stopped',
  port: 47832,
  hasToken: false,
  provider: 'stopped',
  degraded: false,
  sensitivity: 'balanced',
  activeTargets: [],
  recentAlerts: [],
  config: { enabled: false, port: 47832, sensitivity: 'balanced' },
};

function MeetingWatchPanel({ records, onSavedAlert, onNotify, onOpenIntegrations }: {
  records: CaseRecord[];
  onSavedAlert: () => Promise<void>;
  onNotify: (msg: { text: string; bad?: boolean }) => void;
  onOpenIntegrations: () => void;
}) {
  const [meetingState, setMeetingState] = useState<MeetingMonitorState>(DEFAULT_MEETING_STATE);
  const [caseOverrides, setCaseOverrides] = useState<Record<string, string>>({});
  const [savingAlertId, setSavingAlertId] = useState<string | null>(null);
  const [savedAlertMap, setSavedAlertMap] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    void api.meetingState().then(next => {
      if (alive && next) setMeetingState(next);
    }, () => {});

    const stopState = api.onMeetingState(next => {
      if (alive && next) setMeetingState(next);
    });
    const stopAlert = api.onMeetingAlert((alert: MeetingAlertPayload) => {
      if (!alive || !alert) return;
      setMeetingState(prev => {
        const filtered = prev.recentAlerts.filter(item => item.alertId !== alert.alertId);
        return { ...prev, recentAlerts: [...filtered, alert].slice(-20) };
      });
    });

    return () => {
      alive = false;
      stopState();
      stopAlert();
    };
  }, []);

  const badgeText = formatMeetingBridgeBadge(meetingState);
  const defaultCaseId = (meetingState.config?.defaultCaseId && records.some(r => r.id === meetingState.config?.defaultCaseId))
    ? meetingState.config.defaultCaseId
    : (records[0]?.id || '');
  const orderedAlerts = [...meetingState.recentAlerts].reverse();

  async function handleSaveAlert(alert: MeetingAlertPayload) {
    const targetCaseId = caseOverrides[alert.alertId] ?? defaultCaseId;
    if (!targetCaseId) {
      onNotify({ text: 'Create or select a case before saving a meeting alert frame.', bad: true });
      return;
    }
    setSavingAlertId(alert.alertId);
    try {
      await api.saveMeetingAlert(targetCaseId, alert);
      const caseTitle = records.find(c => c.id === targetCaseId)?.title || short(targetCaseId);
      setSavedAlertMap(prev => ({ ...prev, [alert.alertId]: caseTitle }));
      await onSavedAlert();
      onNotify({ text: `Saved alert frame to case "${caseTitle}".` });
    } catch (error) {
      onNotify({ text: describeError(error), bad: true });
    } finally {
      setSavingAlertId(null);
    }
  }

  async function handleDismissAlert(alertId: string) {
    try {
      const next = await api.dismissMeetingAlert(alertId);
      setMeetingState(next);
    } catch (error) {
      onNotify({ text: describeError(error), bad: true });
    }
  }

  return <section className="panel meeting-watch-panel" aria-label="Meeting Watch">
    <div className="meeting-watch-head">
      <div className="meeting-watch-title">
        <span className="meeting-watch-icon" aria-hidden="true"><Video size={18} /></span>
        <div>
          <h2>Meeting Watch</h2>
          <p>Live browser call triage · local-only loopback stream with no background recording.</p>
        </div>
      </div>
      <div className="meeting-watch-badges">
        <span className={`meeting-bridge-badge status-${meetingState.status}`}>{badgeText}</span>
        <span className="count" title="Active monitored video targets (max 3)">{meetingState.activeTargets.length} / 3 targets</span>
        <span className="type-pill type-blue">{meetingState.status === 'stopped' ? 'Stopped' : meetingState.provider || 'Stopped'}</span>
        {meetingState.status === 'stopped' && (
          <button type="button" className="secondary small" onClick={onOpenIntegrations}>Configure in Integrations</button>
        )}
      </div>
    </div>

    {meetingState.degraded && (
      <div className="meeting-degraded-banner" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <span><b>CPU / Degraded fallback active:</b> GPU execution provider unavailable ({meetingState.provider}). Triage latency may increase.</span>
      </div>
    )}

    {meetingState.note && (
      <div className="meeting-note-banner" role="status">
        <Info size={15} aria-hidden="true" />
        <span>{meetingState.note}</span>
      </div>
    )}

    <div className="meeting-targets-section">
      <h3>Connected Targets ({meetingState.activeTargets.length} / 3)</h3>
      {meetingState.activeTargets.length > 0 ? (
        <div className="meeting-targets-grid">
          {meetingState.activeTargets.map(target => (
            <div key={`${target.sessionId}:${target.targetId}`} className={`meeting-target-card target-${target.status}`}>
              <div className="meeting-target-top">
                <strong>{target.participantLabel}</strong>
                <span className={`qa-pill tone-${target.status === 'high' ? 'rose' : target.status === 'attention' ? 'amber' : target.status === 'unavailable' ? 'slate' : 'green'}`}>
                  {target.status}
                </span>
              </div>
              <small>{meetingPlatformLabel(target.platform)} · Session {short(target.sessionId)}</small>
              {target.note && <p className="meeting-target-note">{target.note}</p>}
            </div>
          ))}
        </div>
      ) : (
        <p className="meeting-empty-copy">
          {meetingState.status === 'stopped'
            ? 'Bridge is stopped. Enable Browser Meeting Monitor in Integrations to monitor active browser calls.'
            : 'No meeting participant tiles currently monitored (0 / 3).'}
        </p>
      )}
    </div>

    <div className="meeting-alerts-section">
      <div className="meeting-alerts-head">
        <h3>Recent Ephemeral Alerts</h3>
        <span className="count">{orderedAlerts.length}</span>
      </div>
      {orderedAlerts.length > 0 ? (
        <div className="meeting-alerts-list">
          {orderedAlerts.map(alert => {
            const chosenCaseId = caseOverrides[alert.alertId] ?? defaultCaseId;
            const savedToTitle = savedAlertMap[alert.alertId];
            return (
              <article key={alert.alertId} className={`meeting-alert-card severity-${alert.severity}`}>
                <div className="meeting-alert-thumb-wrap">
                  {alert.frameJpegBase64 ? (
                    <div className="cw-annotated-wrap">
                      <img
                        src={`data:image/jpeg;base64,${alert.frameJpegBase64}`}
                        alt={`Alert frame for ${alert.participantLabel}`}
                      />
                      <div
                        className={`cw-meeting-region-box severity-${alert.severity}`}
                        style={regionBoxStyle(alert.regionBox)}
                        aria-label={`Detected region: ${meetingCategoryLabel(alert.category)}`}
                      >
                        <span>{meetingCategoryLabel(alert.category)}</span>
                      </div>
                    </div>
                  ) : (
                    <span className="meeting-alert-no-frame"><Video size={22} /></span>
                  )}
                </div>
                <div className="meeting-alert-body">
                  <div className="meeting-alert-top">
                    <span className={`qa-pill tone-${alert.severity === 'high' ? 'rose' : 'amber'}`}>
                      {alert.severity === 'high' ? 'High' : 'Attention'}
                    </span>
                    <strong>{meetingCategoryLabel(alert.category)}</strong>
                    <span className="meeting-alert-time">{timeOnly.format(new Date(alert.timestampMs))}</span>
                  </div>
                  <div className="meeting-alert-meta">
                    <span>{alert.participantLabel}</span>
                    <span>·</span>
                    <span>{meetingPlatformLabel(alert.platform)}</span>
                  </div>
                  <p className="meeting-alert-reason">{alert.reason}</p>
                  <div className="qa-coverage-note cw-meeting-caveat" role="note">
                    <Info size={14} aria-hidden="true" />
                    <span><b>Caveat:</b> {alert.caveat}</span>
                  </div>
                  <div className="meeting-alert-actions">
                    <select
                      aria-label={`Target case for ${alert.participantLabel} alert`}
                      value={chosenCaseId}
                      onChange={e => setCaseOverrides(prev => ({ ...prev, [alert.alertId]: e.target.value }))}
                    >
                      {records.length === 0
                        ? <option value="">No cases available</option>
                        : records.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
                    </select>
                    <button
                      type="button"
                      className="primary small"
                      disabled={!chosenCaseId || savingAlertId === alert.alertId}
                      onClick={() => void handleSaveAlert(alert)}
                    >
                      {savingAlertId === alert.alertId ? 'Saving…' : savedToTitle ? `Saved (${savedToTitle})` : 'Save to Case'}
                    </button>
                    <button
                      type="button"
                      className="secondary small"
                      onClick={() => void handleDismissAlert(alert.alertId)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="meeting-empty-copy">No ephemeral meeting alerts in this session.</p>
      )}
    </div>
  </section>;
}

function LiveView({ runs, records, settings, onOpen, onCancel, onQuick, onCases, onSavedAlert, onNotify, onOpenIntegrations }: {
  runs: Run[];
  records: CaseRecord[];
  settings?: Settings;
  onOpen: (record: CaseRecord, item: Run) => void;
  onCancel: (item: Run) => void;
  onQuick: () => void;
  onCases: () => void;
  onSavedAlert: () => Promise<void>;
  onNotify: (msg: { text: string; bad?: boolean }) => void;
  onOpenIntegrations: () => void;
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
                <span><Images size={14} aria-hidden="true" /> {(primaryEvidence ? classifyEvidenceKind(primaryEvidence).toUpperCase() : 'MEDIA')} ({primaryEvidence?.format?.toUpperCase() || 'FILE'})</span>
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
            <div><dt>Forensics Mode</dt><dd><span className="type-pill type-indigo">{item.mode === 'quick' ? 'Quick Screening' : 'Forensic Analysis'}</span></dd></div>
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
      <p>Start a Quick Analysis or launch a Forensic run from Case History to watch checks execute in real time.</p>
      <div className="actions"><button type="button" className="secondary" onClick={onQuick}><Zap size={16} /> Quick analysis</button><button type="button" className="primary" onClick={onCases}><FolderOpen size={16} /> Open Case History</button></div>
    </section>}
    <MeetingWatchPanel
      records={records}
      onSavedAlert={onSavedAlert}
      onNotify={onNotify}
      onOpenIntegrations={onOpenIntegrations}
    />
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
  onNavigate: (target: 'cases' | 'runs' | 'runs-finished' | 'evidence' | 'live') => void;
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
          <button type="button" className="ev-kpi ev-kpi-docs" onClick={() => onNavigate('runs')}>
            <span className="kpi-icon" aria-hidden="true"><Play size={18} /></span>
            <span className="ev-kpi-body">
              <small>Analysis Runs</small>
              <span className="ev-kpi-val"><strong>{runs.length}</strong><span className="ev-new-pill">+{recentRunsCount}</span></span>
            </span>
          </button>
          <button type="button" className="ev-kpi ev-kpi-images" onClick={() => onNavigate('runs-finished')}>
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
              <span className={`stream-pill ${metrics ? 'live' : 'idle'}`}><i aria-hidden="true" />{metrics ? 'Live Host' : 'Polling…'}</span>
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
                <div className="progress-track"><span className="progress-fill fill-blue" style={{ width: `${metrics?.vramTotalGb && metrics?.vramUsedGb != null ? Math.round((metrics.vramUsedGb / metrics.vramTotalGb) * 100) : 0}%` }} /></div>
                <b>{metrics?.vramTotalGb != null && metrics?.vramUsedGb != null ? `${metrics.vramUsedGb} / ${metrics.vramTotalGb} GB` : '—'}</b>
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
            <div className="table-top"><h2>Recent analysis</h2><button type="button" className="text-button" onClick={() => onNavigate('runs')}>View history <ArrowRight size={15} /></button></div>
            {runs.length ? runs.slice(0, 4).map(item => {
              const record = records.find(entry => entry.id === item.caseId);
              const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
              const runType = classifyRunType(item, record);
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
            <button type="button" className="qa-btn" onClick={onNewCase}>
              <span className="qa-icon"><Plus size={15} /></span><span>New Case</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => onNavigate('evidence')}>
              <span className="qa-icon"><Database size={15} /></span><span>Browse Evidence</span><ChevronRight size={15} />
            </button>
            <button type="button" className="qa-btn" onClick={() => latestCase ? onOpenCase(latestCase) : onNavigate('cases')}>
              <span className="qa-icon"><SplitSquareHorizontal size={15} /></span><span>Compare Evidence</span><ChevronRight size={15} />
            </button>
            {exportableRecord && completedOrPartialRun ? (
              <button type="button" className="qa-btn" onClick={() => onExportLatest(exportableRecord, completedOrPartialRun)}>
                <span className="qa-icon"><FileSpreadsheet size={15} /></span><span>Export Latest Report</span><ChevronRight size={15} />
              </button>
            ) : (
              <button type="button" className="qa-btn" onClick={onOpenLegacy}>
                <span className="qa-icon"><BadgeCheck size={15} /></span><span>Verify Report Package</span><ChevronRight size={15} />
              </button>
            )}
          </div>
        </section>

        <section className="panel dash-card dash-storage-card">
          <div className="dash-card-head"><h2><Database size={16} aria-hidden="true" /> Preserved Storage</h2></div>
          <div className="ew-storage-summary">
            <strong>{formatSize(totalBytes)}</strong>
            <small>{totalEvidence} {totalEvidence === 1 ? 'file' : 'files'} across {records.length} {records.length === 1 ? 'case' : 'cases'}</small>
          </div>
          {settings?.storage && <small className="storage-path" title={settings.storage}>{settings.storage}</small>}
        </section>
      </aside>
    </div>
  </div>;
}

function CaseReportsView({ runs, records, busy, running, onNewCase, onOpenFindings, onViewReport }: {
  runs: Run[];
  records: CaseRecord[];
  busy: boolean;
  running: boolean;
  onNewCase: () => void;
  onOpenFindings: (record: CaseRecord, run: Run) => void;
  onViewReport: (record: CaseRecord, run: Run) => void;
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
    const questioned = record?.evidence.filter(ev => ev.role === 'questioned' && item.tasks.some(task => task.evidenceId === ev.id)) || [];
    const evRefs = record?.evidence.filter(ev => ev.role === 'reference') || [];
    const allImages = questioned.length > 0 && questioned.every(ev => ev.mediaKind === 'image' || /^(jpe?g|png|webp)$/i.test(ev.format));
    const assessments = allImages
      ? questioned.map(ev => readImageAssessment(
          assessImage({ evidence: ev, run: item, references: evRefs }),
          item.tasks.filter(task => task.evidenceId === ev.id),
          item.sceneReleased,
        ))
      : [];
    const imageStatus = assessments.some(a => a.flagged) ? 'Review suggested'
      : assessments.some(a => a.inconclusive) ? 'Inconclusive'
      : assessments.length ? 'No signal flagged by completed checks' : undefined;
    const flagged = imageStatus ? imageStatus === 'Review suggested' : hasScore && peak >= 0.5;
    return { item, record, draft, revState, peak, hasScore, flagged, imageStatus };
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
      {filtered.map(({ item, record, draft, revState, peak, hasScore, flagged, imageStatus }) => {
        const caseCode = record?.code || `KD-CASE-${short(item.caseId)}`;
        const rptCode = `KD-RPT-${short(item.id).slice(0, 6)}`;
        const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
        const lead = record?.team?.[0]?.name || 'KalDrishti Examiner';
        const excerpt = draft?.dispositionNote || draft?.executiveSummary || record?.description || 'Forensic pipeline complete. Open Findings to inspect exhibits or Open Report to record examiner disposition and export A4 PDF.';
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
                {imageStatus || (hasScore ? `${flagged ? 'Anomaly Flagged' : 'Clear'} · ${(peak * 100).toFixed(1)}%` : displayState(item.state))}
              </span>
            </div>
          </div>

          <div className="cr-dossier-foot">
            <div className="actions">
              <button type="button" className="secondary small" disabled={!record} onClick={() => record && onOpenFindings(record, item)}>
                Open Findings
              </button>
            </div>
            <button type="button" className="primary small" disabled={!record || item.state === 'running'} onClick={() => record && onViewReport(record, item)}>
              <FileText size={13} /> Open Report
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
    const ev = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
    const evRefs = record?.evidence.filter(e => e.role === 'reference') || [];
    const kind = ev ? classifyEvidenceKind(ev) : 'image';
    const status = ev && kind === 'image'
      ? readImageAssessment(assessImage({ evidence: ev, run: item, references: evRefs }), item.tasks.filter(t => t.evidenceId === ev.id), item.sceneReleased)
      : undefined;
    const verdict = status?.flagged ? 'flagged' : status?.inconclusive ? 'inconclusive' : 'clear';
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
              <th>FINDING</th>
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
              const evRefs = record?.evidence.filter(e => e.role === 'reference') || [];
              const kind = ev ? classifyEvidenceKind(ev) : 'image';
              const result = ev && kind === 'image'
                ? readImageAssessment(assessImage({ evidence: ev, run: item, references: evRefs }), item.tasks.filter(t => t.evidenceId === ev.id), item.sceneReleased)
                : undefined;
              const tone = ev?.mediaKind === 'audio' ? 'slate' : result?.tone || 'slate';
              const verdictLabel = ev?.mediaKind === 'audio' ? 'Speech screening' : item.state === 'running' ? 'In progress' : result?.title || displayState(item.state);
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

type EvidenceCategory = 'image' | 'video' | 'audio' | 'document' | 'other';

function classifyEvidenceKind(item: Evidence): EvidenceCategory {
  const fmt = item.format.toLowerCase();
  const ext = item.name.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'avif'].includes(fmt) || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'].includes(fmt) || ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'].includes(ext)) return 'video';
  if (item.mediaKind === 'audio' || ['wav', 'mp3', 'flac', 'ogg', 'm4a'].includes(ext)) return 'audio';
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
    audio: allItems.filter(e => e.kind === 'audio').length,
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
    if (kind === 'audio') return <span className="type-pill type-indigo"><FileAudio size={13} aria-hidden="true" /><span>Audio</span></span>;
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
          <p>Search images, videos, audio, and documents preserved across your cases.</p>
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
            ['audio', 'Audio', counts.audio, <FileAudio key="audio" size={14} aria-hidden="true" />],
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
        <div className="actions">
          <button type="button" className="secondary small" onClick={() => {
            const hashes = filtered.filter(e => selectedIds.has(e.item.id)).map(e => `${e.item.name}: ${e.item.sha256}`).join('\n');
            if (hashes) void navigator.clipboard.writeText(hashes);
          }}><Copy size={13} /> Copy SHA-256</button>
          <button type="button" className="text-button" onClick={() => setSelectedIds(new Set())}>Clear selection</button>
        </div>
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
                        <small>{item.width > 0 && item.height > 0 ? `${item.width} × ${item.height} px · ` : item.durationSec != null ? `${Math.round(item.durationSec)}s · ` : item.pageCount != null ? `${item.pageCount}p · ` : ''}{dates.format(new Date(item.importedAt))}</small>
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
              <small>{item.width > 0 && item.height > 0 ? `${item.width} × ${item.height} px · ` : item.durationSec != null ? `${Math.round(item.durationSec)}s · ` : item.pageCount != null ? `${item.pageCount}p · ` : ''}{formatSize(item.size)}</small>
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

function CaseHistoryView({
  records,
  runs,
  lens,
  setLens,
  search,
  setSearch,
  runFilter,
  setRunFilter,
  busy,
  onNewCase,
  onImportCase,
  onVerifyLegacy,
  onOpenCase,
  onOpenRun,
  onCancelRun,
  onUpdateMeta,
}: {
  records: CaseRecord[];
  runs: Run[];
  lens: 'cases' | 'runs';
  setLens: (next: 'cases' | 'runs') => void;
  search: string;
  setSearch: (v: string) => void;
  runFilter: string;
  setRunFilter: (v: string) => void;
  busy: boolean;
  onNewCase: () => void;
  onImportCase: () => void;
  onVerifyLegacy: () => void;
  onOpenCase: (record: CaseRecord) => void;
  onOpenRun: (record: CaseRecord, item: Run) => void;
  onCancelRun: (item: Run) => void;
  onUpdateMeta: (caseId: string, patch: CaseMetadataInput) => Promise<void>;
}) {
  const [tab, setTab] = useState<CaseTabFilter>('all');
  const [caseViewMode, setCaseViewMode] = useState<'list' | 'grid'>('list');
  const [sortBy, setSortBy] = useState<CaseSortBy>('updated');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [filterOpen, setFilterOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | CasePriority>('all');
  const [menuId, setMenuId] = useState<string | null>(null);
  const [expandedCaseIds, setExpandedCaseIds] = useState<Set<string>>(new Set());

  const [timeFilter, setTimeFilter] = useState<RunTimeFilter>('all');
  const [typeFilter, setTypeFilter] = useState<RunTypeFilter>('all');
  const [runViewMode, setRunViewMode] = useState<'list' | 'grid'>('list');
  const [runSortDesc, setRunSortDesc] = useState(true);
  const [selectedRunIds, setSelectedRunIds] = useState<Set<string>>(new Set());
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

  const enriched = enrichCases(records, runs);
  const activeCount = enriched.filter(x => x.status === 'active').length;
  const completedCount = enriched.filter(x => x.status === 'completed').length;
  const onHoldCount = enriched.filter(x => x.status === 'on_hold').length;
  const starredCount = enriched.filter(x => x.record.starred).length;
  const highCount = enriched.filter(x => x.priority === 'high').length;
  const recentMonthCount = enriched.filter(x => Date.now() - new Date(x.record.createdAt).getTime() <= 30 * 86400_000).length;

  const filteredCases = filterAndSortCases(enriched, {
    search,
    tab,
    categoryFilter,
    priorityFilter,
    sortBy,
    sortDir,
  });

  const filteredRuns = filterAndSortRuns(runs, records, {
    search,
    runFilter,
    typeFilter,
    timeFilter,
    sortDesc: runSortDesc,
  });
  const runCounts = summarizeRunCounts(runs);

  const toggleExpandCase = (caseId: string) => setExpandedCaseIds(prev => {
    const next = new Set(prev);
    if (next.has(caseId)) next.delete(caseId);
    else next.add(caseId);
    return next;
  });

  const allRunsSelected = filteredRuns.length > 0 && filteredRuns.every(r => selectedRunIds.has(r.id));
  const toggleAllRuns = () => {
    if (allRunsSelected) setSelectedRunIds(new Set());
    else setSelectedRunIds(new Set(filteredRuns.map(r => r.id)));
  };
  const toggleOneRun = (id: string) => setSelectedRunIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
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

  const renderInlineRunsDrawer = (record: CaseRecord, caseRuns: Run[]) => {
    const ordered = runsForCase(caseRuns, record.id);
    return <div className="ch-inline-runs-drawer" onClick={e => e.stopPropagation()}>
      <div className="ch-inline-runs-head">
        <span>Analysis runs for {record.code || record.title}</span>
        <small>{ordered.length} {ordered.length === 1 ? 'run' : 'runs'}</small>
      </div>
      <div className="ch-inline-runs-list">
        {ordered.map(item => {
          const done = item.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
          const runType = classifyRunType(item, record);
          const prog = runProgress(item);
          return <div key={item.id} className="ch-inline-run-item">
            <div className="ch-inline-run-id">
              <code>KD-{short(item.id).slice(0, 6)}</code>
              <span className={`type-pill type-${runType.tone}`}>{runType.icon}<span>{runType.label}</span></span>
            </div>
            <span className="checks-cell"><b>{done} / {item.tasks.length}</b> checks</span>
            <Status value={item.state} />
            <div className="progress-cell ch-inline-prog">
              <div className="progress-track"><span className={`progress-fill fill-${prog.tone}`} style={{ width: `${prog.pct}%` }} /></div>
              <span className="progress-pct">{prog.label}</span>
            </div>
            <span className="date-cell"><Calendar size={13} aria-hidden="true" /><span>{dates.format(new Date(item.createdAt))}</span></span>
            <div className="row-actions">
              {item.state === 'running' && <button type="button" className="secondary small" onClick={() => onCancelRun(item)}>Cancel</button>}
              <button type="button" className="icon ghost" title="Copy Run ID" aria-label={`Copy run ID ${item.id}`} onClick={() => { void navigator.clipboard.writeText(item.id); }}><Copy size={14} /></button>
              <button type="button" className="open-btn" onClick={() => onOpenRun(record, item)}>Open <ArrowRight size={14} /></button>
            </div>
          </div>;
        })}
      </div>
    </div>;
  };

  return <div className="page cases-page" onClick={() => { if (menuId) setMenuId(null); if (filterOpen) setFilterOpen(false); }}>
    <div className="history-hero">
      <div className="hero-title-group">
        <span className="hero-badge" aria-hidden="true"><FolderOpen size={22} /></span>
        <div>
          <h1>Case History</h1>
          <p>Create, manage forensic case dossiers, and inspect every analysis run from one workspace.</p>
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

    <div className="ch-lens-bar">
      <div className="cases-seg-tabs ch-lens-tabs" role="tablist" aria-label="Case History view lens">
        <button type="button" role="tab" aria-selected={lens === 'cases'} className={`cases-seg-btn${lens === 'cases' ? ' active' : ''}`} onClick={() => setLens('cases')}>
          <FolderOpen size={14} aria-hidden="true" />
          <span>Cases</span>
          <span className="cases-tab-cnt">{records.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={lens === 'runs'} className={`cases-seg-btn${lens === 'runs' ? ' active' : ''}`} onClick={() => setLens('runs')}>
          <History size={14} aria-hidden="true" />
          <span>All Runs</span>
          <span className="cases-tab-cnt">{runs.length}</span>
        </button>
      </div>
    </div>

    {lens === 'cases' ? <>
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
          <label className="search cases-search ch-shared-search">
            <Search size={15} />
            <input ref={searchInputRef} placeholder="Find case, ID, or tag..." aria-label="Find a case" value={search} onChange={event => setSearch(event.target.value)} />
            <kbd>Ctrl + K</kbd>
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
            <select aria-label="Sort cases" value={sortBy} onChange={e => setSortBy(e.target.value as CaseSortBy)}>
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
            <button type="button" aria-label="List view" className={caseViewMode === 'list' ? 'active' : ''} onClick={() => setCaseViewMode('list')}><List size={15} /></button>
            <button type="button" aria-label="Grid view" className={caseViewMode === 'grid' ? 'active' : ''} onClick={() => setCaseViewMode('grid')}><LayoutGrid size={15} /></button>
          </div>
        </div>
      </div>

      <section className="panel history-table-card">
        {filteredCases.length ? (caseViewMode === 'list' ? (
          <div className="table-scroll">
            <table className="history-table cases-table">
              <thead>
                <tr>
                  <th>CASE / ID</th>
                  <th>CATEGORY</th>
                  <th>EVIDENCE</th>
                  <th>RUNS</th>
                  <th>PROGRESS</th>
                  <th>PRIORITY</th>
                  <th>LAST UPDATED</th>
                  <th className="col-actions"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {filteredCases.map(({ record, caseRuns, status, progress, priority, category, code }) => {
                  const thumbEv = record.evidence[0];
                  const mediaCounts = resolveCaseMediaCounts(record.evidence);
                  const mediaBadges = ([
                    ['image', mediaCounts.image, 'IMG'],
                    ['video', mediaCounts.video, 'VID'],
                    ['audio', mediaCounts.audio, 'AUD'],
                    ['document', mediaCounts.document, 'DOC'],
                  ] as const).filter(([, count]) => count > 0);
                  const isExpanded = expandedCaseIds.has(record.id) && caseRuns.length > 0;
                  return <Fragment key={record.id}>
                    <tr onClick={() => onOpenCase(record)}>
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
                      <td onClick={e => e.stopPropagation()}>
                        {caseRuns.length > 0 ? (
                          <button type="button" className={`ch-runs-toggle${isExpanded ? ' expanded' : ''}`} aria-expanded={isExpanded} aria-label={`${caseRuns.length} ${caseRuns.length === 1 ? 'run' : 'runs'} for ${record.title}`} onClick={() => toggleExpandCase(record.id)}>
                            <span>{caseRuns.length} {caseRuns.length === 1 ? 'run' : 'runs'}</span>
                            {isExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                          </button>
                        ) : (
                          <span className="ch-runs-empty">0 runs</span>
                        )}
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
                    </tr>
                    {isExpanded && (
                      <tr className="ch-inline-runs-row">
                        <td colSpan={8}>{renderInlineRunsDrawer(record, caseRuns)}</td>
                      </tr>
                    )}
                  </Fragment>;
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="cases-grid">
            {filteredCases.map(({ record, caseRuns, status, progress, priority, category, code }) => {
              const mediaCounts = resolveCaseMediaCounts(record.evidence);
              const mediaSummary = ([
                ['IMG', mediaCounts.image],
                ['VID', mediaCounts.video],
                ['AUD', mediaCounts.audio],
                ['DOC', mediaCounts.document],
              ] as const).filter(([, c]) => c > 0).map(([l, c]) => `${c} ${l}`).join(' · ');
              const isExpanded = expandedCaseIds.has(record.id) && caseRuns.length > 0;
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
                  <button type="button" className="case-name cases-row-btn" onClick={e => { e.stopPropagation(); onOpenCase(record); }}>
                    <b>{record.title}</b>
                  </button>
                  <small>{code} · {status === 'completed' ? 'Completed' : status === 'on_hold' ? 'On Hold' : 'Active'}</small>
                  {record.description && <p>{record.description}</p>}
                </div>
                <div className="cases-grid-mid">
                  {renderCategoryPill(category)}
                  <div className="cases-grid-actions" onClick={e => e.stopPropagation()}>
                    <span className="cases-ev-counts"><FileImage size={13} /><b>{record.evidence.length}</b>{mediaSummary ? <small>({mediaSummary})</small> : null}</span>
                    {caseRuns.length > 0 && (
                      <button type="button" className={`ch-runs-toggle${isExpanded ? ' expanded' : ''}`} aria-expanded={isExpanded} aria-label={`${caseRuns.length} ${caseRuns.length === 1 ? 'run' : 'runs'} for ${record.title}`} onClick={() => toggleExpandCase(record.id)}>
                        <span>{caseRuns.length} {caseRuns.length === 1 ? 'run' : 'runs'}</span>
                        {isExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                      </button>
                    )}
                  </div>
                </div>
                <div className="cases-prog-cell">
                  <div className="cases-prog-top">
                    <div className="progress-track"><span className={`progress-fill ${progress.complete ? 'fill-green' : 'fill-blue'}`} style={{ width: `${progress.pct}%` }} /></div>
                    <b>{progress.pct}%</b>
                  </div>
                  <small>{progress.label}</small>
                </div>
                {isExpanded && renderInlineRunsDrawer(record, caseRuns)}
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
    </> : <>
      <div className="kpi-grid">
        <KpiCard title="Total Analyses" value={runCounts.total} tone="blue" icon={<Layers size={20} />} points={buildSparkPoints(runs, () => true)} active={runFilter === 'all'} onClick={() => setRunFilter('all')} />
        <KpiCard title="Finished" value={runCounts.completed} tone="green" icon={<SquareCheck size={20} />} points={buildSparkPoints(runs, r => r.state === 'complete' || r.state === 'partial')} active={runFilter === 'finished' || runFilter === 'complete'} onClick={() => setRunFilter(runFilter === 'finished' ? 'all' : 'finished')} />
        <KpiCard title="In Progress" value={runCounts.active} tone="blue" icon={<Clock size={20} />} points={buildSparkPoints(runs, r => r.state === 'running')} active={runFilter === 'running'} onClick={() => setRunFilter(runFilter === 'running' ? 'all' : 'running')} />
        <KpiCard title="Cancelled" value={runCounts.cancelled} tone="rose" icon={<CircleX size={20} />} points={buildSparkPoints(runs, r => r.state === 'cancelled' || r.state === 'interrupted')} active={runFilter === 'cancelled'} onClick={() => setRunFilter(runFilter === 'cancelled' ? 'all' : 'cancelled')} />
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
            <select aria-label="Filter time range" value={timeFilter} onChange={event => setTimeFilter(event.target.value as RunTimeFilter)}>
              <option value="all">All Time</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
            <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
          </label>
          <label className="filter-pill">
            <Tag size={15} aria-hidden="true" />
            <select aria-label="Filter analysis type" value={typeFilter} onChange={event => setTypeFilter(event.target.value as RunTypeFilter)}>
              <option value="all">All Analysis Types</option>
              <option value="forensic">Forensic Analysis</option>
              <option value="quick">Quick Screening</option>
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
              <option value="finished">Finished (All)</option>
              <option value="complete">Finished</option>
              <option value="partial">Limited coverage</option>
              <option value="cancelled">Cancelled</option>
              <option value="interrupted">Interrupted</option>
            </select>
            <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
          </label>
          <div className="view-toggle" role="group" aria-label="View layout">
            <button type="button" className={runViewMode === 'grid' ? 'active' : ''} aria-label="Grid view" aria-pressed={runViewMode === 'grid'} onClick={() => setRunViewMode('grid')}><LayoutGrid size={16} /></button>
            <button type="button" className={runViewMode === 'list' ? 'active' : ''} aria-label="List view" aria-pressed={runViewMode === 'list'} onClick={() => setRunViewMode('list')}><List size={16} /></button>
          </div>
        </div>
      </div>

      {selectedRunIds.size > 0 && <div className="selection-bar">
        <span><b>{selectedRunIds.size}</b> {selectedRunIds.size === 1 ? 'analysis' : 'analyses'} selected</span>
        <div className="actions">
          <button type="button" className="secondary small" onClick={() => {
            const ids = filteredRuns.filter(r => selectedRunIds.has(r.id)).map(r => r.id).join('\n');
            if (ids) void navigator.clipboard.writeText(ids);
          }}><Copy size={13} /> Copy Run IDs</button>
          <button type="button" className="text-button" onClick={() => setSelectedRunIds(new Set())}>Clear selection</button>
        </div>
      </div>}

      {runViewMode === 'list' ? (
        <section className="panel history-table-card">
          {filteredRuns.length ? <div className="table-scroll">
            <table className="history-table">
              <thead>
                <tr>
                  <th className="col-check"><input type="checkbox" aria-label="Select all analysis runs" checked={allRunsSelected} onChange={toggleAllRuns} /></th>
                  <th>ANALYSIS RUN</th>
                  <th>TYPE</th>
                  <th>CHECKS</th>
                  <th>STATUS</th>
                  <th>PROGRESS</th>
                  <th>
                    <button type="button" className="sort-header" onClick={() => setRunSortDesc(v => !v)}>
                      <span>CREATED AT</span>
                      {runSortDesc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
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
                  const runType = classifyRunType(item, record);
                  const progress = runProgress(item);
                  const isSelected = selectedRunIds.has(item.id);
                  return <tr key={item.id} className={isSelected ? 'selected-row' : ''}>
                    <td className="col-check"><input type="checkbox" aria-label={`Select ${record?.title || short(item.caseId)}`} checked={isSelected} onChange={() => toggleOneRun(item.id)} /></td>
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
                        {item.state === 'running' && <button type="button" className="secondary small" onClick={() => onCancelRun(item)}>Cancel</button>}
                        <button type="button" className="open-btn" disabled={!record} onClick={() => record && onOpenRun(record, item)}>Open <ArrowRight size={14} /></button>
                        <div className="row-menu-wrap">
                          <button type="button" className="icon ghost row-more" aria-label="More actions" onClick={event => { event.stopPropagation(); setMenuRunId(menuRunId === item.id ? null : item.id); }}><EllipsisVertical size={16} /></button>
                          {menuRunId === item.id && <div className="row-menu" role="menu" onClick={event => event.stopPropagation()}>
                            <button type="button" role="menuitem" disabled={!record} onClick={() => { setMenuRunId(null); if (record) onOpenRun(record, item); }}>Open in Workbench</button>
                            <button type="button" role="menuitem" onClick={() => { void navigator.clipboard.writeText(item.id); setMenuRunId(null); }}>Copy Run ID</button>
                            {item.state === 'running' && <button type="button" role="menuitem" onClick={() => { setMenuRunId(null); onCancelRun(item); }}>Cancel Run</button>}
                          </div>}
                        </div>
                      </div>
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div> : <div className="empty-list"><div className="empty-icon"><History size={28} /></div><h3>No matching analysis runs</h3><p>Adjust your search or filters, or run a new analysis from Quick Analysis or Case History.</p></div>}
        </section>
      ) : (
        <section className="history-grid">
          {filteredRuns.length ? filteredRuns.map(item => {
            const record = records.find(entry => entry.id === item.caseId);
            const done = item.tasks.filter(task => !['queued', 'running'].includes(task.state)).length;
            const primaryEvidence = record?.evidence.find(e => e.id === item.tasks[0]?.evidenceId) || record?.evidence.find(e => e.role === 'questioned') || record?.evidence[0];
            const runType = classifyRunType(item, record);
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
                  {item.state === 'running' && <button type="button" className="secondary small" onClick={() => onCancelRun(item)}>Cancel</button>}
                  <button type="button" className="open-btn" disabled={!record} onClick={() => record && onOpenRun(record, item)}>Open <ArrowRight size={14} /></button>
                </div>
              </div>
            </article>;
          }) : <div className="panel empty-list"><div className="empty-icon"><History size={28} /></div><h3>No matching analysis runs</h3><p>Adjust your search or filters, or run a new analysis from Quick Analysis or Case History.</p></div>}
        </section>
      )}
    </>}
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
  live: 'Live Analysis',
  integrations: 'Integrations',
  evidence: 'Evidence Inventory',
  cases: 'Case History',
  'case-reports-list': 'Case Reports',
  'new-case': 'New Case',
  workbench: 'Forensic Workbench',
  'case-report': 'Case Examination Report',
  quick: 'Quick Analysis',
  'quick-reports': 'Quick Reports',
  settings: 'Settings',
};

function App() {
  const [screen, setScreen] = useState<'dashboard' | 'live' | 'integrations' | 'evidence' | 'cases' | 'case-reports-list' | 'new-case' | 'workbench' | 'case-report' | 'settings' | 'quick' | 'quick-reports'>('dashboard');
  const [caseHistoryLens, setCaseHistoryLens] = useState<'cases' | 'runs'>('cases');
  const [createdBanner, setCreatedBanner] = useState(false);
  const [reportsOpen, setReportsOpen] = useState(true);
  const [preferredTab, setPreferredTab] = useState<CaseTab>('overview');
  const [topPopover, setTopPopover] = useState<'notifications' | 'profile' | null>(null);
  const [records, setRecords] = useState<CaseRecord[]>([]);
  const [caseRecord, setCase] = useState<CaseRecord>();
  const [evidenceId, setEvidence] = useState('');
  const [referenceId, setReference] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState('');
  const [taskId, setTask] = useState('');
  const [initialArtifactId, setInitialArtifactId] = useState('');
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [planEvidenceIds, setPlanEvidenceIds] = useState<string[]>([]);
  const [layer, setLayer] = useState('Original');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean }>();
  const [dialog, setDialog] = useState<'export' | 'help' | 'legacy'>();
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
  const [credentialInspection, setCredentialInspection] = useState<{ name: string; result: SidecarCheck['result'] }>();
  const [sidecars, setSidecars] = useState<SidecarCheck[]>([]);
  const [meetingState, setMeetingState] = useState<MeetingMonitorState>(DEFAULT_MEETING_STATE);
  const [meetingPortInput, setMeetingPortInput] = useState('47832');
  const [meetingTokenReveal, setMeetingTokenReveal] = useState<string | null>(null);
  const prevMeetingPortRef = useRef(47832);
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
    const [next, readiness, keys, meeting] = await Promise.all([api.settings(), api.ready(), api.configuredKeys(), api.meetingState()]);
    setSettings(next); setProfiles(readiness); setConfiguredKeys(keys);
    setMeetingState(meeting);
    prevMeetingPortRef.current = meeting.port;
    setMeetingPortInput(String(meeting.port));
  };
  async function openCase(record: CaseRecord, target: 'workbench' | 'quick' | 'case-report' = 'workbench', preferred?: string, justCreated = false, initialTab: CaseTab = 'overview') {
    setPrepared(undefined); setSourceResults([]); setCreatedBanner(justCreated); setPreferredTab(initialTab);
    setCase(record); setSelectedCase(record.id);
    const questionedItems = record.evidence.filter(item => item.role === 'questioned');
    const knownRun = (preferred ? runs.find(r => r.id === preferred) : undefined) || runs.find(r => r.caseId === record.id);
    const runEvidenceId = knownRun?.tasks.find(t => questionedItems.some(q => q.id === t.evidenceId))?.evidenceId;
    const runRefId = knownRun?.tasks.find(t => t.check === 'compare' && t.referenceId)?.referenceId || knownRun?.imageReferenceId || '';
    const validRefId = runRefId && record.evidence.some(e => e.id === runRefId && e.role === 'reference') ? runRefId : '';
    setEvidence(runEvidenceId || questionedItems[0]?.id || record.evidence[0]?.id || '');
    setPlanEvidenceIds(questionedItems.map(item => item.id));
    setReference(validRefId); setLayer('Original'); setTask(''); setInitialArtifactId(''); setRunId(preferred || ''); setScreen(target);
    const history = await api.runs(record.id);
    const activeRun = (preferred ? history.find(r => r.id === preferred) : undefined) || history[0];
    if (activeRun) {
      const histEvId = activeRun.tasks.find(t => questionedItems.some(q => q.id === t.evidenceId))?.evidenceId;
      if (histEvId && !runEvidenceId) setEvidence(histEvId);
      const histRefId = activeRun.tasks.find(t => t.check === 'compare' && t.referenceId)?.referenceId || activeRun.imageReferenceId || '';
      if (histRefId && !validRefId && record.evidence.some(e => e.id === histRefId && e.role === 'reference')) setReference(histRefId);
    }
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
    const stopMeeting = api.onMeetingState(next => {
      setMeetingState(next);
      if (next.port !== prevMeetingPortRef.current) {
        prevMeetingPortRef.current = next.port;
        setMeetingPortInput(String(next.port));
      }
    });
    void Promise.all([refresh(), config(), api.handoff().then(event => event && transfer(event))]).catch(errorMessage);
    return () => { stopRun(); stopHandoff(); stopMeeting(); };
  }, []);
  useEffect(() => {
    if (screen !== 'integrations') setMeetingTokenReveal(null);
  }, [screen]);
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
    if (caseRecord && evidenceId && (screen === 'workbench' || screen === 'case-report' || screen === 'quick')) void Promise.all([api.listSearches(caseRecord.id, evidenceId), api.sidecarChecks(caseRecord.id, evidenceId)]).then(([items, checks]) => { if (current) { setSourceResults(items); setSidecars(checks); } }).catch(errorMessage);
    return () => { current = false; };
  }, [caseRecord?.id, evidenceId, screen]);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setMessage(undefined);
    try { await action(); } catch (error) { errorMessage(error); } finally { setBusy(false); }
  }
  const history = runs.filter(item => item.caseId === caseRecord?.id && (screen !== 'quick' || item.mode === 'quick' || item.id === runId));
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
  const runningRuns = runs.filter(item => item.state === 'running');
  const running = runningRuns[0];
  const meetingLive = meetingState.status === 'connected' || meetingState.activeTargets.length > 0;
  const liveActive = runningRuns.length > 0 || meetingLive;
  const liveTitle = liveActive
    ? [
        runningRuns.length > 0 ? `${runningRuns.length} analysis ${runningRuns.length === 1 ? 'run' : 'runs'} active` : '',
        meetingLive ? `Meeting monitor connected (${meetingState.activeTargets.length} ${meetingState.activeTargets.length === 1 ? 'target' : 'targets'})` : '',
      ].filter(Boolean).join(' · ')
    : 'Live Analysis';
  const quickRuns = runs.filter(item => item.mode === 'quick');
  const caseRuns = runs.filter(item => item.mode === 'case');
  const finished = run?.tasks.filter(item => !['queued', 'running'].includes(item.state)).length || 0;
  const visibleRuns = runs.filter(item => {
    if (screen === 'live') return item.state === 'running';
    const name = records.find(entry => entry.id === item.caseId)?.title || '';
    return (runFilter === 'all' || item.state === runFilter) && (name + ' ' + item.id + ' ' + item.mode).toLowerCase().includes(search.toLowerCase());
  });
  const close = () => setDialog(undefined);
  const newCase = () => { setScreen('new-case'); };
  const goCases = () => { setCaseHistoryLens('cases'); setScreen('cases'); void refresh().catch(errorMessage); };
  const goRunHistory = (nextRunFilter = 'all') => { setRunFilter(nextRunFilter); setCaseHistoryLens('runs'); setScreen('cases'); void refresh().catch(errorMessage); };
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
      <button className="logo-button" aria-label="KalDrishti cases" onClick={goCases}>
        <RailEyeMark />
        <span className="rail-divider" aria-hidden="true" />
        <span className="rail-brand">KalDrishti<small>Digital Forensics Platform</small></span>
      </button>
      <nav>
        <div className="rail-group"><span>WORKSPACE</span></div>
        <button className={screen === 'dashboard' ? 'nav active' : 'nav'} onClick={() => { setScreen('dashboard'); void refresh().catch(errorMessage); }}><LayoutGrid size={17} strokeWidth={1.9} /><span>Dashboard</span></button>

        <div className="rail-group"><span>ANALYSIS</span></div>
        <button type="button" className={screen === 'new-case' ? 'nav nav-highlight active' : 'nav nav-highlight'} onClick={newCase}><Plus size={17} strokeWidth={1.9} /><span>New Analysis</span></button>
        <button className={`${screen === 'live' ? 'nav active' : 'nav'}${liveActive ? ' nav-live-active' : ''}`} onClick={() => { setScreen('live'); void refresh().catch(errorMessage); }} aria-label="Live Analysis" title={liveTitle}><Radio size={17} strokeWidth={1.9} /><span>Live Analysis</span>{liveActive && <span className="nav-live-pill" aria-hidden="true"><span className="nav-live-dot" /><span className="nav-live-label">LIVE</span></span>}</button>
        <button className={screen === 'quick' ? 'nav nav-highlight active' : 'nav nav-highlight'} onClick={() => { setScreen('quick'); setCase(undefined); setEvidence(''); }} aria-label="Quick analysis"><Zap size={17} strokeWidth={1.9} /><span>Quick Analysis</span></button>

        <div className="rail-group"><span>INVESTIGATION</span></div>
        <button className={screen === 'cases' || screen === 'workbench' || screen === 'case-report' ? 'nav active' : 'nav'} onClick={goCases} title="Case History"><FolderOpen size={17} strokeWidth={1.9} /><span>Case History</span></button>
        <button className={screen === 'evidence' ? 'nav active' : 'nav'} onClick={() => { setScreen('evidence'); void refresh().catch(errorMessage); }}><Database size={17} strokeWidth={1.9} /><span>Evidence</span></button>
        <button type="button" className={screen === 'case-reports-list' || screen === 'quick-reports' ? 'nav nav-parent active-parent' : 'nav nav-parent'} aria-expanded={reportsOpen} onClick={() => setReportsOpen(open => !open)}><FileText size={17} strokeWidth={1.9} /><span>Reports</span></button>
        {reportsOpen && (
          <div className="nav-tree">
            <button type="button" className={screen === 'case-reports-list' ? 'nav nav-tree-item active' : 'nav nav-tree-item'} onClick={() => { setReportsOpen(true); setScreen('case-reports-list'); void refresh().catch(errorMessage); }}><FileText size={15} strokeWidth={1.85} /><span>Case Reports</span>{caseRuns.length > 0 && <span className="nav-badge">{caseRuns.length}</span>}</button>
            <button type="button" className={screen === 'quick-reports' ? 'nav nav-tree-item active' : 'nav nav-tree-item'} onClick={() => { setReportsOpen(true); setScreen('quick-reports'); void refresh().catch(errorMessage); }}><FileText size={15} strokeWidth={1.85} /><span>Quick Reports</span>{quickRuns.length > 0 && <span className="nav-badge">{quickRuns.length}</span>}</button>
          </div>
        )}

        <div className="rail-group"><span>MANAGEMENT</span></div>
        <button className={screen === 'integrations' ? 'nav active' : 'nav'} onClick={() => { setScreen('integrations'); void config().catch(errorMessage); }}><Plug size={17} strokeWidth={1.9} /><span>Integrations</span></button>
        <button className={screen === 'settings' ? 'nav active' : 'nav'} onClick={() => { setScreen('settings'); void config().catch(errorMessage); }} title="Settings"><SettingsIcon size={17} strokeWidth={1.9} /><span>Settings</span></button>
      </nav>
      <div className="rail-end">
        <button className="nav" title="Help & Support" onClick={() => setDialog('help')}><CircleHelp size={17} strokeWidth={1.9} /><span>Help &amp; Support</span></button>
      </div>
    </aside>
    <main id="main-content" onClick={() => topPopover && setTopPopover(null)}>
      <header className="topbar">
        <div className="breadcrumbs" aria-label="Breadcrumb">
          <button type="button" className="crumb-btn" onClick={() => { setScreen('dashboard'); void refresh().catch(errorMessage); }}>KalDrishti</button>
          <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
          <span className="top-context">Evidence Workstation</span>
          <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
          {screen === 'quick-reports' ? <>
            <button type="button" className="crumb-btn" onClick={() => { setScreen('quick'); }}>Quick Analysis</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">Quick Reports</strong>
          </> : screen === 'case-report' && run?.mode === 'quick' ? <>
            <button type="button" className="crumb-btn" onClick={() => { setScreen('quick'); }}>Quick Analysis</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">Quick Screening Report</strong>
          </> : screen === 'new-case' ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Case History</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">New Case</strong>
          </> : screen === 'case-reports-list' ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Case History</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">Case Reports</strong>
          </> : screen === 'workbench' && caseRecord ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Case History</button>
            <ChevronRight size={14} className="crumb-sep" aria-hidden="true" />
            <strong className="crumb-current">{caseRecord.code || caseRecord.title}</strong>
          </> : screen === 'case-report' && caseRecord ? <>
            <button type="button" className="crumb-btn" onClick={goCases}>Case History</button>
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
              <div className="top-popover-head"><b>Recent Activity</b><button type="button" className="text-button" onClick={() => { setTopPopover(null); goRunHistory(); }}>View all</button></div>
              {runs.length ? runs.slice(0, 4).map(item => {
                const record = records.find(entry => entry.id === item.caseId);
                return <button type="button" key={item.id} className="top-popover-row" disabled={!record} onClick={() => { setTopPopover(null); if (record) void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id, false, item.state === 'running' ? 'analysis' : 'findings')); }}>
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
        onOpenRun={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id, false, item.state === 'running' ? 'analysis' : 'findings'))}
        onNavigate={target => {
          if (target === 'runs') { goRunHistory('all'); return; }
          if (target === 'runs-finished') { goRunHistory('finished'); return; }
          if (target === 'cases') { goCases(); return; }
          setScreen(target);
          void refresh().catch(errorMessage);
        }}
        onExportLatest={(record, item) => void perform(async () => { await openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id, false, 'findings'); setInclude(false); setDialog('export'); })}
        onOpenLegacy={() => void perform(async () => { const report = await api.openLegacy(); if (report) { setLegacy(report); setDialog('legacy'); } })}
      />}
      {screen === 'live' && <LiveView
        runs={visibleRuns}
        records={records}
        settings={settings}
        onOpen={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id, false, item.state === 'running' ? 'analysis' : 'findings'))}
        onCancel={item => void perform(async () => { await api.cancel(item.caseId, item.id); })}
        onQuick={() => void perform(launchQuick)}
        onCases={goCases}
        onSavedAlert={refresh}
        onNotify={setMessage}
        onOpenIntegrations={() => { setScreen('integrations'); void config().catch(errorMessage); }}
      />}
      {screen === 'evidence' && <EvidenceView
        records={records}
        search={search}
        setSearch={setSearch}
        onSelectEvidence={(record, item) => void perform(async () => {
          await openCase(record, 'workbench', undefined, false, 'evidence');
          if (item.role === 'reference') {
            setReference(item.id);
          } else {
            setEvidence(item.id);
          }
        })}
      />}
      {screen === 'cases' && <CaseHistoryView
        records={records}
        runs={runs}
        lens={caseHistoryLens}
        setLens={setCaseHistoryLens}
        search={search}
        setSearch={setSearch}
        runFilter={runFilter}
        setRunFilter={setRunFilter}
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
        onOpenRun={(record, item) => void perform(() => openCase(record, item.mode === 'quick' ? 'quick' : 'workbench', item.id, false, item.state === 'running' ? 'analysis' : 'findings'))}
        onCancelRun={item => void perform(async () => { await api.cancel(item.caseId, item.id); })}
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
        setTaskId={id => { setTask(id); setInitialArtifactId(''); }}
        initialArtifactId={initialArtifactId}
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
        onStartRun={(evidenceIds, options, overrideReferenceId) => perform(async () => {
          const targetRefId = overrideReferenceId ?? (referenceId || undefined);
          if (overrideReferenceId && overrideReferenceId !== referenceId) setReference(overrideReferenceId);
          const next = await api.start(caseRecord.id, targetRefId, evidenceIds, { ...options, previousRunId: run?.mode === 'quick' ? run.id : run?.imageOptions?.previousRunId });
          remember(next);
          setRunId(next.id);
          setTask('');
          setInitialArtifactId('');
        })}
        onCancelRun={(cId, rId) => perform(async () => { await api.cancel(cId, rId); })}
        onResumeRun={(cId, rId) => perform(async () => { remember(await api.resume(cId, rId)); })}
        onExportDialog={() => { setInclude(false); setDialog('export'); }}
        onOpenFullReport={runItem => {
          setRunId(runItem.id);
          setScreen('case-report');
        }}
        onOpenLegacyRun={() => void perform(async () => { const report = await api.openLegacy(); if (report) { setLegacy(report); setDialog('legacy'); } })}
        onReviewTask={(tId, note) => perform(async () => { if (run) remember(await api.review(caseRecord.id, run.id, tId, note)); })}
        onRunUpdated={remember}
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
          sidecars={sidecars}
          sourceResults={sourceResults}
          busy={busy}
          onBackToFindings={() => {
            if (run?.mode === 'quick') {
              setScreen('quick');
            } else {
              setPreferredTab('findings');
              setScreen('workbench');
            }
          }}
          onInspectEvidence={(evId, tId, artId) => {
            const targetEv = caseRecord.evidence.find(item => item.id === evId);
            if (targetEv?.role === 'reference') {
              const questionedItem = caseRecord.evidence.find(item => item.role === 'questioned');
              setReference(evId);
              if (questionedItem) setEvidence(questionedItem.id);
              const matchedCompare = run?.tasks.find(t => t.check === 'compare' && t.referenceId === evId && (!questionedItem || t.evidenceId === questionedItem.id));
              setTask(tId || matchedCompare?.id || '');
              setInitialArtifactId(artId || '');
              if (run?.mode === 'quick') {
                setScreen('quick');
              } else {
                setPreferredTab(questionedItem ? 'findings' : 'evidence');
                setScreen('workbench');
              }
              return;
            }
            setEvidence(evId);
            setTask(tId || '');
            setInitialArtifactId(artId || '');
            if (run?.mode === 'quick') {
              setScreen('quick');
            } else {
              setPreferredTab('findings');
              setScreen('workbench');
            }
          }}
          onRunUpdated={remember}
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
          onNotify={(text, bad) => setMessage({ text, bad })}
        />;
      })()}
      {screen === 'quick' && <ExaminationWorkspaceView
        api={api}
        caseRecord={caseRecord}
        run={run}
        evidence={evidence}
        tasks={tasks}
        references={references}
        reference={reference}
        setReferenceId={setReference}
        active={active}
        credential={credential}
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
        running={!!running}
        quickRuns={quickRuns}
        records={records}
        initialArtifactId={initialArtifactId}
        onChooseFile={() => void perform(async () => { await launchQuick(); })}
        onRerun={() => void perform(async () => {
          if (caseRecord && run && run.tasks.some(t => ['cancelled', 'failed', 'interrupted'].includes(t.state))) {
            remember(await api.resume(caseRecord.id, run.id));
          } else {
            await launchQuick();
          }
        })}
        onCancel={() => { if (caseRecord && run) void perform(async () => { await api.cancel(caseRecord.id, run.id); }); }}
        onOpenCase={() => { if (caseRecord && run) void perform(() => openCase(caseRecord, 'workbench', run.id, false, evidence && (evidence.mediaKind === 'audio' || evidence.mediaKind === 'image' || /^(jpe?g|png|webp)$/i.test(evidence.format)) ? 'findings' : 'overview')); }}
        onOpenReport={(record, item) => {
          void perform(() => openCase(record, 'case-report', item.id));
        }}
        onExport={() => { setInclude(false); setDialog('export'); }}
        onSelectTask={task => { chooseFinding(task); setInitialArtifactId(''); }}
        onRunUpdated={remember}
        onAddReference={() => add('reference')}
        onAnalyzeWithReference={refId => void perform(async () => {
          if (!caseRecord || !evidence) return;
          const targetRefId = refId || referenceId || undefined;
          if (targetRefId && targetRefId !== referenceId) setReference(targetRefId);
          const next = await api.start(caseRecord.id, targetRefId, [evidence.id], { previousRunId: run?.id });
          remember(next);
          setRunId(next.id);
          setTask('');
          setInitialArtifactId('');
        })}
        onValidateSidecar={() => perform(async () => {
          if (!caseRecord || !evidence) return;
          const check = await api.validateSidecar(caseRecord.id, evidence.id);
          if (check && selectionRef.current.caseId === caseRecord.id && selectionRef.current.evidenceId === evidence.id) setSidecars(items => [check, ...items]);
        })}
        onPrepareSearch={(kind, options) => perform(async () => {
          if (!caseRecord || !evidence) return;
          setPrepared(await api.prepareSearch(caseRecord.id, evidence.id, kind, kind === 'image' ? '' : query, options));
        })}
        onSubmitSearch={id => perform(async () => {
          const res = await api.submitSearch(id);
          setPrepared(undefined);
          if (selectionRef.current.caseId === caseRecord?.id) setSourceResults(items => [res, ...items]);
        })}
        onCancelSearch={async id => { void api.cancelSearch(id).catch(errorMessage); setPrepared(undefined); }}
        onOpenSource={url => perform(() => api.openSource(url))}
        onAddManualSource={() => perform(async () => {
          if (!caseRecord || !evidence) return;
          const res = await api.addSource(caseRecord.id, evidence.id, manualUrl, manualNote);
          setSourceResults(items => [res, ...items]);
          setManualUrl('');
          setManualNote('');
        })}
        onLinkSource={(sId, url) => perform(async () => {
          if (!caseRecord || !evidence) return;
          const comparison = run?.tasks.find(task => task.check === 'compare' && task.evidenceId === evidence.id && task.referenceId === referenceId && task.state === 'completed');
          const updated = await api.linkSource(caseRecord.id, evidence.id, sId, url, referenceId, comparison?.id);
          setSourceResults(items => items.map(item => item.id === updated.id ? updated : item));
        })}
        onOpenQuickResult={(record, item) => void perform(async () => { await openCase(record, 'quick', item.id); })}
        onViewAllReports={() => { setScreen('quick-reports'); void refresh().catch(errorMessage); }}
        onNotify={setMessage}
      />}
      {screen === 'case-reports-list' && <CaseReportsView
        runs={caseRuns}
        records={records}
        busy={busy}
        running={!!running}
        onNewCase={newCase}
        onOpenFindings={(record, item) => void perform(() => openCase(record, 'workbench', item.id, false, 'findings'))}
        onViewReport={(record, item) => { void perform(() => openCase(record, 'case-report', item.id)); }}
      />}
      {screen === 'quick-reports' && <QuickReportsView
        runs={runs}
        records={records}
        busy={busy}
        running={!!running}
        onNewQuick={() => void perform(async () => { await launchQuick(); })}
        onOpenResult={(record, item) => void perform(async () => { await openCase(record, 'quick', item.id); })}
        onViewReport={(record, item) => { void perform(() => openCase(record, 'case-report', item.id)); }}
      />}
      {(screen === 'settings' || screen === 'integrations') && <div className="page secondary-page">
        <div className="page-heading"><div><h1>{screen === 'integrations' ? 'Integrations' : 'Settings'}</h1><p>Manage local runtimes and model availability.</p></div></div>
        <section className="panel settings-card"><h2>Analysis runtime</h2>
          <div className="setting-row"><div><b>Python</b><p>{settings?.python || 'Loading runtime…'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('python'); await config(); })}>Choose executable</button></div>
          <div className="setting-row"><div><b>Prefer GPU</b><p>Use CUDA when this model and runtime support it.</p></div><input type="checkbox" aria-label="Prefer GPU" disabled={busy || !!running} checked={!!settings?.useGpu} onChange={event => { const checked = event.target.checked; void perform(async () => setSettings(await api.setGpu(checked))); }} /></div>
          <div className="setting-row"><div><b>Workspace storage</b><p>{settings?.storage}</p></div></div>
        </section>
        <section className="panel settings-card"><h2>Model library</h2><p>{profiles.filter(p => p.available).length} of {profiles.length} local analysis profiles present. Quick screening uses Smaug + SwinV2 for images and Pella v2 for speech. Forensic Analysis runs the applicable checks.</p><div className="setting-row"><div><b>Manifest</b><p>{settings?.packPath || 'No library configured'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('pack'); await config(); })}>Choose manifest</button></div>
          <div className="model-inventory">{profiles.map(profile => <div className="setting-row" key={profile.check}><div><b>{profile.name}</b><p>{techniques[profile.check].scope} · {techniques[profile.check].method}</p>{profile.reason && <p>{profile.reason}</p>}</div><span className={'status ' + (profile.available ? 'status-completed' : 'status-unavailable')}><i />{profile.available ? 'Files present' : 'Unavailable'}</span></div>)}</div>
          <h3>Combined techniques</h3><div className="setting-row"><div><b>W4 · Smaug + SwinV2</b><p>Quick and forensic. Weighted synthetic-image screening using both model outputs.</p></div></div>
          <div className="setting-row"><div><b>W1 · Forensic / semantic cross-check</b><p>Forensic. Combines SwinV2, Detectra, Community Forensics and dima806 ViT.</p></div></div>
          <div className="setting-row"><div><b>Physical and robustness diagnostics</b><p>Forensic. SwinV2 JPEG-75 sensitivity, local residual, 2D spectrum and JPEG recompression maps.</p></div></div>
        </section>
        {screen === 'integrations' && <><section className="panel settings-card"><h2>Content Credentials</h2><div className="setting-row"><div><b>Trust anchors</b><p>{settings?.trustAnchors || 'Official C2PA and separately labeled legacy trust lists'}</p></div><button className="secondary small" disabled={busy || !!running} onClick={() => void perform(async () => { await api.choose('trust'); await config(); })}>Choose PEM file</button></div><p>Inspect original media or pair it with a local .c2pa sidecar. Offline verification reports the file binding, signer trust, and attribution separately.</p>
          <div className="actions">
            <button type="button" className="primary small" disabled={busy} onClick={() => void perform(async () => {
              const result = await api.inspectCredentialsFile(false);
              if (result) setCredentialInspection(result);
            })}>Inspect file credentials</button>
            <button type="button" className="secondary small" disabled={busy} onClick={() => void perform(async () => {
              const result = await api.inspectCredentialsFile(true);
              if (result) setCredentialInspection(result);
            })}>Inspect file with sidecar</button>
          </div>
          {credentialInspection && <section className="credential-details" aria-label="File credential result">
            <h3>{credentialInspection.name}</h3><p>{credentialInspection.result.summary}</p>
            <CredentialDetails value={credentialInspection.result} />
          </section>}
        </section><section className="panel settings-card"><h2>Online search providers</h2><p>Provider keys are stored using Windows secure storage and never leave the main process.</p><div className="setting-row"><label>Provider <select value={provider} onChange={event => setProvider(event.target.value as SearchProvider)}><option value="serper">Serper · Web &amp; News (Primary){configuredKeys.serper ? ' · Configured' : ''}</option><option value="brave">Brave Search · Web{configuredKeys.brave ? ' · Configured' : ''}</option><option value="google">Google Cloud Vision · Image{configuredKeys.google ? ' · Configured' : ''}</option></select></label><input type="password" aria-label="Provider API key" placeholder="API key" value={providerKey} onChange={event => setProviderKey(event.target.value)} /><button className="secondary small" disabled={!providerKey || busy} onClick={() => void perform(async () => { await api.saveKey(provider, providerKey); setProviderKey(''); await config(); setMessage({ text: 'Provider key saved securely.' }); })}>Save key</button></div><p>Configured: Serper ({configuredKeys.serper ? 'Saved' : 'Not set'}) · Brave ({configuredKeys.brave ? 'Saved' : 'Not set'}) · Google Vision ({configuredKeys.google ? 'Saved' : 'Not set'}). Requests are sent only after you review and submit them in a case.</p></section>
        {(() => {
          const parsedPort = Number(meetingPortInput);
          const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
          const bridgeEnabled = Boolean(meetingState.config?.enabled ?? meetingState.status !== 'stopped');
          const sensitivityValue: MeetingSensitivity = meetingState.config?.sensitivity || meetingState.sensitivity || 'balanced';
          const defaultCaseValue = meetingState.config?.defaultCaseId || '';
          const badgeLabel = formatMeetingBridgeBadge(meetingState);
          return <section className="panel settings-card" aria-label="Browser Meeting Monitor">
            <div className="meeting-settings-head">
              <h2>Browser Meeting Monitor</h2>
              <span className={`meeting-bridge-badge status-${meetingState.status}`}>{badgeLabel}</span>
            </div>
            <p>Connect the local Chromium browser extension over loopback WebSocket (<code>127.0.0.1</code>) for real-time meeting video triage without background recording.</p>

            <div className="setting-row">
              <div>
                <b>Enable local bridge</b>
                <p>Disabled by default. Binds only to 127.0.0.1 using bearer-token authentication.</p>
              </div>
              <input
                type="checkbox"
                aria-label="Enable Browser Meeting Monitor"
                disabled={busy}
                checked={bridgeEnabled}
                onChange={event => {
                  const enabled = event.target.checked;
                  if (enabled && !portValid) {
                    setMessage({ text: 'Meeting bridge port must be an integer between 1024 and 65535.', bad: true });
                    return;
                  }
                  void perform(async () => {
                    const res = await api.setMeetingBridge(enabled, enabled ? parsedPort : undefined);
                    setMeetingState(res.state);
                    setMeetingPortInput(String(res.state.port));
                    setMeetingTokenReveal(enabled && res.token ? res.token : null);
                  });
                }}
              />
            </div>

            <div className="setting-row">
              <div>
                <b>Loopback port (1024–65535)</b>
                <p>Default port 47832. Changing the port restarts the active bridge if running.</p>
              </div>
              <div className="meeting-port-controls">
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  step={1}
                  aria-label="Meeting bridge port"
                  value={meetingPortInput}
                  disabled={busy}
                  onChange={event => setMeetingPortInput(event.target.value)}
                />
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy || !portValid || parsedPort === meetingState.port}
                  onClick={() => void perform(async () => {
                    await api.setMeetingConfig({ port: parsedPort });
                    const next = await api.meetingState();
                    setMeetingState(next);
                    setMeetingPortInput(String(next.port));
                    setMessage({ text: `Meeting bridge port set to ${next.port}.` });
                  })}
                >Apply port</button>
              </div>
            </div>

            <div className="setting-row">
              <div>
                <b>Active monitored targets</b>
                <p>{meetingState.activeTargets.length > 0 ? meetingState.activeTargets.map(t => `${t.participantLabel} (${meetingPlatformLabel(t.platform)})`).join(' · ') : 'No browser video tiles connected.'}</p>
              </div>
              <span className="count">{meetingState.activeTargets.length} / 3</span>
            </div>

            <div className="setting-row">
              <div>
                <b>Triage sensitivity</b>
                <p>Adjusts alert thresholds and smoothing windows for live meeting frames.</p>
              </div>
              <select
                aria-label="Meeting triage sensitivity"
                disabled={busy}
                value={sensitivityValue}
                onChange={event => {
                  const nextSensitivity = event.target.value as MeetingSensitivity;
                  void perform(async () => {
                    await api.setMeetingConfig({ sensitivity: nextSensitivity });
                    setMeetingState(await api.meetingState());
                  });
                }}
              >
                <option value="conservative">Conservative</option>
                <option value="balanced">Balanced</option>
                <option value="strict">Strict</option>
              </select>
            </div>

            <div className="setting-row">
              <div>
                <b>Default case (optional)</b>
                <p>Pre-selects a destination case when saving meeting alert frames.</p>
              </div>
              <select
                aria-label="Default case for saved meeting alerts"
                disabled={busy}
                value={defaultCaseValue}
                onChange={event => {
                  const nextCaseId = event.target.value;
                  void perform(async () => {
                    await api.setMeetingConfig({ defaultCaseId: nextCaseId || '' });
                    setMeetingState(await api.meetingState());
                  });
                }}
              >
                <option value="">Select per alert (none)</option>
                {records.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </div>

            <div className="setting-row">
              <div>
                <b>Execution provider</b>
                <p>Active worker provider: <code>{meetingState.status === 'stopped' ? 'Stopped' : meetingState.provider || 'Stopped'}</code></p>
                {meetingState.degraded && (
                  <p className="meeting-degraded-text">Degraded mode active: GPU execution provider unavailable; running on CPU fallback.</p>
                )}
                {meetingState.note && <p className="meeting-note-text">{meetingState.note}</p>}
              </div>
              <span className={`qa-pill tone-${meetingState.degraded ? 'amber' : meetingState.status === 'stopped' ? 'slate' : 'green'}`}>
                {meetingState.status === 'stopped' ? 'Stopped' : meetingState.degraded ? 'CPU Fallback' : meetingState.provider || 'Stopped'}
              </span>
            </div>

            <div className="setting-row">
              <div>
                <b>Extension pairing token</b>
                <p>{meetingState.hasToken ? 'An encrypted pairing token is stored in Windows secure storage.' : 'No pairing token configured yet.'}</p>
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="primary small"
                  disabled={busy}
                  onClick={() => void perform(async () => {
                    const res = await api.rotateMeetingToken();
                    setMeetingState(res.state);
                    setMeetingTokenReveal(res.token);
                  })}
                >Generate / Rotate Token</button>
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy || (!meetingState.hasToken && meetingState.status === 'stopped')}
                  onClick={() => void perform(async () => {
                    const next = await api.revokeMeetingBridge();
                    setMeetingTokenReveal(null);
                    setMeetingState(next);
                    setMessage({ text: 'Extension pairing revoked and bridge stopped.' });
                  })}
                >Revoke Extension</button>
              </div>
            </div>

            {meetingTokenReveal && (
              <div className="meeting-token-banner" role="status" aria-label="One-time pairing token">
                <div>
                  <b>One-time pairing token</b>
                  <p>Copy this token into the browser extension now. It will be cleared from view once copied or dismissed.</p>
                  <code>{meetingTokenReveal}</code>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="primary small"
                    onClick={() => void (async () => {
                      if (!navigator.clipboard?.writeText) {
                        setMessage({ text: 'Clipboard unavailable; copy the pairing token manually from the banner.', bad: true });
                        return;
                      }
                      try {
                        await navigator.clipboard.writeText(meetingTokenReveal);
                        setMeetingTokenReveal(null);
                        setMessage({ text: 'Pairing token copied to clipboard.' });
                      } catch {
                        setMessage({ text: 'Could not write to clipboard; copy the pairing token manually from the banner.', bad: true });
                      }
                    })()}
                  ><Copy size={14} aria-hidden="true" /> Copy token</button>
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() => setMeetingTokenReveal(null)}
                  >Dismiss</button>
                </div>
              </div>
            )}
          </section>;
        })()}
        </>}
      </div>}
    </main>
    {dialog === 'export' && caseRecord && run && <Dialog title="Export report" close={close}><p>The package contains an HTML report, structured JSON and a SHA-256 manifest.</p><label className="check-label"><input type="checkbox" checked={include} onChange={event => setInclude(event.target.checked)} /> Include evidence images, visualizations, case title and examiner notes</label>
      <footer><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy} onClick={() => void perform(async () => { const folder = await api.exportRun(caseRecord.id, run.id, include); if (folder) { close(); setMessage({ text: 'Verified report saved to ' + folder }); } })}>Choose export folder <ArrowRight size={16} /></button></footer></Dialog>}
    {dialog === 'help' && <Dialog title="About this workspace" close={close}><p>Use Quick analysis to screen an image or speech recording. Open a case to add evidence, select a reference, inspect individual findings, and export a verified package.</p><p>An integrity match confirms that copies have identical bytes. Model scores and visualizations are investigation aids. Review each check’s coverage and limits.</p><footer><button className="primary" onClick={close}>Done</button></footer></Dialog>}
    {dialog === 'legacy' && <Dialog title="Verified report package" close={close}><p className="verified"><BadgeCheck size={18} /> Files match the package manifest.</p><pre className="legacy-json">{legacy}</pre><footer><button className="primary" onClick={close}>Done</button></footer></Dialog>}
  </div>;
}

function AppWithIntro() {
  const [showIntro, setShowIntro] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!showIntro) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowIntro(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const fallback = window.setTimeout(() => setShowIntro(false), 15000);
    return () => { window.removeEventListener('keydown', onKeyDown); window.clearTimeout(fallback); };
  }, [showIntro]);

  return <>
    <App />
    {showIntro && <div className="opening-intro" role="dialog" aria-label="KalDrishti opening intro" aria-modal="true">
      <video autoPlay muted playsInline onEnded={() => setShowIntro(false)} onError={() => setShowIntro(false)}>
        <source src="./brand/opening-intro.webm" type="video/webm" />
      </video>
      <button type="button" className="opening-intro-skip" onClick={() => setShowIntro(false)} autoFocus>Skip intro <span>Esc</span></button>
    </div>}
  </>;
}

createRoot(document.getElementById('root')!).render(api ? <AppWithIntro /> : <div className="startup-error"><h1>Open KalDrishti Desktop</h1><p>The local workspace is available inside the installed application.</p></div>);

