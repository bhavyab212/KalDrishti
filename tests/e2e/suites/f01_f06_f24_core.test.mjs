import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createFixtureSet } from '../lib/fixtures.mjs';
import {
  clearDialogCalls,
  createCaseViaUI,
  e2eTest,
  getDialogCalls,
  getTestSummary,
  launchApp,
  mockDialogs,
  navigateTo,
  openCaseByTitle,
  runForensicAnalysisAndWait,
  switchWorkspaceTab,
  withIsolatedWorkspace,
} from '../lib/harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const LIST_ONLY = process.env.KALDRISHTI_E2E_LIST_ONLY === '1';

const sha256Buf = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256File = async (p) => sha256Buf(await readFile(p));

/* ============================================================================
 * Lazy Shared Fixtures & Root-Context Session Pool (zero side effects on --list)
 * ============================================================================ */

let sharedFixtureDir = null;
let sharedFixturesPromise = null;
const extraCleanupDirs = [];
const sharedSessions = new Map();
let chanPort1 = null;
let chanPort2 = null;
let reqSeq = 0;
const pendingLaunches = new Map();

function initRootLauncher() {
  if (chanPort1) return;
  const { port1, port2 } = new MessageChannel();
  chanPort1 = port1;
  chanPort2 = port2;
  chanPort1.unref();
  chanPort2.unref();
  port2.onmessage = async (event) => {
    const { reqId, key, options } = event.data;
    try {
      if (sharedSessions.has(key)) {
        const existing = await sharedSessions.get(key).catch(() => null);
        if (!existing || existing.window?.isClosed()) {
          sharedSessions.delete(key);
        }
      }
      if (!sharedSessions.has(key)) {
        const p = launchApp(options).catch((err) => {
          sharedSessions.delete(key);
          throw err;
        });
        sharedSessions.set(key, p);
      }
      const session = await sharedSessions.get(key);
      pendingLaunches.get(reqId)?.resolve(session);
    } catch (err) {
      pendingLaunches.get(reqId)?.reject(err);
    }
  };
}

if (!LIST_ONLY) {
  after(async () => {
    for (const sessionPromise of sharedSessions.values()) {
      try {
        const session = await sessionPromise;
        await session.close();
      } catch {}
    }
    sharedSessions.clear();
    chanPort1?.close();
    chanPort2?.close();
    chanPort1 = null;
    chanPort2 = null;

    if (sharedFixtureDir) {
      await rm(sharedFixtureDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => {});
      sharedFixtureDir = null;
    }
    for (const dir of extraCleanupDirs) {
      await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => {});
    }
    extraCleanupDirs.length = 0;
  });
}

async function getFixtures() {
  if (!sharedFixturesPromise) {
    sharedFixturesPromise = (async () => {
      sharedFixtureDir = await mkdtemp(path.join(os.tmpdir(), 'kd-e2e-m2-fx-'));
      return createFixtureSet(sharedFixtureDir, {
        includeVideo: true,
        includeAudio: true,
        includeDocs: true,
        includeBoundaries: true,
      });
    })();
  }
  return sharedFixturesPromise;
}

async function makeTempDir(prefix = 'kd-e2e-m2-tmp-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  extraCleanupDirs.push(dir);
  return dir;
}

function getSharedSession(key, options = {}) {
  initRootLauncher();
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq;
    pendingLaunches.set(reqId, {
      resolve: (s) => { pendingLaunches.delete(reqId); resolve(s); },
      reject: (e) => { pendingLaunches.delete(reqId); reject(e); },
    });
    chanPort1.postMessage({ reqId, key, options });
  });
}

async function dismissNoticeAndDialogs(window) {
  const closeDialogBtn = window.getByRole('button', { name: 'Close dialog' });
  if (await closeDialogBtn.isVisible().catch(() => false)) {
    await closeDialogBtn.click().catch(() => {});
  }
  const dismissNoticeBtn = window.getByRole('button', { name: 'Dismiss message' });
  if (await dismissNoticeBtn.isVisible().catch(() => false)) {
    await dismissNoticeBtn.click().catch(() => {});
  }
}

async function waitForQuickResult(window, timeout = 90_000) {
  await window.locator('.qa-result-banner, .qa-verdict-banner').first().waitFor({ timeout });
}

async function ensureAnalyzedCase(window, app, opts) {
  const existing = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === opts.title);
  if (existing) {
    const runs = await window.evaluate((id) => window.workspace.runs(id), existing.id);
    if (runs.some((r) => r.mode === 'case' && r.state !== 'running')) {
      return existing;
    }
  }
  await createCaseViaUI(window, app, opts);
  await runForensicAnalysisAndWait(window);
  return (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === opts.title);
}

function spawnSecondInstance(dataDir, extraArgs, extraEnv = {}) {
  const packagedExe = process.env.KALDRISHTI_E2E_MODE === 'packaged'
    ? (process.env.KALDRISHTI_TEST_EXE || path.join(REPO_ROOT, 'release', 'win-unpacked', 'KalDrishti.exe'))
    : process.env.KALDRISHTI_TEST_EXE;
  const exe = packagedExe || path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = packagedExe ? extraArgs : ['.', ...extraArgs];
  const env = {
    ...process.env,
    KALDRISHTI_DATA_DIR: dataDir,
    KALDRISHTI_NO_TRAY: '1',
    KALDRISHTI_MODEL_LIBRARY: '',
    ...extraEnv,
  };
  return spawn(exe, args, {
    cwd: REPO_ROOT,
    env,
    windowsHide: true,
    stdio: 'ignore',
  });
}

