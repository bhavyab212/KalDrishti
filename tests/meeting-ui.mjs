import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

import {
  formatMeetingBridgeBadge,
  meetingCategoryLabel,
  meetingPlatformLabel,
  regionBoxStyle,
} from '../dist-main/meeting-ui-helpers.js';

test('regionBoxStyle converts normalized coordinates into percentage CSS strings', () => {
  assert.deepEqual(
    regionBoxStyle({ x: 0.25, y: 0.2, w: 0.3, h: 0.4 }),
    { left: '25%', top: '20%', width: '30%', height: '40%' },
  );
});

test('regionBoxStyle clamps out-of-range coordinates safely inside [0, 100]', () => {
  assert.deepEqual(
    regionBoxStyle({ x: -0.2, y: 1.2, w: 2, h: -0.1 }),
    { left: '0%', top: '100%', width: '100%', height: '0%' },
  );

  assert.deepEqual(
    regionBoxStyle({ x: 0.75, y: 0.6, w: 0.5, h: 0.8 }),
    { left: '75%', top: '60%', width: '25%', height: '40%' },
  );
});

test('formatMeetingBridgeBadge formats stopped, listening, and connected target counts', () => {
  const baseState = {
    port: 47832,
    hasToken: true,
    provider: 'CPUExecutionProvider',
    degraded: false,
    sensitivity: 'balanced',
    activeTargets: [],
    recentAlerts: [],
  };

  assert.equal(
    formatMeetingBridgeBadge({ ...baseState, status: 'stopped' }),
    'Stopped',
  );

  assert.equal(
    formatMeetingBridgeBadge({ ...baseState, status: 'listening' }),
    'Listening · 127.0.0.1:47832',
  );

  assert.equal(
    formatMeetingBridgeBadge({
      ...baseState,
      status: 'connected',
      activeTargets: [
        {
          sessionId: 's1',
          targetId: 't1',
          participantLabel: 'Participant A',
          platform: 'google_meet',
          status: 'monitoring',
        },
      ],
    }),
    'Connected · 1 target',
  );

  assert.equal(
    formatMeetingBridgeBadge({
      ...baseState,
      status: 'connected',
      activeTargets: [
        {
          sessionId: 's1',
          targetId: 't1',
          participantLabel: 'Participant A',
          platform: 'google_meet',
          status: 'monitoring',
        },
        {
          sessionId: 's1',
          targetId: 't2',
          participantLabel: 'Participant B',
          platform: 'zoom_web',
          status: 'attention',
        },
      ],
    }),
    'Connected · 2 targets',
  );
});

test('meetingCategoryLabel and meetingPlatformLabel format known values', () => {
  assert.equal(meetingCategoryLabel('face_swap'), 'Face swap signal');
  assert.equal(meetingCategoryLabel('replay_loop'), 'Static / replay loop');
  assert.equal(meetingPlatformLabel('google_meet'), 'Google Meet');
  assert.equal(meetingPlatformLabel('zoom_web'), 'Zoom Web');
  assert.equal(meetingPlatformLabel('generic'), 'Browser Video');
});

test('preload exposes meetingAlerts lookup and maps workspace:meetingAlerts IPC', async () => {
  const preloadPath = path.resolve('dist-main/preload.js');
  const invoked = [];
  let exposedApi = null;

  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(_key, api) {
        exposedApi = api;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        invoked.push({ channel, args });
        return Promise.resolve([]);
      },
      on() {},
      removeListener() {},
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

  assert.equal(typeof exposedApi.meetingAlerts, 'function');
  await exposedApi.meetingAlerts('case-123', 'ev-456');
  assert.deepEqual(invoked, [{ channel: 'workspace:meetingAlerts', args: ['case-123', 'ev-456'] }]);
});
