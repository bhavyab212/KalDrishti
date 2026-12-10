import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { Workspace } from '../dist-main/store.js';
import { sha256 } from '../dist-main/worker-client.js';

async function waitFor(workspace, caseId, runId) {
  // The scene worker can use its full 60-second Ollama timeout.
  for (let iteration = 0; iteration < 640; iteration++) {
    const state = workspace.getRun(caseId, runId);
    if (state.state !== 'running') return state;
    await pause(125);
  }
  throw new Error('Timed out waiting for the analysis.');
}

test('preserves originals, registers references and exports a verified report', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-store-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const storage = path.join(folder, 'workspace');
  const worker = path.resolve('worker/analyze.py');
  const workspace = new Workspace(storage, worker, runtime);
  const { id } = workspace.create('Test case <script>');
  const suspect = path.join(folder, 'questioned.png');
  const reference = path.join(folder, 'reference.png');
  const initial = await workspace.add(id, suspect, 'questioned');
  assert.equal(initial.evidence[0].sha256, await sha256(suspect));
  await workspace.add(id, suspect, 'questioned');
  const cases = await workspace.add(id, reference, 'reference');
  assert.equal(cases.evidence.length, 2);
  assert.equal(workspace.overview().cases[0].id, id);
  assert.equal(workspace.overview().evidence.length, 2);
  assert.match(await workspace.preview(id, cases.evidence[0].preview.id), /^data:image\/jpeg;base64,/);
  await assert.rejects(workspace.preview(id, cases.evidence[0].original.id), /Preview is unavailable/);
  const referenceId = cases.evidence[1].id;
  const source = workspace.saveSearch(id, cases.evidence[0].id, { provider: 'Examiner', at: new Date().toISOString(), payloadSha256: 'a'.repeat(64), candidates: [{ title: 'Candidate', url: 'https://example.com/' }] });
  const linked = workspace.linkSource(id, cases.evidence[0].id, source.id, 'https://example.com/', referenceId);
  assert.equal(linked.candidates[0].referenceId, referenceId);
  assert.equal(workspace.plan(id).find(item => item.check === 'compare').readiness, 'inapplicable');
  const first = workspace.start(id, referenceId);
  const finished = await waitFor(workspace, id, first.id);
  assert.equal(workspace.history()[0].id, first.id);
  const physical = finished.tasks.find(task => task.check === 'physical');
  assert.equal(physical.state, 'completed', physical.reason);
  assert.ok(physical.observation.artifacts.some(artifact => artifact.name === 'frequency-spectrum.png'));
  const match = finished.tasks.find(task => task.check === 'compare');
  assert.equal(match.state, 'completed', match.reason);
  assert.ok(match.observation.metadata.inliers > 30);
  assert.equal(match.observation.metadata.referenceSha256, await sha256(reference));
  assert.ok(match.observation.artifacts.some(artifact => artifact.name === 'difference-overlay.jpg'));
  assert.equal(match.observation.metadata.registeredComparison.controls.outcome, 'persists');
  assert.ok(match.observation.artifacts.some(artifact => artifact.name === 'measured-regions.png'));
  assert.equal(finished.tasks.find(task => task.check === 'screen').state, 'unavailable');
  assert.equal(finished.tasks.find(task => task.check === 'credentials').observation.metadata.state, 'no_manifest');
  workspace.review(id, first.id, match.id, 'Checked controlled patch.');
  const compact = await workspace.exportRun(id, first.id, folder, false);
  const full = await workspace.exportRun(id, first.id, folder, true);
  for (const output of [compact, full]) {
    const manifest = JSON.parse(await readFile(path.join(output, 'manifest.json')));
    for (const entry of manifest.files) assert.equal(await sha256(path.join(output, entry.path)), entry.sha256);
    const json = JSON.parse(await readFile(path.join(output, 'report.json')));
    assert.equal(json.evidence.length, 2);
    assert.equal(json.sources[0].search.candidates[0].referenceId, referenceId);
    assert.equal(json.run.reviews.length, output === full ? 1 : 0);
    const comparison = json.assessments[cases.evidence[0].id].findings.find(finding => finding.scope === 'comparison');
    assert.equal(comparison.evidenceLevel, 'measured difference');
    assert.match(comparison.comparisonEvidence.where, /Region 1/);
    assert.equal(Boolean(comparison.artifactId), output === full);
  }
  assert.match(await readFile(path.join(full, 'index.html'), 'utf8'), /&lt;script&gt;/);
  workspace.close();
  const reopened = new Workspace(storage, worker, runtime);
  assert.equal(reopened.getRun(id, first.id).reviews.length, 1);
  const asset = cases.evidence[0];
  const stored = path.join(storage, 'cases', id, 'evidence', asset.id, asset.original.name);
  await writeFile(stored, 'Modified');
  const corrupted = await waitFor(reopened, id, reopened.start(id, referenceId).id);
  assert.match(corrupted.tasks.find(task => task.check === 'inspect').reason, /hash check/);
  await assert.rejects(reopened.exportRun(id, first.id, folder, true), /failed verification/);
  reopened.close();
  await rm(folder, { recursive: true, force: true });
});

