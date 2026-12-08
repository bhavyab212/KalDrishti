import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const videoClip = path.resolve(String.raw`D:\KalDrishti\video_testing_and_scoring\data\raw\speech_av_edits\CORE_AV_CLEAN_01.mp4`);
const manifestPath = path.resolve('model-library/manifest.json');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-real-video-'));
const exportRoot = path.resolve('.verification/real-video-exports');
await mkdir(exportRoot, { recursive: true });

const env = {
  ...process.env,
  KALDRISHTI_DATA_DIR: path.join(scratch, 'appdata'),
  KALDRISHTI_NO_TRAY: '1',
  KALDRISHTI_MODEL_LIBRARY: manifestPath,
};

const app = await electron.launch({ args: ['.'], env });
const errors = [];
try {
  const window = await app.firstWindow();
  window.on('pageerror', err => errors.push(err.message));

  await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  await window.getByRole('button', { name: 'Case History', exact: true }).click();
  await window.getByRole('button', { name: 'New Case' }).click();
  await window.getByLabel('Case title').fill('Video Native Adapters Acceptance');
  await window.getByRole('button', { name: 'Next: Add Evidence' }).click();

  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, videoClip);
  await window.getByRole('button', { name: 'Add Questioned Media' }).click();
  await window.getByRole('button', { name: 'Next: Team & Access' }).click();
  await window.getByRole('button', { name: 'Next: Review & Create' }).click();
  await window.getByRole('button', { name: 'Create Case', exact: true }).click();
  await window.getByRole('heading', { name: 'Video Native Adapters Acceptance', exact: true }).waitFor();

  await window.getByRole('button', { name: /Run Forensic Analysis/ }).first().click();
  await window.getByRole('button', { name: 'Full Report' }).waitFor({ state: 'visible', timeout: 300_000 });

  const runs = await window.evaluate(async () => {
    const cases = await window.workspace.cases();
    return window.workspace.runs(cases[0].id);
  });
  assert.equal(runs.length, 1);
  const run = runs[0];
  const byCheck = Object.fromEntries(run.tasks.map(t => [t.check, t]));

  assert.equal(byCheck.inspect.state, 'completed');
  assert.ok(['pyav', 'ffprobe+opencv', 'opencv'].includes(byCheck.inspect.observation?.metadata?.decoder));
  assert.equal(byCheck.physical.state, 'completed');
  assert.ok(Array.isArray(byCheck.physical.observation?.metadata?.a5Leads));

  // Verify native video adapters (MARS R01, FTCN R04b, SyncNet R12) + held AASIST
  assert.equal(byCheck.mars.state, 'completed', 'MARS R01 should complete on video');
  assert.equal(typeof byCheck.mars.observation?.score, 'number');
  assert.equal(byCheck.mars.observation?.device, 'cuda:0');

  assert.ok(['completed', 'inconclusive'].includes(byCheck.ftcn.state), 'FTCN should complete or abstain cleanly');
  assert.ok(['completed', 'inconclusive'].includes(byCheck.syncnet.state), 'SyncNet should complete or abstain cleanly');
  assert.equal(byCheck.aasist.state, 'unavailable', 'AASIST must remain explicitly held/unavailable');

  // Verify sampled Smaug remained independent from MARS
  assert.equal(byCheck.screen.state, 'completed');
  assert.ok(Array.isArray(byCheck.screen.observation?.frameScores));

  // Verify Case Report Studio video report + PDF export
  await window.getByRole('button', { name: 'Full Report' }).click();
  await window.getByRole('heading', { name: 'Digital Forensic Examination Report', exact: true }).waitFor();
  await window.getByText('Video Stream & Timed Temporal Analysis').waitFor();
  await window.screenshot({ path: path.resolve('.verification/real-video-desktop.png'), scale: 'css' });

  const pdfOut = path.resolve('.verification/real-video-desktop-report.pdf');
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
  }, pdfOut);
  await window.getByRole('button', { name: 'Export PDF' }).click();
  await window.getByText(/Saved PDF report to/).waitFor();
  const pdfBytes = await readFile(pdfOut);
  assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');

  // Export verified video package
  const before = new Set(await readdir(exportRoot));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, exportRoot);
  await window.getByRole('button', { name: 'Back to Findings' }).click();
  await window.getByRole('button', { name: 'Export report' }).click();
  await window.getByRole('checkbox', { name: /Include evidence/ }).check();
  await window.getByRole('button', { name: 'Choose export folder' }).click();
  await window.getByText(/Verified report saved to/).waitFor();
  const generated = (await readdir(exportRoot)).find(item => !before.has(item));
  assert.ok(generated);

  assert.deepEqual(errors, []);
  console.log('Real video native adapter desktop test passed. Package:', path.join(exportRoot, generated));
} finally {
  await app.close();
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}