function waitForChildExit(child, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && child.pid) {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          child.kill('SIGKILL');
        }
      } catch {}
      resolve(null);
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/* ============================================================================
 * FEATURE F1: Build & Dual Launch Verification (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F1] dist-main/main.js and dist/index.html exist and Electron launches cleanly with KALDRISHTI_NO_TRAY=1', async () => {
  assert.equal(existsSync(path.join(REPO_ROOT, 'dist-main', 'main.js')), true);
  assert.equal(existsSync(path.join(REPO_ROOT, 'dist', 'index.html')), true);
  await withIsolatedWorkspace({ mode: 'fast' }, async ({ window, dataDir, assertNoPageErrors }) => {
    await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    const hasApi = await window.evaluate(() => Boolean(window.workspace && typeof window.workspace.cases === 'function'));
    assert.equal(hasApi, true);
    const settings = await window.evaluate(() => window.workspace.settings());
    assert.equal(path.resolve(settings.storage), path.resolve(path.join(dataDir, 'workspace')));
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F1] Launch-KalDrishti.cmd exists and respects built dist-main/main.js and app root', async () => {
  const launcherPath = path.join(REPO_ROOT, 'Launch-KalDrishti.cmd');
  assert.equal(existsSync(launcherPath), true);
  const cmdText = readFileSync(launcherPath, 'utf8');
  assert.match(cmdText, /if not exist "dist-main\\main\.js"/i);
  assert.match(cmdText, /npm start -- %\*/i);
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'kaldrishti-rebuild');
  assert.equal(pkg.main, 'dist-main/main.js');

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, assertNoPageErrors }) => {
    const info = await app.evaluate(({ app: electronApp }) => ({
      appPath: electronApp.getAppPath(),
      execPath: process.execPath,
    }));
    assert.equal(existsSync(info.execPath), true);
    assert.equal(path.resolve(info.appPath).toLowerCase(), path.resolve(REPO_ROOT).toLowerCase());
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F1] --case CLI arg launches directly into a created case workbench with preserved image', async () => {
  const fx = await getFixtures();
  await withIsolatedWorkspace({ mode: 'fast', args: ['--case', fx.images.questionedPng] }, async ({ window, assertNoPageErrors }) => {
    await window.locator('.cw-header h1').filter({ hasText: 'questioned' }).waitFor({ timeout: 25_000 });
    const cases = await window.evaluate(() => window.workspace.cases());
    assert.equal(cases.length, 1);
    assert.equal(cases[0].evidence.length, 1);
    assert.equal(cases[0].evidence[0].name, 'questioned.png');
    assert.equal(cases[0].evidence[0].role, 'questioned');
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F1] KALDRISHTI_DATA_DIR isolates workspace storage from APPDATA live workspace', async () => {
  await withIsolatedWorkspace({ mode: 'fast' }, async ({ window, dataDir, workspaceDir, assertNoPageErrors }) => {
    const liveWorkspace = path.join(process.env.APPDATA || '', 'KalDrishti-Rebuild', 'workspace');
    assert.notEqual(path.resolve(workspaceDir).toLowerCase(), path.resolve(liveWorkspace).toLowerCase());
    assert.ok(dataDir.startsWith(os.tmpdir()));

    const created = await window.evaluate(() => window.workspace.create('Isolated Storage Probe'));
    assert.ok(created.id);
    assert.equal(existsSync(path.join(workspaceDir, 'workspace.sqlite')), true);
    const settings = await window.evaluate(() => window.workspace.settings());
    assert.equal(path.resolve(settings.storage), path.resolve(workspaceDir));
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F1] KALDRISHTI_MODEL_LIBRARY override takes precedence over persisted SQLite settings.packPath', async () => {
  const tempDir = await makeTempDir('kd-e2e-f1-pack-');
  const dataDir = path.join(tempDir, 'appdata');
  const dummyFile = path.join(tempDir, 'screen-weights.bin');
  await writeFile(dummyFile, Buffer.from('dummy-model-weights'));
  const fileHash = await sha256File(dummyFile);
  const manifestPath = path.join(tempDir, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify({
    schema: 1,
    profiles: {
      screen: {
        root: tempDir,
        files: { 'screen-weights.bin': fileHash },
      },
    },
  }), 'utf8');

  // Step 1: Boot once to initialize SQLite and persist a different fake packPath
  const s1 = await launchApp({ mode: 'fast', dataDir, modelLibrary: '' });
  try {
    await s1.window.evaluate(() => window.workspace.cases());
  } finally {
    await s1.close({ removeDataDir: false });
  }
  const dbPath = path.join(dataDir, 'workspace', 'workspace.sqlite');
  const db = new DatabaseSync(dbPath);
  db.prepare('INSERT OR REPLACE INTO settings VALUES (1, ?)').run(JSON.stringify({ packPath: 'C:\\stale\\old-manifest.json', useGpu: true }));
  db.close();

  // Step 2: Boot with KALDRISHTI_MODEL_LIBRARY pointing to valid manifestPath -> env must win over SQLite
  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true, modelLibrary: manifestPath }, async ({ window, assertNoPageErrors }) => {
    const settings = await window.evaluate(() => window.workspace.settings());
    assert.equal(settings.packPath, manifestPath);
    const readiness = await window.evaluate(() => window.workspace.ready());
    const screenStatus = readiness.find((r) => r.check === 'screen');
    assert.equal(screenStatus?.available, true);
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F1] nonexistent KALDRISHTI_MODEL_LIBRARY manifest path reports unavailable cleanly without crash', async () => {
  const missingManifest = path.join(os.tmpdir(), 'kd-nonexistent-manifest-9999.json');
  await withIsolatedWorkspace({ mode: 'fast', modelLibrary: missingManifest }, async ({ window, assertNoPageErrors }) => {
    await navigateTo(window, 'Settings');
    await window.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    const readiness = await window.evaluate(() => window.workspace.ready());
    assert.ok(readiness.length >= 10);
    assert.ok(readiness.every((p) => p.available === false));
    await window.getByText(/manifest could not be read/i).first().waitFor();
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F1] isolated single-instance lock hands off second-instance --case to first isolated instance', async () => {
  const fx = await getFixtures();
  await withIsolatedWorkspace({ mode: 'fast' }, async ({ window, dataDir, assertNoPageErrors }) => {
    await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    const child = spawnSecondInstance(dataDir, ['--case', fx.images.blankPng]);
    try {
      const exitCode = await waitForChildExit(child, 15_000);
      assert.notEqual(exitCode, null, 'Expected second instance to exit cleanly after handing off to first instance');
      await window.locator('.cw-header h1').filter({ hasText: 'blank' }).waitFor({ timeout: 20_000 });
      const cases = await window.evaluate(() => window.workspace.cases());
      assert.equal(cases.length, 1);
      assert.equal(cases[0].evidence[0].name, 'blank.png');
    } finally {
      await waitForChildExit(child, 2000);
    }
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F1] nonexistent --case argument handled gracefully without crash', async () => {
  // Cold launch with non-absolute bogus --case arg + second-instance absolute missing path with mocked dialog
  await withIsolatedWorkspace({ mode: 'fast', args: ['--case', 'relative-nonexistent.png'] }, async ({ app, window, dataDir, assertNoPageErrors }) => {
    await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    assert.equal((await window.evaluate(() => window.workspace.cases())).length, 0);

    await mockDialogs(app, { message: { response: 0 } });
    const bogusAbs = path.join(dataDir, 'definitely-missing-case.png');
    const child = spawnSecondInstance(dataDir, ['--case', bogusAbs]);
    try {
      await waitForChildExit(child, 15_000);
      await window.waitForTimeout(600);
      const calls = await getDialogCalls(app);
      assert.ok(calls.some((c) => c.kind === 'message' && /Could not open/i.test(c.opts?.message || '')));
      await navigateTo(window, 'Cases');
      await window.getByRole('heading', { name: 'Cases', exact: true }).waitFor();
    } finally {
      await waitForChildExit(child, 2000);
    }
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F1] --quick with nonexistent file path handled cleanly without crash', async () => {
  await withIsolatedWorkspace({ mode: 'fast', args: ['--quick', 'relative-missing-quick.png'] }, async ({ app, window, dataDir, assertNoPageErrors }) => {
    await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    assert.equal((await window.evaluate(() => window.workspace.history())).length, 0);

    await mockDialogs(app, { message: { response: 0 } });
    const bogusAbs = path.join(dataDir, 'missing-quick-target.png');
    const child = spawnSecondInstance(dataDir, ['--quick', bogusAbs]);
    try {
      await waitForChildExit(child, 15_000);
      await window.waitForTimeout(600);
      const calls = await getDialogCalls(app);
      assert.ok(calls.some((c) => c.kind === 'message' && /Could not open/i.test(c.opts?.message || '')));
      assert.equal((await window.evaluate(() => window.workspace.history())).length, 0);
    } finally {
      await waitForChildExit(child, 2000);
    }
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F1] blank KALDRISHTI_MODEL_LIBRARY="" leaves model profiles unconfigured instead of loading default', async () => {
  await withIsolatedWorkspace({ mode: 'fast', modelLibrary: '' }, async ({ window, assertNoPageErrors }) => {
    await navigateTo(window, 'Settings');
    await window.getByText('No library configured', { exact: true }).waitFor();
    await window.getByText(/0 of 10 checkpoint profiles present/i).waitFor();
    const settings = await window.evaluate(() => window.workspace.settings());
    assert.equal(settings.packPath, '');
    assertNoPageErrors();
  });
});

/* ============================================================================
 * FEATURE F2: Quick Analysis Preservation (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F2] navigate to Quick Analysis in UI and run still-image checks on PNG', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Quick analysis');
  await window.getByRole('heading', { name: 'Quick analysis', exact: true }).waitFor();
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.questionedPng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();

  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });
  await window.getByText('680 × 460 px', { exact: true }).waitFor();
  await window.getByText('Verified', { exact: true }).waitFor();
  await window.getByText('No embedded Content Credentials were found.').first().waitFor();
  await window.getByRole('button', { name: 'SHA-256', exact: true }).click();
  await window.getByRole('heading', { name: 'Preserved file hash' }).waitFor();
  await window.getByRole('button', { name: 'Media preview', exact: true }).click();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F2] --quick CLI launch opens Quick Analysis directly and completes checks', async () => {
  const fx = await getFixtures();
  await withIsolatedWorkspace({ mode: 'fast', args: ['--quick', fx.images.questionedJpg] }, async ({ window, assertNoPageErrors }) => {
    await waitForQuickResult(window, 35_000);
    await window.getByText('questioned.jpg').first().waitFor();
    const runs = await window.evaluate(() => window.workspace.history());
    assert.equal(runs.length, 1);
    assert.equal(runs[0].mode, 'quick');
    assert.equal(runs[0].tasks.find((t) => t.check === 'inspect')?.state, 'completed');
    assert.equal(runs[0].tasks.find((t) => t.check === 'credentials')?.state, 'completed');
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F2] Quick Reports and Quick Screening Report view display checks and copyable JSON', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  // Ensure at least one quick run exists
  const runsBefore = await window.evaluate(() => window.workspace.history());
  if (!runsBefore.some((r) => r.mode === 'quick')) {
    await navigateTo(window, 'Quick analysis');
    await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.questionedPng] } });
    await window.getByRole('button', { name: 'Choose image' }).click();
    await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });
  }

  await navigateTo(window, 'Quick Reports');
  await window.getByRole('heading', { name: 'Quick Screening Reports', exact: true }).waitFor();
  await window.locator('table.history-table').getByRole('button', { name: /Quick Report/i }).first().click();

  await window.getByRole('heading', { name: 'Quick Screening Report', exact: true }).waitFor();
  await window.getByRole('tab', { name: /Technical Report/i }).click();
  const jsonText = await window.locator('pre.qa-code-block.large').textContent();
  const parsed = JSON.parse(jsonText || '[]');
  assert.ok(parsed.some((t) => t.check === 'inspect' && t.state === 'completed'));
  assert.ok(parsed.some((t) => t.check === 'credentials' && t.state === 'completed'));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F2] Add to Case promotes Quick Analysis image into full Case Workspace', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.referencePng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });

  await window.getByRole('button', { name: 'Add to Case' }).click();
  await window.getByRole('tablist', { name: 'Case workspace sections' }).waitFor({ timeout: 15_000 });
  await switchWorkspaceTab(window, 'Evidence');
  await window.getByRole('region', { name: 'Evidence inspector' }).getByText('reference.png', { exact: true }).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F2] Quick Analysis Export Report produces verified offline JSON and manifest package', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f2-export-');
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.questionedPng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });

  await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
  await window.getByRole('button', { name: 'Export Report' }).click();
  await window.getByRole('checkbox', { name: /Include evidence/i }).check();
  await window.getByRole('button', { name: 'Choose export folder' }).click();
  await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

  const { readdirSync } = await import('node:fs');
  const createdFolder = readdirSync(exportDir).find((name) => name.startsWith('KalDrishti-'));
  assert.ok(createdFolder, 'Expected exported KalDrishti-* package folder');
  const pkgRoot = path.join(exportDir, createdFolder);
  const manifest = JSON.parse(await readFile(path.join(pkgRoot, 'manifest.json'), 'utf8'));
  assert.equal(manifest.mediaIncluded, true);
  for (const entry of manifest.files) {
    assert.equal(await sha256File(path.join(pkgRoot, entry.path)), entry.sha256);
  }
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F2] 0-byte corrupt PNG rejected cleanly in Quick Analysis without creating quick run', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const runsBefore = (await window.evaluate(() => window.workspace.history())).filter((r) => r.mode === 'quick').length;
  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.edgeCases.zeroBytePng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();

  await window.getByRole('alert').filter({ hasText: /empty/i }).waitFor({ timeout: 15_000 });
  const runsAfter = (await window.evaluate(() => window.workspace.history())).filter((r) => r.mode === 'quick').length;
  assert.equal(runsAfter, runsBefore);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F2] non-image file (.pdf) rejected gracefully in Quick Analysis', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const runsBefore = (await window.evaluate(() => window.workspace.history())).filter((r) => r.mode === 'quick').length;
  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.docs.valid1EofPdf] } });
  await window.getByRole('button', { name: 'Choose image' }).click();

  await window.getByRole('alert').waitFor({ timeout: 15_000 });
  const runsAfter = (await window.evaluate(() => window.workspace.history())).filter((r) => r.mode === 'quick').length;
  assert.equal(runsAfter, runsBefore);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F2] EXIF orientation-6 JPEG preserves oriented dimensions (640x480) in Quick Analysis', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.exifRotatedJpg] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });

  await window.getByText('640 × 480 px', { exact: true }).waitFor();
  const latestRun = (await window.evaluate(() => window.workspace.history()))[0];
  const inspectTask = latestRun.tasks.find((t) => t.check === 'inspect');
  assert.equal(inspectTask?.observation?.metadata?.geometry?.exifOrientation, 6);
  assert.deepEqual(inspectTask?.observation?.metadata?.geometry?.orientedSize, [640, 480]);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F2] missing model weights shows explicit Unavailable/Inconclusive status rather than fake score', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f2', { mode: 'fast', modelLibrary: '' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.blankPng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });

  await window.locator('.qa-score-block').getByText('Unavailable', { exact: true }).waitFor();
  const latestRun = (await window.evaluate(() => window.workspace.history()))[0];
  const screenTask = latestRun.tasks.find((t) => t.check === 'screen');
  const swinTask = latestRun.tasks.find((t) => t.check === 'swin');
  const synTask = latestRun.tasks.find((t) => t.check === 'synthesis');
  assert.equal(screenTask?.state, 'unavailable');
  assert.equal(swinTask?.state, 'unavailable');
  assert.equal(synTask?.state, 'unavailable');
  assert.equal(synTask?.observation?.score, undefined);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F2] --quick with corrupt file path leaves app stable with zero pageErrors', async () => {
  const fx = await getFixtures();
  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, dataDir, assertNoPageErrors }) => {
    await window.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    await mockDialogs(app, { message: { response: 0 } });
    const child = spawnSecondInstance(dataDir, ['--quick', fx.edgeCases.textAsMp4]);
    try {
      await waitForChildExit(child, 15_000);
      await window.waitForTimeout(600);
      const calls = await getDialogCalls(app);
      assert.ok(calls.some((c) => c.kind === 'message'));
      assert.equal((await window.evaluate(() => window.workspace.history())).length, 0);
    } finally {
      await waitForChildExit(child, 2000);
    }
    assertNoPageErrors();
  });
});

/* ============================================================================
 * FEATURE F3: Cases List & Case/Legacy Import (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F3] Cases list displays accurate counts, status pills, priority, last updated, and media badges', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F3 Mixed Media Case',
    category: 'CCTV / Video Forensics',
    priority: 'high',
    questionedFiles: [fx.images.questionedPng, fx.video.cfrMp4, fx.audio.speechLike16kWav, fx.docs.valid1EofPdf],
  });

  await createCaseViaUI(window, app, {
    title: 'F3 OnHold Low Case',
    category: 'General Forensics',
    priority: 'low',
    questionedFiles: [fx.images.blankPng],
  });
  await window.evaluate(async () => {
    const cases = await window.workspace.cases();
    const target = cases.find((c) => c.title === 'F3 OnHold Low Case');
    await window.workspace.updateCaseMeta(target.id, { status: 'on_hold' });
  });

  await navigateTo(window, 'Cases');
  await window.getByRole('heading', { name: 'Cases', exact: true }).waitFor();
  const mixedRow = window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Mixed Media Case' });
  await mixedRow.waitFor();
  await mixedRow.getByText('1 IMG').waitFor();
  await mixedRow.getByText('1 VID').waitFor();
  await mixedRow.getByText('1 AUD').waitFor();
  await mixedRow.getByText('1 DOC').waitFor();
  await mixedRow.getByText('High', { exact: true }).waitFor();
  await mixedRow.getByText('Active', { exact: true }).waitFor();

  const holdRow = window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 OnHold Low Case' });
  await holdRow.getByText('On Hold', { exact: true }).waitFor();
  await holdRow.getByText('Low', { exact: true }).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F3] distinct UUID id vs sequential code (KD-CASE-YYYY-NNNN) across cases', async () => {
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const [c1, c2] = await window.evaluate(async () => {
    const a = await window.workspace.create('F3 Code Uniqueness A');
    const b = await window.workspace.create('F3 Code Uniqueness B');
    return [a, b];
  });
  assert.notEqual(c1.id, c2.id);
  assert.notEqual(c1.code, c2.code);
  assert.match(c1.code, /^KD-CASE-\d{4}-\d{4}$/);
  assert.match(c2.code, /^KD-CASE-\d{4}-\d{4}$/);
  assert.notEqual(c1.id, c1.code);

  await navigateTo(window, 'Cases');
  await window.locator('table.cases-table tbody tr').filter({ hasText: c1.code }).waitFor();
  await window.locator('table.cases-table tbody tr').filter({ hasText: c2.code }).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F3] search, status tabs, and attribute filter controls filter Cases list accurately', async () => {
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const uniqueTagCase = await window.evaluate(async () => {
    return window.workspace.create('F3 Filterable Alpha', { priority: 'high', category: 'Document Tampering', status: 'active' });
  });
  await window.evaluate(async () => {
    return window.workspace.create('F3 Filterable Beta', { priority: 'low', category: 'General Forensics', status: 'on_hold' });
  });

  await navigateTo(window, 'Cases');
  const searchBox = window.getByLabel('Find a case');
  await searchBox.fill(uniqueTagCase.code);
  await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Alpha' }).waitFor();
  assert.equal(await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Beta' }).count(), 0);

  await searchBox.fill('');
  await window.getByRole('tab', { name: /^On Hold/i }).click();
  await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Beta' }).waitFor();
  assert.equal(await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Alpha' }).count(), 0);

  await window.getByRole('tab', { name: /^All Cases/i }).click();
  await window.getByRole('button', { name: 'Filters' }).click();
  const popover = window.getByRole('dialog', { name: 'Case attribute filters' });
  await popover.locator('select').nth(1).selectOption('high');
  await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Alpha' }).waitFor();
  assert.equal(await window.locator('table.cases-table tbody tr').filter({ hasText: 'F3 Filterable Beta' }).count(), 0);
  await popover.getByRole('button', { name: 'Reset filters' }).click();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F3] Verify Report Package (openLegacy) verifies exported package offline', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f3-verify-');
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F3 Verify Package Case',
    questionedFiles: [fx.images.questionedPng],
  });
  await runForensicAnalysisAndWait(window);

  await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
  await window.getByRole('button', { name: 'Export report' }).click();
  await window.getByRole('checkbox', { name: /Include evidence/i }).check();
  await window.getByRole('button', { name: 'Choose export folder' }).click();
  await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

  const { readdirSync } = await import('node:fs');
  const pkgFolder = readdirSync(exportDir).find((n) => n.startsWith('KalDrishti-'));
  assert.ok(pkgFolder);
  const reportJsonPath = path.join(exportDir, pkgFolder, 'report.json');

  await navigateTo(window, 'Cases');
  await mockDialogs(app, { open: { canceled: false, filePaths: [reportJsonPath] } });
  await window.getByRole('button', { name: 'Open an existing report package' }).click();
  await window.getByText('Files match the package manifest.').waitFor();
  await window.getByRole('button', { name: 'Done' }).click();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F3] Import Case restores full case package (mediaIncluded: true) into fresh isolated workspace', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f3-restore-');
  let fullPkgReport = '';

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, {
      title: 'F3 Export To Restore',
      department: 'Digital Lab East',
      referenceNumber: 'DOC-F3-101',
      priority: 'high',
      questionedFiles: [fx.images.questionedPng],
      referenceFiles: [fx.images.referencePng],
    });
    await switchWorkspaceTab(window, 'Evidence');
    await window.locator('.cw-ev-full-row').filter({ hasText: 'reference.png' }).click();
    await runForensicAnalysisAndWait(window);

    await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
    await window.getByRole('button', { name: 'Export report' }).click();
    await window.getByRole('checkbox', { name: /Include evidence/i }).check();
    await window.getByRole('button', { name: 'Choose export folder' }).click();
    await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

    const { readdirSync } = await import('node:fs');
    const pkgFolder = readdirSync(exportDir).find((n) => n.startsWith('KalDrishti-'));
    fullPkgReport = path.join(exportDir, pkgFolder, 'report.json');
    assertNoPageErrors();
  });

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, assertNoPageErrors }) => {
    await navigateTo(window, 'Cases');
    await mockDialogs(app, { open: { canceled: false, filePaths: [fullPkgReport] } });
    await window.getByRole('button', { name: 'Import Case', exact: true }).click();
    await window.locator('.cw-header h1').filter({ hasText: 'F3 Export To Restore' }).waitFor({ timeout: 20_000 });
    await window.getByText(/Imported case "F3 Export To Restore"/).waitFor();

    const restoredCases = await window.evaluate(() => window.workspace.cases());
    assert.equal(restoredCases.length, 1);
    assert.equal(restoredCases[0].evidence.length, 2);
    assert.equal(restoredCases[0].department, 'Digital Lab East');
    const restoredRuns = await window.evaluate((id) => window.workspace.runs(id), restoredCases[0].id);
    assert.equal(restoredRuns.length, 1);
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F3] compact export (includeOriginals: false) rejected cleanly by Import Case without polluting DB', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f3-compact-');

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, {
      title: 'F3 Compact Source',
      questionedFiles: [fx.images.questionedPng],
    });
    await runForensicAnalysisAndWait(window);

    await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
    await window.getByRole('button', { name: 'Export report' }).click();
    // Leave Include evidence unchecked -> compact export
    await window.getByRole('button', { name: 'Choose export folder' }).click();
    await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

    const { readdirSync } = await import('node:fs');
    const pkgFolder = readdirSync(exportDir).find((n) => n.startsWith('KalDrishti-'));
    const compactReport = path.join(exportDir, pkgFolder, 'report.json');

    // Attempt import into fresh workspace
    await withIsolatedWorkspace({ mode: 'fast' }, async ({ app: app2, window: win2, assertNoPageErrors: noErr2 }) => {
      await navigateTo(win2, 'Cases');
      await mockDialogs(app2, { open: { canceled: false, filePaths: [compactReport] } });
      await win2.getByRole('button', { name: 'Import Case', exact: true }).click();
      await win2.getByRole('alert').filter({ hasText: /excludes evidence files/i }).waitFor({ timeout: 10_000 });
      assert.equal((await win2.evaluate(() => window.workspace.cases())).length, 0);
      noErr2();
    });
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F3] 1-byte tampered package fails SHA-256 verification on Verify and Import Case', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f3-tamper-');

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, {
      title: 'F3 Tamper Target',
      questionedFiles: [fx.images.questionedPng],
    });
    await runForensicAnalysisAndWait(window);

    await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
    await window.getByRole('button', { name: 'Export report' }).click();
    await window.getByRole('checkbox', { name: /Include evidence/i }).check();
    await window.getByRole('button', { name: 'Choose export folder' }).click();
    await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

    const { readdirSync } = await import('node:fs');
    const pkgFolder = readdirSync(exportDir).find((n) => n.startsWith('KalDrishti-'));
    const origPkg = path.join(exportDir, pkgFolder);
    const tamperedPkg = path.join(exportDir, 'tampered-pkg');
    await cp(origPkg, tamperedPkg, { recursive: true });

    const manifest = JSON.parse(await readFile(path.join(tamperedPkg, 'manifest.json'), 'utf8'));
    const artifactEntry = manifest.files.find((f) => f.path !== 'report.json' && f.path !== 'index.html');
    const targetFile = path.join(tamperedPkg, artifactEntry.path);
    const bytes = await readFile(targetFile);
    bytes[0] ^= 0xff; // 1-byte tamper preserving exact file size
    await writeFile(targetFile, bytes);

    await withIsolatedWorkspace({ mode: 'fast' }, async ({ app: app2, window: win2, assertNoPageErrors: noErr2 }) => {
      await navigateTo(win2, 'Cases');
      const tamperedReport = path.join(tamperedPkg, 'report.json');
      await mockDialogs(app2, { open: { canceled: false, filePaths: [tamperedReport] } });
      await win2.getByRole('button', { name: 'Open an existing report package' }).click();
      await win2.getByRole('alert').filter({ hasText: /failed verification/i }).waitFor({ timeout: 10_000 });
      await dismissNoticeAndDialogs(win2);

      await win2.getByRole('button', { name: 'Import Case', exact: true }).click();
      await win2.getByRole('alert').filter({ hasText: /failed verification/i }).waitFor({ timeout: 10_000 });
      assert.equal((await win2.evaluate(() => window.workspace.cases())).length, 0);
      noErr2();
    });
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F3] duplicate caseId + runId package import is blocked safely', async () => {
  const fx = await getFixtures();
  const exportDir = await makeTempDir('kd-e2e-f3-dup-');

  await withIsolatedWorkspace({ mode: 'fast' }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, {
      title: 'F3 Duplicate Import Block',
      questionedFiles: [fx.images.questionedPng],
    });
    await runForensicAnalysisAndWait(window);

    await mockDialogs(app, { open: { canceled: false, filePaths: [exportDir] } });
    await window.getByRole('button', { name: 'Export report' }).click();
    await window.getByRole('checkbox', { name: /Include evidence/i }).check();
    await window.getByRole('button', { name: 'Choose export folder' }).click();
    await window.getByText(/Verified report saved to/i).waitFor({ timeout: 15_000 });

    const { readdirSync } = await import('node:fs');
    const pkgFolder = readdirSync(exportDir).find((n) => n.startsWith('KalDrishti-'));
    const reportPath = path.join(exportDir, pkgFolder, 'report.json');

    await navigateTo(window, 'Cases');
    await mockDialogs(app, { open: { canceled: false, filePaths: [reportPath] } });
    await window.getByRole('button', { name: 'Import Case', exact: true }).click();
    await window.getByRole('alert').filter({ hasText: /already exist/i }).waitFor({ timeout: 10_000 });
    const matching = (await window.evaluate(() => window.workspace.cases())).filter((c) => c.title === 'F3 Duplicate Import Block');
    assert.equal(matching.length, 1);
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F3] cancelled file dialog on Import Case and Verify Report Package leaves Cases unchanged', async () => {
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Cases');
  const beforeCases = await window.evaluate(() => window.workspace.cases());
  await mockDialogs(app, { open: { canceled: true, filePaths: [] } });

  await window.getByRole('button', { name: 'Import Case', exact: true }).click();
  await window.waitForTimeout(250);
  await window.getByRole('button', { name: 'Open an existing report package' }).click();
  await window.waitForTimeout(250);

  const afterCases = await window.evaluate(() => window.workspace.cases());
  assert.equal(afterCases.length, beforeCases.length);
  assert.equal(await window.getByRole('alert').count(), 0);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F3] empty search/filter renders clean empty state with zero pageErrors', async () => {
  const session = await getSharedSession('f3', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Cases');
  const searchBox = window.getByLabel('Find a case');
  await searchBox.fill('NO-MATCH-QUERY-XYZ-98765');
  await window.getByRole('heading', { name: 'No matching cases', exact: true }).waitFor();
  await searchBox.fill('');
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

/* ============================================================================
 * FEATURE F4: 4-Step Case Creation & Partial Batch Import (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F4] full 4-step wizard persists all metadata, team, and questioned/reference roles', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F4 Full Wizard Persistence',
    category: 'Document Tampering',
    priority: 'high',
    caseType: 'Verification',
    description: 'Testing full 4-step metadata retention.',
    tags: ['wizard', 'e2e'],
    department: 'Special Forensics Unit',
    referenceNumber: 'DOCKET-F4-2026',
    dueDate: '2026-12-31',
    accessLevel: 'Private',
    team: [{ name: 'Examiner Priya', role: 'Analyst' }],
    questionedFiles: [fx.images.questionedPng],
    referenceFiles: [fx.images.referencePng],
  });

  const cases = await window.evaluate(() => window.workspace.cases());
  const created = cases.find((c) => c.title === 'F4 Full Wizard Persistence');
  assert.ok(created);
  assert.equal(created.category, 'Document Tampering');
  assert.equal(created.priority, 'high');
  assert.equal(created.caseType, 'Verification');
  assert.equal(created.department, 'Special Forensics Unit');
  assert.equal(created.referenceNumber, 'DOCKET-F4-2026');
  assert.equal(created.dueDate, '2026-12-31');
  assert.equal(created.accessLevel, 'Private');
  assert.deepEqual(created.tags, ['wizard', 'e2e']);
  assert.ok(created.team.some((m) => m.name === 'Examiner Priya' && m.role === 'Analyst'));
  assert.equal(created.evidence.find((e) => e.name === 'questioned.png')?.role, 'questioned');
  assert.equal(created.evidence.find((e) => e.name === 'reference.png')?.role, 'reference');
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F4] multi-file batch import saves valid image, video, audio, and document with SHA-256', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F4 Multi-Media Batch',
    questionedFiles: [
      fx.images.questionedPng,
      fx.video.cfrMp4,
      fx.audio.speechLike16kWav,
      fx.docs.valid1EofPdf,
    ],
  });

  const created = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F4 Multi-Media Batch');
  assert.equal(created.evidence.length, 4);
  const byName = Object.fromEntries(created.evidence.map((e) => [e.name, e]));
  assert.equal(byName['questioned.png'].mediaKind, 'image');
  assert.equal(byName['cfr.mp4'].mediaKind, 'video');
  assert.equal(byName['speechLike16k.wav'].mediaKind, 'audio');
  assert.equal(byName['valid1Eof.pdf'].mediaKind, 'document');
  assert.equal(byName['questioned.png'].sha256, await sha256File(fx.images.questionedPng));
  assert.equal(byName['cfr.mp4'].sha256, await sha256File(fx.video.cfrMp4));
  assert.equal(byName['speechLike16k.wav'].sha256, await sha256File(fx.audio.speechLike16kWav));
  assert.equal(byName['valid1Eof.pdf'].sha256, await sha256File(fx.docs.valid1EofPdf));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F4] partial batch import reports per-file saved and failed status in Step 4 UI', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Cases');
  await window.getByRole('button', { name: /^New Case$/i }).click();
  await window.locator('#case-title-input').fill('F4 Partial Batch UI');
  await window.getByRole('button', { name: /Next:\s*Add Evidence/i }).click();

  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.questionedPng, fx.edgeCases.textAsMp4] } });
  await window.getByRole('button', { name: /Add Questioned Media/i }).click();
  await window.locator('.wiz-staged-row').first().waitFor();

  await window.getByRole('button', { name: /Next:\s*Team & Access/i }).click();
  await window.getByRole('button', { name: /Next:\s*Review & Create/i }).click();
  await window.locator('.wiz-side-actions').getByRole('button', { name: /^Create Case$/i }).click();

  await window.getByRole('alert').filter({ hasText: /1 file\(s\) saved, 1 file\(s\) failed/i }).waitFor({ timeout: 20_000 });
  const cards = window.locator('.wiz-rev-ev-card');
  await cards.filter({ hasText: 'questioned.png' }).getByText('Saved', { exact: true }).waitFor();
  await cards.filter({ hasText: 'textAsMp4.mp4' }).locator('.qa-pill.tone-rose').waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F4] Retry Failed Imports adds fixed items without duplicating already-saved evidence or case', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const uniqueTitle = 'F4 Retry Failed Dedup UI';
  await navigateTo(window, 'Cases');
  await window.getByRole('button', { name: /^New Case$/i }).click();
  await window.locator('#case-title-input').fill(uniqueTitle);
  await window.getByRole('button', { name: /Next:\s*Add Evidence/i }).click();

  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.questionedPng, fx.edgeCases.textAsMp4] } });
  await window.getByRole('button', { name: /Add Questioned Media/i }).click();
  await window.locator('.wiz-staged-row').first().waitFor();

  await window.getByRole('button', { name: /Next:\s*Team & Access/i }).click();
  await window.getByRole('button', { name: /Next:\s*Review & Create/i }).click();
  await window.locator('.wiz-side-actions').getByRole('button', { name: /^Create Case$/i }).click();
  await window.getByRole('alert').filter({ hasText: /1 file\(s\) saved, 1 file\(s\) failed/i }).waitFor({ timeout: 20_000 });

  await window.getByRole('button', { name: 'Remove textAsMp4.mp4' }).click();
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.referencePng] } });
  await window.getByRole('button', { name: 'Add Reference' }).click();
  await window.locator('.wiz-rev-ev-card').filter({ hasText: 'reference.png' }).waitFor();

  await window.getByRole('button', { name: 'Retry Failed Imports' }).click();
  await window.locator('.cw-header h1').filter({ hasText: uniqueTitle }).waitFor({ timeout: 20_000 });

  const matching = (await window.evaluate(() => window.workspace.cases())).filter((c) => c.title === uniqueTitle);
  assert.equal(matching.length, 1);
  assert.equal(matching[0].evidence.length, 2);
  assert.ok(matching[0].evidence.some((e) => e.name === 'questioned.png' && e.role === 'questioned'));
  assert.ok(matching[0].evidence.some((e) => e.name === 'reference.png' && e.role === 'reference'));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F4] same file imported under distinct roles (questioned vs reference) succeeds without false dedup', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F4 Distinct Role Same Bytes'));
  const res = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [
    { path: p, role: 'questioned' },
    { path: p, role: 'reference' },
  ]), { cid: created.id, p: fx.images.questionedPng });

  assert.equal(res.failed.length, 0);
  assert.equal(res.saved.length, 2);
  assert.equal(res.saved[0].deduplicated, false);
  assert.equal(res.saved[1].deduplicated, false);
  assert.equal(res.caseRecord.evidence.length, 2);
  assert.equal(res.caseRecord.evidence[0].sha256, res.caseRecord.evidence[1].sha256);
  assert.notEqual(res.caseRecord.evidence[0].id, res.caseRecord.evidence[1].id);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F4] duplicate sha256 + role in same case deduplicates cleanly with deduplicated: true', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F4 Same Role Dedup'));
  const first = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.images.questionedPng });
  assert.equal(first.saved[0].deduplicated, false);

  const second = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.images.questionedPng });
  assert.equal(second.failed.length, 0);
  assert.equal(second.saved[0].deduplicated, true);
  assert.equal(second.caseRecord.evidence.length, 1);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F4] 0-byte file rejected cleanly during batch import', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F4 Zero Byte Reject'));
  const res = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.edgeCases.zeroBytePng });
  assert.equal(res.saved.length, 0);
  assert.equal(res.failed.length, 1);
  assert.match(res.failed[0].reason, /empty/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F4] MZ executable, ELF binary, and HTML spoofed files rejected by magic-byte sniffer', async () => {
  const tmpDir = await makeTempDir('kd-e2e-f4-spoof-');
  const mzFile = path.join(tmpDir, 'mz-spoof.png');
  const elfFile = path.join(tmpDir, 'elf-spoof.png');
  const htmlFile = path.join(tmpDir, 'html-spoof.png');
  await writeFile(mzFile, Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-pe'));
  await writeFile(elfFile, Buffer.from('\x7fELF\x02\x01\x01\x00fake-elf'));
  await writeFile(htmlFile, '<!DOCTYPE html><html><script>alert(1)</script></html>', 'utf8');

  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F4 Magic Spoof Reject'));
  const res = await window.evaluate(({ cid, files }) => window.workspace.importFiles(cid, files), {
    cid: created.id,
    files: [
      { path: mzFile, role: 'questioned' },
      { path: elfFile, role: 'questioned' },
      { path: htmlFile, role: 'questioned' },
    ],
  });

  assert.equal(res.saved.length, 0);
  assert.equal(res.failed.length, 3);
  assert.match(res.failed[0].reason, /Executable/i);
  assert.match(res.failed[1].reason, /Executable/i);
  assert.match(res.failed[2].reason, /HTML or script/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F4] wrong extension (PDF bytes named .png and PNG bytes named .jpg) rejected cleanly', async () => {
  const fx = await getFixtures();
  const tmpDir = await makeTempDir('kd-e2e-f4-ext-');
  const pdfAsPng = path.join(tmpDir, 'pdfAsPng.png');
  await copyFile(fx.docs.valid1EofPdf, pdfAsPng);

  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F4 Wrong Extension Reject'));
  const res = await window.evaluate(({ cid, a, b }) => window.workspace.importFiles(cid, [
    { path: a, role: 'questioned' },
    { path: b, role: 'questioned' },
  ]), { cid: created.id, a: pdfAsPng, b: fx.edgeCases.pngAsJpg });

  assert.equal(res.saved.length, 0);
  assert.equal(res.failed.length, 2);
  assert.match(res.failed[0].reason, /header|format/i);
  assert.match(res.failed[1].reason, /header|format/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F4] missing required title in wizard disables Create Case and warns examiner', async () => {
  const session = await getSharedSession('f4', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await navigateTo(window, 'Cases');
  await window.getByRole('button', { name: /^New Case$/i }).click();
  await window.locator('#case-title-input').fill('   ');
  await window.getByRole('button', { name: /Next:\s*Add Evidence/i }).click();
  await window.getByRole('button', { name: /Next:\s*Team & Access/i }).click();
  await window.getByRole('button', { name: /Next:\s*Review & Create/i }).click();

  await window.getByText('Case Title Required', { exact: true }).waitFor();
  const createBtn = window.locator('.wiz-side-actions').getByRole('button', { name: /^Create Case$/i });
  assert.equal(await createBtn.isDisabled(), true);
  await window.getByRole('button', { name: 'Cases', exact: true }).first().click().catch(() => {});
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

/* ============================================================================
 * FEATURE F5: 8-Tab Case Workspace (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F5] Overview tab renders stored counts, metadata summary, and timestamps', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F5 Overview Case',
    department: 'Cyber Forensics',
    referenceNumber: 'REF-F5-OV',
    tags: ['overview-tag'],
    questionedFiles: [fx.images.questionedPng],
    referenceFiles: [fx.images.referencePng],
  });
  await runForensicAnalysisAndWait(window);
  await switchWorkspaceTab(window, 'Overview');

  const kpis = window.locator('.cw-kpi-4 .ev-kpi');
  await kpis.filter({ hasText: 'Evidence Items' }).getByText('2').waitFor();
  await kpis.filter({ hasText: 'Investigation Progress' }).getByText('100%').waitFor();
  await window.getByText('Cyber Forensics').waitFor();
  await window.getByText('REF-F5-OV').waitFor();
  await window.getByText('2 item(s) SHA-256 preserved').waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F5] Evidence tab renders originals, previews, SHA-256 copy, roles, and video/audio player with keyframe seek', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F5 Media Inspector Case',
    questionedFiles: [fx.images.questionedPng, fx.video.cfrMp4, fx.audio.speechLike16kWav],
    referenceFiles: [fx.images.referencePng],
  });
  await switchWorkspaceTab(window, 'Evidence');

  const inspector = window.getByRole('region', { name: 'Evidence inspector' });
  const expectedImgSha = await sha256File(fx.images.questionedPng);
  await inspector.getByText(expectedImgSha).waitFor();

  // Select video item -> verify <video> player + keyframe seek
  await window.locator('.cw-ev-full-row').filter({ hasText: 'cfr.mp4' }).click();
  const videoEl = inspector.locator('video.cw-media-player');
  await videoEl.waitFor();
  const videoSrc = await videoEl.getAttribute('src');
  assert.match(videoSrc || '', /^kaldrishti-media:\/\/case\//);
  const seekButtons = inspector.getByRole('button', { name: /^Seek / });
  assert.ok((await seekButtons.count()) >= 2);
  await seekButtons.last().click();
  const currentTime = await videoEl.evaluate((v) => v.currentTime);
  assert.ok(currentTime > 0, `Expected video.currentTime > 0 after keyframe seek, got ${currentTime}`);

  // Select audio item -> verify <audio> player
  await window.locator('.cw-ev-full-row').filter({ hasText: 'speechLike16k.wav' }).click();
  const audioEl = inspector.locator('audio.cw-audio-bar');
  await audioEl.waitFor();
  assert.match((await audioEl.getAttribute('src')) || '', /^kaldrishti-media:\/\/case\//);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F5] Timeline tab renders 3 distinct sections (Custody, Media Intervals, Assertions)', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await ensureAnalyzedCase(window, app, {
    title: 'F5 Overview Case',
    department: 'Cyber Forensics',
    referenceNumber: 'REF-F5-OV',
    tags: ['overview-tag'],
    questionedFiles: [fx.images.questionedPng],
    referenceFiles: [fx.images.referencePng],
  });
  await window.evaluate(async () => {
    const c = (await window.workspace.cases()).find((x) => x.title === 'F5 Overview Case');
    const runs = await window.workspace.runs(c.id);
    await window.workspace.addCaseNote(c.id, 'F5 timeline assertion note');
    await window.workspace.updateCaseMeta(c.id, {
      reportDraftsByRun: {
        [runs[0].id]: { status: 'reviewed', disposition: 'confirm', dispositionNote: 'Confirmed in F5', updatedAt: new Date().toISOString() },
      },
    });
  });
  await openCaseByTitle(window, 'F5 Overview Case');
  await switchWorkspaceTab(window, 'Timeline');

  await window.getByRole('heading', { name: /1\. Custody & Execution Events/ }).waitFor();
  await window.getByRole('heading', { name: /2\. Observed Media Intervals/ }).waitFor();
  await window.getByRole('heading', { name: /3\. Examiner Assertions & Disposition/ }).waitFor();
  await window.getByText(/F5 timeline assertion note/).waitFor();
  await window.getByText(/Report Disposition: confirm/).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F5] Team tab renders Descriptive Local Metadata Only banner and persists accessLevel and members', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await ensureAnalyzedCase(window, app, {
    title: 'F5 Overview Case',
    questionedFiles: [fx.images.questionedPng],
  });
  await openCaseByTitle(window, 'F5 Overview Case');
  await switchWorkspaceTab(window, 'Team');

  await window.getByText('Descriptive Local Metadata Only', { exact: true }).waitFor();
  await window.getByLabel('Case access label').selectOption('Organization');
  await window.getByPlaceholder('Add collaborator name...').fill('Dr. Verma');
  await window.locator('.wiz-team-add select').selectOption('Reviewer');
  await window.locator('.wiz-team-add').getByRole('button', { name: /^Add$/i }).click();
  await window.getByText('Dr. Verma').waitFor();

  const updated = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F5 Overview Case');
  assert.equal(updated.accessLevel, 'Organization');
  assert.ok(updated.team.some((m) => m.name === 'Dr. Verma' && m.role === 'Reviewer'));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F5] Notes tab links note to evidence/run/task and Reports tab renders strictly mode === case runs', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await ensureAnalyzedCase(window, app, {
    title: 'F5 Overview Case',
    questionedFiles: [fx.images.questionedPng],
  });

  // Create a quick run as well so we verify Reports excludes quick runs
  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.blankPng] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });

  await openCaseByTitle(window, 'F5 Overview Case');
  await switchWorkspaceTab(window, 'Notes');

  await window.getByLabel('Link note to evidence').selectOption({ index: 1 });
  await window.getByLabel('Link note to run').selectOption({ index: 1 });
  await window.getByLabel('Link note to check').selectOption({ index: 1 });
  await window.getByPlaceholder(/Record investigative findings/).fill('F5 triple-linked forensic note');
  await window.getByRole('button', { name: 'Save Case Note' }).click();
  await window.getByText(/Linked:.*questioned\.png · Run/).waitFor();

  await switchWorkspaceTab(window, 'Reports');
  const reportsTab = window.getByRole('tab', { name: /^Reports \(1\)$/ });
  assert.equal(await reportsTab.count(), 1);
  await window.getByText(/Run [A-F0-9]{8} \(Forensic\)/).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F5] Evidence tab handles audio and document cleanly without broken img elements', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F5 Audio Doc Render Check',
    questionedFiles: [fx.audio.speechLike16kWav, fx.docs.valid1EofPdf],
  });
  await switchWorkspaceTab(window, 'Evidence');
  const inspector = window.getByRole('region', { name: 'Evidence inspector' });

  await window.locator('.cw-ev-full-row').filter({ hasText: 'speechLike16k.wav' }).click();
  await inspector.locator('audio.cw-audio-bar').waitFor();
  const audioImgOk = await inspector.locator('img').evaluateAll((imgs) => imgs.every((i) => i.complete && i.naturalWidth > 0));
  assert.equal(audioImgOk, true);

  await window.locator('.cw-ev-full-row').filter({ hasText: 'valid1Eof.pdf' }).click();
  await inspector.getByText('DOCUMENT (PDF)').waitFor();
  const docImgOk = await inspector.locator('img').evaluateAll((imgs) => imgs.every((i) => i.complete && i.naturalWidth > 0));
  assert.equal(docImgOk, true);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F5] Notes tab rejects blank whitespace note safely in UI and IPC', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await ensureAnalyzedCase(window, app, {
    title: 'F5 Overview Case',
    questionedFiles: [fx.images.questionedPng],
  });
  await openCaseByTitle(window, 'F5 Overview Case');
  await switchWorkspaceTab(window, 'Notes');

  await window.getByPlaceholder(/Record investigative findings/).fill('   \t\n  ');
  assert.equal(await window.getByRole('button', { name: 'Save Case Note' }).isDisabled(), true);

  const errMsg = await window.evaluate(async () => {
    const c = (await window.workspace.cases()).find((x) => x.title === 'F5 Overview Case');
    try {
      await window.workspace.addCaseNote(c.id, '   \n  ');
      return null;
    } catch (err) {
      return err.message;
    }
  });
  assert.match(errMsg || '', /Enter a case note/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F5] switching cases resets workspace tab state without cross-case or cross-run leak', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const cA = await ensureAnalyzedCase(window, app, {
    title: 'F5 Overview Case',
    questionedFiles: [fx.images.questionedPng],
  });
  await window.evaluate((cid) => window.workspace.addCaseNote(cid, 'F5 Case A isolated note'), cA.id);
  const cB = await window.evaluate(() => window.workspace.create('F5 Isolated Case B'));

  await openCaseByTitle(window, 'F5 Overview Case');
  await switchWorkspaceTab(window, 'Notes');
  await window.getByText('F5 Case A isolated note').waitFor();

  await openCaseByTitle(window, cB.title);
  // Must reset to Overview and must not contain Case A notes
  const overviewSelected = await window.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected');
  assert.equal(overviewSelected, 'true');
  assert.equal(await window.getByText('F5 Case A isolated note').count(), 0);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F5] Team accessLevel persists across full Electron close and relaunch', async () => {
  const tempDir = await makeTempDir('kd-e2e-f5-persist-');
  const dataDir = path.join(tempDir, 'appdata');

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, { title: 'F5 Persist Team Case' });
    await switchWorkspaceTab(window, 'Team');
    await window.getByLabel('Case access label').selectOption('Private');
    await window.getByPlaceholder('Add collaborator name...').fill('Lead Two');
    await window.locator('.wiz-team-add').getByRole('button', { name: /^Add$/i }).click();
    await window.getByText('Lead Two').waitFor();
    assertNoPageErrors();
  });

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ window, assertNoPageErrors }) => {
    await openCaseByTitle(window, 'F5 Persist Team Case');
    await switchWorkspaceTab(window, 'Team');
    assert.equal(await window.getByLabel('Case access label').inputValue(), 'Private');
    await window.getByText('Lead Two').waitFor();
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F5] Reports tab excludes quick runs and renders clean empty state on zero-run cases', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f5', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  // Create a quick run and inspect its own promoted case's Reports tab (must have 0 case reports!)
  await navigateTo(window, 'Quick analysis');
  await mockDialogs(app, { open: { canceled: false, filePaths: [fx.images.tiny10x10Png] } });
  await window.getByRole('button', { name: 'Choose image' }).click();
  await window.getByRole('heading', { name: 'Quick Analysis — Results', exact: true }).waitFor({ timeout: 30_000 });
  await window.getByRole('button', { name: 'Add to Case' }).click();
  await window.getByRole('tablist', { name: 'Case workspace sections' }).waitFor();

  await switchWorkspaceTab(window, 'Reports');
  await window.getByRole('tab', { name: /^Reports \(0\)$/ }).waitFor();
  await window.getByText(/No formal case analysis runs recorded yet/i).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

/* ============================================================================
 * FEATURE F6: Analysis Plan, Selective Execution & Telemetry (5 Tier 1 + 5 Tier 2)
 * ============================================================================ */

e2eTest('[Tier 1][F6] Analysis tab syncs checkbox selection to live api.plan compatibility rows', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F6 Selective Plan Case',
    questionedFiles: [fx.images.questionedPng, fx.audio.speechLike16kWav],
    referenceFiles: [fx.images.referencePng],
  });
  await switchWorkspaceTab(window, 'Evidence');
  await window.locator('.cw-ev-full-row').filter({ hasText: 'reference.png' }).click();
  await switchWorkspaceTab(window, 'Analysis');

  await window.getByText('questioned.png (IMAGE)').waitFor();
  await window.getByText('speechLike16k.wav (AUDIO)').waitFor();

  // Uncheck audio -> Analysis Scope must drop speechLike16k.wav and retain questioned.png with compare=Ready
  const audioCb = window.getByRole('checkbox', { name: 'Include speechLike16k.wav in analysis' });
  await audioCb.uncheck();
  await window.waitForTimeout(200);
  assert.equal(await window.getByText('speechLike16k.wav (AUDIO)').count(), 0);
  await window.getByText(/SIFT reference alignment · Ready/i).waitFor();
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F6] Run Forensic Analysis executes only selected evidence and updates counts and log', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const existing = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F6 Selective Plan Case');
  if (!existing) {
    await createCaseViaUI(window, app, {
      title: 'F6 Selective Plan Case',
      questionedFiles: [fx.images.questionedPng, fx.audio.speechLike16kWav],
      referenceFiles: [fx.images.referencePng],
    });
  }
  await openCaseByTitle(window, 'F6 Selective Plan Case');
  await switchWorkspaceTab(window, 'Analysis');
  const audioCb = window.getByRole('checkbox', { name: 'Include speechLike16k.wav in analysis' });
  if (await audioCb.isChecked()) await audioCb.uncheck();

  await runForensicAnalysisAndWait(window);
  const cases = await window.evaluate(() => window.workspace.cases());
  const target = cases.find((c) => c.title === 'F6 Selective Plan Case');
  const qImg = target.evidence.find((e) => e.name === 'questioned.png');
  const runs = await window.evaluate((id) => window.workspace.runs(id), target.id);
  const latest = runs[0];
  assert.ok(latest.tasks.length > 0);
  assert.ok(latest.tasks.every((t) => t.evidenceId === qImg.id), 'Expected tasks only for selected evidenceId');
  assert.ok(latest.events.length >= latest.tasks.length);

  await switchWorkspaceTab(window, 'Analysis');
  await window.locator('.cw-an-timers').getByText(`${latest.tasks.length} / ${latest.tasks.length}`).waitFor();
  assert.ok((await window.locator('.cw-log-list .cw-log-row').count()) >= latest.tasks.length);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F6] api.metrics() returns live CPU/RAM and GPU/VRAM telemetry on first call', async () => {
  await withIsolatedWorkspace({ mode: 'fast' }, async ({ window, assertNoPageErrors }) => {
    const metrics = await window.evaluate(() => window.workspace.metrics());
    assert.ok(typeof metrics.cpuModel === 'string' && metrics.cpuModel.length > 0);
    assert.ok(typeof metrics.cpuPercent === 'number' && metrics.cpuPercent >= 0);
    assert.ok(metrics.memoryTotalGb > 0);
    assert.ok(metrics.memoryUsedGb > 0);

    let hasNvidiaSmi = false;
    try {
      execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
      hasNvidiaSmi = true;
    } catch {}
    if (hasNvidiaSmi) {
      assert.ok(metrics.gpuName && metrics.gpuName.length > 0);
      assert.ok(typeof metrics.vramTotalGb === 'number' && metrics.vramTotalGb > 0);
    }
    assertNoPageErrors();
  });
});

