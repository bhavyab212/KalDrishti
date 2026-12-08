import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';

function resolvePython() {
  if (process.env.KALDRISHTI_TEST_PYTHON) return process.env.KALDRISHTI_TEST_PYTHON;
  const bundled = path.resolve('runtime/python.exe');
  return existsSync(bundled) ? bundled : 'python3';
}

const python = resolvePython();
const workerScript = path.resolve('worker/meeting_triage.py');
const fixturesScript = path.resolve('tests/fixtures_meeting.py');

let cachedFixtures = null;
function loadFixtures() {
  if (cachedFixtures) return cachedFixtures;
  const raw = execFileSync(python, ['-s', '-B', fixturesScript, '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  cachedFixtures = JSON.parse(raw);
  return cachedFixtures;
}

class TriageWorkerClient {
  constructor() {
    this.proc = spawn(python, ['-s', '-B', '-u', workerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.stderr = '';
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
    });
    this.pending = [];
    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      const waiter = this.pending.shift();
      if (!waiter) return;
      try {
        waiter.resolve(JSON.parse(line));
      } catch (err) {
        waiter.reject(new Error(`Invalid JSON from worker: ${line}\n${err.message}`));
      }
    });
    this.proc.on('exit', (code, signal) => {
      while (this.pending.length > 0) {
        const waiter = this.pending.shift();
        waiter.reject(new Error(`Worker exited unexpectedly (code=${code}, signal=${signal}): ${this.stderr}`));
      }
    });
  }

  request(payload) {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async close() {
    this.rl.close();
    if (this.proc.exitCode === null && !this.proc.killed) {
      this.proc.stdin.end();
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.proc.kill();
          resolve();
        }, 2000);
        this.proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

function assertValidAlertPayload(alert, expectedCategory) {
  assert.ok(alert && typeof alert === 'object', 'Expected non-null alert');
  assert.equal(typeof alert.alertId, 'string');
  assert.ok(alert.alertId.length > 0);
  assert.equal(typeof alert.sessionId, 'string');
  assert.equal(typeof alert.targetId, 'string');
  assert.equal(typeof alert.participantLabel, 'string');
  assert.ok(['google_meet', 'zoom_web', 'generic'].includes(alert.platform));
  assert.equal(typeof alert.timestampMs, 'number');
  assert.ok(['attention', 'high'].includes(alert.severity));
  assert.equal(alert.category, expectedCategory);
  assert.equal(typeof alert.reason, 'string');
  assert.ok(alert.reason.length > 0);
  assert.equal(alert.caveat, 'Triage indicator on compressed meeting stream — verify before acting.');
  assert.equal(typeof alert.frameJpegBase64, 'string');
  const buf = Buffer.from(alert.frameJpegBase64, 'base64');
  assert.ok(buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff);
  assert.ok(alert.regionBox && typeof alert.regionBox === 'object');
  for (const k of ['x', 'y', 'w', 'h']) {
    assert.equal(typeof alert.regionBox[k], 'number');
    assert.ok(alert.regionBox[k] >= 0 && alert.regionBox[k] <= 1, `regionBox.${k} out of [0..1]`);
  }
  assert.ok(alert.regionBox.w > 0 && alert.regionBox.h > 0);
  assert.ok(alert.modelVersions && typeof alert.modelVersions === 'object');
  assert.ok(['conservative', 'balanced', 'strict'].includes(alert.sensitivity));
}

test('ping, set_config, clean speaker, and static idle listener emit no false-positive alerts', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    const pong = await client.request({ op: 'ping' });
    assert.equal(pong.op, 'pong');
    assert.equal(typeof pong.provider, 'string');
    assert.equal(typeof pong.degraded, 'boolean');
    assert.equal(pong.modelVersions.yunet, 'yunet-2023mar');
    assert.equal(typeof pong.modelVersions.identity, 'string');

    const cfgGpu = await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: true });
    assert.equal(cfgGpu.op, 'config_ok');
    assert.equal(cfgGpu.sensitivity, 'balanced');
    assert.equal(typeof cfgGpu.degraded, 'boolean');

    const cfgCpu = await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });
    assert.equal(cfgCpu.op, 'config_ok');
    assert.equal(cfgCpu.degraded, false);

    for (const frame of fixtures.cleanSpeaker) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-clean',
        targetId: 't-speaker',
        participantLabel: 'Speaker A',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.op, 'result');
      assert.equal(res.alert, null);
      assert.equal(res.error, undefined);
    }

    for (const frame of fixtures.staticIdle) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-idle',
        targetId: 't-idle',
        participantLabel: 'Idle Listener',
        platform: 'zoom_web',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.op, 'result');
      assert.equal(res.alert, null);
    }
  } finally {
    await client.close();
  }
});

