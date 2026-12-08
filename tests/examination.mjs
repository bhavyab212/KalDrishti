import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { assessImage, imageAssessmentHtml, redactImageAssessment } from '../dist-main/examination.js';
import { models } from '../dist-main/analysis-catalog.js';
import { visionDigest, visionModel } from '../dist-main/image-scene.js';
import { Workspace } from '../dist-main/store.js';
import { WorkerClient, sha256 } from '../dist-main/worker-client.js';

const EV_ID = '11111111-1111-4111-8111-111111111111';
const REF_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const CASE_ID = '44444444-4444-4444-8444-444444444444';

function makeEvidence(overrides = {}) {
  return {
    id: EV_ID,
    name: 'questioned.jpg',
    role: 'questioned',
    mediaKind: 'image',
    sha256: 'a'.repeat(64),
    size: 1234,
    format: 'JPG',
    width: 800,
    height: 600,
    preview: { id: '55555555-5555-4555-8555-555555555555', name: 'preview.jpg', mime: 'image/jpeg', sha256: 'b'.repeat(64), size: 500, kind: 'preview' },
    original: { id: '66666666-6666-4666-8666-666666666666', name: 'original.jpg', mime: 'image/jpeg', sha256: 'a'.repeat(64), size: 1234, kind: 'original' },
    importedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('assessImage aggregates synthesis, localization, faces, scene, credentials, sidecars, sources, and references', () => {
  const evidence = makeEvidence();
  const reference = makeEvidence({ id: REF_ID, name: 'reference.jpg', role: 'reference' });
  const overlayArtifact = { id: '77777777-7777-4777-8777-777777777777', name: 'tamper-overlay.png', mime: 'image/png', sha256: 'c'.repeat(64), size: 300, kind: 'overlay' };
  const faceArtifact = { id: '88888888-8888-4888-8888-888888888888', name: 'examined-face-crops.jpg', mime: 'image/jpeg', sha256: 'd'.repeat(64), size: 300, kind: 'overlay' };
  const compareArtifact = { id: '99999999-9999-4999-8999-999999999999', name: 'compare-overlay.png', mime: 'image/png', sha256: 'e'.repeat(64), size: 300, kind: 'overlay' };

  const run = {
    id: RUN_ID,
    caseId: CASE_ID,
    mode: 'case',
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    state: 'complete',
    sceneReleased: false,
    events: [],
    reviews: [],
    findingReviews: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        evidenceId: EV_ID,
        findingId: 'face:face-0',
        decision: 'confirm',
        rationale: 'Both face detectors elevated on jaw boundary.',
        taskId: 'task-faces',
        regionId: 'face-0',
        at: '2026-01-01T00:02:00.000Z',
      },
    ],
    tasks: [
      { id: 'task-inspect', evidenceId: EV_ID, check: 'inspect', state: 'completed', attempts: 1, observation: { summary: 'SHA-256 verified.' } },
      { id: 'task-syn', evidenceId: EV_ID, check: 'synthesis', state: 'completed', attempts: 1, observation: { summary: 'No whole-image synthesis signal.', score: 0.12 } },
      { id: 'task-tamper', evidenceId: EV_ID, check: 'tamper', state: 'completed', attempts: 1, observation: { summary: 'Localized boundary response.', metadata: { flagged: true }, artifacts: [overlayArtifact] } },
      {
        id: 'task-faces',
        evidenceId: EV_ID,
        check: 'faces',
        state: 'completed',
        attempts: 1,
        observation: {
          summary: '2 faces scored.',
          artifacts: [faceArtifact],
          faces: [
            { id: 'face-0', box: [0.1, 0.1, 0.2, 0.2], score: 0.82 },
            { id: 'face-1', box: [0.5, 0.1, 0.2, 0.2], score: 0.18 },
          ],
        },
      },
      {
        id: 'task-sbi',
        evidenceId: EV_ID,
        check: 'sbi',
        state: 'completed',
        attempts: 1,
        observation: {
          summary: '2 faces scored by SBI.',
          faces: [
            { id: 'face-0', box: [0.1, 0.1, 0.2, 0.2], score: 0.77 },
            { id: 'face-1', box: [0.5, 0.1, 0.2, 0.2], score: 0.65 },
          ],
        },
      },
      { id: 'task-scene', evidenceId: EV_ID, check: 'scene', state: 'completed', attempts: 1, observation: { summary: 'Lighting mismatch.', metadata: { anomaly: true } } },
      { id: 'task-cred', evidenceId: EV_ID, check: 'credentials', state: 'completed', attempts: 1, observation: { summary: 'No embedded credentials.', metadata: { state: 'no_manifest' } } },
      { id: 'task-cmp', evidenceId: EV_ID, referenceId: REF_ID, check: 'compare', state: 'completed', attempts: 1, observation: { summary: 'Overlap SSIM 0.91.', artifacts: [compareArtifact] } },
    ],
  };

  const sidecars = [
    {
      id: 'sidecar-1',
      at: '2026-01-01T00:00:30.000Z',
      sidecarSha256: 'f'.repeat(64),
      assetSha256: evidence.sha256,
      trustPolicy: 'Official C2PA',
      result: {
        state: 'trusted',
        summary: 'Sidecar validated.',
        manifestPresent: true,
        signatureStatus: 'validated',
        assetBindingStatus: 'matched',
        signerTrustStatus: 'trusted',
        timestampStatus: 'trusted',
        trustPolicy: 'Official C2PA',
        trustPolicySha256: '0'.repeat(64),
        limitations: ['Offline check'],
        network: 'offline',
        provenance: {},
        generatorSummary: '',
        success: [],
        failure: [],
        informational: [],
      },
    },
  ];
  const sources = [
    {
      id: 'search-1',
      provider: 'Examiner',
      at: '2026-01-01T00:00:40.000Z',
      payloadSha256: '1'.repeat(64),
      candidates: [{ title: 'Original news post', url: 'https://example.com/news', referenceId: REF_ID, comparisonTaskId: 'task-cmp' }],
    },
  ];

  const assessment = assessImage({ evidence, run, references: [reference], sources, sidecars });
  assert.equal(assessment.outcome, 'flagged');
  assert.equal(assessment.title, 'Review suggested');

  const byId = new Map(assessment.findings.map(f => [f.id, f]));
  assert.equal(byId.get('synthesis')?.status, 'clear');
  assert.equal(byId.get('localization:tamper')?.status, 'flagged');
  assert.equal(byId.get('localization:tamper')?.artifactId, overlayArtifact.id);
  assert.equal(byId.get('face:face-0')?.status, 'flagged');
  assert.equal(byId.get('face:face-0')?.regionId, 'face-0');
  assert.equal(byId.get('face:face-0')?.review?.decision, 'confirm');
  assert.equal(byId.get('face:face-1')?.status, 'inconclusive');
  assert.equal(byId.get('scene:review')?.status, 'inconclusive');
  assert.equal(byId.get('provenance:embedded')?.status, 'info');
  assert.equal(byId.get('provenance:sidecar:sidecar-1')?.status, 'clear');
  assert.equal(byId.get(`comparison:${REF_ID}`)?.referenceId, REF_ID);
  assert.equal(byId.get('source:corroboration')?.status, 'clear');

  const redacted = redactImageAssessment(assessment);
  assert.equal(redacted.findings.find(f => f.id === 'face:face-0')?.review, undefined);
  const redactedHtml = imageAssessmentHtml(redacted, s => s, { includeReviews: false });
  assert.doesNotMatch(redactedHtml, /Both face detectors elevated/);
  const fullHtml = imageAssessmentHtml(assessment, s => s, { includeReviews: true });
  assert.match(fullHtml, /Both face detectors elevated/);
});

