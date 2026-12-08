import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';

import { MeetingBridgeService } from '../dist-main/meeting-bridge.js';

function resolvePython() {
  if (process.env.KALDRISHTI_TEST_PYTHON) return process.env.KALDRISHTI_TEST_PYTHON;
  const bundled = path.resolve('runtime/python.exe');
  return existsSync(bundled) ? bundled : 'py';
}

function sha256Buf(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

function makeValidJpegBase64(python) {
  const pyArgs = path.basename(python).toLowerCase() === 'py' ? ['-3'] : [];
  const script = [
    'import io, sys',
    'from PIL import Image',
    'img = Image.new("RGB", (96, 72), (64, 128, 192))',
    'buf = io.BytesIO()',
    'img.save(buf, format="JPEG", quality=90)',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n');
  return execFileSync(python, [...pyArgs, '-c', script]).toString('base64');
}

function encodeClientFrame(opcode, payloadBuf, fin = true) {
  const mask = randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len <= 0xffff) {
    header = Buffer.alloc(8);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payloadBuf[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function connectRawWs({ port, pathWithQuery = '/ws', headers = {} }) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathWithQuery,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        ...headers,
      },
    });

    req.on('response', (res) => {
      res.resume();
      resolve({ upgraded: false, statusCode: res.statusCode, headers: res.headers });
    });

    req.on('upgrade', (res, socket, head) => {
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      const messages = [];
      const messageWaiters = [];
      const pongs = [];
      const pongWaiters = [];
      let closeInfo = null;
      const closeWaiters = [];
      let closed = false;

      const finishClose = (info) => {
        if (!closeInfo) closeInfo = info;
        while (closeWaiters.length) {
          closeWaiters.shift().resolve(closeInfo);
        }
        while (messageWaiters.length) {
          messageWaiters.shift().reject(new Error(`Socket closed (${info.code}) while waiting for message`));
        }
      };

      const parseFrames = () => {
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
          if (masked) {
            const m = buf.subarray(offset, offset + 4);
            for (let i = 0; i < payload.length; i += 1) payload[i] ^= m[i & 3];
          }
          buf = buf.subarray(offset + maskLen + len);

          if (opcode === 0x1) {
            const parsed = JSON.parse(payload.toString('utf8'));
            if (messageWaiters.length) {
              messageWaiters.shift().resolve(parsed);
            } else {
              messages.push(parsed);
            }
          } else if (opcode === 0x8) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
            if (!closed) {
              closed = true;
              try {
                socket.write(encodeClientFrame(0x8, payload.subarray(0, 2)));
              } catch {}
              socket.end();
            }
            finishClose({ code, reason });
          } else if (opcode === 0x9) {
            try {
              socket.write(encodeClientFrame(0xA, payload));
            } catch {}
          } else if (opcode === 0xA) {
            if (pongWaiters.length) {
              pongWaiters.shift()(payload);
            } else {
              pongs.push(payload);
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        parseFrames();
      });
      socket.on('close', () => {
        finishClose(closeInfo || { code: 1006, reason: '' });
      });
      socket.on('error', () => {
        finishClose(closeInfo || { code: 1006, reason: '' });
      });

      parseFrames();

      resolve({
        upgraded: true,
        statusCode: res.statusCode,
        headers: res.headers,
        sendJson(obj) {
          socket.write(encodeClientFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
        },
        sendRaw(bufToWrite) {
          socket.write(bufToWrite);
        },
        waitPong(timeoutMs = 2000) {
          if (pongs.length) return Promise.resolve(pongs.shift());
          return new Promise((resPong, rejPong) => {
            const timer = setTimeout(() => rejPong(new Error('Timed out waiting for pong')), timeoutMs);
            pongWaiters.push((p) => {
              clearTimeout(timer);
              resPong(p);
            });
          });
        },
        nextMessage(timeoutMs = 5000) {
          if (messages.length) return Promise.resolve(messages.shift());
          if (closeInfo) return Promise.reject(new Error(`Socket closed (${closeInfo.code})`));
          return new Promise((resMsg, rejMsg) => {
            const timer = setTimeout(() => {
              const idx = messageWaiters.findIndex((w) => w.resolve === wrappedResolve);
              if (idx >= 0) messageWaiters.splice(idx, 1);
              rejMsg(new Error('Timed out waiting for WS message'));
            }, timeoutMs);
            const wrappedResolve = (v) => {
              clearTimeout(timer);
              resMsg(v);
            };
            const wrappedReject = (e) => {
              clearTimeout(timer);
              rejMsg(e);
            };
            messageWaiters.push({ resolve: wrappedResolve, reject: wrappedReject });
          });
        },
        waitClose(timeoutMs = 5000) {
          if (closeInfo) return Promise.resolve(closeInfo);
          return new Promise((resClose, rejClose) => {
            const timer = setTimeout(() => rejClose(new Error('Timed out waiting for WS close')), timeoutMs);
            closeWaiters.push({
              resolve: (info) => {
                clearTimeout(timer);
                resClose(info);
              },
            });
          });
        },
        close() {
          if (!closed) {
            closed = true;
            const p = Buffer.alloc(2);
            p.writeUInt16BE(1000, 0);
            try {
              socket.write(encodeClientFrame(0x8, p));
              socket.end();
            } catch {}
          }
        },
      });
    });

    req.on('error', reject);
    req.end();
  });
}