test('cyclic 3-frame replay loop triggers replay_loop after sustained >= 5s window and requires fresh 5s window after firing or dismiss', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });
    const results = [];
    for (const frame of fixtures.replayLoop) {
      results.push(await client.request({
        op: 'frame',
        sessionId: 'sess-replay',
        targetId: 't-replay',
        participantLabel: 'Looping Feed',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      }));
    }
    const firstAlertIdx = results.findIndex((r) => r.alert !== null);
    assert.ok(firstAlertIdx >= 0, 'Expected replay_loop alert after sustained cyclic frames');
    assertValidAlertPayload(results[firstAlertIdx].alert, 'replay_loop');
    assert.ok(results.some((r) => r.burstRecommended === true), 'Expected burstRecommended before confirmation');

    // Immediately continuing the same 3-frame cycle after firing must NOT re-alert on the next frame
    // and must require another fresh >= 5000 ms sustained window.
    const firstAlertTs = fixtures.replayLoop[firstAlertIdx].timestampMs;
    const cycle = fixtures.replayLoop.slice(0, 3).map((f) => f.frameJpegBase64);
    let stepOffset = (firstAlertIdx + 1) % 3;
    const postFireResults = [];
    for (let i = 1; i <= 12; i++) {
      const ts = firstAlertTs + i * 550;
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-replay',
        targetId: 't-replay',
        participantLabel: 'Looping Feed',
        platform: 'google_meet',
        timestampMs: ts,
        frameJpegBase64: cycle[stepOffset % 3],
      });
      stepOffset += 1;
      postFireResults.push({ elapsed: ts - firstAlertTs, res });
    }
    assert.equal(postFireResults[0].res.alert, null, 'Must not immediately re-fire right after alert');
    for (const item of postFireResults) {
      if (item.elapsed < 5000) {
        assert.equal(item.res.alert, null, `Must not re-fire before fresh 5s window (elapsed=${item.elapsed}ms)`);
      }
    }
    const secondAlert = postFireResults.find((item) => item.res.alert !== null);
    assert.ok(secondAlert, 'Expected replay_loop to re-fire after fresh >= 5000 ms sustained window');
    assert.ok(secondAlert.elapsed >= 5000, `Expected re-fire elapsed >= 5000ms, got ${secondAlert.elapsed}`);

    // Dismissing replay_loop suppresses for 20,000 ms AND requires a fresh 5,000 ms window after expiry
    const dismissTs = firstAlertTs + (postFireResults.indexOf(secondAlert) + 1) * 550;
    const dismissAck = await client.request({
      op: 'dismiss',
      sessionId: 'sess-replay',
      targetId: 't-replay',
      category: 'replay_loop',
      timestampMs: dismissTs,
    });
    assert.equal(dismissAck.op, 'dismiss_ok');

    // Feed continuing loop during cooldown and for 12 frames past cooldown expiry
    const cooldownEnd = dismissTs + 20_000;
    for (let i = 1; i <= 4; i++) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-replay',
        targetId: 't-replay',
        participantLabel: 'Looping Feed',
        platform: 'google_meet',
        timestampMs: dismissTs + i * 4_500,
        frameJpegBase64: cycle[stepOffset % 3],
      });
      stepOffset += 1;
      assert.equal(res.alert, null, 'Suppressed during 20s cooldown');
    }

    const postDismissResults = [];
    for (let i = 0; i < 12; i++) {
      const ts = cooldownEnd + 500 + i * 550;
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-replay',
        targetId: 't-replay',
        participantLabel: 'Looping Feed',
        platform: 'google_meet',
        timestampMs: ts,
        frameJpegBase64: cycle[stepOffset % 3],
      });
      stepOffset += 1;
      postDismissResults.push({ sinceExpiry: ts - cooldownEnd, res });
    }
    assert.equal(postDismissResults[0].res.alert, null, 'Must not immediately re-trigger right after 20s cooldown expires');
    for (const item of postDismissResults) {
      if (item.sinceExpiry < 5500) {
        assert.equal(item.res.alert, null, `Must not re-trigger before fresh 5s window post-dismiss (sinceExpiry=${item.sinceExpiry}ms)`);
      }
    }
    const postDismissAlert = postDismissResults.find((item) => item.res.alert !== null);
    assert.ok(postDismissAlert, 'Expected replay_loop to re-trigger after fresh 5s window past cooldown expiry');
  } finally {
    await client.close();
  }
});

