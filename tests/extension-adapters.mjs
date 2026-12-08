import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

import { meetAdapter } from '../dist-extension/lib/adapters/meet.js';
import { zoomAdapter, clampCropRect } from '../dist-extension/lib/adapters/zoom.js';
import { genericAdapter } from '../dist-extension/lib/adapters/generic.js';
import { CaptureManager, MAX_TARGETS, BASELINE_INTERVAL_MS, BURST_INTERVAL_MS, BURST_MAX_DURATION_MS, VANISHED_TILE_GRACE_MS } from '../dist-extension/lib/capture.js';
import {
  ALERT_CAVEAT,
  AlertCooldownTracker,
  computeRegionBoxPercentages,
  DISMISS_COOLDOWN_MS,
  formatCategoryLabel,
  formatTargetPillLabel,
} from '../dist-extension/lib/overlay.js';

function makeMockElement({
  tagName = 'div',
  attrs = {},
  textContent = '',
  children = [],
  rect = { left: 0, top: 0, width: 320, height: 180 },
  selectors = {},
} = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    textContent,
    children,
    _attrs: { ...attrs },
    _selectors: { ...selectors },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    setAttribute(name, value) {
      this._attrs[name] = String(value);
    },
    getBoundingClientRect() {
      return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
    },
    querySelector(sel) {
      if (Object.prototype.hasOwnProperty.call(this._selectors, sel)) {
        return this._selectors[sel];
      }
      for (const child of this.children) {
        if (child._matchesSelector?.(sel)) return child;
        const found = child.querySelector?.(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      if (Object.prototype.hasOwnProperty.call(this._selectors, sel)) {
        const v = this._selectors[sel];
        if (Array.isArray(v)) out.push(...v);
        else if (v) out.push(v);
      }
      for (const child of this.children) {
        if (child._matchesSelector?.(sel)) out.push(child);
        if (child.querySelectorAll) out.push(...child.querySelectorAll(sel));
      }
      return out;
    },
    _matchesSelector(sel) {
      if (sel === tagName.toLowerCase()) return true;
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const attr = sel.slice(1, -1);
        return this.getAttribute(attr) !== null;
      }
      return false;
    },
  };
  return el;
}

function makeMockVideo({
  readyState = 4,
  videoWidth = 1280,
  videoHeight = 720,
  attrs = {},
  rect = { left: 0, top: 0, width: 320, height: 180 },
} = {}) {
  const el = makeMockElement({ tagName: 'video', attrs, rect });
  el.readyState = readyState;
  el.videoWidth = videoWidth;
  el.videoHeight = videoHeight;
  return el;
}

function makeMockDoc({ queryMap = {}, jpegSizeBytes = 2048 } = {}) {
  const drawCalls = [];
  const encodedCalls = [];

  const base64Payload = Buffer.alloc(jpegSizeBytes, 0xab).toString('base64');
  const dataUrl = `data:image/jpeg;base64,${base64Payload}`;

  const doc = {
    querySelector(sel) {
      const val = queryMap[sel];
      if (Array.isArray(val)) return val[0] ?? null;
      return val ?? null;
    },
    querySelectorAll(sel) {
      const val = queryMap[sel];
      if (Array.isArray(val)) return val;
      return val ? [val] : [];
    },
    createElement(tag) {
      if (tag.toLowerCase() === 'canvas') {
        const canvas = {
          width: 0,
          height: 0,
          getContext(type) {
            if (type !== '2d') return null;
            return {
              drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh) {
                drawCalls.push({ source, sx, sy, sw, sh, dx, dy, dw, dh, canvasW: canvas.width, canvasH: canvas.height });
              },
            };
          },
          toDataURL(mime, quality) {
            encodedCalls.push({ mime, quality, width: canvas.width, height: canvas.height });
            return dataUrl;
          },
        };
        return canvas;
      }
      return makeMockElement({ tagName: tag });
    },
  };

  return { doc, drawCalls, encodedCalls };
}

