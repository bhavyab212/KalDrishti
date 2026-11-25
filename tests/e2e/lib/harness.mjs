import { _electron as electron } from 'playwright';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseE2eTags } from './reporter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const activeSessions = new Set();
const testScopeStorage = new AsyncLocalStorage();
let cleanupHooksInstalled = false;

const summary = {
  launchedCount: 0,
  closedCount: 0,
  forceKilledCount: 0,
  leakedDirs: [],
};

function getRegistry() {
  if (!Array.isArray(globalThis.__kdE2eRegistry)) {
    globalThis.__kdE2eRegistry = [];
  }
  return globalThis.__kdE2eRegistry;
}

export function resetRegisteredTests() {
  globalThis.__kdE2eRegistry = [];
}

export function getRegisteredTests() {
  return [...getRegistry()];
}

function forceKillPidTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
    summary.forceKilledCount++;
  } catch {
    // Process may already have exited
  }
}

function installGlobalCleanupHooks() {
  if (cleanupHooksInstalled) return;
  cleanupHooksInstalled = true;
  const killAllActive = () => {
    for (const session of [...activeSessions]) {
      try {
        forceKillPidTree(session.pid);
      } catch {}
      activeSessions.delete(session);
    }
  };
  process.on('exit', killAllActive);
  process.on('SIGINT', () => {
    killAllActive();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    killAllActive();
    process.exit(143);
  });
}

/**
 * E2E test registration wrapper around node:test.
 * Supports dry discovery when KALDRISHTI_E2E_LIST_ONLY=1 without running Electron or test bodies.
 */
export function e2eTest(name, optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn || {});
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new TypeError(`e2eTest("${name}") requires a test function`);
  }

  const tags = parseE2eTags(name);
  if (process.env.KALDRISHTI_E2E_LIST_ONLY === '1') {
    getRegistry().push({
      name,
      tier: tags.tier,
      features: tags.features,
      skip: opts.skip ?? false,
      file: globalThis.__kdE2eCurrentFile || null,
    });
    return;
  }

  const mode = process.env.KALDRISHTI_E2E_MODE || 'fast';
  const defaultTimeout = mode === 'fast' ? 180_000 : 600_000;
  const testOpts = {
    timeout: opts.timeout ?? defaultTimeout,
    ...opts,
  };

  return test(name, testOpts, async (t) => {
    const scopedSessions = new Set();
    try {
      return await testScopeStorage.run(scopedSessions, () => fn(t));
    } finally {
      for (const session of [...scopedSessions]) {
        try {
          await session.close();
        } catch {}
      }
    }
  });
}

/**
 * Mock native Electron OS dialogs in the main process.
 * Responder can be a plain result object, an array queue of results, or a pure function `(opts) => result`.
 */
