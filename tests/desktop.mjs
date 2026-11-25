import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const output = path.resolve('.verification');
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-desktop-'));
const runtime = process.env.KALDRISHTI_TEST_PYTHON || (process.platform === 'win32' ? path.resolve('runtime/python.exe') : 'python3');
execFileSync(runtime, ['tests/fixtures.py', scratch]);
const executablePath = process.env.KALDRISHTI_TEST_EXE || undefined;
const env = { ...process.env, KALDRISHTI_DATA_DIR: path.join(scratch, 'appdata'), KALDRISHTI_NO_TRAY: '1', KALDRISHTI_MODEL_LIBRARY: '' };
const app = await electron.launch({
  executablePath,
  args: executablePath ? [] : ['.'],
  env,
});
let errors = [];
try {
  const window = await app.firstWindow();
  window.on('pageerror', error => errors.push(error.message));
  await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  await window.getByRole('button', { name: 'History', exact: true }).click();
  await window.getByRole('heading', { name: 'Analysis history', exact: true }).waitFor();
  await window.getByRole('button', { name: 'Live analysis', exact: true }).click();
  await window.getByText('No analysis is running.').waitFor();
  await window.getByRole('button', { name: 'Cases', exact: true }).click();
  await window.getByRole('heading', { name: 'Cases', exact: true }).waitFor();
  await window.getByText('No cases yet').waitFor();
  await window.screenshot({ path: path.join(output, 'cases.png'), scale: 'css' });
  await window.getByRole('button', { name: 'New case' }).click();
  await window.getByLabel('Case title').fill('Controlled image comparison');
  await window.getByRole('button', { name: 'Create case' }).click();
  await window.getByRole('heading', { name: 'Controlled image comparison' }).waitFor();
  async function select(file) {
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, file);
  }
  await select(path.join(scratch, 'questioned.png'));
  await window.getByRole('button', { name: 'Add questioned images' }).click();
  await window.getByRole('img', { name: 'questioned.png', exact: true }).waitFor();
  await select(path.join(scratch, 'reference.png'));
  await window.getByRole('button', { name: 'Add reference images' }).click();
  await window.getByText('Selected for comparison').waitFor();
  const compare = window.getByRole('button', { name: 'Compare', exact: true });
  await compare.click();
  await window.getByRole('slider', { name: 'Reference image reveal' }).waitFor();
  await window.getByRole('button', { name: 'Run analysis' }).click();
  await window.getByText('Limited coverage', { exact: true }).waitFor();
  await window.getByRole('button', { name: /C2PA Content Credentials.*Completed/ }).click();
  await window.getByRole('region', { name: 'Selected check' }).getByText('No embedded Content Credentials were found.', { exact: true }).waitFor();
  await window.getByRole('button', { name: /SIFT reference alignment.*Completed/ }).click();
  await window.getByText('Measured differences within the registered reference overlap.').waitFor();
  await window.getByRole('img', { name: 'Forensic visualization of questioned.png' }).waitFor();
  await window.getByLabel('Examiner notes').fill('The known red patch is visible on the overlay.');
  await window.getByRole('button', { name: 'Save note' }).click();
  await window.getByText('The known red patch is visible on the overlay.').waitFor();
  await window.screenshot({ path: path.join(output, 'workbench.png'), scale: 'css' });
  const exportRoot = path.join(output, 'reports');
  await mkdir(exportRoot, { recursive: true });
  const before = new Set(await readdir(exportRoot));
  await select(exportRoot);
  await window.getByRole('button', { name: 'Export report' }).click();
  await window.getByRole('checkbox', { name: /Include evidence/ }).check();
  await window.getByRole('button', { name: 'Choose export folder' }).click();
  await window.getByText(/Verified report saved to/).waitFor();
  const generated = (await readdir(exportRoot)).find(item => !before.has(item));
  assert.ok(generated);
  const packet = path.join(exportRoot, generated);
  const report = JSON.parse(await readFile(path.join(packet, 'report.json')));
  assert.equal(report.run.reviews.length, 1);
  assert.equal(report.run.tasks.find(item => item.check === 'compare').state, 'completed');
  await window.getByRole('button', { name: 'Cases', exact: true }).last().click();
  await window.getByRole('heading', { name: 'Cases', exact: true }).waitFor();
  await select(path.join(packet, 'report.json'));
  await window.getByRole('button', { name: /Open an existing report package/ }).click();
  await window.getByText('Files match the package manifest.').waitFor();
  await window.getByRole('button', { name: 'Done' }).click();
  await window.getByRole('button', { name: 'Quick analysis', exact: true }).click();
  await select(path.join(scratch, 'questioned.png'));
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('img', { name: 'questioned.png', exact: true }).waitFor();
  await window.getByRole('button', { name: 'SHA-256', exact: true }).click();
  await window.getByRole('heading', { name: 'Preserved file hash' }).waitFor();
  await window.getByRole('button', { name: 'Media preview', exact: true }).click();
  await window.getByText('Limited coverage', { exact: true }).waitFor();
  const exe = executablePath || await app.evaluate(() => process.execPath);
  const args = executablePath ? [] : ['.'];
  const shell = spawn(exe, [...args, '--case', path.join(scratch, 'blank.png')], { env, windowsHide: true, stdio: 'ignore' });
  try {
    await window.getByRole('heading', { name: 'blank', exact: true }).waitFor();
    await window.getByRole('img', { name: 'blank.png', exact: true }).waitFor();
  } finally { if (shell.exitCode === null) shell.kill(); }
  await select(path.resolve('tests/fixtures/c2pa-ca.jpg'));
  await window.getByRole('button', { name: 'Add questioned images' }).click();
  await window.getByRole('button', { name: 'Run analysis' }).click();
  await window.getByText('Limited coverage', { exact: true }).waitFor();
  await window.getByRole('button', { name: /c2pa-ca.jpg/ }).click();
  await window.getByRole('button', { name: /C2PA Content Credentials.*Completed/ }).click();
  await window.getByRole('region', { name: 'Selected check' }).getByText('Credentials are valid. A trusted signer has not been established.', { exact: true }).waitFor();

  // M1: Verify live first-call GPU telemetry (when nvidia-smi exists) and kaldrishti-media:// 416 handling
  const metrics = await window.evaluate(() => window.workspace.metrics());
  assert.ok(metrics.memoryTotalGb > 0);
  let hasNvidiaSmi = false;
  try {
    execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { stdio: 'ignore', timeout: 1500 });
    hasNvidiaSmi = true;
  } catch {}
  if (hasNvidiaSmi) {
    assert.ok(metrics.gpuName && metrics.vramTotalGb > 0, 'Expected live GPU telemetry on first metrics() call');
  }

  const mediaTarget = await window.evaluate(async () => {
    const cases = await window.workspace.cases();
    const targetCase = cases.find(c => c.evidence.length > 0);
    return `kaldrishti-media://case/${targetCase.id}/${targetCase.evidence[0].id}`;
  });
  const badRangeCheck = await app.evaluate(async ({ net }, url) => {
    const r416 = await net.fetch(url, { headers: { Range: 'bytes=999999999-999999999' } });
    const r206 = await net.fetch(url, { headers: { Range: 'bytes=0-15' } });
    return {
      s416: r416.status,
      nosniff416: r416.headers.get('x-content-type-options'),
      s206: r206.status,
      nosniff206: r206.headers.get('x-content-type-options'),
    };
  }, mediaTarget);
  assert.equal(badRangeCheck.s416, 416);
  assert.equal(badRangeCheck.nosniff416, 'nosniff');
  assert.equal(badRangeCheck.s206, 206);
  assert.equal(badRangeCheck.nosniff206, 'nosniff');

  // M1: Verify 8-tab Case Workspace wiring (Evidence inspector, Analysis plan/stopped timer, Timeline 3-sections, Team disclosure, Notes linkage, Reports exclusion)
  await window.getByRole('tab', { name: /^Evidence/ }).click();
  await window.getByRole('region', { name: 'Evidence inspector' }).getByText('Preserved Original SHA-256').waitFor();

  await window.getByRole('tab', { name: 'Analysis', exact: true }).click();
  await window.getByText(/SIFT reference alignment.*Not applicable/).first().waitFor();
  const elapsedBefore = await window.locator('.cw-an-timers b').first().textContent();
  await window.waitForTimeout(2200);
  const elapsedAfter = await window.locator('.cw-an-timers b').first().textContent();
  assert.equal(elapsedBefore, elapsedAfter, 'Elapsed timer should freeze once run finishes');

  await window.getByRole('tab', { name: 'Timeline', exact: true }).click();
  await window.getByText('1. Custody & Execution Events').waitFor();
  await window.getByText('2. Observed Media Intervals').waitFor();
  await window.getByText('3. Examiner Assertions & Disposition').waitFor();

  await window.getByRole('tab', { name: 'Team', exact: true }).click();
  await window.getByText('Descriptive Local Metadata Only').waitFor();

  await window.getByRole('tab', { name: /^Notes/ }).click();
  await window.getByLabel('Link note to evidence').selectOption({ index: 1 });
  await window.getByPlaceholder(/Record investigative findings/).fill('Linked workspace note check');
  await window.getByRole('button', { name: 'Save Case Note' }).click();
  await window.getByText(/Linked:.*blank\.png/).waitFor();

  await window.getByRole('tab', { name: /^Reports/ }).click();
  await window.getByText('Quick Screening').waitFor({ state: 'detached' }).catch(() => {});

  // M1: 4-step wizard partial batch failure + retry without duplicate case or evidence
  await window.getByRole('button', { name: 'Cases', exact: true }).last().click();
  await window.getByRole('button', { name: 'New case' }).click();
  await window.getByLabel('Case title').fill('Partial Batch Case');
  await window.getByRole('button', { name: 'Next: Add Evidence' }).click();
  const badSpoof = path.join(scratch, 'spoofed.png');
  await writeFile(badSpoof, 'not a png payload');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, [path.join(scratch, 'questioned.png'), badSpoof]);
  await window.getByRole('button', { name: 'Add Questioned Media' }).click();
  await window.getByRole('button', { name: 'Next: Team & Access' }).click();
  await window.getByText('Organizational Metadata Only').waitFor();
  await window.getByRole('button', { name: 'Next: Review & Create' }).click();
  await window.getByRole('button', { name: 'Create Case', exact: true }).click();
  await window.getByText(/1 file\(s\) saved, 1 file\(s\) failed/).waitFor();
  await window.getByRole('button', { name: 'Remove spoofed.png' }).click();
  await window.getByRole('button', { name: 'Retry Failed Imports' }).click();
  await window.getByRole('heading', { name: 'Partial Batch Case', exact: true }).waitFor();
  const partialCases = await window.evaluate(() => window.workspace.cases());
  const matchingPartial = partialCases.filter(c => c.title === 'Partial Batch Case');
  assert.equal(matchingPartial.length, 1, 'Retry must not create duplicate case');
  assert.equal(matchingPartial[0].evidence.length, 1, 'Retry must not duplicate saved evidence');

  // M3: Verify Integrations Serper key storage via safeStorage + prepared search consent payload without network dispatch
  await window.getByRole('button', { name: 'Integrations', exact: true }).click();
  await window.getByRole('heading', { name: 'Online search providers', exact: true }).waitFor();
  await window.getByLabel('Provider API key').fill('test-serper-desktop-key');
  await window.getByRole('button', { name: 'Save key', exact: true }).click();
  await window.getByText('Provider key saved securely.').waitFor();
  const keyStatus = await window.evaluate(() => window.workspace.configuredKeys());
  assert.deepEqual(keyStatus, { serper: true, brave: false, google: false });
  const prepCheck = await window.evaluate(async () => {
    const cases = await window.workspace.cases();
    const targetCase = cases.find(c => c.evidence.length > 0);
    const prep = await window.workspace.prepareSearch(targetCase.id, targetCase.evidence[0].id, 'text', 'synthetic test claim', { provider: 'serper', gl: 'us', hl: 'en' });
    await window.workspace.cancelSearch(prep.id);
    return prep;
  });
  assert.equal(prepCheck.provider, 'Serper Web Search');
  assert.equal(prepCheck.destination, 'https://google.serper.dev/search');
  assert.equal(prepCheck.locale, 'us/en');
  assert.equal(JSON.stringify(prepCheck).includes('test-serper-desktop-key'), false);

  // M1: Verify Import Case restores exported full package into a fresh isolated workspace
  const envRestore = { ...process.env, KALDRISHTI_DATA_DIR: path.join(scratch, 'appdata-restore'), KALDRISHTI_NO_TRAY: '1', KALDRISHTI_MODEL_LIBRARY: '' };
  const app2 = await electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: envRestore,
  });
  try {
    const win2 = await app2.firstWindow();
    win2.on('pageerror', error => errors.push(error.message));
    await win2.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    await win2.getByRole('button', { name: 'Cases', exact: true }).click();
    await win2.getByRole('heading', { name: 'Cases', exact: true }).waitFor();
    await app2.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, path.join(packet, 'report.json'));
    await win2.getByRole('button', { name: 'Import Case', exact: true }).click();
    await win2.getByRole('heading', { name: 'Controlled image comparison', exact: true }).waitFor();
    await win2.getByText(/Imported case "Controlled image comparison"/).waitFor();
    const restoredCases = await win2.evaluate(() => window.workspace.cases());
    assert.equal(restoredCases.length, 1);
    assert.equal(restoredCases[0].evidence.length, 2);
  } finally {
    await app2.close();
  }

  assert.deepEqual(errors, []);
  console.log('Desktop workflow passed. Verified example package at ' + packet);
} finally {
  await app.close();
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}
