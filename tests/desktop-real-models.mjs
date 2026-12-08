import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const aiPortrait = path.resolve(String.raw`D:\KalDrishti\custom_dataset\kaldrishti\ai-genrated\1734127109028.jpg`);
const manifestPath = path.resolve('model-library/manifest.json');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-real-models-'));
const exportRoot = path.resolve('.verification/real-model-exports');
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
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window.getByText(/\d+ of \d+ checkpoint profiles present\./).waitFor();
  await window.getByText('13 of 13 checkpoint profiles present.').waitFor();

  await window.getByRole('button', { name: 'Case History', exact: true }).click();
  await window.getByRole('button', { name: 'New Case' }).click();
  await window.getByLabel('Case title').fill('Real 10-Model GPU Acceptance');
  await window.getByRole('button', { name: 'Next: Add Evidence' }).click();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, aiPortrait);
  await window.getByRole('button', { name: 'Add Questioned Media' }).click();
  await window.getByRole('button', { name: 'Next: Team & Access' }).click();
  await window.getByRole('button', { name: 'Next: Review & Create' }).click();
  await window.getByRole('button', { name: 'Create Case', exact: true }).click();
  await window.getByRole('heading', { name: 'Real 10-Model GPU Acceptance', exact: true }).waitFor();

  await window.getByRole('button', { name: /Run Forensic Analysis/ }).first().click();
  await window.getByRole('button', { name: 'Full Report' }).waitFor({ state: 'visible', timeout: 240_000 });

  // Verify real GPU execution, peak VRAM/RAM, faces, overlays, and W4/W1 blend via IPC state
  const runs = await window.evaluate(async () => {
    const cases = await window.workspace.cases();
    return window.workspace.runs(cases[0].id);
  });
  assert.equal(runs.length, 1);
  const run = runs[0];
  const byCheck = Object.fromEntries(run.tasks.map(t => [t.check, t]));

  for (const ch of ['screen', 'swin', 'detectra', 'commfor', 'dima', 'generative', 'tamper', 'mvss']) {
    assert.equal(byCheck[ch].state, 'completed', `${ch} should complete on real portrait`);
    assert.equal(typeof byCheck[ch].observation?.score, 'number', `${ch} must have numeric score`);
    assert.equal(byCheck[ch].observation?.device, 'cuda:0', `${ch} must report cuda:0`);
    assert.ok((byCheck[ch].observation?.peakVramMb ?? 0) > 0, `${ch} must report >0 peakVramMb`);
    assert.ok(byCheck[ch].observation?.checkpointSha256, `${ch} must report checkpointSha256`);
  }
  for (const ch of ['faces', 'sbi']) {
    assert.equal(byCheck[ch].state, 'completed', `${ch} should complete on portrait with face`);
    assert.equal(byCheck[ch].observation?.device, 'cuda:0', `${ch} must report cuda:0`);
    assert.ok((byCheck[ch].observation?.faces?.length ?? 0) >= 1, `${ch} must score >=1 YuNet face`);
    assert.equal(typeof byCheck[ch].observation?.faces?.[0]?.score, 'number', `${ch} face crop must have numeric score`);
  }
  assert.equal(byCheck.synthesis.observation?.blends?.length, 2, 'Forensic synthesis must emit W4 and W1');

  // Verify Findings UI tabs and Case Report Studio render real overlays and traces
  await window.getByRole('tab', { name: 'Face Analysis', exact: true }).click();
  await window.getByText('Face 1', { exact: true }).waitFor();
  await window.getByRole('button', { name: 'Full Report' }).click();
  await window.getByRole('heading', { name: 'Digital Forensic Examination Report', exact: true }).waitFor();
  await window.getByText('W4 · Smaug + SwinV2').waitFor();
  await window.getByText('W1 · Forensic / semantic cross-check').waitFor();
  await window.screenshot({ path: path.resolve('.verification/real-model-desktop.png'), scale: 'css' });

  // Export real native PDF from Full Report Studio
  const pdfOut = path.resolve('.verification/real-model-desktop-report.pdf');
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
  }, pdfOut);
  await window.getByRole('button', { name: 'Export PDF' }).click();
  await window.getByText(/Saved PDF report to/).waitFor();
  const pdfBytes = await readFile(pdfOut);
  assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(pdfBytes.byteLength > 20_000, 'Expected substantial non-empty PDF output');

  // Export verified report package from Case Report Studio / Workspace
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
  const report = JSON.parse(await readFile(path.join(exportRoot, generated, 'report.json'), 'utf8'));
  assert.ok(report.run.tasks.filter(t => t.state === 'completed').length >= 12);

  assert.deepEqual(errors, []);
  console.log('Real 10-model GPU desktop test passed. Package:', path.join(exportRoot, generated));
} finally {
  await app.close();
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}