export async function mockDialogs(app, cfg = {}) {
  const serializeResponder = (responder) => {
    if (responder === undefined) return null;
    if (typeof responder === 'function') {
      return { kind: 'fn', source: responder.toString() };
    }
    if (Array.isArray(responder)) {
      return { kind: 'queue', items: responder };
    }
    return { kind: 'value', value: responder };
  };

  const payload = {
    open: serializeResponder(cfg.open),
    save: serializeResponder(cfg.save),
    message: serializeResponder(cfg.message),
    errorBox: cfg.errorBox || 'record',
  };

  await app.evaluate(({ dialog }, spec) => {
    if (!Array.isArray(globalThis.__kdE2eDialogCalls)) {
      globalThis.__kdE2eDialogCalls = [];
    }
    const normalizeOpts = (args) => {
      if (args.length >= 2) return args[1] || {};
      const first = args[0];
      if (first && typeof first === 'object' && 'webContents' in first) return {};
      return first || {};
    };
    const makeResponder = (entry, fallback) => {
      if (!entry) return null;
      if (entry.kind === 'fn') {
        const fn = new Function(`return (${entry.source})`)();
        return (opts) => fn(opts);
      }
      if (entry.kind === 'queue') {
        const queue = [...entry.items];
        return () => (queue.length > 0 ? queue.shift() : fallback);
      }
      return () => entry.value;
    };

    if (spec.open) {
      const resolveOpen = makeResponder(spec.open, { canceled: true, filePaths: [] });
      dialog.showOpenDialog = async (...args) => {
        const opts = normalizeOpts(args);
        const result = await resolveOpen(opts);
        globalThis.__kdE2eDialogCalls.push({
          kind: 'open',
          at: new Date().toISOString(),
          opts: JSON.parse(JSON.stringify(opts)),
          result,
        });
        return result;
      };
    }

    if (spec.save) {
      const resolveSave = makeResponder(spec.save, { canceled: true, filePath: '' });
      dialog.showSaveDialog = async (...args) => {
        const opts = normalizeOpts(args);
        const result = await resolveSave(opts);
        globalThis.__kdE2eDialogCalls.push({
          kind: 'save',
          at: new Date().toISOString(),
          opts: JSON.parse(JSON.stringify(opts)),
          result,
        });
        return result;
      };
    }

    if (spec.message) {
      const resolveMessage = makeResponder(spec.message, { response: 0, checkboxChecked: false });
      dialog.showMessageBox = async (...args) => {
        const opts = normalizeOpts(args);
        const result = await resolveMessage(opts);
        globalThis.__kdE2eDialogCalls.push({
          kind: 'message',
          at: new Date().toISOString(),
          opts: JSON.parse(JSON.stringify(opts)),
          result,
        });
        return result;
      };
    }

    dialog.showErrorBox = (title, content) => {
      globalThis.__kdE2eDialogCalls.push({
        kind: 'errorBox',
        at: new Date().toISOString(),
        title: String(title || ''),
        content: String(content || ''),
      });
      if (spec.errorBox === 'throw') {
        throw new Error(`dialog.showErrorBox: ${title}: ${content}`);
      }
    };
  }, payload);
}

export async function getDialogCalls(app) {
  return app.evaluate(() => globalThis.__kdE2eDialogCalls || []);
}

export async function clearDialogCalls(app) {
  await app.evaluate(() => {
    globalThis.__kdE2eDialogCalls = [];
  });
}

/**
 * Intercept main-process HTTP search requests (globalThis.fetch, SourceService.prototype.submit via Module._cache,
 * and electron.net.fetch) and fail closed for non-loopback external URLs.
 */
export async function installFetchMock(app, mockBaseUrl, options = {}) {
  const allowExternalNetwork = options.allowExternalNetwork === true;
  await app.evaluate(
    (electronApi, cfg) => {
      const { baseUrl, allowExternal } = cfg;
      const targetOrigin = new URL(baseUrl);
      const interceptHosts = new Set([
        'google.serper.dev',
        'api.search.brave.com',
        'vision.googleapis.com',
      ]);

      if (!Array.isArray(globalThis.__kdE2eFetchLog)) {
        globalThis.__kdE2eFetchLog = [];
      }
      if (!globalThis.__kdOrigFetch) {
        globalThis.__kdOrigFetch = globalThis.fetch.bind(globalThis);
      }

      const wrapFetchImpl = (origFn, sourceLabel) => async (input, init) => {
        const rawUrl = typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input?.url;
        const parsed = new URL(String(rawUrl));
        const method = init?.method || (typeof input === 'object' && input && 'method' in input ? input.method : 'GET');

        if (interceptHosts.has(parsed.hostname)) {
          const rewritten = new URL(parsed.pathname + parsed.search, targetOrigin);
          const mergedHeaders = new Headers(
            init?.headers ?? (typeof input === 'object' && input && 'headers' in input ? input.headers : undefined),
          );
          mergedHeaders.set('x-kd-original-host', parsed.hostname);

          let nextInit = { ...(init || {}), headers: mergedHeaders };
          let nextInput = rewritten.href;
          if (typeof input === 'object' && input && !(input instanceof URL) && 'url' in input) {
            const reqClone = input.clone();
            const bodyBuf = ['GET', 'HEAD'].includes(String(method).toUpperCase())
              ? undefined
              : await reqClone.arrayBuffer();
            nextInit = {
              method,
              headers: mergedHeaders,
              body: init?.body ?? (bodyBuf && bodyBuf.byteLength > 0 ? bodyBuf : undefined),
              signal: init?.signal ?? input.signal,
              redirect: init?.redirect ?? input.redirect,
            };
          }

          globalThis.__kdE2eFetchLog.push({
            at: new Date().toISOString(),
            via: sourceLabel,
            originalUrl: parsed.href,
            rewrittenUrl: nextInput,
            method: String(method).toUpperCase(),
            blocked: false,
          });
          return origFn(nextInput, nextInit);
        }

        const isLoopback =
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname === 'localhost' ||
          parsed.hostname === '::1' ||
          parsed.hostname === targetOrigin.hostname ||
          parsed.protocol === 'file:' ||
          parsed.protocol === 'data:' ||
          parsed.protocol === 'kaldrishti-media:';

        if (!isLoopback && !allowExternal) {
          globalThis.__kdE2eFetchLog.push({
            at: new Date().toISOString(),
            via: sourceLabel,
            originalUrl: parsed.href,
            rewrittenUrl: null,
            method: String(method).toUpperCase(),
            blocked: true,
          });
          throw new TypeError(`Blocked external network request in E2E isolation mode: ${parsed.origin}`);
        }

        return origFn(input, init);
      };

      globalThis.fetch = wrapFetchImpl(globalThis.__kdOrigFetch, 'globalThis.fetch');

      if (electronApi?.net && typeof electronApi.net.fetch === 'function') {
        if (!globalThis.__kdOrigNetFetch) {
          globalThis.__kdOrigNetFetch = electronApi.net.fetch.bind(electronApi.net);
        }
        electronApi.net.fetch = wrapFetchImpl(globalThis.__kdOrigNetFetch, 'electron.net.fetch');
      }

      const mod = process.getBuiltinModule('node:module');
      if (mod && mod._cache) {
        for (const [key, cached] of Object.entries(mod._cache)) {
          if (!/source-service\.js$/i.test(key)) continue;
          const SourceService = cached?.exports?.SourceService;
          if (SourceService?.prototype?.submit && !SourceService.prototype.submit.__kdPatchedSubmit) {
            const origSubmit = SourceService.prototype.submit;
            const wrappedSubmit = function (...args) {
              this.transport = globalThis.fetch;
              return origSubmit.apply(this, args);
            };
            wrappedSubmit.__kdPatchedSubmit = true;
            SourceService.prototype.submit = wrappedSubmit;
          }
        }
      }
    },
    { baseUrl: mockBaseUrl, allowExternal: allowExternalNetwork },
  );
}