test('meetAdapter discovers participant <video> tiles, extracts label, and skips readyState < 2 or zero dimensions', () => {
  assert.equal(meetAdapter.matches('https://meet.google.com/abc-defg-hij'), true);
  assert.equal(meetAdapter.matches('https://us05web.zoom.us/wc/123'), false);

  const activeVideo = makeMockVideo({ readyState: 4, videoWidth: 1280, videoHeight: 720 });
  const activeBadge = makeMockElement({ tagName: 'div', attrs: { 'data-self-name': 'Alice Rao' }, textContent: 'Alice Rao' });
  const activeTile = makeMockElement({
    attrs: { 'data-participant-id': 'meet-alice' },
    children: [activeVideo, activeBadge],
    selectors: { video: activeVideo, '[data-self-name]': activeBadge },
  });

  const loadingVideo = makeMockVideo({ readyState: 1, videoWidth: 640, videoHeight: 360 });
  const loadingTile = makeMockElement({
    attrs: { 'data-participant-id': 'meet-loading', 'aria-label': 'Bob Loading' },
    children: [loadingVideo],
    selectors: { video: loadingVideo },
  });

  const zeroVideo = makeMockVideo({ readyState: 4, videoWidth: 0, videoHeight: 0 });
  const zeroTile = makeMockElement({
    attrs: { 'data-participant-id': 'meet-camoff', 'aria-label': 'Carol CamOff' },
    children: [zeroVideo],
    selectors: { video: zeroVideo },
  });

  const { doc, drawCalls, encodedCalls } = makeMockDoc({
    queryMap: {
      '[data-participant-id]': [activeTile, loadingTile, zeroTile],
    },
  });

  const listed = meetAdapter.listParticipantTiles(doc);
  assert.equal(listed.tiles.length, 3);
  assert.equal(listed.tiles[0].targetId, 'meet-alice');
  assert.equal(listed.tiles[0].participantLabel, 'Alice Rao');
  assert.equal(listed.tiles[0].cameraOff, false);
  assert.equal(listed.tiles[1].cameraOff, true);
  assert.equal(listed.tiles[2].cameraOff, true);

  const okRes = meetAdapter.extractTileFrame(listed.tiles[0], doc, 640, 0.82);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.width, 640);
  assert.equal(okRes.height, 360);
  assert.equal(encodedCalls.length, 1);
  assert.equal(encodedCalls[0].quality, 0.82);
  assert.equal(drawCalls.length, 1);

  const skipLoading = meetAdapter.extractTileFrame(listed.tiles[1], doc, 640, 0.82);
  assert.deepEqual(skipLoading, { ok: false, reason: 'camera_off' });

  const skipZero = meetAdapter.extractTileFrame(listed.tiles[2], doc, 640, 0.82);
  assert.deepEqual(skipZero, { ok: false, reason: 'camera_off' });
  assert.equal(drawCalls.length, 1);
});

test('zoomAdapter supports <video> tiles, clamps composite <canvas> crop rects, and surfaces layout error when unresolved', () => {
  assert.equal(zoomAdapter.matches('https://us05web.zoom.us/wc/98765/join'), true);
  assert.equal(zoomAdapter.matches('https://meet.google.com/abc-defg-hij'), false);

  // Clamp rect helper verification
  assert.deepEqual(clampCropRect({ x: -20, y: -10, w: 120, h: 90 }, 300, 200), { x: 0, y: 0, w: 100, h: 80 });
  assert.deepEqual(clampCropRect({ x: 250, y: 150, w: 100, h: 100 }, 300, 200), { x: 250, y: 150, w: 50, h: 50 });
  assert.equal(clampCropRect({ x: -100, y: 0, w: 50, h: 50 }, 300, 200), null);
  assert.equal(clampCropRect({ x: 10, y: 10, w: 0, h: 50 }, 300, 200), null);

  // Composite canvas with out-of-bounds crop rect
  const galleryCanvas = makeMockElement({
    tagName: 'canvas',
    attrs: { id: 'video-canvas' },
    rect: { left: 0, top: 0, width: 600, height: 400 },
  });
  galleryCanvas.width = 600;
  galleryCanvas.height = 400;

  const tileOverlay = makeMockElement({
    attrs: {
      'data-participant-id': 'zoom-p1',
      'data-participant-name': 'Dana Zoom',
      'data-tile-rect': '-20,10,220,180',
    },
  });
  const badRectOverlay = makeMockElement({
    attrs: {
      'data-participant-id': 'zoom-p2',
      'data-participant-name': 'OutOfBounds',
      'data-tile-rect': '700,500,100,100',
    },
  });

  const { doc, drawCalls } = makeMockDoc({
    queryMap: {
      'canvas#video-canvas': [galleryCanvas],
      '[data-participant-id][data-tile-rect], [data-zoom-tile-rect]': [tileOverlay, badRectOverlay],
    },
  });

  const listed = zoomAdapter.listParticipantTiles(doc);
  assert.equal(listed.layoutError, undefined);
  assert.equal(listed.tiles.length, 2);

  const extracted = zoomAdapter.extractTileFrame(listed.tiles[0], doc, 640, 0.82);
  assert.equal(extracted.ok, true);
  assert.equal(drawCalls.length, 1);
  assert.equal(drawCalls[0].sx, 0);
  assert.equal(drawCalls[0].sy, 10);
  assert.equal(drawCalls[0].sw, 200);
  assert.equal(drawCalls[0].sh, 180);

  const invalid = zoomAdapter.extractTileFrame(listed.tiles[1], doc, 640, 0.82);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid_rect');

  // Unresolved layout selectors on visible Zoom canvas must surface explicit error
  const unresolvedDoc = makeMockDoc({
    queryMap: {
      'canvas#video-canvas': [galleryCanvas],
    },
  }).doc;
  const unresolved = zoomAdapter.listParticipantTiles(unresolvedDoc);
  assert.equal(unresolved.tiles.length, 0);
  assert.equal(unresolved.layoutError, 'Tile capture unavailable on this layout');
});

