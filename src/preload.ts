import { contextBridge, ipcRenderer } from 'electron';
import type { WorkspaceAPI } from './contracts.js';

const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke('workspace:' + name, ...args);
function listen<T>(name: string, listener: (data: T) => void) {
  const channel = 'workspace:' + name;
  const relay = (_: Electron.IpcRendererEvent, data: T) => listener(data);
  ipcRenderer.on(channel, relay);
  return () => ipcRenderer.removeListener(channel, relay);
}
const api: WorkspaceAPI = {
  browserImageConnected: () => call('browserImageConnected'),
  overview: () => call('overview'), history: () => call('history'),
  saveKey: (provider, key) => call('saveKey', provider, key),
  configuredKeys: () => call('configuredKeys'),
  prepareSearch: (caseId, evidenceId, kind, query, options) => call('prepareSearch', caseId, evidenceId, kind, query, options),
  submitSearch: id => call('submitSearch', id),
  cancelSearch: id => call('cancelSearch', id),
  listSearches: (caseId, evidenceId) => call('listSearches', caseId, evidenceId),
  inspectEvidenceCredentials: (caseId, evidenceId) => call('inspectEvidenceCredentials', caseId, evidenceId),
  inspectCredentialsFile: withSidecar => call('inspectCredentialsFile', withSidecar),
  sidecarChecks: (caseId, evidenceId) => call('sidecarChecks', caseId, evidenceId),
  validateSidecar: (caseId, evidenceId) => call('validateSidecar', caseId, evidenceId),
  addSource: (caseId, evidenceId, url, note) => call('addSource', caseId, evidenceId, url, note),
  openSource: url => call('openSource', url),
  linkSource: (caseId, evidenceId, searchId, url, referenceId, taskId) => call('linkSource', caseId, evidenceId, searchId, url, referenceId, taskId),
  cases: () => call('cases'),
  create: (title, meta) => call('create', title, meta),
  updateCaseMeta: (caseId, patch) => call('updateCaseMeta', caseId, patch),
  addCaseNote: (caseId, text, author, link) => call('addCaseNote', caseId, text, author, link),
  pickImageFiles: () => call('pickImageFiles'),
  importFiles: (caseId, files) => call('importFiles', caseId, files),
  importEvidence: (id, role) => call('importEvidence', id, role),
  importCasePackage: () => call('importCasePackage'),
  runs: id => call('runs', id), plan: (id, ref, evidenceIds) => call('plan', id, ref, evidenceIds),
  start: (id, ref, evidenceIds, imageOptions) => call('start', id, ref, evidenceIds, imageOptions), quick: () => call('quick'),
  cancel: (id, run) => call('cancel', id, run), resume: (id, run) => call('resume', id, run),
  preview: (id, artifact) => call('preview', id, artifact),
  review: (id, run, task, note) => call('review', id, run, task, note),
  saveFindingReview: (caseId, runId, input) => call('saveFindingReview', caseId, runId, input),
  exportRun: (id, run, include) => call('exportRun', id, run, include),
  exportPdf: (id, filename, html) => call('exportPdf', id, filename, html),
  openLegacy: () => call('openLegacy'), settings: () => call('settings'), ready: () => call('ready'),
  choose: kind => call('choose', kind), setGpu: enabled => call('setGpu', enabled),
  handoff: () => call('handoff'), metrics: () => call('metrics'), onRun: listener => listen('run', listener),
  onHandoff: listener => listen('handoff-event', listener),
  meetingState: () => call('meetingState'),
  setMeetingBridge: (enabled, port) => call('setMeetingBridge', enabled, port),
  rotateMeetingToken: () => call('rotateMeetingToken'),
  revokeMeetingBridge: () => call('revokeMeetingBridge'),
  setMeetingConfig: patch => call('setMeetingConfig', patch),
  saveMeetingAlert: (caseId, alert) => call('saveMeetingAlert', caseId, alert),
  meetingAlerts: (caseId, evidenceId) => call('meetingAlerts', caseId, evidenceId),
  dismissMeetingAlert: alertId => call('dismissMeetingAlert', alertId),
  onMeetingState: listener => listen('meeting-state', listener),
  onMeetingAlert: listener => listen('meeting-alert', listener),
};
contextBridge.exposeInMainWorld('workspace', api);