export async function getFetchMockLog(app) {
  return app.evaluate(() => globalThis.__kdE2eFetchLog || []);
}

/**
 * Remove persisted packPath from SQLite settings row id=1 so KALDRISHTI_MODEL_LIBRARY takes effect on restart.
 */
export async function clearPersistedPackPath(dataDir) {
  const dbPath = path.join(dataDir, 'workspace', 'workspace.sqlite');
  if (!existsSync(dbPath)) return false;
  const sqlite = await import('node:sqlite');
  const db = new sqlite.DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT data FROM settings WHERE id = 1').get();
    if (!row || !row.data) return false;
    const parsed = JSON.parse(row.data);
    delete parsed.packPath;
    db.prepare('UPDATE settings SET data = ? WHERE id = 1').run(JSON.stringify(parsed));
    return true;
  } finally {
    db.close();
  }
}

export function getTestSummary() {
  return {
    activeApps: activeSessions.size,
    launchedCount: summary.launchedCount,
    closedCount: summary.closedCount,
    forceKilledCount: summary.forceKilledCount,
    leakedDirs: [...summary.leakedDirs],
  };
}

/**
 * Launch an isolated Electron app session with fresh temp KALDRISHTI_DATA_DIR and KALDRISHTI_NO_TRAY=1.
 */