test('zoomAdapter does not skip Gallery <canvas> when a single self-view <video> exists', () => {
  const selfVideo = makeMockVideo({ readyState: 4, videoWidth: 320, videoHeight: 180, attrs: { id: 'self-view-video', 'aria-label': 'Self View' } });
  const galleryCanvas = makeMockElement({
    tagName: 'canvas',
    attrs: { class: 'gallery-video-canvas' },
    rect: { left: 0, top: 0, width: 800, height: 600 },
  });
  galleryCanvas.width = 800;
  galleryCanvas.height = 600;

  const remoteTile = makeMockElement({
    attrs: {
      'data-participant-id': 'zoom-remote-1',
      'data-participant-name': 'Remote Speaker',
      'data-tile-rect': '0,0,400,300',
    },
  });

  const { doc } = makeMockDoc({
    queryMap: {
      video: [selfVideo],
      'canvas.gallery-video-canvas': [galleryCanvas],
      '[data-participant-id][data-tile-rect], [data-zoom-tile-rect]': [remoteTile],
    },
  });

  const listed = zoomAdapter.listParticipantTiles(doc);
  assert.equal(listed.layoutError, undefined);
  assert.equal(listed.tiles.length, 2);
  assert.equal(listed.tiles[0].participantLabel, 'Self View');
  assert.equal(listed.tiles[1].targetId, 'zoom-remote-1');
  assert.equal(listed.tiles[1].participantLabel, 'Remote Speaker');
});

test('genericAdapter filters HTML5 <video> elements smaller than 120x90', () => {
  const bigVideo = makeMockVideo({ readyState: 4, videoWidth: 640, videoHeight: 360, attrs: { 'aria-label': 'Speaker Feed' } });
  const tinyVideo = makeMockVideo({ readyState: 4, videoWidth: 80, videoHeight: 60, attrs: { 'aria-label': 'Tiny Preview' } });

  const { doc } = makeMockDoc({
    queryMap: {
      video: [bigVideo, tinyVideo],
    },
  });

  const listed = genericAdapter.listParticipantTiles(doc);
  assert.equal(listed.tiles.length, 1);
  assert.equal(listed.tiles[0].participantLabel, 'Speaker Feed');
});