e2eTest('[Tier 1][F6] Cancel aborts active run cleanly, kills worker tree, and sets run.state=cancelled', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  await createCaseViaUI(window, app, {
    title: 'F6 Cancel And Resume Case',
    questionedFiles: [fx.video.cfrMp4, fx.video.vfrMp4, fx.video.sceneCutMp4],
  });
  await switchWorkspaceTab(window, 'Analysis');
  await window.locator('.cw-head-actions').getByRole('button', { name: /Run Forensic Analysis|Run analysis/i }).click();

  const stopBtn = window.locator('.cancel-run-btn');
  await stopBtn.waitFor({ timeout: 10_000 });
  await stopBtn.click();

  await window.locator('.cw-header .cw-head-meta').getByText('Cancelled', { exact: true }).waitFor({ timeout: 20_000 });
  const target = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F6 Cancel And Resume Case');
  const runs = await window.evaluate((id) => window.workspace.runs(id), target.id);
  assert.equal(runs[0].state, 'cancelled');
  assert.ok(runs[0].completedAt);
  assert.equal(runs[0].observedEtaSec, null);
  assert.ok(runs[0].tasks.some((t) => t.state === 'cancelled'));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F6] Retry Unfinished resumes cancelled run cleanly and freezes Elapsed at completedAt', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  let target = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F6 Cancel And Resume Case');
  let hasCancelled = false;
  if (target) {
    const runs = await window.evaluate((id) => window.workspace.runs(id), target.id);
    hasCancelled = runs[0]?.state === 'cancelled';
  }
  if (!hasCancelled) {
    await createCaseViaUI(window, app, {
      title: 'F6 Cancel And Resume Case',
      questionedFiles: [fx.video.cfrMp4, fx.video.vfrMp4, fx.video.sceneCutMp4],
    });
    await switchWorkspaceTab(window, 'Analysis');
    await window.locator('.cw-head-actions').getByRole('button', { name: /Run Forensic Analysis|Run analysis/i }).click();
    const stopBtn = window.locator('.cancel-run-btn');
    await stopBtn.waitFor({ timeout: 10_000 });
    await stopBtn.click();
    await window.locator('.cw-header .cw-head-meta').getByText('Cancelled', { exact: true }).waitFor({ timeout: 20_000 });
  } else {
    await openCaseByTitle(window, 'F6 Cancel And Resume Case');
    await switchWorkspaceTab(window, 'Analysis');
  }

  await window.getByRole('button', { name: 'Retry Unfinished' }).click();
  await window.locator('.cw-header .cw-head-meta').getByText(/^(?:Finished|Limited coverage)$/).waitFor({ timeout: 60_000 });

  await switchWorkspaceTab(window, 'Analysis');
  const elapsedBefore = await window.locator('.cw-an-timers b').first().textContent();
  await window.waitForTimeout(2100);
  const elapsedAfter = await window.locator('.cw-an-timers b').first().textContent();
  assert.equal(elapsedBefore, elapsedAfter, 'Elapsed must stay frozen once run reaches completedAt');

  target = (await window.evaluate(() => window.workspace.cases())).find((c) => c.title === 'F6 Cancel And Resume Case');
  const run = (await window.evaluate((id) => window.workspace.runs(id), target.id))[0];
  assert.ok(run.completedAt);
  assert.equal(run.observedEtaSec, null);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F6] empty evidenceIds or zero-evidence case prevents invalid empty analysis run', async () => {
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const emptyCase = await window.evaluate(() => window.workspace.create('F6 Empty Evidence Case'));
  await openCaseByTitle(window, 'F6 Empty Evidence Case');
  await switchWorkspaceTab(window, 'Analysis');
  assert.equal(await window.locator('.cw-head-actions').getByRole('button', { name: /Run Forensic Analysis|Run analysis/i }).isDisabled(), true);

  const res = await window.evaluate(async (cid) => {
    const bogusPlan = await window.workspace.plan(cid, undefined, ['00000000-0000-4000-8000-000000000000']);
    let startErr = '';
    try {
      await window.workspace.start(cid);
    } catch (err) {
      startErr = err.message;
    }
    return { bogusPlan, startErr };
  }, emptyCase.id);
  assert.deepEqual(res.bogusPlan, []);
  assert.match(res.startErr, /Add a questioned evidence item/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F6] compare with audio/document reference or audio questioned marks inapplicable', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const c = await window.evaluate(() => window.workspace.create('F6 Compat Matrix Case'));
  const batch = await window.evaluate(({ cid, files }) => window.workspace.importFiles(cid, files), {
    cid: c.id,
    files: [
      { path: fx.images.questionedPng, role: 'questioned' },
      { path: fx.audio.speechLike16kWav, role: 'questioned' },
      { path: fx.docs.valid1EofPdf, role: 'questioned' },
      { path: fx.images.referencePng, role: 'reference' },
      { path: fx.audio.silent16kWav, role: 'reference' },
    ],
  });
  const evs = batch.caseRecord.evidence;
  const imgQ = evs.find((e) => e.name === 'questioned.png');
  const audQ = evs.find((e) => e.name === 'speechLike16k.wav');
  const docQ = evs.find((e) => e.name === 'valid1Eof.pdf');
  const imgR = evs.find((e) => e.name === 'reference.png');
  const audR = evs.find((e) => e.name === 'silent16k.wav');

  const plans = await window.evaluate(async ({ cid, imgQId, audQId, docQId, imgRId, audRId }) => ({
    imgVsAudRef: await window.workspace.plan(cid, audRId, [imgQId]),
    audVsImgRef: await window.workspace.plan(cid, imgRId, [audQId]),
    docVsImgRef: await window.workspace.plan(cid, imgRId, [docQId]),
  }), { cid: c.id, imgQId: imgQ.id, audQId: audQ.id, docQId: docQ.id, imgRId: imgR.id, audRId: audR.id });

  assert.equal(plans.imgVsAudRef.find((r) => r.check === 'compare')?.readiness, 'inapplicable');
  assert.equal(plans.audVsImgRef.find((r) => r.check === 'compare')?.readiness, 'inapplicable');
  assert.equal(plans.docVsImgRef.find((r) => r.check === 'compare')?.readiness, 'inapplicable');
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F6] simulated crash/restart with running run in SQLite recovers stale lock to interrupted on relaunch', async () => {
  const fx = await getFixtures();
  const tempDir = await makeTempDir('kd-e2e-f6-stale-');
  const dataDir = path.join(tempDir, 'appdata');
  let caseId = '';
  const staleRunId = '99999999-aaaa-4999-8999-999999999999';
  const staleTask1 = '88888888-aaaa-4888-8888-888888888881';
  const staleTask2 = '88888888-aaaa-4888-8888-888888888882';

  const s1 = await launchApp({ mode: 'fast', dataDir });
  try {
    const created = await s1.window.evaluate(() => window.workspace.create('F6 Stale Lock Case'));
    caseId = created.id;
    const batch = await s1.window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: caseId, p: fx.images.questionedPng });
    const evId = batch.saved[0].evidenceId;
    await s1.close({ removeDataDir: false });

    const db = new DatabaseSync(path.join(dataDir, 'workspace', 'workspace.sqlite'));
    db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(staleRunId, caseId, JSON.stringify({
      id: staleRunId,
      caseId,
      mode: 'case',
      createdAt: new Date().toISOString(),
      observedEtaSec: 42,
      state: 'running',
      tasks: [
        { id: staleTask1, evidenceId: evId, check: 'inspect', state: 'running', attempts: 1 },
        { id: staleTask2, evidenceId: evId, check: 'physical', state: 'queued', attempts: 0 },
      ],
      events: [],
      reviews: [],
    }));
    db.close();
  } catch (err) {
    await s1.close({ removeDataDir: false }).catch(() => {});
    throw err;
  }

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ window, assertNoPageErrors }) => {
    const recovered = (await window.evaluate((cid) => window.workspace.runs(cid), caseId)).find((r) => r.id === staleRunId);
    assert.equal(recovered?.state, 'interrupted');
    assert.equal(recovered?.tasks[0].state, 'interrupted');
    assert.equal(recovered?.tasks[1].state, 'interrupted');
    assert.ok(recovered?.completedAt);
    assert.equal(recovered?.observedEtaSec, null);

    await openCaseByTitle(window, 'F6 Stale Lock Case');
    await switchWorkspaceTab(window, 'Analysis');
    await window.getByRole('button', { name: 'Retry Unfinished' }).waitFor();
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F6] cancel on already-completed or idle run is a safe no-op', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const finishedCase = await ensureAnalyzedCase(window, app, {
    title: 'F6 Completed Cancel Noop Case',
    questionedFiles: [fx.images.questionedPng],
  });
  const beforeRun = (await window.evaluate((cid) => window.workspace.runs(cid), finishedCase.id))[0];
  const afterCancel = await window.evaluate(({ cid, rid }) => window.workspace.cancel(cid, rid), { cid: finishedCase.id, rid: beforeRun.id });
  assert.equal(afterCancel.state, beforeRun.state);
  assert.equal(afterCancel.events.length, beforeRun.events.length);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F6] run with fewer than 2 completed timed tasks omits or nulls observedEtaSec', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f6', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const c = await window.evaluate(() => window.workspace.create('F6 ETA Gate Case'));
  await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: c.id, p: fx.audio.speechLike16kWav });

  // Audio run has only 2 timed tasks total ('inspect' + 'physical'); when <2 timed tasks are complete, observedEtaSec must be null
  const snapshots = await window.evaluate((cid) => new Promise((resolve, reject) => {
    const seen = [];
    let targetId = '';
    const stop = window.workspace.onRun((r) => {
      if (r.id === targetId || (!targetId && r.caseId === cid)) {
        targetId = r.id;
        const timedCount = r.tasks.filter((t) => typeof t.elapsedMs === 'number' && t.elapsedMs > 0 && ['completed', 'inconclusive', 'failed'].includes(t.state)).length;
        const remaining = r.tasks.filter((t) => t.state === 'queued' || t.state === 'running').length;
        seen.push({ state: r.state, timedCount, remaining, observedEtaSec: r.observedEtaSec });
        if (r.state !== 'running') {
          stop();
          resolve(seen);
        }
      }
    });
    window.workspace.start(cid).then((r) => {
      targetId = r.id;
      seen.push({ state: r.state, timedCount: 0, remaining: r.tasks.filter((t) => t.state === 'queued' || t.state === 'running').length, observedEtaSec: r.observedEtaSec });
    }).catch((e) => { stop(); reject(e); });
  }), c.id);

  assert.ok(snapshots.length >= 2);
  for (const snap of snapshots) {
    if (snap.timedCount < 2 || snap.remaining === 0) {
      assert.equal(snap.observedEtaSec ?? null, null, `Expected null observedEtaSec when timedCount=${snap.timedCount}, remaining=${snap.remaining}`);
    }
  }
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