test('cancels and resumes checks without changing the selected evidence', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-cancel-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const workspace = new Workspace(path.join(folder, 'case-data'), path.resolve('worker/analyze.py'), runtime);
  const { id } = workspace.create('Cancellation');
  const item = await workspace.add(id, path.join(folder, 'questioned.png'), 'questioned');
  const run = workspace.start(id);
  workspace.cancel(id, run.id);
  assert.equal((await waitFor(workspace, id, run.id)).state, 'cancelled');
  workspace.resume(id, run.id);
  const result = await waitFor(workspace, id, run.id);
  const task = result.tasks.find(task => task.check === 'inspect');
  assert.equal(task.state, 'completed');
  assert.equal(task.attempts, 2);
  assert.equal(task.evidenceId, item.evidence[0].id);
  assert.ok(result.events.some(event => event.state === 'cancelled'));
  workspace.close();
  await rm(folder, { recursive: true, force: true });
});

test('persists reportDraft disposition, status, and summary across reload', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-draft-'));
  const workspace = new Workspace(path.join(folder, 'case-data'), path.resolve('worker/analyze.py'), 'py');
  const created = workspace.create('Draft Persistence Case', { code: 'KD-CASE-2026-0099' });
  const updated = workspace.updateCaseMeta(created.id, {
    reportDraft: {
      status: 'reviewed',
      disposition: 'confirm',
      dispositionNote: 'Frame tampering verified against reference camera timestamps.',
      executiveSummary: 'Confirmed manipulation in CAM-01 stream.',
      updatedAt: new Date().toISOString(),
      updatedBy: 'Lead Examiner',
    },
  });
  assert.equal(updated.reportDraft.status, 'reviewed');
  assert.equal(updated.reportDraft.disposition, 'confirm');
  workspace.close();
  const reopened = new Workspace(path.join(folder, 'case-data'), path.resolve('worker/analyze.py'), 'py');
  const reloaded = reopened.getCase(created.id);
  assert.equal(reloaded.reportDraft.disposition, 'confirm');
  assert.equal(reloaded.reportDraft.executiveSummary, 'Confirmed manipulation in CAM-01 stream.');
  reopened.close();
  await rm(folder, { recursive: true, force: true });
});