test('CaptureManager enforces max 3 targets, camera-off->on reset_target once, 512KB cap, and 3000ms burst expiry', () => {
  const mgr = new CaptureManager({ sessionId: 'sess-1' });
  assert.equal(MAX_TARGETS, 3);
  assert.equal(BASELINE_INTERVAL_MS, 500);
  assert.equal(BURST_INTERVAL_MS, 250);
  assert.equal(BURST_MAX_DURATION_MS, 3000);

  assert.equal(mgr.addTarget('t1', 'Alice').ok, true);
  assert.equal(mgr.addTarget('t2', 'Bob').ok, true);
  assert.equal(mgr.addTarget('t3', 'Carol').ok, true);
  const fourth = mgr.addTarget('t4', 'Dave');
  assert.equal(fourth.ok, false);
  assert.equal(fourth.code, 'TARGET_LIMIT_REACHED');

  // Burst cadence activation and 3000 ms expiry
  assert.equal(mgr.getTargetIntervalMs('t1', 1000), 500);
  mgr.handleBridgeResult({ op: 'result', sessionId: 'sess-1', targetId: 't1', burstRecommended: true, alert: null }, 1000);
  assert.equal(mgr.getTargetIntervalMs('t1', 1000), 250);
  assert.equal(mgr.getTargetIntervalMs('t1', 3999), 250);
  assert.equal(mgr.getTargetIntervalMs('t1', 4000), 500);

  // Camera-off -> camera-on emits reset_target once before resuming frame capture
  const offVideo = makeMockVideo({ readyState: 0, videoWidth: 0, videoHeight: 0 });
  const onVideo = makeMockVideo({ readyState: 4, videoWidth: 640, videoHeight: 360 });
  const offTileNode = makeMockElement({ attrs: { 'data-participant-id': 't1' }, selectors: { video: offVideo } });
  const onTileNode = makeMockElement({ attrs: { 'data-participant-id': 't1' }, selectors: { video: onVideo } });

  const { doc } = makeMockDoc({
    queryMap: {
      '[data-participant-id]': [offTileNode],
    },
  });

  const offTile = { targetId: 't1', participantLabel: 'Alice', element: offTileNode, video: offVideo, cameraOff: true };
  const onTile = { targetId: 't1', participantLabel: 'Alice', element: onTileNode, video: onVideo, cameraOff: false };

  const step1 = mgr.stepTarget('t1', offTile, doc, meetAdapter, 5000);
  assert.equal(step1.kind, 'skipped');
  assert.equal(step1.reason, 'camera_off');

  const step2 = mgr.stepTarget('t1', onTile, doc, meetAdapter, 5500);
  assert.equal(step2.kind, 'frame');
  assert.equal(step2.resetTargetBeforeFrame, true);

  const step3 = mgr.stepTarget('t1', onTile, doc, meetAdapter, 6000);
  assert.equal(step3.kind, 'frame');
  assert.equal(step3.resetTargetBeforeFrame, false);

  // >512 KB frame skipped
  const hugeDoc = makeMockDoc({ jpegSizeBytes: 520 * 1024 }).doc;
  const hugeStep = mgr.stepTarget('t2', { ...onTile, targetId: 't2' }, hugeDoc, meetAdapter, 7000);
  assert.equal(hugeStep.kind, 'skipped');
  assert.equal(hugeStep.reason, 'frame_too_large');
});

test('zoomAdapter extracts frames from per-tile <video> elements', () => {
  const zoomVideo = makeMockVideo({ readyState: 4, videoWidth: 960, videoHeight: 540 });
  const nameBadge = makeMockElement({ tagName: 'span', textContent: 'Priya Zoom' });
  const zoomTile = makeMockElement({
    attrs: { 'data-participant-id': 'zoom-v1' },
    children: [zoomVideo, nameBadge],
    selectors: { video: zoomVideo, '.video-avatar__avatar-name': nameBadge },
  });

  const { doc, encodedCalls } = makeMockDoc({
    queryMap: {
      '.video-avatar__avatar': [zoomTile],
    },
  });

  const listed = zoomAdapter.listParticipantTiles(doc);
  assert.equal(listed.tiles.length, 1);
  assert.equal(listed.tiles[0].participantLabel, 'Priya Zoom');
  const res = zoomAdapter.extractTileFrame(listed.tiles[0], doc, 640, 0.82);
  assert.equal(res.ok, true);
  assert.equal(res.width, 640);
  assert.equal(res.height, 360);
  assert.equal(encodedCalls.length, 1);
});