export async function launchApp(options = {}) {
  installGlobalCleanupHooks();

  const mode = options.mode || process.env.KALDRISHTI_E2E_MODE || 'fast';
  const ownsDataDir = !options.dataDir;
  const dataDir = options.dataDir || await mkdtemp(path.join(os.tmpdir(), 'kd-e2e-'));

  let modelLibrary = '';
  if (options.modelLibrary !== undefined) {
    modelLibrary = String(options.modelLibrary);
  } else if (mode === 'real-models') {
    modelLibrary = process.env.KALDRISHTI_MODEL_LIBRARY || path.join(REPO_ROOT, 'model-library', 'manifest.json');
  } else if (mode === 'packaged') {
    modelLibrary = process.env.KALDRISHTI_MODEL_LIBRARY ?? '';
  }

  let executablePath = options.executablePath;
  if (!executablePath) {
    if (mode === 'packaged') {
      executablePath = process.env.KALDRISHTI_TEST_EXE || path.join(REPO_ROOT, 'release', 'win-unpacked', 'KalDrishti.exe');
    } else if (process.env.KALDRISHTI_TEST_EXE) {
      executablePath = process.env.KALDRISHTI_TEST_EXE;
    }
  }
  if (mode === 'packaged' && (!executablePath || !existsSync(executablePath))) {
    throw new Error(`Packaged executable not found for --mode=packaged: ${executablePath}`);
  }
  if (!executablePath) {
    const mainJs = path.join(REPO_ROOT, 'dist-main', 'main.js');
    const indexHtml = path.join(REPO_ROOT, 'dist', 'index.html');
    if (!existsSync(mainJs) || !existsSync(indexHtml)) {
      throw new Error(`Build artifacts missing (${mainJs} / ${indexHtml}).`);
    }
  }

  const childEnv = {
    ...process.env,
    KALDRISHTI_DATA_DIR: dataDir,
    KALDRISHTI_MODEL_LIBRARY: modelLibrary,
  };
  if (options.noTray !== false) {
    childEnv.KALDRISHTI_NO_TRAY = '1';
  } else {
    delete childEnv.KALDRISHTI_NO_TRAY;
  }
  if (options.env && typeof options.env === 'object') {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) delete childEnv[k];
      else childEnv[k] = String(v);
    }
  }

  const extraArgs = Array.isArray(options.args) ? options.args : [];
  const launchArgs = executablePath ? extraArgs : ['.', ...extraArgs];

  const app = await electron.launch({
    executablePath: executablePath || undefined,
    args: launchArgs,
    cwd: options.cwd || REPO_ROOT,
    env: childEnv,
  });
  summary.launchedCount++;

  const pageErrors = [];
  const consoleErrors = [];
  const attachListeners = (page) => {
    page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
  };
  app.on('window', attachListeners);

  const pid = app.process()?.pid ?? null;
  let closed = false;

  const session = {
    app,
    window: null,
    pid,
    mode,
    dataDir,
    workspaceDir: path.join(dataDir, 'workspace'),
    pageErrors,
    consoleErrors,
    assertNoPageErrors() {
      assert.deepEqual(pageErrors, [], `Unexpected renderer pageerror(s): ${pageErrors.join(' | ')}`);
    },
    async close(closeOpts = {}) {
      if (closed) return;
      closed = true;
      activeSessions.delete(session);
      const scopeSet = testScopeStorage.getStore();
      scopeSet?.delete(session);

      let cleanExit = false;
      try {
        await Promise.race([
          app.close().then(() => { cleanExit = true; }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('app.close() timed out')), 5000)),
        ]);
      } catch {
        cleanExit = false;
      }
      if (cleanExit && pid) {
        const deadline = Date.now() + 500;
        while (Date.now() < deadline) {
          try {
            process.kill(pid, 0);
            await new Promise((r) => setTimeout(r, 50));
          } catch {
            break;
          }
        }
        try {
          process.kill(pid, 0);
          cleanExit = false;
        } catch {
          // Exited cleanly
        }
      }
      if (!cleanExit) {
        forceKillPidTree(pid);
      }
      summary.closedCount++;

      const shouldRemove = closeOpts.removeDataDir ?? ownsDataDir;
      if (shouldRemove) {
        await new Promise((r) => setTimeout(r, 100));
        try {
          await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
        } catch {
          summary.leakedDirs.push(dataDir);
        }
      }
    },
  };

  activeSessions.add(session);
  const scopeSet = testScopeStorage.getStore();
  scopeSet?.add(session);

  try {
    const window = await app.firstWindow();
    attachListeners(window);
    session.window = window;

    if (options.mockSearchUrl) {
      await installFetchMock(app, options.mockSearchUrl, {
        allowExternalNetwork: options.allowExternalNetwork === true,
      });
    }

    if (options.waitForReady !== false) {
      await window.waitForLoadState('domcontentloaded');
      await window.getByRole('complementary', { name: 'Navigation' }).waitFor({ timeout: 25_000 });
    }
  } catch (err) {
    await session.close({ removeDataDir: ownsDataDir });
    throw err;
  }

  return session;
}

/**
 * Run callback inside an isolated Electron workspace with automatic pageerror check and cleanup.
 */