test('migrates v1 SQLite databases to v2 while preserving legacy cases, runs, and reportDraft fallback', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-migrate-'));
  const storage = path.join(folder, 'workspace');
  await mkdir(storage, { recursive: true });
  const dbPath = path.join(storage, 'workspace.sqlite');
  const caseId = '11111111-1111-4111-8111-111111111111';
  const runId = '22222222-2222-4222-8222-222222222222';
  const evId = '33333333-3333-4333-8333-333333333333';
  const legacyCase = {
    id: caseId,
    title: 'Legacy v1 Case',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T01:00:00.000Z',
    evidence: [{
      id: evId,
      name: 'legacy.png',
      role: 'questioned',
      sha256: 'a'.repeat(64),
      size: 1234,
      format: 'PNG',
      width: 100,
      height: 100,
      preview: { id: '44444444-4444-4444-8444-444444444444', name: 'preview.jpg', mime: 'image/jpeg', sha256: 'b'.repeat(64), size: 100, kind: 'preview' },
      original: { id: '55555555-5555-4555-8555-555555555555', name: 'original.png', mime: 'image/png', sha256: 'a'.repeat(64), size: 1234, kind: 'original' },
      importedAt: '2026-01-01T00:05:00.000Z',
    }],
    reportDraft: {
      status: 'reviewed',
      disposition: 'confirm',
      dispositionNote: 'Legacy draft note',
      updatedAt: '2026-01-01T02:00:00.000Z',
    },
  };
  const legacyRun = {
    id: runId,
    caseId,
    mode: 'case',
    createdAt: '2026-01-01T00:10:00.000Z',
    state: 'complete',
    tasks: [],
    events: [],
    reviews: [],
  };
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
  db.prepare('INSERT INTO cases VALUES (?, ?)').run(caseId, JSON.stringify(legacyCase));
  db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(runId, caseId, JSON.stringify(legacyRun));
  db.close();

  const workspace = new Workspace(storage, path.resolve('worker/analyze.py'), process.env.KALDRISHTI_TEST_PYTHON || 'py');
  try {
    const migrated = workspace.getCase(caseId);
    assert.equal(migrated.code, 'KD-CASE-11111111');
    assert.equal(migrated.priority, 'medium');
    assert.equal(migrated.category, 'General Forensics');
    assert.equal(migrated.status, 'active');
    assert.equal(migrated.evidence[0].mediaKind, 'image');
    assert.equal(migrated.reportDraft?.disposition, 'confirm');
    assert.equal(migrated.reportDraftsByRun?.[runId]?.disposition, 'confirm');
    assert.equal(workspace.getRun(caseId, runId).state, 'complete');
  } finally {
    workspace.close();
  }
  const verifyDb = new DatabaseSync(dbPath);
  assert.ok(verifyDb.prepare('PRAGMA user_version').get().user_version >= 2);
  verifyDb.close();
  await rm(folder, { recursive: true, force: true });
});