test('overlay helpers enforce 20s dismiss cooldown, region spotlight clamping, and labels', () => {
  assert.equal(DISMISS_COOLDOWN_MS, 20_000);
  assert.equal(ALERT_CAVEAT, 'Triage indicator on compressed meeting stream — verify before acting.');
  assert.equal(formatTargetPillLabel('monitoring'), 'Monitoring');
  assert.equal(formatTargetPillLabel('attention'), 'Needs Attention');
  assert.equal(formatTargetPillLabel('high'), 'High Attention');
  assert.equal(formatTargetPillLabel('unavailable'), 'Unavailable');
  assert.equal(formatCategoryLabel('face_swap'), 'Face swap signal');

  assert.deepEqual(computeRegionBoxPercentages({ x: 0.75, y: -0.1, w: 0.5, h: 0.4 }), {
    left: '75%',
    top: '0%',
    width: '25%',
    height: '40%',
  });

  const tracker = new AlertCooldownTracker(20_000);
  tracker.dismiss('t1', 'face_swap', 1000);
  assert.equal(tracker.isSuppressed('t1', 'face_swap', 10_000), true);
  assert.equal(tracker.isSuppressed('t1', 'replay_loop', 10_000), false);
  assert.equal(tracker.isSuppressed('t1', 'face_swap', 20_999), true);
  assert.equal(tracker.isSuppressed('t1', 'face_swap', 21_000), false);
});