test('transient multi-face does not trigger; sustained >= 3 multi-face triggers multiple_faces with sharpest frame and regionBox', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });

    const transientResults = [];
    for (const frame of fixtures.multiFaceTransient) {
      transientResults.push(await client.request({
        op: 'frame',
        sessionId: 'sess-multi',
        targetId: 't-transient',
        participantLabel: 'Transient Multi',
        platform: 'generic',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      }));
    }
    assert.equal(transientResults.filter((r) => r.alert !== null).length, 0);
    assert.equal(transientResults[2].burstRecommended, true);

    const sustainedResults = [];
    for (const frame of fixtures.multiFaceSustained) {
      sustainedResults.push(await client.request({
        op: 'frame',
        sessionId: 'sess-multi',
        targetId: 't-sustained',
        participantLabel: 'Sustained Multi',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      }));
    }
    assert.equal(sustainedResults[0].alert, null);
    assert.equal(sustainedResults[0].burstRecommended, true);
    assert.equal(sustainedResults[1].alert, null);
    assert.equal(sustainedResults[1].burstRecommended, true);
    const hit = sustainedResults.find((r) => r.alert !== null);
    assert.ok(hit, 'Expected multiple_faces alert by >= 3 consecutive multi-face frames');
    assertValidAlertPayload(hit.alert, 'multiple_faces');
    assert.equal(hit.alert.frameJpegBase64, fixtures.sharpestMultiFrameB64);
  } finally {
    await client.close();
  }
});

test('extreme yaw sustained >= 5s triggers off_screen_gaze (even after frontal baseline lock)', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });
    // Lock frontal baseline first, then turn extreme yaw
    for (let i = 0; i < 4; i++) {
      const f = fixtures.personSwapA[i];
      const baseRes = await client.request({
        op: 'frame',
        sessionId: 'sess-gaze',
        targetId: 't-gaze',
        participantLabel: 'Offscreen Reader',
        platform: 'zoom_web',
        timestampMs: 45_000 + i * 500,
        frameJpegBase64: f.frameJpegBase64,
      });
      assert.equal(baseRes.alert, null);
    }
    const results = [];
    for (const frame of fixtures.extremeYaw) {
      results.push(await client.request({
        op: 'frame',
        sessionId: 'sess-gaze',
        targetId: 't-gaze',
        participantLabel: 'Offscreen Reader',
        platform: 'zoom_web',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      }));
    }
    assert.equal(results[0].alert, null);
    assert.equal(results[0].burstRecommended, true);
    const alerts = results.map((r) => r.alert).filter(Boolean);
    assert.ok(alerts.length >= 1, 'Expected off_screen_gaze alert after >= 5s');
    assert.ok(alerts.every((a) => a.category === 'off_screen_gaze'), 'Extreme yaw must not false-trigger person_swap');
    assertValidAlertPayload(alerts[0], 'off_screen_gaze');
  } finally {
    await client.close();
  }
});