/* ============================================================================
 * FEATURE F24: Backend Persistence, Validation & Path Containment (5 T1 + 5 T2)
 * ============================================================================ */

e2eTest('[Tier 1][F24] SQLite PRAGMA user_version=2 migrates legacy v1 DB preserving cases, runs, and reportDraft', async () => {
  const tempDir = await makeTempDir('kd-e2e-f24-v1-');
  const dataDir = path.join(tempDir, 'appdata');
  const storage = path.join(dataDir, 'workspace');
  await mkdir(storage, { recursive: true });
  const dbPath = path.join(storage, 'workspace.sqlite');

  const caseId = '11111111-1111-4111-8111-111111111124';
  const runId = '22222222-2222-4222-8222-222222222224';
  const evId = '33333333-3333-4333-8333-333333333324';

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE cases(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE runs(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), data TEXT NOT NULL);
    CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK (id=1), data TEXT NOT NULL);
    CREATE TABLE integration_secrets(provider TEXT PRIMARY KEY, encrypted BLOB NOT NULL);
    CREATE TABLE source_searches(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), evidence_id TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE sidecar_checks(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), evidence_id TEXT NOT NULL, data TEXT NOT NULL);
    PRAGMA user_version=1;
  `);
  db.prepare('INSERT INTO cases VALUES (?, ?)').run(caseId, JSON.stringify({
    id: caseId,
    title: 'Legacy v1 Migrated Case',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T01:00:00.000Z',
    evidence: [{
      id: evId,
      name: 'legacy-frame.png',
      role: 'questioned',
      sha256: 'a'.repeat(64),
      size: 1024,
      format: 'PNG',
      width: 64,
      height: 64,
      preview: { id: '44444444-4444-4444-8444-444444444424', name: 'preview.jpg', mime: 'image/jpeg', sha256: 'b'.repeat(64), size: 100, kind: 'preview' },
      original: { id: '55555555-5555-4555-8555-555555555524', name: 'original.png', mime: 'image/png', sha256: 'a'.repeat(64), size: 1024, kind: 'original' },
      importedAt: '2026-01-01T00:05:00.000Z',
    }],
    reportDraft: {
      status: 'reviewed',
      disposition: 'confirm',
      dispositionNote: 'Migrated draft note',
      updatedAt: '2026-01-01T02:00:00.000Z',
    },
  }));
  db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(runId, caseId, JSON.stringify({
    id: runId,
    caseId,
    mode: 'case',
    createdAt: '2026-01-01T00:10:00.000Z',
    state: 'complete',
    tasks: [],
    events: [],
    reviews: [],
  }));
  db.close();

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ window, assertNoPageErrors }) => {
    const cases = await window.evaluate(() => window.workspace.cases());
    assert.equal(cases.length, 1);
    assert.equal(cases[0].code, 'KD-CASE-11111111');
    assert.equal(cases[0].evidence[0].mediaKind, 'image');
    assert.equal(cases[0].reportDraftsByRun?.[runId]?.disposition, 'confirm');
    assert.equal((await window.evaluate((id) => window.workspace.runs(id), caseId)).length, 1);
    assertNoPageErrors();
  });

  const checkDb = new DatabaseSync(dbPath);
  assert.equal(checkDb.prepare('PRAGMA user_version').get().user_version, 2);
  checkDb.close();
});

e2eTest('[Tier 1][F24] kaldrishti-media:// serves GET 200 and 206 Partial Content with X-Content-Type-Options nosniff', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f24', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F24 Media Stream Case'));
  const batch = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.video.cfrMp4 });
  const ev = batch.caseRecord.evidence[0];
  const url = `kaldrishti-media://case/${created.id}/${ev.id}`;

  const probe = await app.evaluate(async ({ net }, targetUrl) => {
    const r200 = await net.fetch(targetUrl);
    const buf200 = new Uint8Array(await r200.arrayBuffer());
    const r206 = await net.fetch(targetUrl, { headers: { Range: 'bytes=0-15' } });
    const buf206 = new Uint8Array(await r206.arrayBuffer());
    return {
      s200: r200.status,
      nosniff200: r200.headers.get('x-content-type-options'),
      len200: buf200.length,
      s206: r206.status,
      range206: r206.headers.get('content-range'),
      nosniff206: r206.headers.get('x-content-type-options'),
      sliceMatch: buf206.length === 16 && buf206.every((b, i) => b === buf200[i]),
    };
  }, url);

  assert.equal(probe.s200, 200);
  assert.equal(probe.nosniff200, 'nosniff');
  assert.equal(probe.len200, ev.size);
  assert.equal(probe.s206, 206);
  assert.equal(probe.range206, `bytes 0-15/${ev.size}`);
  assert.equal(probe.nosniff206, 'nosniff');
  assert.equal(probe.sliceMatch, true);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F24] path containment serves valid evidence previews and run artifacts inside workspace root', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f24', { mode: 'fast' });
  const { window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F24 Valid Containment Case'));
  const batch = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.images.questionedPng });
  const ev = batch.caseRecord.evidence[0];
  const prevUrl = await window.evaluate(({ cid, aid }) => window.workspace.preview(cid, aid), { cid: created.id, aid: ev.preview.id });
  assert.match(prevUrl, /^data:image\/jpeg;base64,/);

  await openCaseByTitle(window, 'F24 Valid Containment Case');
  await runForensicAnalysisAndWait(window);
  const runs = await window.evaluate((cid) => window.workspace.runs(cid), created.id);
  const phys = runs[0].tasks.find((t) => t.check === 'physical');
  const mapArt = phys?.observation?.artifacts?.find((a) => a.kind === 'map' && a.mime.startsWith('image/'));
  assert.ok(mapArt);
  const mapUrl = await window.evaluate(({ cid, aid }) => window.workspace.preview(cid, aid), { cid: created.id, aid: mapArt.id });
  assert.match(mapUrl, /^data:image\/png;base64,/);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F24] preserved original bytes and SHA-256 match source file after import', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f24', { mode: 'fast' });
  const { window, workspaceDir } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const created = await window.evaluate(() => window.workspace.create('F24 Byte Preservation Case'));
  const batch = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.images.questionedPng });
  const ev = batch.caseRecord.evidence[0];
  const preservedPath = path.join(workspaceDir, 'cases', created.id, 'evidence', ev.id, ev.original.name);

  const srcBytes = await readFile(fx.images.questionedPng);
  const dstBytes = await readFile(preservedPath);
  assert.equal(Buffer.compare(srcBytes, dstBytes), 0);
  assert.equal(ev.sha256, sha256Buf(srcBytes));
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 1][F24] case, evidence, notes, and runs persist across full Electron close and relaunch', async () => {
  const fx = await getFixtures();
  const tempDir = await makeTempDir('kd-e2e-f24-relaunch-');
  const dataDir = path.join(tempDir, 'appdata');
  let caseId = '';

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ app, window, assertNoPageErrors }) => {
    await createCaseViaUI(window, app, {
      title: 'F24 Full Relaunch Case',
      questionedFiles: [fx.images.questionedPng],
    });
    await runForensicAnalysisAndWait(window);
    const c = (await window.evaluate(() => window.workspace.cases())).find((x) => x.title === 'F24 Full Relaunch Case');
    caseId = c.id;
    await window.evaluate((cid) => window.workspace.addCaseNote(cid, 'Persist across relaunch note'), caseId);
    assertNoPageErrors();
  });

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ window, assertNoPageErrors }) => {
    const cases = await window.evaluate(() => window.workspace.cases());
    const reloaded = cases.find((c) => c.id === caseId);
    assert.ok(reloaded);
    assert.equal(reloaded.evidence.length, 1);
    assert.equal(reloaded.notes?.length, 1);
    assert.equal(reloaded.notes[0].text, 'Persist across relaunch note');
    const runs = await window.evaluate((cid) => window.workspace.runs(cid), caseId);
    assert.equal(runs.length, 1);
    assert.notEqual(runs[0].state, 'running');
    const prev = await window.evaluate(({ cid, aid }) => window.workspace.preview(cid, aid), { cid: caseId, aid: reloaded.evidence[0].preview.id });
    assert.match(prev, /^data:image\/jpeg;base64,/);
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F24] kaldrishti-media:// returns 405 on POST and 416 with Content-Range on invalid/out-of-bounds ranges', async () => {
  const fx = await getFixtures();
  const session = await getSharedSession('f24', { mode: 'fast' });
  const { app, window } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  let c = (await window.evaluate(() => window.workspace.cases())).find((x) => x.title === 'F24 Media Stream Case');
  if (!c) {
    const created = await window.evaluate(() => window.workspace.create('F24 Media Stream Case'));
    const batch = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: created.id, p: fx.video.cfrMp4 });
    c = batch.caseRecord;
  }
  const ev = c.evidence[0];
  const url = `kaldrishti-media://case/${c.id}/${ev.id}`;

  const res = await app.evaluate(async ({ net }, targetUrl) => {
    const post = await net.fetch(targetUrl, { method: 'POST' });
    const oob = await net.fetch(targetUrl, { headers: { Range: 'bytes=999999999-999999999' } });
    const rev = await net.fetch(targetUrl, { headers: { Range: 'bytes=50-10' } });
    const empty = await net.fetch(targetUrl, { headers: { Range: 'bytes=' } });
    return {
      postStatus: post.status,
      postNosniff: post.headers.get('x-content-type-options'),
      oobStatus: oob.status,
      oobCr: oob.headers.get('content-range'),
      oobNosniff: oob.headers.get('x-content-type-options'),
      revStatus: rev.status,
      emptyStatus: empty.status,
    };
  }, url);

  assert.equal(res.postStatus, 405);
  assert.equal(res.postNosniff, 'nosniff');
  assert.equal(res.oobStatus, 416);
  assert.equal(res.oobCr, `bytes */${ev.size}`);
  assert.equal(res.oobNosniff, 'nosniff');
  assert.equal(res.revStatus, 416);
  assert.equal(res.emptyStatus, 416);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F24] ../ path traversal in artifact/preview lookup and media URL is blocked', async () => {
  const fx = await getFixtures();
  const tempDir = await makeTempDir('kd-e2e-f24-traversal-');
  const dataDir = path.join(tempDir, 'appdata');
  let caseId = '';
  let previewId = '';

  const s1 = await launchApp({ mode: 'fast', dataDir });
  try {
    const c = await s1.window.evaluate(() => window.workspace.create('F24 Traversal Guard'));
    caseId = c.id;
    const batch = await s1.window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: caseId, p: fx.images.questionedPng });
    previewId = batch.caseRecord.evidence[0].preview.id;
    await s1.close({ removeDataDir: false });

    const dbPath = path.join(dataDir, 'workspace', 'workspace.sqlite');
    const db = new DatabaseSync(dbPath);
    const row = db.prepare('SELECT data FROM cases WHERE id=?').get(caseId);
    const parsed = JSON.parse(row.data);
    parsed.evidence[0].preview.name = '../escape.jpg';
    db.prepare('UPDATE cases SET data=? WHERE id=?').run(JSON.stringify(parsed), caseId);
    db.close();
  } catch (err) {
    await s1.close({ removeDataDir: false }).catch(() => {});
    throw err;
  }

  await withIsolatedWorkspace({ mode: 'fast', dataDir, keepDataDir: true }, async ({ app, window, assertNoPageErrors }) => {
    const errMsg = await window.evaluate(async ({ cid, aid }) => {
      try {
        await window.workspace.preview(cid, aid);
        return null;
      } catch (e) {
        return e.message;
      }
    }, { cid: caseId, aid: previewId });
    assert.match(errMsg || '', /Invalid artifact path/i);

    const mediaStatus = await app.evaluate(async ({ net }, cid) => {
      const r = await net.fetch(`kaldrishti-media://case/${cid}/../escape`);
      return r.status;
    }, caseId);
    assert.equal(mediaStatus, 404);
    assertNoPageErrors();
  });
});

