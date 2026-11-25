import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getRegisteredTests, resetRegisteredTests } from './lib/harness.mjs';
import { parseE2eTags } from './lib/reporter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SUITES_DIR = path.join(__dirname, 'suites');
const REPORTER_PATH = path.join(__dirname, 'lib', 'reporter.mjs');

function printHelp() {
  console.log(`KalDrishti-Rebuild Opaque-Box E2E Runner

Usage:
  node tests/e2e/run.mjs [options]

Options:
  --tier=1|2|3|4|all        Filter tests by tier (comma-separated, default: all)
  --feature=F1..F25         Filter tests by feature IDs (comma-separated, e.g. F1,F6,F24)
  --suite=<prefix>          Filter suite files in tests/e2e/suites by filename prefix (comma-separated)
  --mode=fast|real-models|packaged
                            Execution mode (default: fast)
  --list                    Discover and print matching tests and counts without launching Electron
  --report-out=<path>       Write structured JSON report atomically to <path>
  --timeout=<ms>            Per-test timeout in ms (default: 180000 fast, 600000 real-models/packaged)
  --strict-nonempty         Exit 1 if tier/feature filters match 0 tests
  --help, -h                Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    tiers: null,
    features: null,
    suites: null,
    mode: 'fast',
    list: false,
    reportOut: null,
    timeout: null,
    strictNonempty: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--strict-nonempty') {
      opts.strictNonempty = true;
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length).trim();
      if (val && val.toLowerCase() !== 'all') {
        const parsed = val.split(',').map((t) => Number(t.trim()));
        if (parsed.some((n) => !Number.isInteger(n) || n < 1 || n > 4)) {
          throw new Error(`Invalid --tier value: ${val} (expected 1|2|3|4|all)`);
        }
        opts.tiers = [...new Set(parsed)];
      }
    } else if (arg.startsWith('--feature=')) {
      const val = arg.slice('--feature='.length).trim();
      if (val) {
        const parts = val.split(',').map((p) => p.trim()).filter(Boolean);
        const normalized = parts.map((p) => {
          const m = /^F0?(\d{1,2})$/i.exec(p);
          const num = m ? Number(m[1]) : NaN;
          if (!Number.isInteger(num) || num < 1 || num > 25) {
            throw new Error(`Invalid --feature value: ${p} (expected F1..F25)`);
          }
          return `F${num}`;
        });
        opts.features = [...new Set(normalized)];
      }
    } else if (arg.startsWith('--suite=')) {
      const val = arg.slice('--suite='.length).trim();
      if (val) {
        opts.suites = val.split(',').map((s) => s.trim()).filter(Boolean);
      }
    } else if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length).trim();
      if (!['fast', 'real-models', 'packaged'].includes(val)) {
        throw new Error(`Invalid --mode value: ${val} (expected fast|real-models|packaged)`);
      }
      opts.mode = val;
    } else if (arg.startsWith('--report-out=')) {
      opts.reportOut = arg.slice('--report-out='.length).trim();
    } else if (arg.startsWith('--timeout=')) {
      const val = Number(arg.slice('--timeout='.length).trim());
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --timeout value: ${arg}`);
      }
      opts.timeout = Math.round(val);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return opts;
}

