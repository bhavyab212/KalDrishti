import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const benchmark = process.env.KALDRISHTI_AUDIO_BENCHMARK || 'D:/KalDrishti/audio_testing_and_scoring';
const speech = path.join(benchmark, 'data', 'raw', 'cohort1_full_speech', 'C1_HIN_SYN_EDGETTS_T00.wav');
const partial = path.join(benchmark, 'data', 'raw', 'cohort2_partial_speech', 'C2_FIX_EDIT_T02.wav');
const parent = path.join(benchmark, 'data', 'raw', 'cohort2_partial_speech', 'C2_FIX_CTRL_T02.wav');
const library = path.resolve('model-library/manifest.json');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-audio-'));
let app;
try {
  app = await electron.launch({ args: ['.'], env: {
    ...process.env, KALDRISHTI_DATA_DIR: path.join(scratch, 'workspace'),
    KALDRISHTI_NO_TRAY: '1', KALDRISHTI_MODEL_LIBRARY: library,
  } });
  const window = await app.firstWindow();
  const errors = [];
  window.on('pageerror', error => errors.push(error.message));
  await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  await window.getByRole('button', { name: 'Quick analysis', exact: true }).first().click();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, speech);
  await window.getByRole('button', { name: /Choose image|Choose file/i }).first().click();
  await window.getByRole('heading', { name: 'Quick audio analysis' }).waitFor();
  const quickFindings = window.getByRole('region', { name: 'Audio findings' });
  await quickFindings.getByText('Method score', { exact: true }).waitFor({ timeout: 120_000 });
  const quick = await window.evaluate(async () => (await window.workspace.overview()).runs[0]);
  assert.equal(quick.tasks.find(t => t.check === 'audioSpeech').state, 'completed');
  const quickSpeech = quick.tasks.find(t => t.check === 'audioSpeech').observation;
  assert.equal(quickSpeech.audioFindings.length, 1);
  assert.equal(quickSpeech.metadata.flagged, true);
  assert.ok(!quick.tasks.some(t => t.check === 'screen'));

  const started = await window.evaluate(async ({ partial, parent }) => {
    const api = window.workspace;
    const record = await api.create('Audio Forensics Acceptance');
    const imported = await api.importFiles(record.id, [
      { path: partial, role: 'questioned' }, { path: parent, role: 'reference' },
    ]);
    if (imported.failed.length) throw new Error(JSON.stringify(imported.failed));
    const reference = imported.saved.find(file => file.role === 'reference');
    return api.start(record.id, reference.evidenceId);
  }, { partial, parent });
  let completed;
  for (const deadline = Date.now() + 240_000; Date.now() < deadline;) {
    completed = await window.evaluate(async ({ caseId, id }) => {
      return (await window.workspace.runs(caseId)).find(run => run.id === id);
    }, started);
    if (completed?.state !== 'running') break;
    await pause(750);
  }
  assert.ok(completed && completed.state !== 'running', 'Forensic run did not finish.');
  const expected = ['audioSpeech', 'audioPartial', 'audioEdits', 'audioMusic', 'audioSinging', 'audioSound'];
  for (const check of expected) {
    const task = completed.tasks.find(t => t.check === check);
    const result = task?.observation;
    assert.equal(task?.state, 'completed', JSON.stringify(task));
    assert.equal(typeof result.score, 'number', check);
    assert.match(result.metadata.modelInventorySha256, /^[a-f0-9]{64}$/);
    assert.match(result.metadata.inputSha256, /^[a-f0-9]{64}$/);
    assert.ok(Array.isArray(result.audioFindings));
  }
  const comparison = completed.tasks.find(t => t.check === 'compare');
  assert.equal(comparison.state, 'completed', JSON.stringify(comparison));
  assert.equal(comparison.observation.metadata.audioReference, true);

  await window.getByRole('button', { name: 'Case History', exact: true }).first().click();
  await window.getByText('Audio Forensics Acceptance', { exact: true }).click();
  await window.getByRole('tab', { name: 'Analysis & Findings', exact: true }).click();
  await window.getByRole('tab', { name: /^Findings & Inspector/ }).click();
  const caseFindings = window.getByRole('region', { name: 'Audio findings' });
  await caseFindings.getByRole('heading', { name: 'Partial speech replacement leads' }).waitFor();
  await caseFindings.getByRole('heading', { name: 'Synthetic environmental sound screening' }).waitFor();

  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, scratch);
  const exported = await window.evaluate(({ caseId, id }) => window.workspace.exportRun(caseId, id, false), started);
  const html = await readFile(path.join(exported, 'index.html'), 'utf8');
  assert.match(html, /Pella v2/);
  assert.match(html, /PartialSpoof A3/);
  assert.match(html, /Sampled window|sampled window/);
  assert.match(html, /Method cutoff/);
  await window.getByRole('button', { name: 'Full Report', exact: true }).click();
  await window.getByRole('heading', { name: 'Digital Forensic Examination Report', exact: true }).waitFor();
  await window.getByRole('region', { name: 'Audio findings' }).getByText('Pella v2 A1 speech-window mean', { exact: false }).waitFor();
  const pdfOut = path.join(scratch, 'audio-forensic-report.pdf');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, pdfOut);
  await window.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await window.getByText(/Saved PDF report to/).waitFor();
  assert.equal((await readFile(pdfOut)).subarray(0, 5).toString('ascii'), '%PDF-');
  assert.deepEqual(errors, []);
  console.log('Quick synthetic speech score:', quickSpeech.score);
  console.log(JSON.stringify(completed.tasks.map(t => ({
    check: t.check, state: t.state, score: t.observation?.score, device: t.observation?.device, elapsedMs: t.elapsedMs,
  })), null, 2));
} finally {
  await app?.close();
  await rm(scratch, { recursive: true, force: true });
}