e2eTest('[Tier 2][F24] symlink/junction evidence source and artifact outside workspace are rejected', async () => {
  const fx = await getFixtures();
  const tempDir = await makeTempDir('kd-e2e-f24-symlink-');
  const outsideDir = path.join(tempDir, 'outside');
  await mkdir(outsideDir, { recursive: true });
  await writeFile(path.join(outsideDir, 'secret.txt'), 'outside-secret');

  // Directory junction works on Windows without admin privileges and yields lstat().isSymbolicLink() === true
  const junctionPng = path.join(tempDir, 'junction-source.png');
  await symlink(outsideDir, junctionPng, 'junction');

  const session = await getSharedSession('f24', { mode: 'fast' });
  const { window, workspaceDir } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const c = await window.evaluate(() => window.workspace.create('F24 Symlink Guard'));
  const importRes = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: c.id, p: junctionPng });
  assert.equal(importRes.saved.length, 0);
  assert.equal(importRes.failed.length, 1);
  assert.match(importRes.failed[0].reason, /Symbolic link|regular file/i);

  // Also replace an existing preserved preview with a junction pointing outside workspace -> preview() must reject
  const validBatch = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: c.id, p: fx.images.questionedPng });
  const ev = validBatch.caseRecord.evidence[0];
  const previewPath = path.join(workspaceDir, 'cases', c.id, 'evidence', ev.id, ev.preview.name);
  await rm(previewPath, { force: true });
  await symlink(outsideDir, previewPath, 'junction');

  const prevErr = await window.evaluate(async ({ cid, aid }) => {
    try {
      await window.workspace.preview(cid, aid);
      return null;
    } catch (e) {
      return e.message;
    }
  }, { cid: c.id, aid: ev.preview.id });
  assert.match(prevErr || '', /regular non-symlink file|escapes containment/i);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F24] oversized image (> 60 MB) rejected before copy without leaving workspace residue', async () => {
  const tmpDir = await makeTempDir('kd-e2e-f24-60mb-');
  const hugeValidHeaderPng = path.join(tmpDir, 'huge-header.png');
  await writeFile(hugeValidHeaderPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await truncate(hugeValidHeaderPng, 60 * 1024 * 1024 + 1);

  const session = await getSharedSession('f24', { mode: 'fast' });
  const { window, workspaceDir } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const c = await window.evaluate(() => window.workspace.create('F24 Oversized Image Guard'));
  const res = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: c.id, p: hugeValidHeaderPng });
  assert.equal(res.saved.length, 0);
  assert.equal(res.failed.length, 1);
  assert.match(res.failed[0].reason, /60 MB/i);

  const evDir = path.join(workspaceDir, 'cases', c.id, 'evidence');
  assert.equal(existsSync(evDir), false);
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