test('enforces input validation, magic-byte checks, size boundaries, and path containment', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-validate-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const storage = path.join(folder, 'workspace');
  const workspace = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
  try {
    const { id } = workspace.create('Validation Case');
    const emptyFile = path.join(folder, 'empty.png');
    await writeFile(emptyFile, Buffer.alloc(0));
    await assert.rejects(workspace.add(id, emptyFile, 'questioned'), /empty/i);

    const mzSpoof = path.join(folder, 'spoof.png');
    await writeFile(mzSpoof, Buffer.from('MZ\x90\x00not a real png'));
    await assert.rejects(workspace.add(id, mzSpoof, 'questioned'), /Executable|header/i);

    const textSpoof = path.join(folder, 'fake.png');
    await writeFile(textSpoof, 'hello world');
    await assert.rejects(workspace.add(id, textSpoof, 'questioned'), /header/i);

    const jpgAsPng = path.join(folder, 'wrong-ext.png');
    await writeFile(jpgAsPng, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    await assert.rejects(workspace.add(id, jpgAsPng, 'questioned'), /header/i);

    await assert.rejects(workspace.add(id, 'relative.png', 'questioned'), /valid local file path/i);

    const hugePng = path.join(folder, 'huge.png');
    await writeFile(hugePng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await truncate(hugePng, 61 * 1024 * 1024);
    await assert.rejects(workspace.add(id, hugePng, 'questioned'), /60 MB/);

    const linkPath = path.join(folder, 'link.png');
    let symlinkCreated = false;
    try {
      await symlink(path.join(folder, 'questioned.png'), linkPath);
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows accounts without Developer Mode may disallow symlink creation.
    }
    if (symlinkCreated) {
      await assert.rejects(workspace.add(id, linkPath, 'questioned'), /Symbolic link/i);
    }

    const added = await workspace.add(id, path.join(folder, 'questioned.png'), 'questioned');
    const evilCase = workspace.getCase(id);
    evilCase.evidence[0].preview.name = '../escape.jpg';
    const db = new DatabaseSync(path.join(storage, 'workspace.sqlite'));
    db.prepare('UPDATE cases SET data=? WHERE id=?').run(JSON.stringify(evilCase), id);
    db.close();
    await assert.rejects(workspace.preview(id, added.evidence[0].preview.id), /Invalid artifact path/);
  } finally {
    workspace.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('supports partial batch import and retry deduplication by sha256 and role', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-batch-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const workspace = new Workspace(path.join(folder, 'workspace'), path.resolve('worker/analyze.py'), runtime);
  try {
    const { id } = workspace.create('Batch Import Case');
    const qPath = path.join(folder, 'questioned.png');
    const rPath = path.join(folder, 'reference.png');
    const badPath = path.join(folder, 'broken.png');
    await writeFile(badPath, 'not-an-image');

    const first = await workspace.importFilesBatch(id, [
      { path: qPath, role: 'questioned' },
      { path: badPath, role: 'questioned' },
      { path: path.join(folder, 'missing.png'), role: 'reference' },
    ]);
    assert.equal(first.saved.length, 1);
    assert.equal(first.failed.length, 2);
    assert.equal(first.caseRecord.evidence.length, 1);

    const retry = await workspace.importFilesBatch(id, [
      { path: qPath, role: 'questioned' },
      { path: rPath, role: 'reference' },
      { path: qPath, role: 'reference' },
    ]);
    assert.equal(retry.failed.length, 0);
    assert.equal(retry.saved.length, 3);
    assert.equal(retry.saved[0].deduplicated, true);
    assert.equal(retry.saved[1].deduplicated, false);
    assert.equal(retry.saved[2].deduplicated, false);
    assert.equal(retry.caseRecord.evidence.length, 3);
  } finally {
    workspace.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('exports and restores full case packages while rejecting compact or tampered packages', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-pkg-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const srcWorkspace = new Workspace(path.join(folder, 'src-ws'), path.resolve('worker/analyze.py'), runtime);
  let fullPkg = '';
  let compactPkg = '';
  try {
    const created = srcWorkspace.create('Export Restore Case', {
      code: 'KD-CASE-2026-0777',
      department: 'Digital Forensics Unit',
      referenceNumber: 'DOCKET-777',
      tags: ['export', 'restore'],
      priority: 'high',
    });
    await srcWorkspace.add(created.id, path.join(folder, 'questioned.png'), 'questioned');
    const withRef = await srcWorkspace.add(created.id, path.join(folder, 'reference.png'), 'reference');
    const refId = withRef.evidence[1].id;
    const run = await waitFor(srcWorkspace, created.id, srcWorkspace.start(created.id, refId).id);
    srcWorkspace.addCaseNote(created.id, 'Linked note', 'Examiner A', { evidenceId: withRef.evidence[0].id, runId: run.id });
    srcWorkspace.updateCaseMeta(created.id, {
      reportDraftsByRun: {
        [run.id]: { status: 'reviewed', disposition: 'confirm', dispositionNote: 'Verified', updatedAt: new Date().toISOString() },
      },
    });
    fullPkg = await srcWorkspace.exportRun(created.id, run.id, folder, true);
    compactPkg = await srcWorkspace.exportRun(created.id, run.id, folder, false);
  } finally {
    srcWorkspace.close();
  }

  const dstWorkspace = new Workspace(path.join(folder, 'dst-ws'), path.resolve('worker/analyze.py'), runtime);
  try {
    await assert.rejects(dstWorkspace.importPackage(path.join(compactPkg, 'report.json')), /excludes evidence files/);

    const tamperedPkg = path.join(folder, 'tampered-pkg');
    await cp(fullPkg, tamperedPkg, { recursive: true });
    const manifest = JSON.parse(await readFile(path.join(tamperedPkg, 'manifest.json'), 'utf8'));
    const artifactEntry = manifest.files.find(f => f.path !== 'report.json' && f.path !== 'index.html');
    await writeFile(path.join(tamperedPkg, artifactEntry.path), 'tampered-bytes');
    await assert.rejects(dstWorkspace.importPackage(path.join(tamperedPkg, 'report.json')), /failed verification/);

    const restored = await dstWorkspace.importPackage(path.join(fullPkg, 'report.json'));
    assert.equal(restored.restoredRuns, 1);
    assert.ok(restored.restoredArtifacts >= 4);
    assert.equal(restored.caseRecord.code, 'KD-CASE-2026-0777');
    assert.equal(restored.caseRecord.department, 'Digital Forensics Unit');
    assert.equal(restored.caseRecord.notes?.length, 1);
    assert.match(await dstWorkspace.preview(restored.caseRecord.id, restored.caseRecord.evidence[0].preview.id), /^data:image\/jpeg;base64,/);

    await assert.rejects(dstWorkspace.importPackage(path.join(fullPkg, 'report.json')), /already exist/);
  } finally {
    dstWorkspace.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('plan(evidenceIds) enforces selective targets and cross-media compatibility matrix', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-plan-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const wavQ = path.join(folder, 'clip-q.wav');
  const wavR = path.join(folder, 'clip-r.wav');
  execFileSync(runtime, ['-c', `
import wave, struct
for p in [r"${wavQ.replaceAll('\\', '\\\\')}", r"${wavR.replaceAll('\\', '\\\\')}"]:
    with wave.open(p, 'wb') as wf:
        wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(16000)
        wf.writeframes(struct.pack('<h', 0) * 3200)
`]);

  const prevEnv = process.env.KALDRISHTI_MODEL_LIBRARY;
  process.env.KALDRISHTI_MODEL_LIBRARY = '';
  const workspace = new Workspace(path.join(folder, 'workspace'), path.resolve('worker/analyze.py'), runtime);
  try {
    const { id } = workspace.create('Compatibility Case');
    await workspace.add(id, path.join(folder, 'questioned.png'), 'questioned');
    await workspace.add(id, wavQ, 'questioned');
    await workspace.add(id, path.join(folder, 'reference.png'), 'reference');
    const latest = await workspace.add(id, wavR, 'reference');
    const imgQ = latest.evidence.find(e => e.name === 'questioned.png');
    const audQ = latest.evidence.find(e => e.name === 'clip-q.wav');
    const imgR = latest.evidence.find(e => e.name === 'reference.png');
    const audR = latest.evidence.find(e => e.name === 'clip-r.wav');

    const imgOnlyPlan = workspace.plan(id, imgR.id, 'case', [imgQ.id]);
    assert.ok(imgOnlyPlan.every(r => r.evidenceId === imgQ.id));
    assert.equal(imgOnlyPlan.find(r => r.check === 'compare').readiness, 'ready');
    assert.equal(imgOnlyPlan.find(r => r.check === 'synthesis').readiness, 'unavailable');

    const mismatchPlan = workspace.plan(id, audR.id, 'case', [imgQ.id]);
    assert.equal(mismatchPlan.find(r => r.check === 'compare').readiness, 'inapplicable');

    const audioPlan = workspace.plan(id, imgR.id, 'case', [audQ.id]);
    assert.equal(audioPlan.find(r => r.check === 'physical').readiness, 'ready');
    assert.equal(audioPlan.find(r => r.check === 'compare').readiness, 'inapplicable');
    assert.equal(audioPlan.find(r => r.check === 'audioSpeech').readiness, 'unavailable');
    assert.ok(!audioPlan.some(r => r.check === 'screen' || r.check === 'synthesis'));
    const audioReference = workspace.plan(id, audR.id, 'case', [audQ.id]);
    assert.equal(audioReference.find(r => r.check === 'compare').readiness, 'unavailable');
    assert.deepEqual(workspace.plan(id, undefined, 'quick', [audQ.id]).map(r => r.check),
      ['inspect', 'credentials', 'audioSpeech']);
  } finally {
    workspace.close();
    if (prevEnv === undefined) delete process.env.KALDRISHTI_MODEL_LIBRARY;
    else process.env.KALDRISHTI_MODEL_LIBRARY = prevEnv;
    await rm(folder, { recursive: true, force: true });
  }
});

test('recovers stale running runs on startup, enforces KALDRISHTI_MODEL_LIBRARY precedence, and links notes', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-recover-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const storage = path.join(folder, 'workspace');
  const prevEnv = process.env.KALDRISHTI_MODEL_LIBRARY;
  let workspace = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
  let caseId = '';
  let staleRunId = '';
  let evId = '';
  try {
    const created = workspace.create('Recovery Case');
    caseId = created.id;
    const withEv = await workspace.add(caseId, path.join(folder, 'questioned.png'), 'questioned');
    evId = withEv.evidence[0].id;
    workspace.saveSettings({ packPath: 'C:\\fake\\saved-manifest.json', useGpu: false });
    staleRunId = '99999999-9999-4999-8999-999999999999';
    const staleRun = {
      id: staleRunId,
      caseId,
      mode: 'case',
      createdAt: new Date().toISOString(),
      state: 'running',
      tasks: [{ id: '88888888-8888-4888-8888-888888888888', evidenceId: evId, check: 'inspect', state: 'running', attempts: 1 }],
      events: [],
      reviews: [],
    };
    workspace.close();

    const db = new DatabaseSync(path.join(storage, 'workspace.sqlite'));
    db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(staleRunId, caseId, JSON.stringify(staleRun));
    db.close();

    process.env.KALDRISHTI_MODEL_LIBRARY = '';
    workspace = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
    assert.equal(workspace.settings().packPath, '');
    assert.equal(workspace.settings().useGpu, false);
    const recovered = workspace.getRun(caseId, staleRunId);
    assert.equal(recovered.state, 'interrupted');
    assert.equal(recovered.tasks[0].state, 'interrupted');
    assert.ok(recovered.completedAt);

    const noted = workspace.addCaseNote(caseId, 'Checked stale run recovery', 'QA Examiner', {
      evidenceId: evId,
      runId: staleRunId,
      taskId: '88888888-8888-4888-8888-888888888888',
    });
    assert.equal(noted.notes[0].evidenceId, evId);
    assert.equal(noted.notes[0].runId, staleRunId);
    assert.match(noted.notes[0].targetLabel, /questioned\.png/);
  } finally {
    workspace.close();
    if (prevEnv === undefined) delete process.env.KALDRISHTI_MODEL_LIBRARY;
    else process.env.KALDRISHTI_MODEL_LIBRARY = prevEnv;
    await rm(folder, { recursive: true, force: true });
  }
});

test('rejects importPackage path traversal via task.attempts and disallowed artifact names with zero writes', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-pkg-trav-'));
  const runtime = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(runtime, [...(runtime === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const srcWs = new Workspace(path.join(folder, 'src-ws'), path.resolve('worker/analyze.py'), runtime);
  let fullPkg = '';
  try {
    const created = srcWs.create('Traversal Regression Case');
    await srcWs.add(created.id, path.join(folder, 'questioned.png'), 'questioned');
    const run = await waitFor(srcWs, created.id, srcWs.start(created.id).id);
    fullPkg = await srcWs.exportRun(created.id, run.id, folder, true);
  } finally {
    srcWs.close();
  }

  const wsRoot = path.join(folder, 'a', 'b', 'c', 'd', 'e', 'f', 'dst-ws');
  const dstWs = new Workspace(wsRoot, path.resolve('worker/analyze.py'), runtime);
  try {
    const updateReportManifest = async (pkgDir, reportObj) => {
      const reportPath = path.join(pkgDir, 'report.json');
      const reportText = JSON.stringify(reportObj, null, 2);
      await writeFile(reportPath, reportText, 'utf8');
      const manifestPath = path.join(pkgDir, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      const entry = manifest.files.find(f => f.path === 'report.json');
      entry.sha256 = await sha256(reportPath);
      entry.size = Buffer.byteLength(reportText, 'utf8');
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    };

    // 1. Probe 1b-deep: tampered task.attempts with valid manifest SHA-256
    const travPkg = path.join(folder, 'trav-pkg');
    await cp(fullPkg, travPkg, { recursive: true });
    const travReport = JSON.parse(await readFile(path.join(travPkg, 'report.json'), 'utf8'));
    const taskWithArt = travReport.run.tasks.find(t => t.observation?.artifacts?.length > 0);
    assert.ok(taskWithArt, 'Expected task with artifacts in exported run');
    taskWithArt.attempts = '../../../../../../escaped_attempt';
    await updateReportManifest(travPkg, travReport);
    await assert.rejects(dstWs.importPackage(path.join(travPkg, 'report.json')), /Invalid task attempt count/);
    assert.equal(dstWs.cases().length, 0);
    assert.equal(dstWs.history().length, 0);
    assert.equal(existsSync(path.join(folder, 'escaped_attempt')), false);
    assert.equal(existsSync(path.join(folder, 'a', 'b', 'escaped_attempt')), false);
    assert.equal(existsSync(path.join(wsRoot, 'cases')), false);

    // 2. Disallowed artifact extension (.exe) with valid manifest SHA-256
    const badExtPkg = path.join(folder, 'bad-ext-pkg');
    await cp(fullPkg, badExtPkg, { recursive: true });
    const badExtReport = JSON.parse(await readFile(path.join(badExtPkg, 'report.json'), 'utf8'));
    const badExtTask = badExtReport.run.tasks.find(t => t.observation?.artifacts?.length > 0);
    const badExtArt = badExtTask.observation.artifacts[0];
    const oldPackName = `${badExtArt.id}-${badExtArt.name}`;
    const newPackName = `${badExtArt.id}-payload.exe`;
    await rename(path.join(badExtPkg, oldPackName), path.join(badExtPkg, newPackName));
    badExtArt.name = 'payload.exe';
    const badExtManifest = JSON.parse(await readFile(path.join(badExtPkg, 'manifest.json'), 'utf8'));
    badExtManifest.files.find(f => f.path === oldPackName).path = newPackName;
    await writeFile(path.join(badExtPkg, 'manifest.json'), JSON.stringify(badExtManifest, null, 2), 'utf8');
    await updateReportManifest(badExtPkg, badExtReport);
    await assert.rejects(dstWs.importPackage(path.join(badExtPkg, 'report.json')), /Invalid artifact filename/);
    assert.equal(dstWs.cases().length, 0);
    assert.equal(dstWs.history().length, 0);

    // 3. Double-dot traversal pattern in art.name with valid manifest SHA-256
    const dotDotPkg = path.join(folder, 'dot-dot-pkg');
    await cp(fullPkg, dotDotPkg, { recursive: true });
    const dotDotReport = JSON.parse(await readFile(path.join(dotDotPkg, 'report.json'), 'utf8'));
    const dotDotTask = dotDotReport.run.tasks.find(t => t.observation?.artifacts?.length > 0);
    const dotDotArt = dotDotTask.observation.artifacts[0];
    const ddOldPackName = `${dotDotArt.id}-${dotDotArt.name}`;
    const ddNewPackName = `${dotDotArt.id}-bad..name.jpg`;
    await rename(path.join(dotDotPkg, ddOldPackName), path.join(dotDotPkg, ddNewPackName));
    dotDotArt.name = 'bad..name.jpg';
    const dotDotManifest = JSON.parse(await readFile(path.join(dotDotPkg, 'manifest.json'), 'utf8'));
    dotDotManifest.files.find(f => f.path === ddOldPackName).path = ddNewPackName;
    await writeFile(path.join(dotDotPkg, 'manifest.json'), JSON.stringify(dotDotManifest, null, 2), 'utf8');
    await updateReportManifest(dotDotPkg, dotDotReport);
    await assert.rejects(dstWs.importPackage(path.join(dotDotPkg, 'report.json')), /Invalid artifact filename/);
    assert.equal(dstWs.cases().length, 0);
    assert.equal(dstWs.history().length, 0);
  } finally {
    dstWs.close();
    await rm(folder, { recursive: true, force: true });
  }
});