test('person_swap alerts without reset_target, and reset_target re-locks baseline to Face B without alerting', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });

    // Without reset
    for (const frame of fixtures.personSwapA) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-swap',
        targetId: 't-no-reset',
        participantLabel: 'Guest 1',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.alert, null);
    }
    const swapAlerts = [];
    for (const frame of fixtures.personSwapB) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-swap',
        targetId: 't-no-reset',
        participantLabel: 'Guest 1',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      if (res.alert) swapAlerts.push(res.alert);
    }
    assert.ok(swapAlerts.length >= 1, 'Expected person_swap alert when Face B replaces Face A');
    assertValidAlertPayload(swapAlerts[0], 'person_swap');
    assert.equal(swapAlerts[0].severity, 'high');

    // With reset_target
    for (const frame of fixtures.personSwapA) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-swap',
        targetId: 't-with-reset',
        participantLabel: 'Guest 2',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.alert, null);
    }
    const resetRes = await client.request({
      op: 'reset_target',
      sessionId: 'sess-swap',
      targetId: 't-with-reset',
    });
    assert.equal(resetRes.op, 'reset_ok');

    for (const frame of fixtures.personSwapB) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-swap',
        targetId: 't-with-reset',
        participantLabel: 'Guest 2',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.alert, null);
    }

    // Stale person_swap hit expires after > 10,000 ms without pinning burstRecommended
    for (let i = 0; i < 5; i++) {
      const f = fixtures.personSwapA[i];
      await client.request({
        op: 'frame',
        sessionId: 'sess-swap',
        targetId: 't-stale-hit',
        participantLabel: 'Guest 3',
        platform: 'google_meet',
        timestampMs: 200_000 + i * 500,
        frameJpegBase64: f.frameJpegBase64,
      });
    }
    const singleSwap = await client.request({
      op: 'frame',
      sessionId: 'sess-swap',
      targetId: 't-stale-hit',
      participantLabel: 'Guest 3',
      platform: 'google_meet',
      timestampMs: 202_500,
      frameJpegBase64: fixtures.personSwapB[0].frameJpegBase64,
    });
    assert.equal(singleSwap.alert, null);
    assert.equal(singleSwap.burstRecommended, true);

    const laterClean = await client.request({
      op: 'frame',
      sessionId: 'sess-swap',
      targetId: 't-stale-hit',
      participantLabel: 'Guest 3',
      platform: 'google_meet',
      timestampMs: 215_000,
      frameJpegBase64: fixtures.personSwapA[0].frameJpegBase64,
    });
    assert.equal(laterClean.alert, null);
    assert.equal(laterClean.burstRecommended, false, 'Stale person_swap hit > 10s old must expire');
  } finally {
    await client.close();
  }
});

test('corrupt base64 and truncated JPEG return structured error while subsequent valid frame succeeds', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    const err1 = await client.request({
      op: 'frame',
      sessionId: 'sess-err',
      targetId: 't-err',
      participantLabel: 'Corrupt',
      platform: 'generic',
      timestampMs: 69_000,
      frameJpegBase64: fixtures.corruptBase64,
    });
    assert.equal(err1.op, 'result');
    assert.equal(err1.alert, null);
    assert.equal(typeof err1.error, 'string');
    assert.ok(err1.error.length > 0);

    const err2 = await client.request({
      op: 'frame',
      sessionId: 'sess-err',
      targetId: 't-err',
      participantLabel: 'Truncated',
      platform: 'generic',
      timestampMs: 69_500,
      frameJpegBase64: fixtures.truncatedJpeg,
    });
    assert.equal(err2.op, 'result');
    assert.equal(err2.alert, null);
    assert.equal(typeof err2.error, 'string');
    assert.ok(err2.error.length > 0);

    const ok = await client.request({
      op: 'frame',
      sessionId: 'sess-err',
      targetId: 't-err',
      participantLabel: 'Valid',
      platform: 'generic',
      timestampMs: fixtures.validSingle.timestampMs,
      frameJpegBase64: fixtures.validSingle.frameJpegBase64,
    });
    assert.equal(ok.op, 'result');
    assert.equal(ok.alert, null);
    assert.equal(ok.error, undefined);
  } finally {
    await client.close();
  }
});

test('dismiss suppresses identical (targetId, category) for 20,000 ms and resumes after cooldown', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });
    const multiFrame = fixtures.multiFaceSustained[2].frameJpegBase64;
    let firstAlertTs = null;
    for (let i = 0; i < 4; i++) {
      const ts = 100_000 + i * 500;
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-dismiss',
        targetId: 't-dismiss',
        participantLabel: 'Dismiss Target',
        platform: 'google_meet',
        timestampMs: ts,
        frameJpegBase64: multiFrame,
      });
      if (res.alert) {
        firstAlertTs = ts;
        break;
      }
    }
    assert.notEqual(firstAlertTs, null);

    const dismissAck = await client.request({
      op: 'dismiss',
      sessionId: 'sess-dismiss',
      targetId: 't-dismiss',
      category: 'multiple_faces',
      timestampMs: firstAlertTs,
    });
    assert.equal(dismissAck.op, 'dismiss_ok');

    // Within 20,000 ms cooldown -> suppressed
    for (const delta of [2_000, 6_000, 12_000, 18_500]) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-dismiss',
        targetId: 't-dismiss',
        participantLabel: 'Dismiss Target',
        platform: 'google_meet',
        timestampMs: firstAlertTs + delta,
        frameJpegBase64: multiFrame,
      });
      assert.equal(res.alert, null, `Expected suppression at +${delta}ms`);
    }

    // After 20,000 ms cooldown -> re-triggers
    let resumedAlert = null;
    for (const delta of [20_500, 21_000, 21_500, 22_000]) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-dismiss',
        targetId: 't-dismiss',
        participantLabel: 'Dismiss Target',
        platform: 'google_meet',
        timestampMs: firstAlertTs + delta,
        frameJpegBase64: multiFrame,
      });
      if (res.alert) {
        resumedAlert = res.alert;
        break;
      }
    }
    assert.ok(resumedAlert, 'Expected alert to resume after 20,000 ms dismiss cooldown');
    assertValidAlertPayload(resumedAlert, 'multiple_faces');
  } finally {
    await client.close();
  }
});

