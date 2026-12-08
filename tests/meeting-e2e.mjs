import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { MeetingBridgeService } from '../dist-main/meeting-bridge.js';
import { hashMeetingToken, loadMeetingTokenHash, rotateBridgeToken } from '../dist-main/meeting-token.js';
import { Workspace } from '../dist-main/store.js';

function resolvePython() {
  if (process.env.KALDRISHTI_TEST_PYTHON) return process.env.KALDRISHTI_TEST_PYTHON;
  const bundled = path.resolve('runtime/python.exe');
  return existsSync(bundled) ? bundled : 'py';
}

function xorEncrypt(plaintext) {
  const raw = Buffer.from(plaintext, 'utf8');
  const out = Buffer.allocUnsafe(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] ^ 0x5a;
  }
  return Buffer.from(out.toString('base64'), 'utf8');
}

function xorDecrypt(encrypted) {
  const decoded = Buffer.from(encrypted.toString('utf8'), 'base64');
  const out = Buffer.allocUnsafe(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) {
    out[i] = decoded[i] ^ 0x5a;
  }
  return out.toString('utf8');
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function loadMeetingFixtures(python) {
  const pyArgs = path.basename(python).toLowerCase() === 'py' ? ['-3'] : [];
  const raw = execFileSync(python, [...pyArgs, '-s', '-B', path.resolve('tests/fixtures_meeting.py'), '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return JSON.parse(raw);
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

function connectWs({ port, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        ...headers,
      },
    });

    req.on('error', reject);
    req.on('response', (res) => {
      res.resume();
      reject(new Error(`Unexpected HTTP status ${res.statusCode} instead of WebSocket upgrade`));
    });

    req.on('upgrade', (res, socket, head) => {
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      const messages = [];
      const messageWaiters = [];
      let closeInfo = null;
      const closeWaiters = [];
      let closed = false;

      const finishClose = (info) => {
        if (!closeInfo) closeInfo = info;
        while (closeWaiters.length) closeWaiters.shift()(closeInfo);
        while (messageWaiters.length) {
          messageWaiters.shift().reject(new Error(`Socket closed (${info.code}) while waiting for message`));
        }
      };

      const parseFrames = () => {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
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
            if (messageWaiters.length) messageWaiters.shift().resolve(parsed);
            else messages.push(parsed);
          } else if (opcode === 0x8) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
            if (!closed) {
              closed = true;
              try {
                socket.write(encodeClientFrame(0x8, payload.subarray(0, 2)));
                socket.end();
              } catch {}
            }
            finishClose({ code, reason });
          } else if (opcode === 0x9) {
            try {
              socket.write(encodeClientFrame(0xA, payload));
            } catch {}
          }
        }
      };

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        parseFrames();
      });
      socket.on('close', () => finishClose(closeInfo || { code: 1006, reason: '' }));
      socket.on('error', () => finishClose(closeInfo || { code: 1006, reason: '' }));
      parseFrames();

      resolve({
        headers: res.headers,
        sendJson(obj) {
          socket.write(encodeClientFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
        },
        nextMessage(timeoutMs = 15_000) {
          if (messages.length) return Promise.resolve(messages.shift());
          if (closeInfo) return Promise.reject(new Error(`Socket closed (${closeInfo.code})`));
          return new Promise((resMsg, rejMsg) => {
            const timer = setTimeout(() => {
              const idx = messageWaiters.findIndex((w) => w.resolve === onResolve);
              if (idx >= 0) messageWaiters.splice(idx, 1);
              rejMsg(new Error('Timed out waiting for WebSocket message'));
            }, timeoutMs);
            const onResolve = (val) => {
              clearTimeout(timer);
              resMsg(val);
            };
            const onReject = (err) => {
              clearTimeout(timer);
              rejMsg(err);
            };
            messageWaiters.push({ resolve: onResolve, reject: onReject });
          });
        },
        waitClose(timeoutMs = 5_000) {
          if (closeInfo) return Promise.resolve(closeInfo);
          return new Promise((resClose, rejClose) => {
            const timer = setTimeout(() => rejClose(new Error('Timed out waiting for WebSocket close')), timeoutMs);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              resClose(info);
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

    req.end();
  });
}

test('end-to-end meeting monitor pipeline: WS extension protocol -> bridge -> Python worker -> alert -> Workspace persistence', async () => {
  const python = resolvePython();
  const fixtures = loadMeetingFixtures(python);
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-meeting-e2e-'));
  const ws = new Workspace(path.join(folder, 'workspace'), path.resolve('worker/analyze.py'), python);

  const states = [];
  const firedAlerts = [];

  const bridge = new MeetingBridgeService({
    pythonPath: python,
    workerScript: path.resolve('worker/meeting_triage.py'),
    onState: (state) => {
      states.push(state);
    },
    onAlert: (alert) => {
      firedAlerts.push(alert);
    },
    onSaveRequest: async (alert, requestedCaseId) => {
      let targetCaseId = requestedCaseId;
      if (!targetCaseId) {
        const configuredCaseId = ws.meetingConfig().defaultCaseId;
        if (configuredCaseId) {
          try {
            ws.getCase(configuredCaseId);
            targetCaseId = configuredCaseId;
          } catch {
            targetCaseId = undefined;
          }
        }
      }
      if (!targetCaseId) {
        const created = ws.create(`Meeting Watch · ${new Date().toISOString().slice(0, 10)}`);
        targetCaseId = created.id;
        ws.saveMeetingConfig({ defaultCaseId: targetCaseId });
      }
      const saved = await ws.saveMeetingAlert(targetCaseId, alert);
      return { caseId: targetCaseId, evidenceId: saved.evidence.id };
    },
  });

  let client = null;
  try {
    const createdCase = ws.create('E2E Meeting Watch');
    const caseId = createdCase.id;

    const token = rotateBridgeToken(ws, xorEncrypt);
    const tokenHash = loadMeetingTokenHash(ws, xorDecrypt);
    assert.ok(tokenHash, 'Expected encrypted pairing token to round-trip to SHA-256 hash');
    assert.equal(Buffer.compare(tokenHash, hashMeetingToken(token)), 0);

    const port = await bridge.start(0, tokenHash, 'balanced', false);
    assert.ok(Number.isInteger(port) && port > 0);

    client = await connectWs({
      port,
      headers: {
        Origin: 'chrome-extension://e2e-test-ext',
        'Sec-WebSocket-Protocol': ['kaldrishti.v1', `token.${token}`],
      },
    });
    assert.equal(client.headers['sec-websocket-protocol'], 'kaldrishti.v1');

    client.sendJson({
      op: 'register_targets',
      sessionId: 'sess-e2e',
      platform: 'google_meet',
      targets: [{ targetId: 't-e2e', participantLabel: 'E2E Suspect Tile' }],
    });

    assert.ok(Array.isArray(fixtures.multiFaceSustained) && fixtures.multiFaceSustained.length >= 5);

    const frameResults = [];
    for (const frame of fixtures.multiFaceSustained) {
      client.sendJson({
        op: 'frame',
        sessionId: 'sess-e2e',
        targetId: 't-e2e',
        participantLabel: 'E2E Suspect Tile',
        platform: 'google_meet',
        timestampMs: frame.timestampMs,
        frameJpegBase64: frame.frameJpegBase64,
      });
      const msg = await client.nextMessage(15_000);
      assert.equal(msg.op, 'result');
      frameResults.push(msg);
    }

    const alertResult = frameResults.find((res) => res.alert !== null);
    assert.ok(alertResult, 'Expected WS client to receive result containing a debounced alert');
    assert.ok(firedAlerts.length >= 1, 'Expected bridge onAlert callback to fire');

    const alert = alertResult.alert;
    assert.equal(alert.category, 'multiple_faces');
    assert.ok(['attention', 'high'].includes(alert.severity));
    assert.equal(alert.caveat, 'Triage indicator on compressed meeting stream — verify before acting.');
    assert.equal(typeof alert.alertId, 'string');
    assert.ok(alert.alertId.length > 0);
    assert.equal(typeof alert.frameJpegBase64, 'string');
    assert.equal(alert.frameJpegBase64, fixtures.sharpestMultiFrameB64);
    assert.ok(alert.regionBox && typeof alert.regionBox === 'object');
    for (const key of ['x', 'y', 'w', 'h']) {
      assert.equal(typeof alert.regionBox[key], 'number');
      assert.ok(Number.isFinite(alert.regionBox[key]));
    }
    assert.ok(alert.regionBox.w > 0 && alert.regionBox.h > 0);
    assert.ok(firedAlerts.some((item) => item.alertId === alert.alertId));
    assert.ok(states.some((s) => s.activeTargets.some((t) => t.targetId === 't-e2e')));

    client.sendJson({
      op: 'save_alert_request',
      alert,
      caseId,
    });
    const savedReply = await client.nextMessage(10_000);
    assert.equal(savedReply.op, 'saved');
    assert.equal(savedReply.alertId, alert.alertId);
    assert.equal(savedReply.caseId, caseId);
    assert.equal(typeof savedReply.evidenceId, 'string');
    assert.ok(savedReply.evidenceId.length > 0);

    const rawAlertJpeg = Buffer.from(alert.frameJpegBase64, 'base64');
    const expectedSha256 = sha256Hex(rawAlertJpeg);

    const updatedCase = ws.getCase(caseId);
    const savedEvidence = updatedCase.evidence.find((ev) => ev.id === savedReply.evidenceId);
    assert.ok(savedEvidence, 'Expected saved JPEG evidence in case');
    assert.equal(savedEvidence.sha256, expectedSha256);
    assert.equal(savedEvidence.role, 'questioned');
    assert.equal(savedEvidence.format, 'JPEG');

    const media = await ws.mediaLocation(caseId, savedReply.evidenceId);
    const diskBytes = await readFile(media.file);
    assert.equal(Buffer.compare(diskBytes, rawAlertJpeg), 0, 'Expected unannotated original JPEG bytes on disk');

    const savedAlerts = ws.listMeetingAlerts(caseId, savedReply.evidenceId);
    assert.equal(savedAlerts.length, 1);
    assert.equal(savedAlerts[0].alertId, alert.alertId);
    assert.equal(savedAlerts[0].category, alert.category);
    assert.equal(savedAlerts[0].severity, alert.severity);
    assert.equal(savedAlerts[0].caveat, 'Triage indicator on compressed meeting stream — verify before acting.');
    assert.deepEqual(savedAlerts[0].regionBox, alert.regionBox);
    assert.equal('frameJpegBase64' in savedAlerts[0], false);

    client.close();
    await client.waitClose(5_000);
    client = null;
    await bridge.stop();
    assert.equal(bridge.state().status, 'stopped');
    ws.close();
  } finally {
    if (client) {
      client.close();
      await client.waitClose(2_000).catch(() => {});
    }
    await bridge.stop();
    try { ws.close(); } catch {}
    await rm(folder, { recursive: true, force: true });
  }
});