async function discoverSuiteFiles(suitePrefixes) {
  if (!existsSync(SUITES_DIR)) return [];
  const entries = await readdir(SUITES_DIR, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.test.mjs'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));

  if (!suitePrefixes || !suitePrefixes.length) {
    return files.map((f) => path.join(SUITES_DIR, f));
  }
  const matched = files.filter((f) => suitePrefixes.some((prefix) => f.startsWith(prefix)));
  return matched.map((f) => path.join(SUITES_DIR, f));
}

function buildNamePatternRegex(tiers, features) {
  let pattern = '';
  if (tiers && tiers.length) {
    pattern += `(?=.*\\[Tier\\s+(?:${tiers.join('|')})\\])`;
  }
  if (features && features.length) {
    const featBranches = features.map((f) => `F0?${f.slice(1)}`);
    pattern += `(?=.*\\[(?:[^\\]]*,)?(?:${featBranches.join('|')})(?:,|\\]))`;
  }
  return pattern ? `/${pattern}/` : null;
}

function matchesFilter(entry, tiers, features) {
  if (tiers && tiers.length && !tiers.includes(entry.tier)) {
    return false;
  }
  if (features && features.length) {
    const hasMatch = features.some((f) => entry.features.includes(f));
    if (!hasMatch) return false;
  }
  return true;
}

async function scanFallbackTests(filePath) {
  const src = await readFile(filePath, 'utf8');
  const results = [];
  const rx = /(?:e2eTest|test)\(\s*(['"`])((?:\[Tier\s+[1-4]\][^'"`]*))\1/g;
  let m;
  while ((m = rx.exec(src)) !== null) {
    const name = m[2];
    const tags = parseE2eTags(name);
    results.push({ name, tier: tags.tier, features: tags.features, skip: false, file: filePath });
  }
  return results;
}

async function atomicWriteJson(targetPath, data) {
  const abs = path.resolve(targetPath);
  await mkdir(path.dirname(abs), { recursive: true });
  const tmpPath = `${abs}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await rename(tmpPath, abs);
}

function validateModePreflight(opts) {
  const mainJs = path.join(REPO_ROOT, 'dist-main', 'main.js');
  const indexHtml = path.join(REPO_ROOT, 'dist', 'index.html');

  if (opts.mode === 'fast' || opts.mode === 'real-models') {
    if (!existsSync(mainJs) || !existsSync(indexHtml)) {
      throw new Error(`Build missing (${mainJs} or ${indexHtml}). Run npm run build first.`);
    }
  }

  let modelLibrary = '';
  let packagedExe = '';
  if (opts.mode === 'real-models') {
    modelLibrary = process.env.KALDRISHTI_MODEL_LIBRARY || path.join(REPO_ROOT, 'model-library', 'manifest.json');
    if (!existsSync(modelLibrary)) {
      throw new Error(`Model library manifest missing for --mode=real-models: ${modelLibrary}`);
    }
  } else if (opts.mode === 'packaged') {
    packagedExe = process.env.KALDRISHTI_TEST_EXE || path.join(REPO_ROOT, 'release', 'win-unpacked', 'KalDrishti.exe');
    if (!existsSync(packagedExe)) {
      throw new Error(`Packaged executable missing for --mode=packaged: ${packagedExe}`);
    }
    modelLibrary = process.env.KALDRISHTI_MODEL_LIBRARY ?? '';
  }

  return { modelLibrary, packagedExe };
}

async function runListMode(opts, suiteFiles) {
  process.env.KALDRISHTI_E2E_LIST_ONLY = '1';
  const discovered = [];

  for (const filePath of suiteFiles) {
    resetRegisteredTests();
    globalThis.__kdE2eCurrentFile = filePath;
    await import(`${pathToFileURL(filePath).href}?list=${Date.now()}`);
    let entries = getRegisteredTests();
    if (!entries.length) {
      entries = await scanFallbackTests(filePath);
    }
    for (const entry of entries) {
      discovered.push({
        ...entry,
        file: path.relative(REPO_ROOT, entry.file || filePath),
      });
    }
  }
  delete globalThis.__kdE2eCurrentFile;

  const filtered = discovered.filter((e) => matchesFilter(e, opts.tiers, opts.features));
  const tierCounts = { 1: 0, 2: 0, 3: 0, 4: 0, untagged: 0 };
  const featureCounts = {};
  for (let i = 1; i <= 25; i++) featureCounts[`F${i}`] = 0;

  for (const item of filtered) {
    if (item.tier) tierCounts[item.tier]++;
    else tierCounts.untagged++;
    for (const f of item.features) {
      if (f in featureCounts) featureCounts[f]++;
    }
  }

  console.log(`Discovered ${filtered.length} matching E2E test(s) across ${suiteFiles.length} suite file(s):`);
  for (const item of filtered) {
    console.log(`  [Tier ${item.tier ?? '?'}][${item.features.join(',') || 'none'}] ${item.name}  (${item.file})`);
  }
  console.log(`\nTier breakdown: T1=${tierCounts[1]} T2=${tierCounts[2]} T3=${tierCounts[3]} T4=${tierCounts[4]}`);
  const activeFeatures = Object.entries(featureCounts).filter(([, c]) => c > 0).map(([f, c]) => `${f}=${c}`);
  if (activeFeatures.length) {
    console.log(`Feature breakdown: ${activeFeatures.join(' ')}`);
  }

  if (opts.reportOut) {
    await atomicWriteJson(opts.reportOut, {
      mode: opts.mode,
      listOnly: true,
      generatedAt: new Date().toISOString(),
      suiteFiles: suiteFiles.map((f) => path.relative(REPO_ROOT, f)),
      totalMatching: filtered.length,
      tierCounts,
      featureCounts,
      tests: filtered,
    });
  }

  if (opts.strictNonempty && filtered.length === 0) {
    return 1;
  }
  return 0;
}

async function runExecutionMode(opts, suiteFiles) {
  const { modelLibrary, packagedExe } = validateModePreflight(opts);
  const timeoutMs = opts.timeout ?? (opts.mode === 'fast' ? 180_000 : 600_000);
  const startedAt = Date.now();

  if (!suiteFiles.length) {
    console.log('No E2E suite files found in tests/e2e/suites.');
    if (opts.reportOut) {
      await atomicWriteJson(opts.reportOut, {
        mode: opts.mode,
        startedAt: new Date(startedAt).toISOString(),
        durationMs: 0,
        counts: { total: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0 },
        tests: [],
      });
    }
    return opts.strictNonempty ? 1 : 0;
  }

  const eventLogPath = path.join(os.tmpdir(), `kd-e2e-events-${randomUUID()}.ndjson`);
  const pattern = buildNamePatternRegex(opts.tiers, opts.features);
  const nodeArgs = [
    '--test',
    '--test-isolation=none',
    '--test-concurrency=1',
    `--test-timeout=${timeoutMs}`,
    `--test-reporter=${pathToFileURL(REPORTER_PATH).href}`,
    '--test-reporter-destination=stdout',
    ...(pattern ? [`--test-name-pattern=${pattern}`] : []),
    ...suiteFiles,
  ];

  const childEnv = {
    ...process.env,
    KALDRISHTI_E2E_MODE: opts.mode,
    KALDRISHTI_MODEL_LIBRARY: modelLibrary,
    KALDRISHTI_NO_TRAY: '1',
    KALDRISHTI_E2E_EVENT_LOG: eventLogPath,
  };
  delete childEnv.KALDRISHTI_E2E_LIST_ONLY;
  delete childEnv.NODE_TEST_CONTEXT;
  if (packagedExe) {
    childEnv.KALDRISHTI_TEST_EXE = packagedExe;
  }

  const child = spawn(process.execPath, nodeArgs, {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });

  const watchdogMs = Math.max(timeoutMs + 30_000, suiteFiles.length * timeoutMs * 2);
  let timedOut = false;
  const watchdog = setTimeout(() => {
    timedOut = true;
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {}
  }, watchdogMs);

  const exitCode = await new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      resolve(code ?? (signal ? 1 : 0));
    });
    child.on('error', () => resolve(1));
  });
  clearTimeout(watchdog);

  const tests = [];
  let summaryCounts = { total: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0 };

  if (existsSync(eventLogPath)) {
    const raw = await readFile(eventLogPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        if (evt.event === 'test:pass' || evt.event === 'test:fail' || evt.event === 'test:skip') {
          tests.push({
            file: evt.file ? path.relative(REPO_ROOT, evt.file) : null,
            name: evt.name,
            tier: evt.tier,
            features: evt.features,
            status: evt.status,
            durationMs: evt.durationMs,
            ...(evt.error ? { error: evt.error } : {}),
          });
        } else if (evt.event === 'test:summary' && !evt.file && evt.counts) {
          summaryCounts = {
            total: evt.counts.tests ?? 0,
            passed: evt.counts.passed ?? 0,
            failed: evt.counts.failed ?? 0,
            skipped: evt.counts.skipped ?? 0,
            cancelled: evt.counts.cancelled ?? 0,
          };
        }
      } catch {}
    }
    await rm(eventLogPath, { force: true }).catch(() => {});
  }

  const durationMs = Date.now() - startedAt;
  if (opts.reportOut) {
    await atomicWriteJson(opts.reportOut, {
      mode: opts.mode,
      startedAt: new Date(startedAt).toISOString(),
      durationMs,
      exitCode,
      timedOut,
      counts: summaryCounts,
      tests,
    });
  }

  if (timedOut || exitCode !== 0 || summaryCounts.failed > 0 || summaryCounts.cancelled > 0) {
    return 1;
  }
  if (opts.strictNonempty && summaryCounts.total === 0) {
    console.error('No tests matched the supplied filters (--strict-nonempty).');
    return 1;
  }
  return 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const suiteFiles = await discoverSuiteFiles(opts.suites);
  if (opts.suites && opts.suites.length && suiteFiles.length === 0) {
    console.error(`No suite files matched --suite=${opts.suites.join(',')}`);
    process.exit(2);
  }

  try {
    if (opts.list) {
      const code = await runListMode(opts, suiteFiles);
      process.exit(code);
    }
    const code = await runExecutionMode(opts, suiteFiles);
    process.exit(code);
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(2);
  }
}

await main();