test('_run_optional_deepfake preserves 2-element normalized probabilities and applies softmax to raw logits', () => {
  const pyArgs = path.basename(python).toLowerCase() === 'py' ? ['-3'] : [];
  const script = [
    'import math, sys',
    'from pathlib import Path',
    'import numpy as np',
    'sys.path.insert(0, str(Path("worker").resolve()))',
    'import meeting_triage as mt',
    'class FakeInput:',
    '    def __init__(self): self.name = "input"',
    'class FakeSess:',
    '    def __init__(self, out): self._out = out',
    '    def get_inputs(self): return [FakeInput()]',
    '    def run(self, _names, _feed): return [self._out]',
    'eng = mt.MeetingTriageEngine(Path("worker"))',
    'bgr = np.zeros((64, 64, 3), dtype=np.uint8)',
    'face_row = np.array([8, 8, 48, 48], dtype=np.float32)',
    'eng._deepfake_session = (FakeSess(np.array([[0.05, 0.95]], dtype=np.float32)), "fake")',
    'p_norm = eng._run_optional_deepfake(bgr, face_row)',
    'assert p_norm is not None and abs(p_norm - 0.95) < 1e-5, f"expected ~0.95, got {p_norm}"',
    'eng._deepfake_session = (FakeSess(np.array([[0.0, 1.0]], dtype=np.float32)), "fake")',
    'p_exact = eng._run_optional_deepfake(bgr, face_row)',
    'assert p_exact is not None and abs(p_exact - 1.0) < 1e-5, f"expected ~1.0, got {p_exact}"',
    'eng._deepfake_session = (FakeSess(np.array([[-2.0, 2.0]], dtype=np.float32)), "fake")',
    'p_logit = eng._run_optional_deepfake(bgr, face_row)',
    'expected_logit = 1.0 / (1.0 + math.exp(-4.0))',
    'assert p_logit is not None and abs(p_logit - expected_logit) < 1e-5, f"expected {expected_logit}, got {p_logit}"',
  ].join('\n');
  execFileSync(python, [...pyArgs, '-s', '-B', '-c', script], { encoding: 'utf8', timeout: 30_000 });
});

test('remove_target evicts target state and hash_ring memory from engine.targets', async () => {
  const fixtures = loadFixtures();
  const client = new TriageWorkerClient();
  try {
    await client.request({ op: 'set_config', sensitivity: 'balanced', useGpu: false });
    for (const frame of fixtures.personSwapA) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-remove',
        targetId: 't-remove',
        participantLabel: 'Guest Remove',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.alert, null);
    }

    const rem1 = await client.request({
      op: 'remove_target',
      sessionId: 'sess-remove',
      targetId: 't-remove',
    });
    assert.equal(rem1.op, 'remove_ok');
    assert.equal(rem1.sessionId, 'sess-remove');
    assert.equal(rem1.targetId, 't-remove');
    assert.equal(rem1.removed, true);

    const rem2 = await client.request({
      op: 'remove_target',
      sessionId: 'sess-remove',
      targetId: 't-remove',
    });
    assert.equal(rem2.op, 'remove_ok');
    assert.equal(rem2.removed, false);

    // Subsequent frames for the same (sessionId, targetId) re-lock on Face B without false person_swap
    for (const frame of fixtures.personSwapB) {
      const res = await client.request({
        op: 'frame',
        sessionId: 'sess-remove',
        targetId: 't-remove',
        participantLabel: 'Guest Remove',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      assert.equal(res.alert, null);
    }
  } finally {
    await client.close();
  }
});
