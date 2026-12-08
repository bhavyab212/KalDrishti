import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { Workspace } from '../dist-main/store.js';
import {
  hasMeetingToken,
  hashMeetingToken,
  loadMeetingTokenHash,
  revokeBridgeToken,
  rotateBridgeToken,
} from '../dist-main/meeting-token.js';

const require = createRequire(import.meta.url);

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

test('safeStorage-backed meeting token lifecycle: rotate, load hash, and revoke', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-meeting-token-'));
  const storage = path.join(folder, 'workspace');
  const ws = new Workspace(storage, path.resolve('worker/analyze.py'), resolvePython());

  try {
    assert.equal(hasMeetingToken(ws), false);
    assert.equal(loadMeetingTokenHash(ws, xorDecrypt), null);

    const rotatedHashes = [];
    let stopCalls = 0;
    const mockBridge = {
      rotateToken(hash) {
        rotatedHashes.push(Buffer.from(hash));
      },
      async stop() {
        stopCalls += 1;
      },
    };

    const token = rotateBridgeToken(ws, xorEncrypt, mockBridge);
    assert.equal(typeof token, 'string');
    assert.ok(token.length >= 40, `Expected token length >= 40, got ${token.length}`);

    const stored = ws.secret('meeting_bridge_token');
    assert.ok(Buffer.isBuffer(stored) && stored.length > 0);
    assert.notEqual(stored.toString('utf8'), token);
    assert.equal(stored.toString('utf8').includes(token), false);

    const expectedHash = createHash('sha256').update(token, 'utf8').digest();
    assert.equal(Buffer.compare(hashMeetingToken(token), expectedHash), 0);
    assert.equal(rotatedHashes.length, 1);
    assert.equal(Buffer.compare(rotatedHashes[0], expectedHash), 0);
    assert.equal(hasMeetingToken(ws), true);

    const loadedHash = loadMeetingTokenHash(ws, xorDecrypt);
    assert.ok(Buffer.isBuffer(loadedHash));
    assert.equal(Buffer.compare(loadedHash, expectedHash), 0);

    assert.equal(
      loadMeetingTokenHash(ws, () => {
        throw new Error('Decryption failed');
      }),
      null,
    );

    await revokeBridgeToken(ws, mockBridge);
    assert.equal(hasMeetingToken(ws), false);
    assert.equal(ws.secret('meeting_bridge_token'), undefined);
    assert.equal(loadMeetingTokenHash(ws, xorDecrypt), null);
    assert.equal(stopCalls, 1);
  } finally {
    ws.stop();
    try { ws.close(); } catch {}
    await rm(folder, { recursive: true, force: true });
  }
});

test('preload exposes all 9 WorkspaceAPI meeting methods and maps IPC channels', async () => {
  const preloadPath = path.resolve('dist-main/preload.js');
  const invoked = [];
  const listeners = new Map();
  let exposedKey = null;
  let exposedApi = null;

  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(key, api) {
        exposedKey = key;
        exposedApi = api;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        invoked.push({ channel, args });
        return Promise.resolve(null);
      },
      on(channel, fn) {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel).add(fn);
      },
      removeListener(channel, fn) {
        listeners.get(channel)?.delete(fn);
      },
    },
  };

  const originalLoad = Module._load;
  delete require.cache[preloadPath];
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[preloadPath];
  }

  assert.equal(exposedKey, 'workspace');
  assert.ok(exposedApi && typeof exposedApi === 'object');

  const meetingMethods = [
    'meetingState',
    'setMeetingBridge',
    'rotateMeetingToken',
    'revokeMeetingBridge',
    'setMeetingConfig',
    'saveMeetingAlert',
    'dismissMeetingAlert',
    'onMeetingState',
    'onMeetingAlert',
  ];

  for (const name of meetingMethods) {
    assert.equal(typeof exposedApi[name], 'function', `Expected preload workspace.${name} to be a function`);
  }

  await exposedApi.meetingState();
  await exposedApi.setMeetingBridge(true, 47832);
  await exposedApi.rotateMeetingToken();
  await exposedApi.revokeMeetingBridge();
  await exposedApi.setMeetingConfig({ sensitivity: 'strict' });
  await exposedApi.saveMeetingAlert('case-1', { alertId: 'a-1' });
  await exposedApi.dismissMeetingAlert('a-1');

  assert.deepEqual(
    invoked.map((item) => item.channel),
    [
      'workspace:meetingState',
      'workspace:setMeetingBridge',
      'workspace:rotateMeetingToken',
      'workspace:revokeMeetingBridge',
      'workspace:setMeetingConfig',
      'workspace:saveMeetingAlert',
      'workspace:dismissMeetingAlert',
    ],
  );
  assert.deepEqual(invoked[1].args, [true, 47832]);
  assert.deepEqual(invoked[4].args, [{ sensitivity: 'strict' }]);
  assert.deepEqual(invoked[5].args, ['case-1', { alertId: 'a-1' }]);
  assert.deepEqual(invoked[6].args, ['a-1']);

  const receivedStates = [];
  const offState = exposedApi.onMeetingState((s) => receivedStates.push(s));
  assert.equal(listeners.get('workspace:meeting-state')?.size, 1);
  for (const fn of listeners.get('workspace:meeting-state')) {
    fn({}, { status: 'listening' });
  }
  assert.deepEqual(receivedStates, [{ status: 'listening' }]);
  offState();
  assert.equal(listeners.get('workspace:meeting-state')?.size, 0);

  const receivedAlerts = [];
  const offAlert = exposedApi.onMeetingAlert((a) => receivedAlerts.push(a));
  assert.equal(listeners.get('workspace:meeting-alert')?.size, 1);
  for (const fn of listeners.get('workspace:meeting-alert')) {
    fn({}, { alertId: 'a-1' });
  }
  assert.deepEqual(receivedAlerts, [{ alertId: 'a-1' }]);
  offAlert();
  assert.equal(listeners.get('workspace:meeting-alert')?.size, 0);

  const contractsSrc = await readFile(path.resolve('src/contracts.ts'), 'utf8');
  for (const name of meetingMethods) {
    assert.equal(
      new RegExp(`\\b${name}\\?\\s*\\(`).test(contractsSrc),
      false,
      `Expected WorkspaceAPI.${name} in src/contracts.ts not to be optional`,
    );
  }
});