export async function withIsolatedWorkspace(optionsOrFn, maybeFn) {
  const options = typeof optionsOrFn === 'function' ? {} : (optionsOrFn || {});
  const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new TypeError('withIsolatedWorkspace requires a callback function');
  }

  const session = await launchApp(options);
  let fnThrew = false;
  try {
    const result = await fn(session);
    if (!options.ignorePageErrors) {
      session.assertNoPageErrors();
    }
    return result;
  } catch (err) {
    fnThrew = true;
    throw err;
  } finally {
    try {
      await session.close({ removeDataDir: !options.keepDataDir });
    } catch (closeErr) {
      if (!fnThrew) throw closeErr;
    }
  }
}

/* ============================================================================
 * UI Helper Utilities (scoped to verified src/renderer.tsx, case-workspace.tsx, case-report.tsx selectors)
 * ============================================================================ */

const ANALYSIS_SUB_ITEMS = new Set(['New Analysis', 'History', 'Live analysis']);

export async function navigateTo(window, section) {
  const nav = window.getByRole('complementary', { name: 'Navigation' });
  await nav.waitFor();

  if (ANALYSIS_SUB_ITEMS.has(section)) {
    const toggle = nav.locator('button.nav-parent', { hasText: 'Analysis' });
    const expanded = await toggle.getAttribute('aria-expanded');
    if (expanded !== 'true') await toggle.click();
  } else if (section === 'Case Reports') {
    const toggle = nav.getByRole('button', { name: 'Toggle Cases menu' });
    const expanded = await toggle.getAttribute('aria-expanded');
    if (expanded !== 'true') await toggle.click();
  } else if (section === 'Quick Reports') {
    const toggle = nav.getByRole('button', { name: 'Toggle Quick Analysis menu' });
    const expanded = await toggle.getAttribute('aria-expanded');
    if (expanded !== 'true') await toggle.click();
  }

  await nav.getByRole('button', { name: new RegExp(`^${section}(?:\\s*\\d+)?$`, 'i') }).click();
}

export async function createCaseViaUI(window, app, opts) {
  await navigateTo(window, 'Cases');
  await window.getByRole('button', { name: /^New Case$/i }).click();
  await window.locator('#case-title-input').waitFor();
  await window.locator('#case-title-input').fill(opts.title);

  if (opts.category) {
    await window.locator('#case-cat-select').selectOption(opts.category);
  }
  if (opts.priority) {
    await window.locator('#case-pri-select').selectOption(opts.priority);
  }
  if (opts.caseType) {
    await window.getByRole('radiogroup', { name: 'Case type' }).getByRole('radio', { name: opts.caseType }).click();
  }
  if (opts.description !== undefined) {
    await window.locator('#case-desc-input').fill(opts.description);
  }
  if (Array.isArray(opts.tags)) {
    const tagInput = window.getByPlaceholder('+ Add tag');
    for (const tag of opts.tags) {
      await tagInput.fill(tag);
      await tagInput.press('Enter');
    }
  }
  if (opts.department || opts.referenceNumber || opts.dueDate) {
    const accBtn = window.getByRole('button', { name: /Additional Information/i });
    if ((await accBtn.getAttribute('aria-expanded')) !== 'true') {
      await accBtn.click();
    }
    if (opts.department) await window.locator('#case-dept').fill(opts.department);
    if (opts.referenceNumber) await window.locator('#case-refno').fill(opts.referenceNumber);
    if (opts.dueDate) await window.locator('#case-due').fill(opts.dueDate);
  }

  const hasWizardSteps =
    (opts.questionedFiles && opts.questionedFiles.length > 0) ||
    (opts.referenceFiles && opts.referenceFiles.length > 0) ||
    opts.accessLevel ||
    (opts.team && opts.team.length > 0);

  if (opts.quickSubmit && !hasWizardSteps) {
    await window.getByRole('button', { name: /^Create case$/i }).first().click();
    await window.locator('.cw-header h1').filter({ hasText: opts.title }).waitFor({ timeout: 20_000 });
    return;
  }

  await window.getByRole('button', { name: /Next:\s*Add Evidence/i }).click();

  if (opts.questionedFiles && opts.questionedFiles.length > 0) {
    await mockDialogs(app, { open: { canceled: false, filePaths: opts.questionedFiles } });
    await window.getByRole('button', { name: /Add Questioned Media/i }).click();
    await window.locator('.wiz-staged-row').first().waitFor();
  }
  if (opts.referenceFiles && opts.referenceFiles.length > 0) {
    await mockDialogs(app, { open: { canceled: false, filePaths: opts.referenceFiles } });
    await window.getByRole('button', { name: /Add Reference Copies/i }).click();
    await window.locator('.wiz-staged-row').first().waitFor();
  }

  await window.getByRole('button', { name: /Next:\s*Team & Access/i }).click();

  if (opts.accessLevel) {
    await window.locator('#case-access-select').selectOption(opts.accessLevel);
  }
  if (Array.isArray(opts.team)) {
    const memberInput = window.getByPlaceholder('Add examiner name...');
    for (const member of opts.team) {
      await memberInput.fill(member.name);
      if (member.role) {
        await window.getByLabel('Member role').selectOption(member.role);
      }
      await window.getByRole('button', { name: /^Add$/i }).click();
    }
  }

  await window.getByRole('button', { name: /Next:\s*Review & Create/i }).click();
  await window.locator('.wiz-side-actions').getByRole('button', { name: /^Create Case$/i }).click();
  await window.locator('.cw-header h1').filter({ hasText: opts.title }).waitFor({ timeout: 30_000 });
}