test('rejects non-extension Origin with 403, rejects bad token with 4401, and rotates token closing active sockets with 4401', async () => {
  const python = resolvePython();
  const workerScript = path.resolve('worker/meeting_triage.py');
  const states = [];
  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript,
    onState: (s) => states.push(s),
    onAlert: () => {},
  });

  const tokenA = 'secret-token-alpha';
  const port = await bridge.start(0, sha256Buf(tokenA), 'balanced', false);
  try {
    assert.ok(port > 0);
    assert.equal(bridge.state().status, 'listening');
    assert.equal(bridge.state().hasToken, true);

    // 1. Reject evil origin with HTTP 403
    const evilRes = await connectRawWs({
      port,
      pathWithQuery: `/ws?token=${tokenA}`,
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilRes.upgraded, false);
    assert.equal(evilRes.statusCode, 403);

    // 2. Reject missing origin with HTTP 403
    const noOriginRes = await connectRawWs({
      port,
      pathWithQuery: `/ws?token=${tokenA}`,
    });
    assert.equal(noOriginRes.upgraded, false);
    assert.equal(noOriginRes.statusCode, 403);

    // 3. Valid chrome-extension origin + wrong token -> WS close code 4401
    const badAuthWs = await connectRawWs({
      port,
      pathWithQuery: '/ws?token=wrong-token',
      headers: { Origin: 'chrome-extension://abcdef' },
    });
    assert.equal(badAuthWs.upgraded, true);
    const badClose = await badAuthWs.waitClose();
    assert.equal(badClose.code, 4401);

    // 4. Valid chrome-extension origin + valid token -> connected; rotateToken closes with 4401
    const goodWs = await connectRawWs({
      port,
      pathWithQuery: `/ws?token=${tokenA}`,
      headers: { Origin: 'chrome-extension://abcdef' },
    });
    assert.equal(goodWs.upgraded, true);
    assert.equal(bridge.state().status, 'connected');

    const tokenB = 'secret-token-beta';
    bridge.rotateToken(sha256Buf(tokenB));
    const rotatedClose = await goodWs.waitClose();
    assert.equal(rotatedClose.code, 4401);
    assert.equal(bridge.state().status, 'listening');

    // 5. edge-extension origin (case-insensitive) + Sec-WebSocket-Protocol token.<token>
    const edgeWs = await connectRawWs({
      port,
      pathWithQuery: '/ws',
      headers: {
        Origin: 'EDGE-EXTENSION://ghijkl',
        'Sec-WebSocket-Protocol': `kaldrishti.v1, token.${tokenB}`,
      },
    });
    assert.equal(edgeWs.upgraded, true);
    assert.equal(edgeWs.headers['sec-websocket-protocol'], 'kaldrishti.v1');
    assert.equal(bridge.state().status, 'connected');
    edgeWs.close();
    await edgeWs.waitClose();
  } finally {
    await bridge.stop();
    assert.equal(bridge.state().status, 'stopped');
  }
});