test('dist-extension contains MV3 manifest, entrypoints, popup.html, and icons', async () => {
  const distDir = path.resolve('dist-extension');
  const manifestRaw = await fs.readFile(path.join(distDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.deepEqual(manifest.host_permissions, ['https://meet.google.com/*', 'https://*.zoom.us/*']);

  for (const rel of ['background.js', 'content.js', 'popup.js', 'popup.html', 'icons/app-icon-16.png', 'icons/app-icon-128.png']) {
    const stat = await fs.stat(path.join(distDir, rel));
    assert.equal(stat.isFile(), true, `Expected ${rel} in dist-extension`);
  }
});

test('CaptureManager throttles extraction errors at 500ms and auto-prunes vanished targets after 15s grace', () => {
  assert.equal(VANISHED_TILE_GRACE_MS, 15_000);
  const mgr = new CaptureManager({ sessionId: 'sess-prune' });
  mgr.addTarget('t1', 'Alice');
  mgr.addTarget('t2', 'Bob');

  const activeVideo = makeMockVideo({ readyState: 4, videoWidth: 640, videoHeight: 360 });
  const tileNode = makeMockElement({ attrs: { 'data-participant-id': 't1' }, selectors: { video: activeVideo } });
  const tile = { targetId: 't1', participantLabel: 'Alice', element: tileNode, video: activeVideo, cameraOff: false };

  // Frame-too-large error updates lastSampledAtMs so next tick within 500 ms is throttled
  const hugeDoc = makeMockDoc({ jpegSizeBytes: 520 * 1024 }).doc;
  const errStep = mgr.stepTarget('t1', tile, hugeDoc, meetAdapter, 1000);
  assert.equal(errStep.kind, 'skipped');
  assert.equal(errStep.reason, 'frame_too_large');
  const throttled = mgr.stepTarget('t1', tile, hugeDoc, meetAdapter, 1125);
  assert.equal(throttled.kind, 'throttled');

  // Vanished t2 is kept before 15s grace, then pruned at >= 15s
  assert.deepEqual(mgr.pruneMissingTargets(new Set(['t1']), 2000), []);
  assert.equal(mgr.hasTarget('t2'), true);
  assert.deepEqual(mgr.pruneMissingTargets(new Set(['t1']), 16_999), []);
  assert.equal(mgr.hasTarget('t2'), true);
  assert.deepEqual(mgr.pruneMissingTargets(new Set(['t1']), 17_000), ['t2']);
  assert.equal(mgr.hasTarget('t2'), false);
});

test('CaptureManager pauses when tab is hidden via isTabHidden/doc.hidden and resumes without burst/spam', () => {
  let hidden = false;
  const mgr = new CaptureManager({
    sessionId: 'sess-vis',
    isTabHidden: () => hidden,
  });
  mgr.addTarget('t1', 'Alice');

  const activeVideo = makeMockVideo({ readyState: 4, videoWidth: 640, videoHeight: 360 });
  const tileNode = makeMockElement({ attrs: { 'data-participant-id': 't1' }, selectors: { video: activeVideo } });
  const tile = { targetId: 't1', participantLabel: 'Alice', element: tileNode, video: activeVideo, cameraOff: false };
  const { doc } = makeMockDoc();

  // Sample 1 at t=1000 succeeds
  const s1 = mgr.stepTarget('t1', tile, doc, meetAdapter, 1000);
  assert.equal(s1.kind, 'frame');

  // Activate burst then hide tab -> burst clears and sampling skips without marking camera_off/unavailable
  mgr.handleBridgeResult({ op: 'result', sessionId: 'sess-vis', targetId: 't1', burstRecommended: true, alert: null }, 1050);
  assert.equal(mgr.getTargetIntervalMs('t1', 1100), BURST_INTERVAL_MS);

  hidden = true;
  mgr.setTabHidden(true, 1100);
  const hiddenStep = mgr.stepTarget('t1', tile, doc, meetAdapter, 1600);
  assert.equal(hiddenStep.kind, 'skipped');
  assert.equal(hiddenStep.reason, 'tab_hidden');
  assert.equal(mgr.getTarget('t1')?.status, 'monitoring');
  assert.equal(mgr.getTarget('t1')?.wasCameraOff, false);

  // Resume at t=1200 -> held lastSampledAtMs=1000 throttles immediate tick (200ms < 500ms) and burst was cleared
  hidden = false;
  mgr.setTabHidden(false, 1200);
  assert.equal(mgr.getTargetIntervalMs('t1', 1200), BASELINE_INTERVAL_MS);
  const tooSoon = mgr.stepTarget('t1', tile, doc, meetAdapter, 1250);
  assert.equal(tooSoon.kind, 'throttled');

  const resumed = mgr.stepTarget('t1', tile, doc, meetAdapter, 1500);
  assert.equal(resumed.kind, 'frame');
  assert.equal(resumed.resetTargetBeforeFrame, false);
});

test('content.js skips sampling while document.hidden is true and pauses/resumes via visibilitychange', async () => {
  const code = await fs.readFile(path.resolve('dist-extension/content.js'), 'utf8');
  const activeVideo = makeMockVideo({ readyState: 4, videoWidth: 640, videoHeight: 360 });
  const tileEl = makeMockElement({
    attrs: { 'data-participant-id': 'p1', 'aria-label': 'Alice' },
    children: [activeVideo],
    selectors: { video: activeVideo },
  });
  const { doc: baseDoc } = makeMockDoc({ queryMap: { '[data-participant-id]': [tileEl] } });

  let nowMs = 10_000;
  class FakeDate extends Date {
    static now() {
      return nowMs;
    }
  }

  const winListeners = new Map();
  const doc2Listeners = new Map();
  const intervals2 = [];
  const sent2 = [];
  const rootChildren = [];
  const doc2 = {
    hidden: false,
    documentElement: { appendChild: (c) => rootChildren.push(c) },
    body: { appendChild: (c) => rootChildren.push(c) },
    querySelector: baseDoc.querySelector.bind(baseDoc),
    querySelectorAll: baseDoc.querySelectorAll.bind(baseDoc),
    createElement(tag) {
      if (tag.toLowerCase() === 'canvas') return baseDoc.createElement('canvas');
      const node = {
        tagName: tag.toUpperCase(),
        style: {},
        className: '',
        textContent: '',
        children: [],
        _attrs: {},
        _listeners: {},
        setAttribute(k, v) { this._attrs[k] = String(v); },
        getAttribute(k) { return this._attrs[k] ?? null; },
        appendChild(c) { this.children.push(c); return c; },
        attachShadow() { return node; },
        addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); },
        remove() {},
      };
      return node;
    },
    addEventListener(type, cb) {
      (doc2Listeners.get(type) || doc2Listeners.set(type, []).get(type)).push(cb);
    },
  };
  const sandbox2 = {
    URL,
    window: {
      location: { href: 'https://meet.google.com/abc-defg-hij' },
      addEventListener(type, cb) {
        (winListeners.get(type) || winListeners.set(type, []).get(type)).push(cb);
      },
      removeEventListener() {},
    },
    document: doc2,
    chrome: {
      runtime: {
        sendMessage(msg, cb) {
          sent2.push(msg);
          if (msg.type === 'content_ready') {
            cb?.({ connectionStatus: 'connected', needsRepairing: false, lastError: '', autoSave: false });
          } else {
            cb?.({ ok: true });
          }
          return Promise.resolve({ ok: true });
        },
        onMessage: { addListener() {} },
      },
    },
    setInterval(fn, ms) {
      intervals2.push({ fn, ms });
      return intervals2.length;
    },
    clearInterval() {},
    setTimeout,
    clearTimeout,
    Date: FakeDate,
    crypto: { randomUUID: () => 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
  };
  sandbox2.globalThis = sandbox2;
  vm.runInNewContext(code, sandbox2);
  await new Promise((r) => setImmediate(r));

  assert.ok(doc2Listeners.has('visibilitychange'), 'Expected visibilitychange listener on document');

  // Hover tile so Monitor button renders, then click it
  for (const fn of winListeners.get('pointermove') || []) {
    fn({ clientX: 50, clientY: 50 });
  }
  const findButtons = (node, out = []) => {
    if (!node) return out;
    if (node.tagName === 'BUTTON') out.push(node);
    for (const ch of node.children || []) findButtons(ch, out);
    return out;
  };
  const monitorBtn = findButtons(rootChildren[0]).find((b) => b.textContent === 'Monitor');
  assert.ok(monitorBtn, 'Expected Monitor button on hovered tile');
  for (const fn of monitorBtn._listeners.click || []) fn({ stopPropagation() {} });
  await new Promise((r) => setImmediate(r));

  const tick = intervals2.find((i) => i.ms === 125).fn;

  // Visible -> emits frame
  tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(sent2.filter((m) => m.type === 'frame').length, 1);

  // Hidden -> visibilitychange + tick skips completely
  doc2.hidden = true;
  for (const fn of doc2Listeners.get('visibilitychange') || []) fn();
  nowMs += 1000;
  tick();
  tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(sent2.filter((m) => m.type === 'frame').length, 1, 'Hidden tab must skip sampling');

  // Visible again -> visibilitychange + tick after 1s resumes cleanly
  doc2.hidden = false;
  for (const fn of doc2Listeners.get('visibilitychange') || []) fn();
  nowMs += 1000;
  tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(sent2.filter((m) => m.type === 'frame').length, 2, 'Visible tab must resume sampling');
});

test('background.js cleans stale tabSessions on reload/navigation/dead-tab, keeps autoSave in session storage, and polishes pairing/reconnect', async () => {
  const code = await fs.readFile(path.resolve('dist-extension/background.js'), 'utf8');

  const localStore = { bridgePort: 47832, pairingToken: 'tok-init', needsRepairing: false };
  const sessionStore = { autoSave: true }; // Simulate non-default session value before startup reset
  const sentTabMessages = [];
  const deadTabs = new Set();
  const sockets = [];
  let messageListener = null;
  let startupListener = null;
  let tabUpdatedListener = null;

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  const sandbox = {
    WebSocket: MockWebSocket,
    URL,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: {
          async get(defaults) {
            return { ...defaults, ...localStore };
          },
          async set(items) {
            Object.assign(localStore, items);
          },
        },
        session: {
          async get(defaults) {
            return { ...defaults, ...sessionStore };
          },
          async set(items) {
            Object.assign(sessionStore, items);
          },
        },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener(cb) { startupListener = cb; } },
        onMessage: { addListener(cb) { messageListener = cb; } },
      },
      tabs: {
        async query() {
          return [{ id: 10, url: 'https://meet.google.com/abc-defg-hij' }];
        },
        async sendMessage(tabId, msg) {
          sentTabMessages.push({ tabId, msg });
          if (deadTabs.has(tabId)) {
            throw new Error('Receiving end does not exist');
          }
          return {};
        },
        onRemoved: { addListener() {} },
        onUpdated: { addListener(cb) { tabUpdatedListener = cb; } },
      },
      scripting: { async executeScript() {} },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const callBg = (msg, tabId) =>
    new Promise((resolve) => {
      const handled = messageListener(msg, tabId !== undefined ? { tab: { id: tabId, url: msg.url } } : {}, resolve);
      if (!handled) resolve(undefined);
    });

  // Wait for initial ensureInitialized + mock WS open
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(sockets.length >= 1);
  const ws = sockets[sockets.length - 1];

  // 1. onStartup resets autoSave to false in chrome.storage.session and never persists autoSave to chrome.storage.local
  assert.ok(startupListener, 'Expected chrome.runtime.onStartup listener');
  startupListener();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sessionStore.autoSave, false);
  assert.equal(Object.prototype.hasOwnProperty.call(localStore, 'autoSave'), false);

  await callBg({ type: 'set_auto_save', autoSave: true });
  assert.equal(sessionStore.autoSave, true);
  assert.equal(Object.prototype.hasOwnProperty.call(localStore, 'autoSave'), false);

  // 2. content_ready with a new sessionId on same tabId releases previous session targets on bridge
  await callBg({ type: 'content_ready', sessionId: 's-old', platform: 'google_meet', url: 'https://meet.google.com/abc-defg-hij' }, 10);
  await callBg({
    type: 'register_targets',
    sessionId: 's-old',
    platform: 'google_meet',
    targets: [
      { targetId: 't1', participantLabel: 'One' },
      { targetId: 't2', participantLabel: 'Two' },
    ],
  }, 10);

  await callBg({ type: 'content_ready', sessionId: 's-new', platform: 'google_meet', url: 'https://meet.google.com/abc-defg-hij' }, 10);
  const clearOld = ws.sent.find((m) => m.op === 'register_targets' && m.sessionId === 's-old' && m.targets.length === 0);
  assert.ok(clearOld, 'content_ready with new sessionId must unregister previous session targets on bridge');

  // Register 3 targets across tab 10 and tab 11, then reload tab 10 via tabs.onUpdated
  await callBg({
    type: 'register_targets',
    sessionId: 's-new',
    platform: 'google_meet',
    targets: [
      { targetId: 't1', participantLabel: 'One' },
      { targetId: 't2', participantLabel: 'Two' },
    ],
  }, 10);
  await callBg({ type: 'content_ready', sessionId: 's-tab11', platform: 'zoom_web', url: 'https://us05web.zoom.us/wc/123' }, 11);
  const tab11Reg = await callBg({
    type: 'register_targets',
    sessionId: 's-tab11',
    platform: 'zoom_web',
    targets: [{ targetId: 't3', participantLabel: 'Three' }],
  }, 11);
  assert.equal(tab11Reg.ok, true);

  assert.ok(tabUpdatedListener, 'Expected chrome.tabs.onUpdated listener');
  tabUpdatedListener(10, { status: 'loading' }, { id: 10 });
  const clearTab10 = ws.sent.find((m) => m.op === 'register_targets' && m.sessionId === 's-new' && m.targets.length === 0);
  assert.ok(clearTab10, 'tabs.onUpdated loading must unregister previous targets');

  // Slots freed so tab 12 can register 2 targets
  await callBg({ type: 'content_ready', sessionId: 's-tab12', platform: 'google_meet', url: 'https://meet.google.com/xyz' }, 12);
  const tab12Reg = await callBg({
    type: 'register_targets',
    sessionId: 's-tab12',
    platform: 'google_meet',
    targets: [
      { targetId: 't4', participantLabel: 'Four' },
      { targetId: 't5', participantLabel: 'Five' },
    ],
  }, 12);
  assert.equal(tab12Reg.ok, true);

  // Dead tab pruning in buildPopupState (get_popup_state) frees ghost targets
  deadTabs.add(12);
  const popupAfterDead = await callBg({ type: 'get_popup_state' });
  const clearTab12 = ws.sent.find((m) => m.op === 'register_targets' && m.sessionId === 's-tab12' && m.targets.length === 0);
  assert.ok(clearTab12, 'buildPopupState must unregister dead tab targets when get_tab_status fails');
  assert.equal(popupAfterDead.activeTargets.length, 1);

  // 3. reconnect accepts optional port and updates bridgePort without re-pasting token
  const reconnState = await callBg({ type: 'reconnect', port: 47901 });
  assert.equal(reconnState.port, 47901);
  assert.equal(localStore.bridgePort, 47901);
  assert.equal(sockets[sockets.length - 1].url, 'ws://127.0.0.1:47901/ws');

  // 4. save_pairing with empty token sets needsRepairing = false unconditionally
  const unpairedState = await callBg({ type: 'save_pairing', port: 47901, token: '' });
  assert.equal(unpairedState.needsRepairing, false);
  assert.equal(localStore.needsRepairing, false);
  assert.equal(unpairedState.connectionStatus, 'unpaired');
});