export async function switchWorkspaceTab(window, tabName) {
  const tablist = window.getByRole('tablist', { name: 'Case workspace sections' });
  const escaped = tabName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tab = tablist.getByRole('tab', { name: new RegExp(`^${escaped}(?:\\s*\\(\\d+\\))?$`, 'i') });
  await tab.click();
  const selected = await tab.getAttribute('aria-selected');
  assert.equal(selected, 'true', `Expected workspace tab "${tabName}" to become aria-selected="true"`);
}

export async function openCaseByTitle(window, title) {
  await navigateTo(window, 'Cases');
  const searchBox = window.getByLabel('Find a case');
  await searchBox.waitFor();
  await searchBox.fill(title);
  await window.locator('.cases-row-btn').filter({ hasText: title }).first().click();
  await window.locator('.cw-header h1').filter({ hasText: title }).waitFor({ timeout: 20_000 });
}

export async function runForensicAnalysisAndWait(window, opts = {}) {
  const mode = process.env.KALDRISHTI_E2E_MODE || 'fast';
  const timeout = opts.timeout ?? (mode === 'fast' ? 120_000 : 600_000);
  const runBtn = window.locator('.cw-head-actions').getByRole('button', { name: /Run Forensic Analysis|Run analysis/i });
  await runBtn.click();
  if (opts.wait !== false) {
    await window.locator('.cw-header .cw-head-meta').getByText(/^(?:Finished|Limited coverage|Cancelled|Interrupted|Failed)$/).waitFor({ timeout });
  }
}

export async function openReportStudio(window, mode = 'documentation') {
  const btn = window.locator('.cw-head-actions').getByRole('button', { name: /Full Report/i });
  await btn.click();
  await window.getByRole('tablist', { name: 'Report studio modes' }).waitFor({ timeout: 15_000 });
  if (mode) {
    await switchReportMode(window, mode);
  }
}

export async function switchReportMode(window, mode) {
  const tablist = window.getByRole('tablist', { name: 'Report studio modes' });
  const label = mode.toLowerCase() === 'inspection' ? 'Inspection' : 'Documentation';
  const tab = tablist.getByRole('tab', { name: new RegExp(`^${label}$`, 'i') });
  await tab.click();
  const selected = await tab.getAttribute('aria-selected');
  assert.equal(selected, 'true', `Expected report mode "${label}" to become active`);
}

export async function switchInspectionTab(window, tabName) {
  const tablist = window.getByRole('tablist', { name: 'Inspection workspaces' });
  const escaped = tabName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tab = tablist.getByRole('tab', { name: new RegExp(`^${escaped}$`, 'i') });
  await tab.click();
  const selected = await tab.getAttribute('aria-selected');
  assert.equal(selected, 'true', `Expected inspection tab "${tabName}" to become active`);
}

export async function selectDocSection(window, sectionNumber) {
  const outline = window.getByRole('navigation', { name: 'Report outline' });
  const btn = outline.locator('button.cr-toc-item').nth(Number(sectionNumber) - 1);
  await btn.click();
}