test('enforces 512 KB frame limit, max 3 active targets, save_alert_request, and real worker round-trip', async () => {
  const python = resolvePython();
  const workerScript = path.resolve('worker/meeting_triage.py');
  const savedCalls = [];
  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript,
    onState: () => {},
    onAlert: () => {},
    onSaveRequest: async (alert, caseId) => {
      savedCalls.push({ alert, caseId });
      return { caseId: caseId || 'case-123', evidenceId: 'ev-456' };
    },
  });

  const token = 'test-token-limits';
  const port = await bridge.start(0, sha256Buf(token), 'balanced', false);
  const ws = await connectRawWs({
    port,
    pathWithQuery: '/ws',
    headers: {
      Origin: 'chrome-extension://abcdef',
      Authorization: `Bearer ${token}`,
    },
  });

  try {
    // Oversized frame (> 512 * 1024 decoded bytes) returns FRAME_TOO_LARGE
    const oversizedBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(512 * 1024)]);
    ws.sendJson({
      op: 'frame',
      sessionId: 'sess-1',
      targetId: 't-1',
      participantLabel: 'Speaker 1',
      platform: 'google_meet',
      timestampMs: 1000,
      frameJpegBase64: oversizedBuf.toString('base64'),
    });
    const tooLarge = await ws.nextMessage();
    assert.equal(tooLarge.op, 'error');
    assert.equal(tooLarge.code, 'FRAME_TOO_LARGE');

    // Register 3 targets ok, 4th target -> TARGET_LIMIT_REACHED
    ws.sendJson({
      op: 'register_targets',
      sessionId: 'sess-1',
      platform: 'google_meet',
      targets: [
        { targetId: 't-1', participantLabel: 'One' },
        { targetId: 't-2', participantLabel: 'Two' },
        { targetId: 't-3', participantLabel: 'Three' },
      ],
    });
    // Yield briefly so register_targets is processed
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bridge.state().activeTargets.length, 3);

    ws.sendJson({
      op: 'register_targets',
      sessionId: 'sess-2',
      platform: 'zoom_web',
      targets: [{ targetId: 't-4', participantLabel: 'Four' }],
    });
    const limitErr = await ws.nextMessage();
    assert.equal(limitErr.op, 'error');
    assert.equal(limitErr.code, 'TARGET_LIMIT_REACHED');
    assert.ok(bridge.state().activeTargets.length <= 3);

    // Valid frame processed cleanly through real Python worker after error
    const validJpegB64 = makeValidJpegBase64(python);
    ws.sendJson({
      op: 'frame',
      sessionId: 'sess-1',
      targetId: 't-1',
      participantLabel: 'One',
      platform: 'google_meet',
      timestampMs: 2000,
      frameJpegBase64: validJpegB64,
    });
    const result = await ws.nextMessage(15000);
    assert.equal(result.op, 'result');
    assert.equal(result.sessionId, 'sess-1');
    assert.equal(result.targetId, 't-1');
    assert.equal(result.alert, null);

    // save_alert_request -> saved
    ws.sendJson({
      op: 'save_alert_request',
      caseId: 'case-999',
      alert: {
        alertId: 'alert-abc',
        sessionId: 'sess-1',
        targetId: 't-1',
        participantLabel: 'One',
        platform: 'google_meet',
        timestampMs: 2000,
        severity: 'high',
        category: 'face_swap',
        reason: 'Test alert',
        caveat: 'Triage indicator on compressed meeting stream — verify before acting.',
        frameJpegBase64: validJpegB64,
        regionBox: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
        modelVersions: { yunet: 'yunet-2023mar' },
        sensitivity: 'balanced',
      },
    });
    const savedMsg = await ws.nextMessage();
    assert.equal(savedMsg.op, 'saved');
    assert.equal(savedMsg.alertId, 'alert-abc');
    assert.equal(savedMsg.caseId, 'case-999');
    assert.equal(savedMsg.evidenceId, 'ev-456');
    assert.equal(savedCalls.length, 1);
  } finally {
    ws.close();
    await bridge.stop();
  }
});

