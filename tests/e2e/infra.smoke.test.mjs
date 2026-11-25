import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { startMockSerper } from './lib/mock-serper.mjs';
import { createFixtureSet, resolveExternalDatasets } from './lib/fixtures.mjs';
import {
  clearDialogCalls,
  getDialogCalls,
  getFetchMockLog,
  getTestSummary,
  mockDialogs,
  openReportStudio,
  runForensicAnalysisAndWait,
  selectDocSection,
  switchInspectionTab,
  switchReportMode,
  switchWorkspaceTab,
  createCaseViaUI,
  withIsolatedWorkspace,
} from './lib/harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PYTHON_EXE = process.env.KALDRISHTI_TEST_PYTHON || path.join(REPO_ROOT, 'runtime', 'python.exe');
const WORKER_PY = path.join(REPO_ROOT, 'worker', 'analyze.py');

const sha256 = (val) => createHash('sha256').update(val).digest('hex');

test('E2E-M1 Smoke 1: mock-serper.mjs endpoints, 14 scenarios, digest & secret leak guard', async () => {
  const mock = await startMockSerper({ requireAuth: true });
  const secret = 'kd-super-secret-token-999';
  try {
    // 1. All 5 endpoints under default 200 scenario
    const searchRes = await fetch(mock.searchUrl, {
      method: 'POST',
      headers: { 'X-API-KEY': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'kaldrishti test query', gl: 'us', hl: 'en', num: 5 }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.organic.length, 2);
    mock.assertDigestMatches(sha256('kaldrishti test query'));

    const newsRes = await fetch(mock.newsUrl, {
      method: 'POST',
      headers: { 'X-API-KEY': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'incident dispatch' }),
    });
    assert.equal(newsRes.status, 200);
    assert.equal((await newsRes.json()).news.length, 1);

    const imagesRes = await fetch(mock.imagesUrl, {
      method: 'POST',
      headers: { 'X-API-KEY': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'press photo' }),
    });
    assert.equal(imagesRes.status, 200);
    assert.equal((await imagesRes.json()).images.length, 1);

    const braveRes = await fetch(`${mock.braveUrl}?q=${encodeURIComponent('brave query')}`, {
      headers: { 'X-Subscription-Token': secret, Accept: 'application/json' },
    });
    assert.equal(braveRes.status, 200);
    assert.equal((await braveRes.json()).web.results.length, 1);
    mock.assertDigestMatches(sha256('brave query'));

    const imgBytes = Buffer.from('fake-png-bytes');
    const visionRes = await fetch(`${mock.visionUrl}?key=${encodeURIComponent(secret)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [{ image: { content: imgBytes.toString('base64') }, features: [{ type: 'WEB_DETECTION' }] }],
      }),
    });
    assert.equal(visionRes.status, 200);
    assert.equal((await visionRes.json()).responses[0].webDetection.pagesWithMatchingImages.length, 1);
    mock.assertDigestMatches(sha256(imgBytes));

    // Clean leak check passes
    mock.assertNoSecretLeak(secret, [searchJson, { error: 'Provider returned 401' }]);

    // Intentional leak check MUST throw
    assert.throws(() => {
      mock.assertNoSecretLeak(secret, [`oops leaked ${secret}`]);
    }, /Secret leaked/);

    // 2. All scenario presets
    const postSearch = (extraOpts = {}) =>
      fetch(mock.searchUrl, {
        method: 'POST',
        headers: { 'X-API-KEY': secret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'scenario check' }),
        ...extraOpts,
      });

    mock.setScenario('200-unsafe-links');
    const unsafeBody = await (await postSearch()).json();
    assert.ok(unsafeBody.organic.some((x) => x.link.startsWith('javascript:')));

    for (const [preset, expectedStatus] of [['400', 400], ['401', 401], ['403', 403], ['429', 429]]) {
      mock.setScenario(preset);
      const r = await postSearch();
      assert.equal(r.status, expectedStatus);
    }

    mock.setScenario('provider-error-200');
    const provErr = await (await postSearch()).json();
    assert.ok(provErr.error);

    mock.setScenario('malformed-json');
    await assert.rejects(async () => JSON.parse(await (await postSearch()).text()));

    mock.setScenario('empty-results');
    const emptyRes = await (await postSearch()).json();
    assert.deepEqual(emptyRes.organic, []);

    mock.setScenario('empty-body');
    assert.equal(await (await postSearch()).text(), '');

    mock.setScenario('oversized');
    const bigText = await (await postSearch()).text();
    assert.ok(bigText.length > 2_000_000);

    mock.setScenario({ delayMs: 80 });
    const t0 = Date.now();
    assert.equal((await postSearch()).status, 200);
    assert.ok(Date.now() - t0 >= 50);

    mock.setScenario('timeout');
    const ac = new AbortController();
    const abortTimer = setTimeout(() => ac.abort(), 120);
    await assert.rejects(() => postSearch({ signal: ac.signal }));
    clearTimeout(abortTimer);

    mock.setScenario('reset');
    await assert.rejects(() => postSearch());

    mock.resetScenario();
    assert.equal((await postSearch()).status, 200);
  } finally {
    await mock.close();
  }
});

test('E2E-M1 Smoke 2: fixtures.mjs generation, Python worker, YuNet >=0.90, ffprobe, C2PA & 10 profiles', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'kd-e2e-fix-'));
  const workOut = path.join(tempDir, 'worker-out');
  try {
    const fx = await createFixtureSet(tempDir);

    // Confirm key generated files exist
    for (const filePath of [
      fx.images.referencePng,
      fx.images.questionedPng,
      fx.images.questionedJpg,
      fx.images.blankPng,
      fx.images.exifRotatedJpg,
      fx.images.facePortraitPng,
      fx.images.noFacePng,
      fx.images.animatedWebp,
      fx.c2pa.validCopy,
      fx.c2pa.tamperedCopy,
      fx.c2pa.strippedCopy,
      fx.c2pa.sidecarValid,
      fx.audio.speechLike16kWav,
      fx.audio.toneM4a,
      fx.video.cfrMp4,
      fx.video.vfrMp4,
      fx.video.offsetPtsMp4,
      fx.video.faceMp4,
      fx.video.noFaceMp4,
      fx.docs.valid1EofPdf,
      fx.docs.validDocx,
      fx.docs.corruptDocx,
      fx.edgeCases.imageOver32MpPng,
    ]) {
      assert.equal(existsSync(filePath), true, `Expected fixture missing: ${filePath}`);
    }
    assert.equal((await stat(fx.edgeCases.zeroBytePng)).size, 0);
    assert.equal((await stat(fx.edgeCases.imageOver60MbPng)).size, 60 * 1024 * 1024 + 1);
    assert.equal((await stat(fx.edgeCases.fileOver250MbBin)).size, 250 * 1024 * 1024 + 1);

    const runWorker = (payload) => {
      if (payload.output) {
        mkdirSync(payload.output, { recursive: true });
      }
      const stdout = execFileSync(PYTHON_EXE, ['-s', '-B', '-u', WORKER_PY], {
        cwd: REPO_ROOT,
        input: JSON.stringify({ schema: 1, ...payload }) + '\n',
        windowsHide: true,
        encoding: 'utf8',
      });
      return JSON.parse(stdout);
    };

    // Inspect image with EXIF orientation 6
    const exifInspect = runWorker({ check: 'inspect', input: fx.images.exifRotatedJpg, output: path.join(workOut, 'exif') });
    assert.equal(exifInspect.state, 'completed');
    assert.deepEqual(exifInspect.metadata.geometry.storageSize, [480, 640]);
    assert.deepEqual(exifInspect.metadata.geometry.orientedSize, [640, 480]);
    assert.equal(exifInspect.metadata.geometry.exifOrientation, 6);

    // Physical JPEG emits jpeg-recompression.png
    const jpgPhys = runWorker({ check: 'physical', input: fx.images.questionedJpg, output: path.join(workOut, 'jpg-phys') });
    assert.equal(jpgPhys.state, 'completed');
    assert.ok(jpgPhys.files.some((f) => f.file.endsWith('jpeg-recompression.png')));

    // Compare questioned vs reference -> completed; blank vs reference -> inconclusive
    const cmpOk = runWorker({ check: 'compare', input: fx.images.questionedPng, reference: fx.images.referencePng, output: path.join(workOut, 'cmp-ok') });
    assert.equal(cmpOk.state, 'completed');
    const cmpBlank = runWorker({ check: 'compare', input: fx.images.blankPng, reference: fx.images.referencePng, output: path.join(workOut, 'cmp-blank') });
    assert.equal(cmpBlank.state, 'inconclusive');

    // Audio physical discontinuity > 0.5
    const wavPhys = runWorker({ check: 'physical', input: fx.audio.speechLike16kWav, output: path.join(workOut, 'wav-phys'), mediaKind: 'audio' });
    assert.equal(wavPhys.state, 'completed');
    assert.ok(wavPhys.score > 0.5, `Expected speechLike16k.wav discontinuity score > 0.5, got ${wavPhys.score}`);

    // Video inspect + physical
    const vidPhys = runWorker({ check: 'physical', input: fx.video.cfrMp4, output: path.join(workOut, 'vid-phys'), mediaKind: 'video' });
    assert.equal(vidPhys.state, 'completed');
    assert.ok(vidPhys.files.some((f) => f.file.endsWith('difference-map.png')));

    // Document inspect: valid DOCX passes, corrupt DOCX fails
    const docOk = runWorker({ check: 'inspect', input: fx.docs.validDocx, output: path.join(workOut, 'doc-ok'), mediaKind: 'document' });
    assert.equal(docOk.state, 'completed');
    const docBad = runWorker({ check: 'inspect', input: fx.docs.corruptDocx, output: path.join(workOut, 'doc-bad'), mediaKind: 'document' });
    assert.equal(docBad.state, 'failed');

    // YuNet >= 0.90 check on facePortrait.png, face.mp4, noFace.png, noFace.mp4
    const yunetJson = execFileSync(
      PYTHON_EXE,
      [
        '-s', '-B', '-c',
        `
import json, sys, cv2
model = sys.argv[1]
def check_img(img):
    h, w = img.shape[:2]
    det = cv2.FaceDetectorYN.create(model, "", (w, h), 0.90, 0.3, 5000)
    _, faces = det.detect(img)
    return [] if faces is None else [float(s) for s in faces[:, -1]]
cap1 = cv2.VideoCapture(sys.argv[3]); ok1, f1 = cap1.read(); cap1.release()
cap2 = cv2.VideoCapture(sys.argv[5]); ok2, f2 = cap2.read(); cap2.release()
print(json.dumps({
    "faceImg": check_img(cv2.imread(sys.argv[2])),
    "faceVid": check_img(f1) if ok1 else [],
    "noFaceImg": check_img(cv2.imread(sys.argv[4])),
    "noFaceVid": check_img(f2) if ok2 else [],
}))
        `,
        path.join(REPO_ROOT, 'worker', 'face_detection_yunet_2023mar.onnx'),
        fx.images.facePortraitPng,
        fx.video.faceMp4,
        fx.images.noFacePng,
        fx.video.noFaceMp4,
      ],
      { windowsHide: true, encoding: 'utf8' },
    );
    const yunet = JSON.parse(yunetJson);
    assert.ok(yunet.faceImg.length >= 1 && yunet.faceImg[0] >= 0.9, `Expected YuNet faceImg >= 0.90, got ${JSON.stringify(yunet.faceImg)}`);
    assert.ok(yunet.faceVid.length >= 1 && yunet.faceVid[0] >= 0.9, `Expected YuNet faceVid >= 0.90, got ${JSON.stringify(yunet.faceVid)}`);
    assert.equal(yunet.noFaceImg.length, 0);
    assert.equal(yunet.noFaceVid.length, 0);

    // FFprobe VFR & offset PTS verification
    const probeStreams = (videoPath) => JSON.parse(
      execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', videoPath], {
        windowsHide: true,
        encoding: 'utf8',
      }),
    ).streams;
    const vfrStreams = probeStreams(fx.video.vfrMp4);
    assert.notEqual(vfrStreams[0].r_frame_rate, vfrStreams[0].avg_frame_rate);
    const offStreams = probeStreams(fx.video.offsetPtsMp4);
    assert.ok(offStreams.some((s) => Number(s.start_pts || 0) > 0), 'Expected offsetPts.mp4 to have non-zero start_pts');

    // C2PA & 10-profile PNG provenance verification via dist-main/c2pa-service.js
    const { validateCredentials } = await import(pathToFileURL(path.join(REPO_ROOT, 'dist-main', 'c2pa-service.js')).href);
    assert.equal((await validateCredentials(fx.c2pa.validCopy, 'image/jpeg')).state, 'valid');
    assert.equal((await validateCredentials(fx.c2pa.tamperedCopy, 'image/jpeg')).state, 'invalid');
    assert.equal((await validateCredentials(fx.c2pa.strippedCopy, 'image/jpeg')).state, 'no_manifest');
    assert.equal((await validateCredentials(fx.c2pa.validCopy, 'image/jpeg', fx.c2pa.sidecarValid)).state, 'valid');
    assert.equal((await validateCredentials(fx.c2pa.strippedCopy, 'image/jpeg', fx.c2pa.sidecarValid)).state, 'invalid');

    const a1111 = await validateCredentials(fx.pngChunks.a1111Ztxt, 'image/png');
    assert.deepEqual(a1111.provenance.signals.map((s) => s.profile), ['Black Forest Labs FLUX']);
    const comfy = await validateCredentials(fx.pngChunks.comfyItxt, 'image/png');
    assert.deepEqual(comfy.provenance.signals.map((s) => s.profile), ['Stable Diffusion', 'Black Forest Labs FLUX']);
    const prose = await validateCredentials(fx.pngChunks.promptProseOnly, 'image/png');
    assert.deepEqual(prose.provenance.signals, []);
    const malformed = await validateCredentials(fx.pngChunks.malformedZtxt, 'image/png');
    assert.deepEqual(malformed.provenance.signals.map((s) => s.profile), ['Midjourney']);
    const spoofed = await validateCredentials(fx.pngChunks.spoofedFilename, 'image/png');
    assert.deepEqual(spoofed.provenance.signals, []);

    for (const item of fx.pngChunks.allTenProfiles) {
      const res = await validateCredentials(item.filePath, 'image/png');
      assert.ok(
        res.provenance.signals.some((s) => s.profile === item.profile),
        `Expected profile "${item.profile}" for ${item.filePath}`,
      );
    }

    // External dataset resolver checks
    const ext = resolveExternalDatasets();
    assert.equal(ext.customDataset.available, true);
    assert.equal(ext.customDataset.aiFiles.length, 20);
    assert.equal(ext.customDataset.realFiles.length, 25);
    assert.equal(ext.videoDiagnostic.available, true);
    assert.equal(ext.videoDiagnostic.variants.length, 16);
    assert.equal(ext.videoBlind.available, true);
    assert.equal(ext.videoBlind.fastSubset.length, 4);
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('E2E-M1 Smoke 3: harness.mjs isolated Electron, dialog/fetch mocks, UI helpers & clean teardown', { timeout: 120_000 }, async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'kd-e2e-smoke-fx-'));
  const mock = await startMockSerper();
  try {
    const fx = await createFixtureSet(tempDir, { includeVideo: false, includeAudio: false, includeDocs: false, includeBoundaries: false });

    await withIsolatedWorkspace({ mode: 'fast', mockSearchUrl: mock.baseUrl }, async ({ app, window, dataDir, assertNoPageErrors }) => {
      // 1. Confirm isolation inside os.tmpdir()
      assert.ok(dataDir.startsWith(os.tmpdir()), `Expected temp dataDir, got ${dataDir}`);
      const liveAppData = path.join(process.env.APPDATA || '', 'KalDrishti-Rebuild');
      assert.notEqual(path.resolve(dataDir), path.resolve(liveAppData));

      // 2. Test dialog mocks & call log
      await mockDialogs(app, {
        message: { response: 1, checkboxChecked: false },
      });
      const msgRes = await app.evaluate(({ dialog }) => dialog.showMessageBox({ message: 'Smoke confirm' }));
      assert.equal(msgRes.response, 1);
      const calls = await getDialogCalls(app);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].kind, 'message');
      await clearDialogCalls(app);
      assert.equal((await getDialogCalls(app)).length, 0);

      // 3. Test installFetchMock (SourceService.prototype.submit via Module._cache + fail-closed external guard + net.fetch)
      const braveSecret = 'kd-e2e-brave-secret';
      const searchResult = await app.evaluate(async (_electron, { secret }) => {
        const mod = process.getBuiltinModule('node:module');
        const entry = Object.entries(mod._cache).find(([k]) => /source-service\.js$/i.test(k));
        const { SourceService } = entry[1].exports;
        const svc = new SourceService();
        const prep = svc.prepareText('electron harness probe', secret);
        return svc.submit(prep.id);
      }, { secret: braveSecret });
      assert.equal(searchResult.candidates.length, 1);
      assert.equal(searchResult.candidates[0].url, 'https://example.com/brave/1');
      mock.assertNoSecretLeak(braveSecret, [searchResult]);
      mock.assertDigestMatches(sha256('electron harness probe'));

      const blockedMsg = await app.evaluate(async () => {
        try {
          await globalThis.fetch('https://example.invalid/leak');
          return null;
        } catch (err) {
          return err.message;
        }
      });
      assert.match(blockedMsg, /Blocked external network request/);

      const netBlockedMsg = await app.evaluate(async ({ net }) => {
        try {
          await net.fetch('https://example.invalid/net-leak');
          return null;
        } catch (err) {
          return err.message;
        }
      });
      assert.match(netBlockedMsg, /Blocked external network request/);

      const fetchLog = await getFetchMockLog(app);
      assert.ok(fetchLog.some((e) => e.blocked === false && e.originalUrl.includes('api.search.brave.com')));
      assert.ok(fetchLog.some((e) => e.blocked === true && e.originalUrl.includes('example.invalid/leak')));

      // 4. Exercise UI helpers: createCaseViaUI -> runForensicAnalysisAndWait -> openReportStudio -> Inspection/Doc
      await createCaseViaUI(window, app, {
        title: 'Smoke E2E Case',
        questionedFiles: [fx.images.questionedPng],
        referenceFiles: [fx.images.referencePng],
      });
      await switchWorkspaceTab(window, 'Evidence');
      await switchWorkspaceTab(window, 'Overview');
      await runForensicAnalysisAndWait(window);
      await openReportStudio(window, 'documentation');
      await selectDocSection(window, 3);
      await switchReportMode(window, 'inspection');
      await switchInspectionTab(window, 'Comparison');
      await switchInspectionTab(window, 'Metadata');

      assertNoPageErrors();
    });

    assert.equal(getTestSummary().activeApps, 0);
  } finally {
    await mock.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('E2E-M1 Smoke 4: run.mjs --list, --help, --report-out & reporter.mjs NDJSON', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'kd-e2e-run-'));
  try {
    const helpOut = execFileSync(process.execPath, ['tests/e2e/run.mjs', '--help'], {
      cwd: REPO_ROOT,
      windowsHide: true,
      encoding: 'utf8',
    });
    assert.match(helpOut, /KalDrishti-Rebuild Opaque-Box E2E Runner/);

    const listReportPath = path.join(tempDir, 'list-report.json');
    const listOut = execFileSync(
      process.execPath,
      ['tests/e2e/run.mjs', '--list', `--report-out=${listReportPath}`],
      { cwd: REPO_ROOT, windowsHide: true, encoding: 'utf8' },
    );
    assert.match(listOut, /Discovered \d+ matching E2E test/);
    const reportJson = JSON.parse(await readFile(listReportPath, 'utf8'));
    assert.equal(reportJson.listOnly, true);
    assert.equal(typeof reportJson.totalMatching, 'number');

    // Verify reporter.mjs emits NDJSON lines to KALDRISHTI_E2E_EVENT_LOG
    const eventLog = path.join(tempDir, 'events.ndjson');
    const sampleTest = path.join(tempDir, 'sample.mjs');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      sampleTest,
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('[Tier 1][F1] sample reporter probe', () => { assert.equal(1 + 1, 2); });\n`,
      'utf8',
    );
    const reporterUrl = pathToFileURL(path.join(REPO_ROOT, 'tests', 'e2e', 'lib', 'reporter.mjs')).href;
    const childEnv = { ...process.env, KALDRISHTI_E2E_EVENT_LOG: eventLog };
    delete childEnv.NODE_TEST_CONTEXT;
    execFileSync(
      process.execPath,
      ['--test', '--test-isolation=none', `--test-reporter=${reporterUrl}`, '--test-reporter-destination=stdout', sampleTest],
      {
        cwd: REPO_ROOT,
        env: childEnv,
        windowsHide: true,
        encoding: 'utf8',
      },
    );
    const ndjsonLines = (await readFile(eventLog, 'utf8')).trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const passEvt = ndjsonLines.find((e) => e.event === 'test:pass');
    assert.ok(passEvt);
    assert.equal(passEvt.tier, 1);
    assert.deepEqual(passEvt.features, ['F1']);
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
