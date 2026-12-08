import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../dist-main/store.js';
import { sha256 } from '../dist-main/worker-client.js';

function resolvePython() {
  if (process.env.KALDRISHTI_TEST_PYTHON) return process.env.KALDRISHTI_TEST_PYTHON;
  const bundled = path.resolve('runtime/python.exe');
  return existsSync(bundled) ? bundled : 'py';
}

function makeValidJpegBytes(runtime) {
  const pyArgs = path.basename(runtime).toLowerCase().startsWith('py') && path.basename(runtime).toLowerCase() !== 'python.exe' ? ['-3'] : [];
  const script = [
    'import io, sys',
    'from PIL import Image',
    'img = Image.new("RGB", (96, 72), (32, 96, 168))',
    'buf = io.BytesIO()',
    'img.save(buf, format="JPEG", quality=92)',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n');
  return execFileSync(runtime, [...pyArgs, '-c', script]);
}

function buildSampleAlert(frameJpegBase64, overrides = {}) {
  return {
    alertId: 'alert-001',
    sessionId: 'session-001',
    targetId: 'target-001',
    participantLabel: 'Alex Mercer',
    platform: 'google_meet',
    timestampMs: 1730000000000,
    severity: 'high',
    category: 'face_swap',
    reason: 'Temporal facial identity drift across compressed stream.',
    caveat: 'Triage indicator on compressed meeting stream — verify before acting.',
    frameJpegBase64,
    regionBox: { x: 0.25, y: 0.2, w: 0.3, h: 0.4 },
    modelVersions: { face_swap: 'v1.0', yunet: '2023mar' },
    sensitivity: 'balanced',
    ...overrides,
  };
}

test('persists raw meeting alert JPEG frame, validates inputs, and manages meetingConfig', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-meeting-store-'));
  const runtime = resolvePython();
  const validJpeg = makeValidJpegBytes(runtime);
  const validJpegPath = path.join(folder, 'expected-frame.jpg');
  await writeFile(validJpegPath, validJpeg);
  const expectedSha = await sha256(validJpegPath);

  const storage = path.join(folder, 'workspace');
  const ws = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
  try {
    const created = ws.create('Meeting Triage Case');
    const caseId = created.id;
    const sampleAlert = buildSampleAlert(validJpeg.toString('base64'));

    const { evidence, record } = await ws.saveMeetingAlert(caseId, sampleAlert);
    assert.equal(evidence.sha256, expectedSha);
    assert.equal(evidence.role, 'questioned');
    assert.equal(evidence.format, 'JPEG');
    assert.deepEqual(record.regionBox, { x: 0.25, y: 0.2, w: 0.3, h: 0.4 });
    assert.equal(record.caveat, 'Triage indicator on compressed meeting stream — verify before acting.');
    assert.equal(record.caseId, caseId);
    assert.equal(record.evidenceId, evidence.id);
    assert.equal('frameJpegBase64' in record, false);

    const listed = ws.listMeetingAlerts(caseId, evidence.id);
    assert.equal(listed.length, 1);
    assert.deepEqual(listed[0].regionBox, { x: 0.25, y: 0.2, w: 0.3, h: 0.4 });
    assert.equal(ws.listMeetingAlerts(caseId).length, 1);

    await assert.rejects(ws.saveMeetingAlert('not-a-uuid', sampleAlert), /Invalid case/);
    await assert.rejects(ws.saveMeetingAlert('00000000-0000-4000-8000-000000000000', sampleAlert), /Case could not be found/);
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, platform: 'teams_unknown' }),
      /platform/i
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, severity: 'critical' }),
      /severity/i
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, category: 'voice_clone' }),
      /category/i
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, caveat: 12345 }),
      /caveat/i
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, frameJpegBase64: 'not!valid@base64#' }),
      /valid JPEG|base64/i
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, frameJpegBase64: Buffer.from('MZbad').toString('base64') }),
      /valid JPEG/
    );
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, frameJpegBase64: '' }),
      /valid JPEG/
    );
    const oversized = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(512 * 1024)]);
    await assert.rejects(
      ws.saveMeetingAlert(caseId, { ...sampleAlert, frameJpegBase64: oversized.toString('base64') }),
      /512 KB/
    );

    const defaulted = await ws.saveMeetingAlert(
      caseId,
      buildSampleAlert(validJpeg.toString('base64'), {
        alertId: 'alert-002',
        caveat: '   ',
        regionBox: { x: -0.25, y: 0.2, w: 1.4, h: 2.0 },
      })
    );
    assert.equal(
      defaulted.record.caveat,
      'Triage indicator on compressed meeting stream — verify before acting.'
    );
    assert.deepEqual(defaulted.record.regionBox, { x: 0, y: 0.2, w: 1, h: 1 });

    assert.deepEqual(ws.meetingConfig(), {
      enabled: false,
      port: 47832,
      sensitivity: 'balanced',
    });

    const clampedLow = ws.saveMeetingConfig({ port: 12 });
    assert.equal(clampedLow.port, 1024);

    const clampedHigh = ws.saveMeetingConfig({ port: 99999 });
    assert.equal(clampedHigh.port, 65535);

    const updated = ws.saveMeetingConfig({
      enabled: true,
      port: 48123,
      sensitivity: 'strict',
      defaultCaseId: caseId,
    });
    assert.deepEqual(updated, {
      enabled: true,
      port: 48123,
      sensitivity: 'strict',
      defaultCaseId: caseId,
    });

    ws.close();
    const reopened = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
    try {
      assert.deepEqual(reopened.meetingConfig(), {
        enabled: true,
        port: 48123,
        sensitivity: 'strict',
        defaultCaseId: caseId,
      });
      assert.equal(reopened.listMeetingAlerts(caseId, evidence.id).length, 2);
    } finally {
      reopened.close();
    }
  } finally {
    try { ws.close(); } catch {}
    await rm(folder, { recursive: true, force: true });
  }
});

test('migrates v2 SQLite database to v3 and preserves existing settings', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-meeting-v2-'));
  const storage = path.join(folder, 'workspace');
  await mkdir(storage, { recursive: true });
  const runtime = resolvePython();
  const dbPath = path.join(storage, 'workspace.sqlite');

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
    PRAGMA user_version = 2;
  `);
  db.prepare('INSERT INTO settings VALUES (1, ?)').run(JSON.stringify({ useGpu: false }));
  db.close();

  const ws = new Workspace(storage, path.resolve('worker/analyze.py'), runtime);
  try {
    assert.equal(ws.settings().useGpu, false);
    assert.deepEqual(ws.meetingConfig(), {
      enabled: false,
      port: 47832,
      sensitivity: 'balanced',
    });
    const created = ws.create('Migrated Case');
    const validJpeg = makeValidJpegBytes(runtime);
    const { evidence } = await ws.saveMeetingAlert(created.id, buildSampleAlert(validJpeg.toString('base64')));
    assert.equal(ws.listMeetingAlerts(created.id, evidence.id).length, 1);
  } finally {
    try { ws.close(); } catch {}
  }
  const verifyDb = new DatabaseSync(dbPath);
  try {
    assert.ok(verifyDb.prepare('PRAGMA user_version').get().user_version >= 3);
  } finally {
    verifyDb.close();
    await rm(folder, { recursive: true, force: true });
  }
});