test('drop-oldest backpressure keeps <= 1 in-flight frame per target and overwrites pending slot', async () => {
  const python = resolvePython();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-mock-worker-'));
  const logFile = path.join(tmpDir, 'frames.log');
  const mockWorker = path.join(tmpDir, 'slow_worker.py');

  await writeFile(
    mockWorker,
    [
      'import json, sys, time',
      `LOG_PATH = ${JSON.stringify(logFile)}`,
      'in_flight = 0',
      'max_in_flight = 0',
      'for line in sys.stdin:',
      '    s = line.strip()',
      '    if not s:',
      '        continue',
      '    req = json.loads(s)',
      '    op = req.get("op")',
      '    if op == "ping":',
      '        resp = {"op": "pong", "provider": "MockCPU", "degraded": False, "modelVersions": {"mock": "1"}}',
      '    elif op == "set_config":',
      '        resp = {"op": "config_ok", "sensitivity": req.get("sensitivity", "balanced"), "provider": "MockCPU", "degraded": False}',
      '    elif op == "frame":',
      '        in_flight += 1',
      '        max_in_flight = max(max_in_flight, in_flight)',
      '        with open(LOG_PATH, "a", encoding="utf-8") as f:',
      '            f.write(json.dumps({"ts": req.get("timestampMs"), "max_in_flight": max_in_flight}) + "\\n")',
      '        time.sleep(0.12)',
      '        in_flight -= 1',
      '        resp = {',
      '            "op": "result",',
      '            "sessionId": req.get("sessionId"),',
      '            "targetId": req.get("targetId"),',
      '            "provider": "MockCPU",',
      '            "degraded": False,',
      '            "burstRecommended": False,',
      '            "alert": None,',
      '            "timestampMs": req.get("timestampMs"),',
      '        }',
      '    else:',
      '        resp = {"op": "ok"}',
      '    sys.stdout.write(json.dumps(resp) + "\\n")',
      '    sys.stdout.flush()',
    ].join('\n'),
    'utf8',
  );

  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript: mockWorker,
    onState: () => {},
    onAlert: () => {},
  });

  const token = 'backpressure-token';
  const port = await bridge.start(0, sha256Buf(token), 'balanced', false);
  const ws = await connectRawWs({
    port,
    pathWithQuery: `/ws?token=${token}`,
    headers: { Origin: 'chrome-extension://abcdef' },
  });

  try {
    ws.sendJson({
      op: 'register_targets',
      sessionId: 'sess-bp',
      platform: 'generic',
      targets: [{ targetId: 't-bp', participantLabel: 'BP Target' }],
    });
    await new Promise((r) => setTimeout(r, 30));

    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const timestamps = [101, 102, 103, 104, 105];
    for (const ts of timestamps) {
      ws.sendJson({
        op: 'frame',
        sessionId: 'sess-bp',
        targetId: 't-bp',
        platform: 'generic',
        timestampMs: ts,
        frameJpegBase64: tinyJpeg,
      });
    }

    const r1 = await ws.nextMessage(5000);
    const r2 = await ws.nextMessage(5000);
    // Ensure no extra 3rd frame result arrives
    await assert.rejects(ws.nextMessage(250), /Timed out/);

    assert.equal(r1.op, 'result');
    assert.equal(r2.op, 'result');

    const rawLog = await readFile(logFile, 'utf8');
    const entries = rawLog.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.deepEqual(
      entries.map((e) => e.ts),
      [101, 105],
    );
    assert.ok(entries.every((e) => e.max_in_flight <= 1));
  } finally {
    ws.close();
    await bridge.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('handles fragmented WS frames, ping/pong, alert state updates, 20-alert cap, setSensitivity, dismissAlert, and save failure', async () => {
  const python = resolvePython();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-alert-worker-'));
  const mockWorker = path.join(tmpDir, 'alert_worker.py');

  await writeFile(
    mockWorker,
    [
      'import json, sys',
      'sensitivity = "balanced"',
      'for line in sys.stdin:',
      '    s = line.strip()',
      '    if not s:',
      '        continue',
      '    req = json.loads(s)',
      '    op = req.get("op")',
      '    if op == "ping":',
      '        resp = {"op": "pong", "provider": "MockAlertCPU", "degraded": False, "modelVersions": {"mock": "1"}}',
      '    elif op == "set_config":',
      '        sensitivity = req.get("sensitivity", sensitivity)',
      '        resp = {"op": "config_ok", "sensitivity": sensitivity, "provider": "MockAlertCPU", "degraded": False}',
      '    elif op == "dismiss":',
      '        resp = {"op": "dismiss_ok", "sessionId": req.get("sessionId"), "targetId": req.get("targetId"), "category": req.get("category")}',
      '    elif op == "reset_target":',
      '        resp = {"op": "reset_ok", "sessionId": req.get("sessionId"), "targetId": req.get("targetId")}',
      '    elif op == "frame":',
      '        ts = int(req.get("timestampMs", 0))',
      '        sev = "high" if ts % 2 == 0 else "attention"',
      '        cat = "face_swap" if sev == "high" else "off_screen_gaze"',
      '        resp = {',
      '            "op": "result",',
      '            "sessionId": req.get("sessionId"),',
      '            "targetId": req.get("targetId"),',
      '            "provider": "MockAlertCPU",',
      '            "degraded": False,',
      '            "burstRecommended": False,',
      '            "alert": {',
      '                "alertId": f"a-{ts}",',
      '                "sessionId": req.get("sessionId"),',
      '                "targetId": req.get("targetId"),',
      '                "participantLabel": req.get("participantLabel", "Participant"),',
      '                "platform": req.get("platform", "generic"),',
      '                "timestampMs": ts,',
      '                "severity": sev,',
      '                "category": cat,',
      '                "reason": f"Alert at {ts}",',
      '                "caveat": "Triage indicator on compressed meeting stream — verify before acting.",',
      '                "frameJpegBase64": req.get("frameJpegBase64"),',
      '                "regionBox": {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5},',
      '                "modelVersions": {"mock": "1"},',
      '                "sensitivity": sensitivity,',
      '            },',
      '        }',
      '    else:',
      '        resp = {"op": "error", "error": "unknown"}',
      '    sys.stdout.write(json.dumps(resp) + "\\n")',
      '    sys.stdout.flush()',
    ].join('\n'),
    'utf8',
  );

  const emittedAlerts = [];
  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript: mockWorker,
    onState: () => {},
    onAlert: (alert) => emittedAlerts.push(alert),
    onSaveRequest: async () => {
      throw new Error('Disk full');
    },
  });

  const token = 'frag-alert-token';
  const port = await bridge.start(0, sha256Buf(token), 'balanced', false);
  const ws = await connectRawWs({
    port,
    pathWithQuery: `/ws?token=${token}`,
    headers: { Origin: 'chrome-extension://abcdef' },
  });

  try {
    // Send register_targets as a fragmented WS text frame (2 fragments) + ping/pong
    const regBuf = Buffer.from(
      JSON.stringify({
        op: 'register_targets',
        sessionId: 'sess-a',
        platform: 'zoom_web',
        targets: [{ targetId: 't-a', participantLabel: 'Alice' }],
      }),
      'utf8',
    );
    const mid = Math.floor(regBuf.length / 2);
    ws.sendRaw(encodeClientFrame(0x1, regBuf.subarray(0, mid), false));
    ws.sendRaw(encodeClientFrame(0x9, Buffer.from('hb', 'utf8'), true));
    ws.sendRaw(encodeClientFrame(0x0, regBuf.subarray(mid), true));
    const pongPayload = await ws.waitPong();
    assert.equal(pongPayload.toString('utf8'), 'hb');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bridge.state().activeTargets.length, 1);

    bridge.setSensitivity('strict', false);
    assert.equal(bridge.state().sensitivity, 'strict');

    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    for (let i = 1; i <= 22; i += 1) {
      ws.sendJson({
        op: 'frame',
        sessionId: 'sess-a',
        targetId: 't-a',
        platform: 'zoom_web',
        timestampMs: i,
        frameJpegBase64: tinyJpeg,
      });
      const res = await ws.nextMessage(5000);
      assert.equal(res.op, 'result');
      assert.equal(res.alert.alertId, `a-${i}`);
      assert.equal(res.alert.sensitivity, 'strict');
    }

    const stAfter = bridge.state();
    assert.equal(emittedAlerts.length, 22);
    assert.equal(stAfter.recentAlerts.length, 20);
    assert.equal(stAfter.recentAlerts[0].alertId, 'a-3');
    assert.equal(stAfter.recentAlerts[19].alertId, 'a-22');
    assert.equal(stAfter.activeTargets[0].status, 'high');

    // Dismiss both categories -> status returns to monitoring
    bridge.dismissAlert('sess-a', 't-a', 'face_swap');
    bridge.dismissAlert('sess-a', 't-a', 'off_screen_gaze');
    assert.equal(bridge.state().recentAlerts.length, 0);
    assert.equal(bridge.state().activeTargets[0].status, 'monitoring');

    // save_alert_request failure returns SAVE_FAILED
    ws.sendJson({
      op: 'save_alert_request',
      alert: emittedAlerts[0],
    });
    const saveErr = await ws.nextMessage();
    assert.equal(saveErr.op, 'error');
    assert.equal(saveErr.code, 'SAVE_FAILED');
    assert.match(saveErr.message, /Disk full/);
  } finally {
    ws.close();
    await bridge.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('restarts stalled worker on requestTimeoutMs without FIFO pipe desync and allows control frames near fragment limit', async () => {
  const python = resolvePython();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-timeout-worker-'));
  const mockWorker = path.join(tmpDir, 'timeout_worker.py');

  await writeFile(
    mockWorker,
    [
      'import json, os, sys, time',
      'for line in sys.stdin:',
      '    s = line.strip()',
      '    if not s:',
      '        continue',
      '    req = json.loads(s)',
      '    op = req.get("op")',
      '    if op == "ping":',
      '        resp = {"op": "pong", "provider": "MockTimeoutCPU", "degraded": False, "modelVersions": {"mock": "1"}}',
      '    elif op == "set_config":',
      '        resp = {"op": "config_ok", "sensitivity": req.get("sensitivity", "balanced"), "provider": "MockTimeoutCPU", "degraded": False}',
      '    elif op == "frame":',
      '        ts = int(req.get("timestampMs", 0))',
      '        if ts == 1:',
      '            time.sleep(0.5)',
      '        resp = {',
      '            "op": "result",',
      '            "sessionId": req.get("sessionId"),',
      '            "targetId": req.get("targetId"),',
      '            "provider": "MockTimeoutCPU",',
      '            "degraded": False,',
      '            "burstRecommended": False,',
      '            "alert": None,',
      '            "timestampMs": ts,',
      '            "workerPid": os.getpid(),',
      '        }',
      '    else:',
      '        resp = {"op": "ok"}',
      '    sys.stdout.write(json.dumps(resp) + "\\n")',
      '    sys.stdout.flush()',
    ].join('\n'),
    'utf8',
  );

  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript: mockWorker,
    onState: () => {},
    onAlert: () => {},
    requestTimeoutMs: 120,
  });

  const token = 'timeout-token';
  const port = await bridge.start(0, sha256Buf(token), 'balanced', false);
  const ws = await connectRawWs({
    port,
    pathWithQuery: `/ws?token=${token}`,
    headers: { Origin: 'chrome-extension://abcdef' },
  });

  try {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

    // Warm up first request (ts=0) to record initial worker PID
    ws.sendJson({
      op: 'frame',
      sessionId: 'sess-to',
      targetId: 't-to',
      platform: 'generic',
      timestampMs: 0,
      frameJpegBase64: tinyJpeg,
    });
    const warmup = await ws.nextMessage(5000);
    assert.equal(warmup.op, 'result');
    assert.equal(warmup.timestampMs, 0);
    const initialPid = warmup.workerPid;

    // Request 1 sleeps 500ms > 120ms requestTimeoutMs -> times out and restarts worker
    ws.sendJson({
      op: 'frame',
      sessionId: 'sess-to',
      targetId: 't-to',
      platform: 'generic',
      timestampMs: 1,
      frameJpegBase64: tinyJpeg,
    });
    const timeoutErr = await ws.nextMessage(5000);
    assert.equal(timeoutErr.op, 'error');
    assert.equal(timeoutErr.code, 'WORKER_ERROR');
    assert.match(timeoutErr.message, /timed out/i);

    // Request 2 runs on freshly restarted worker and gets its own ts=2 result (never stale ts=1)
    ws.sendJson({
      op: 'frame',
      sessionId: 'sess-to',
      targetId: 't-to',
      platform: 'generic',
      timestampMs: 2,
      frameJpegBase64: tinyJpeg,
    });
    const fresh = await ws.nextMessage(5000);
    assert.equal(fresh.op, 'result');
    assert.equal(fresh.timestampMs, 2);
    assert.notEqual(fresh.workerPid, initialPid);

    // Control frame (20-byte ping) interleaved during large fragmented text frame near 1 MB limit succeeds
    const largeUnknownOp = JSON.stringify({
      op: 'noop_check',
      pad: 'x'.repeat(1024 * 1024 - 64),
    });
    const largeBuf = Buffer.from(largeUnknownOp, 'utf8');
    assert.ok(largeBuf.length > 1024 * 1024 - 100 && largeBuf.length < 1024 * 1024);
    const splitAt = largeBuf.length - 10;
    ws.sendRaw(encodeClientFrame(0x1, largeBuf.subarray(0, splitAt), false));
    ws.sendRaw(encodeClientFrame(0x9, Buffer.from('ping-20-bytes-check!'), true));
    ws.sendRaw(encodeClientFrame(0x0, largeBuf.subarray(splitAt), true));
    const pong = await ws.waitPong(3000);
    assert.equal(pong.toString('utf8'), 'ping-20-bytes-check!');
    const noopResp = await ws.nextMessage(3000);
    assert.equal(noopResp.op, 'error');
    assert.equal(noopResp.code, 'UNKNOWN_OP');
  } finally {
    ws.close();
    await bridge.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('enqueues remove_target to worker when targets are dropped or client disconnects', async () => {
  const python = resolvePython();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-remove-worker-'));
  const logFile = path.join(tmpDir, 'ops.log');
  const mockWorker = path.join(tmpDir, 'remove_worker.py');

  await writeFile(
    mockWorker,
    [
      'import json, sys',
      `LOG_PATH = ${JSON.stringify(logFile)}`,
      'for line in sys.stdin:',
      '    s = line.strip()',
      '    if not s:',
      '        continue',
      '    req = json.loads(s)',
      '    op = req.get("op")',
      '    if op == "ping":',
      '        resp = {"op": "pong", "provider": "MockCPU", "degraded": False, "modelVersions": {"mock": "1"}}',
      '    elif op == "set_config":',
      '        resp = {"op": "config_ok", "sensitivity": req.get("sensitivity", "balanced"), "provider": "MockCPU", "degraded": False}',
      '    elif op == "remove_target":',
      '        with open(LOG_PATH, "a", encoding="utf-8") as f:',
      '            f.write(json.dumps({"op": op, "sessionId": req.get("sessionId"), "targetId": req.get("targetId")}) + "\\n")',
      '        resp = {"op": "remove_ok", "sessionId": req.get("sessionId"), "targetId": req.get("targetId"), "removed": True}',
      '    else:',
      '        resp = {"op": "ok"}',
      '    sys.stdout.write(json.dumps(resp) + "\\n")',
      '    sys.stdout.flush()',
    ].join('\n'),
    'utf8',
  );

  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript: mockWorker,
    onState: () => {},
    onAlert: () => {},
  });

  const token = 'remove-target-token';
  const port = await bridge.start(0, sha256Buf(token), 'balanced', false);
  const ws = await connectRawWs({
    port,
    pathWithQuery: `/ws?token=${token}`,
    headers: { Origin: 'chrome-extension://abcdef' },
  });

  try {
    ws.sendJson({
      op: 'register_targets',
      sessionId: 'sess-rem-1',
      platform: 'google_meet',
      targets: [
        { targetId: 't-1', participantLabel: 'One' },
        { targetId: 't-2', participantLabel: 'Two' },
      ],
    });
    await new Promise((r) => setTimeout(r, 40));

    // Drop t-1 via replacement registration
    ws.sendJson({
      op: 'register_targets',
      sessionId: 'sess-rem-1',
      platform: 'google_meet',
      targets: [{ targetId: 't-2', participantLabel: 'Two' }],
    });
    await new Promise((r) => setTimeout(r, 60));

    // Disconnect client -> drops remaining t-2
    ws.close();
    await ws.waitClose();
    await new Promise((r) => setTimeout(r, 100));

    const rawLog = await readFile(logFile, 'utf8');
    const entries = rawLog.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.deepEqual(entries, [
      { op: 'remove_target', sessionId: 'sess-rem-1', targetId: 't-1' },
      { op: 'remove_target', sessionId: 'sess-rem-1', targetId: 't-2' },
    ]);
  } finally {
    ws.close();
    await bridge.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