test('saveFindingReview enforces rationale & operation-specific evidence, persists across reopen, and redacts summary exports', async t => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'kd-exam-'));
  const workerPath = path.resolve('worker/analyze.py');
  const store = new Workspace(scratch, workerPath, process.env.KALDRISHTI_TEST_PYTHON || 'py');

  try {
    const file = path.resolve('tests/fixtures/c2pa-ca.jpg');
    const refFile = path.join(scratch, 'reference.jpg');
    await writeFile(refFile, Buffer.concat([await readFile(file), Buffer.from([0])]));
    const digest = await sha256(file);
    const pack = path.join(scratch, 'manifest.json');
    await writeFile(pack, JSON.stringify({
      schema: 1,
      profiles: Object.fromEntries(Object.keys(models).map(check => [
        check,
        { root: path.dirname(file), files: { [path.basename(file)]: digest } },
      ])),
    }));
    store.saveSettings({ packPath: pack, useGpu: false });

    const caseRecord = store.create('Examination review fixture');
    const afterQuestioned = await store.add(caseRecord.id, file, 'questioned');
    const questioned = afterQuestioned.evidence.find(item => item.role === 'questioned');
    const afterRef = await store.add(caseRecord.id, refFile, 'reference');
    const reference = afterRef.evidence.find(item => item.role === 'reference');
    assert.ok(questioned && reference);

    t.mock.method(WorkerClient.prototype, 'run', async check => {
      if (check === 'inspect') {
        return {
          state: 'completed',
          summary: 'inspect completed',
          metadata: { eligibleFaces: 1 },
        };
      }
      if (check === 'faces') {
        return {
          state: 'completed',
          summary: '1 face scored',
          faces: [{ id: 'face-0', box: [0.1, 0.1, 0.3, 0.3], score: 0.88 }],
        };
      }
      if (check === 'sbi') {
        return {
          state: 'completed',
          summary: '1 face scored',
          faces: [{ id: 'face-0', box: [0.1, 0.1, 0.3, 0.3], score: 0.81 }],
        };
      }
      if (check === 'tamper') {
        return {
          state: 'completed',
          summary: 'Localized splice signal.',
          metadata: { flagged: true },
        };
      }
      if (check === 'compare') {
        return {
          state: 'completed',
          summary: 'Aligned difference measured.',
        };
      }
      return {
        state: 'completed',
        summary: `${check} completed`,
        score: ['screen', 'swin', 'detectra', 'commfor', 'dima'].includes(check) ? 0.1 : undefined,
      };
    });
    t.mock.method(globalThis, 'fetch', async url => {
      if (String(url).endsWith('/api/tags')) {
        return Response.json({ models: [{ name: visionModel, digest: visionDigest }] });
      }
      return Response.json({
        message: {
          content: JSON.stringify({
            imageType: 'photo-like',
            observation: 'Local scene review completed.',
            anomaly: false,
            captionFit: 'not-supplied',
            alternatives: [],
            suggestions: [],
          }),
        },
      });
    });

    const initial = store.start(caseRecord.id, reference.id, 'case', [questioned.id]);
    let run = initial;
    for (let i = 0; run.state === 'running' && i < 120; i++) {
      await sleep(25);
      run = store.getRun(caseRecord.id, initial.id);
    }
    assert.equal(run.state, 'complete');

    const savedSource = store.saveSearch(caseRecord.id, questioned.id, {
      provider: 'Examiner',
      at: new Date().toISOString(),
      payloadSha256: 'a'.repeat(64),
      query: 'sensitive internal query',
      candidates: [{ title: 'Source post', url: 'https://example.org/source' }],
    });
    assert.ok(savedSource.id);

    const tamperTask = run.tasks.find(item => item.check === 'tamper');
    const faceTask = run.tasks.find(item => item.check === 'faces');
    const compareTask = run.tasks.find(item => item.check === 'compare');
    assert.ok(tamperTask && faceTask && compareTask);

    // Reject missing rationale
    assert.throws(() => store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'localization:tamper',
      decision: 'confirm',
      rationale: '   ',
      taskId: tamperTask.id,
    }), /rationale/i);

    // Reject missing operation-specific evidence
    assert.throws(() => store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'localization:tamper',
      decision: 'confirm',
      rationale: 'Verified splice contour.',
    }), /operation-specific evidence/i);

    // Reject face finding review without regionId
    assert.throws(() => store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'face:face-0',
      decision: 'confirm',
      rationale: 'Face boundary reviewed.',
      taskId: faceTask.id,
    }), /regionId/i);

    // Reject comparison finding review without referenceId
    assert.throws(() => store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: `comparison:${reference.id}`,
      decision: 'confirm',
      rationale: 'Overlap matches.',
      taskId: compareTask.id,
    }), /referenceId/i);

    // Reject source finding review with unknown URL
    assert.throws(() => store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'source:corroboration',
      decision: 'confirm',
      rationale: 'Checked link.',
      sourceUrl: 'https://evil.example/unrecorded',
    }), /sourceUrl/i);

    // Save valid reviews for tamper (with XSS chars to verify HTML escaping), face region, and source
    store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'localization:tamper',
      decision: 'confirm',
      rationale: 'Confirmed <script>alert(1)</script> splice edge.',
      taskId: tamperTask.id,
      reviewer: 'Examiner Alice',
    });
    store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'face:face-0',
      decision: 'needs_examination',
      rationale: 'Inspect face-0 crop under higher magnification.',
      taskId: faceTask.id,
      regionId: 'face-0',
    });
    const updatedRun = store.saveFindingReview(caseRecord.id, run.id, {
      evidenceId: questioned.id,
      findingId: 'source:corroboration',
      decision: 'inconclusive',
      rationale: 'External source predates intake.',
      sourceUrl: 'https://example.org/source',
    });
    assert.equal(updatedRun.findingReviews?.length, 3);

    // Reopen workspace and confirm persistence + assessImage attachment
    store.close();
    const reopened = new Workspace(scratch, workerPath, process.env.KALDRISHTI_TEST_PYTHON || 'py');
    const reloadedRun = reopened.getRun(caseRecord.id, run.id);
    assert.equal(reloadedRun.findingReviews?.length, 3);
    const reloadedAssessment = assessImage({
      evidence: questioned,
      run: reloadedRun,
      references: [reference],
      sources: reopened.listSearches(caseRecord.id, questioned.id),
      sidecars: reopened.sidecarChecks(caseRecord.id, questioned.id),
    });
    assert.equal(reloadedAssessment.findings.find(f => f.id === 'face:face-0')?.review?.decision, 'needs_examination');

    // Summary export redacts findingReviews and assessment reviews in both JSON and HTML
    const summaryDir = await reopened.exportRun(caseRecord.id, run.id, scratch, false);
    const summaryJson = JSON.parse(await readFile(path.join(summaryDir, 'report.json'), 'utf8'));
    assert.deepEqual(summaryJson.run.findingReviews, []);
    assert.equal(summaryJson.assessments[questioned.id].findings.some(f => f.review !== undefined), false);
    const summaryHtml = await readFile(path.join(summaryDir, 'index.html'), 'utf8');
    assert.doesNotMatch(summaryHtml, /Examiner Alice/);
    assert.doesNotMatch(summaryHtml, /Inspect face-0 crop under higher magnification/);
    assert.doesNotMatch(summaryHtml, /External source predates intake/);

    // Full export retains assessments, findingReviews, and escapes review rationale in HTML
    const fullDir = await reopened.exportRun(caseRecord.id, run.id, scratch, true);
    const fullJson = JSON.parse(await readFile(path.join(fullDir, 'report.json'), 'utf8'));
    assert.equal(fullJson.run.findingReviews.length, 3);
    assert.equal(fullJson.assessments[questioned.id].findings.find(f => f.id === 'localization:tamper')?.review?.decision, 'confirm');
    const fullHtml = await readFile(path.join(fullDir, 'index.html'), 'utf8');
    assert.match(fullHtml, /Examiner Alice/);
    assert.match(fullHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

    // Package import restores findingReviews and rejects tampered findingReviews
    const dstScratch = await mkdtemp(path.join(os.tmpdir(), 'kd-exam-import-'));
    const dstStore = new Workspace(dstScratch, workerPath, process.env.KALDRISHTI_TEST_PYTHON || 'py');
    try {
      const restored = await dstStore.importPackage(path.join(fullDir, 'report.json'));
      const restoredRun = dstStore.getRun(restored.caseRecord.id, run.id);
      assert.equal(restoredRun.findingReviews?.length, 3);

      // Tamper findingReviews with empty rationale and update manifest hash to test import validation
      const badDir = await mkdtemp(path.join(os.tmpdir(), 'kd-exam-badpkg-'));
      try {
        const { cpSync } = await import('node:fs');
        cpSync(fullDir, badDir, { recursive: true });
        const badReportPath = path.join(badDir, 'report.json');
        const badReport = JSON.parse(await readFile(badReportPath, 'utf8'));
        badReport.run.id = '99999999-1111-4111-8111-111111111111';
        badReport.run.findingReviews[0].rationale = '   ';
        const badBytes = Buffer.from(JSON.stringify(badReport, null, 2), 'utf8');
        await writeFile(badReportPath, badBytes);
        const manifestPath = path.join(badDir, 'manifest.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        const repEntry = manifest.files.find(f => f.path === 'report.json');
        repEntry.sha256 = createHash('sha256').update(badBytes).digest('hex');
        repEntry.size = badBytes.length;
        await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
        await assert.rejects(dstStore.importPackage(badReportPath), /Invalid finding reviews in package/);
      } finally {
        await rm(badDir, { recursive: true, force: true });
      }
    } finally {
      dstStore.close();
      await rm(dstScratch, { recursive: true, force: true });
    }

    reopened.close();
  } finally {
    try { store.close(); } catch {}
    await rm(scratch, { recursive: true, force: true });
  }
});