e2eTest('[Tier 2][F24] post-copy 0x0 corrupt image dimension check rejected cleanly without orphan evidence', async () => {
  const tmpDir = await makeTempDir('kd-e2e-f24-0x0-');
  const zeroDimPng = path.join(tmpDir, 'zero-dim.png');
  // Valid PNG magic header + 0x0 IHDR chunk -> passes magic-byte sniffer, fails worker inspect positive-dimension check
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdrLen = Buffer.from([0, 0, 0, 13]);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13); // width=0, height=0
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const ihdrCrc = Buffer.alloc(4);
  await writeFile(zeroDimPng, Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc]));

  const session = await getSharedSession('f24', { mode: 'fast' });
  const { window, workspaceDir } = session;
  const errStart = session.pageErrors.length;
  await dismissNoticeAndDialogs(window);

  const c = await window.evaluate(() => window.workspace.create('F24 Zero Dimension Reject'));
  const res = await window.evaluate(({ cid, p }) => window.workspace.importFiles(cid, [{ path: p, role: 'questioned' }]), { cid: c.id, p: zeroDimPng });
  assert.equal(res.saved.length, 0);
  assert.equal(res.failed.length, 1);
  assert.equal(res.caseRecord.evidence.length, 0);
  const evDir = path.join(workspaceDir, 'cases', c.id, 'evidence');
  if (existsSync(evDir)) {
    const { readdirSync } = await import('node:fs');
    assert.equal(readdirSync(evDir).length, 0);
  }
  assert.deepEqual(session.pageErrors.slice(errStart), []);
});

/* ============================================================================
 * Post-Run Process & Isolation Integrity Check (non-LIST_ONLY)
 * ============================================================================ */

if (!LIST_ONLY) {
  after(() => {
    const summary = getTestSummary();
    assert.equal(summary.activeApps, 0, `Expected 0 active Electron sessions at teardown, got ${summary.activeApps}`);
  });
}
