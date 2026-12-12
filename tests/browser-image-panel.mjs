import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('browser panel adds evidence, submits a configured run, and shows history', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'kd-panel-'));
  const extension = path.resolve('dist-image-extension');
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: process.env.KALDRISHTI_TEST_BROWSER || 'chromium',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10_000 });
    const origin = 'chrome-extension://' + new URL(worker.url()).hostname;
    const page = await context.newPage();
    await page.setViewportSize({ width: 340, height: 800 });
    await page.addInitScript(() => {
      // The native host is exercised separately against the installed Windows build.
      chrome.runtime.sendNativeMessage = async (_host, request) => {
        if (request.action === 'ping') return { ok: true, connected: true };
        if (request.action === 'submit') {
          window.lastSubmission = request;
          return { ok: true };
        }
        return { ok: true, state: 'complete', caseId: 'test-case', mode: 'case', done: 2, total: 2,
          assessments: [{ name: 'image.jpg', title: 'AI generation likely', outcome: 'flagged',
            screening: { score: .975, cutoff: .19, label: 'Quick three-model recipe' },
            findings: [{ title: 'Combined synthesis assessment', status: 'flagged', summary: 'Above the screening cutoff.' }] }],
        };
      };
    });
    await page.goto(origin + '/panel.html');
    await page.getByText('Desktop connected', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Forensic', exact: true }).click();
    await page.locator('#files').setInputFiles({ name: 'description.txt', mimeType: 'text/plain', buffer: Buffer.from('Fixture') });
    await page.getByText('description.txt', { exact: true }).waitFor();
    await page.getByLabel('Image focus').selectOption('edits');
    await page.getByRole('button', { name: 'Start Forensic Analysis' }).click();
    await page.getByText('Analysis complete', { exact: false }).waitFor();
    await page.getByText('0.975', { exact: true }).waitFor();
    await page.getByText('Decision cutoff 0.190', { exact: false }).waitFor();
    await page.getByText('Findings and coverage', { exact: false }).click();
    await page.getByText('Combined synthesis assessment', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.lastSubmission.focus), 'edits');
    assert.equal(await page.evaluate(() => window.lastSubmission.items[0].format), 'txt');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByRole('button', { name: /description.txt/ }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 100;
      const windowId = (await chrome.windows.getCurrent()).id;
      await chrome.storage.session.set({
        ['capture-' + windowId]: { mode: 'quick', nonce: 'fixture', capture: canvas.toDataURL(), at: '2026-12-12T00:00:00Z' },
      });
    });
    await page.getByLabel('Left').fill('25');
    await page.getByLabel('Top').fill('15');
    await page.getByLabel('Width').fill('60');
    await page.getByLabel('Height').fill('50');
    await page.getByRole('button', { name: 'Use selected crop' }).click();
    await page.waitForFunction(() => window.lastSubmission.mode === 'quick');
    assert.deepEqual(await page.evaluate(() => window.lastSubmission.items[0].acquisition.crop), [25, 15, 60, 50]);
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});


test('toolbar blinks without an open panel and returns to connection after showing the result', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'kd-toolbar-'));
  const extension = path.resolve('dist-image-extension');
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: process.env.KALDRISHTI_TEST_BROWSER || 'chromium',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10_000 });
    await worker.evaluate(async () => {
      globalThis.toolbarFixture = { connected: false, state: 'running', outcome: 'flagged', frames: [] };
      const setIcon = chrome.action.setIcon.bind(chrome.action);
      chrome.action.setIcon = options => {
        const edges = Object.values(options.imageData).map(({ width, data }) => {
          const middle = width / 2;
          const inset = width / 16;
          return [[middle, inset], [middle, width - 1 - inset], [inset, middle], [width - 1 - inset, middle]]
            .map(([x, y]) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)].join(','));
        });
        globalThis.toolbarFixture.frames.push(edges);
        return setIcon(options);
      };
      chrome.runtime.sendNativeMessage = async (_host, request) => {
        const { connected, state, outcome } = globalThis.toolbarFixture;
        if (request.action === 'ping') return { ok: true, connected };
        return { ok: true, state, assessments: [{ outcome, findings: [{ title: 'Combined synthesis assessment', status: outcome }] }] };
      };
      await chrome.storage.session.set({ toolbarReduceMotion: false });
    });
    const waitForTitle = async label => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if ((await worker.evaluate(() => chrome.action.getTitle({}))).endsWith(label)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.fail('Toolbar did not display ' + label);
    };
    const checkOutline = async hex => {
      const color = hex.match(/../g).map(part => parseInt(part, 16)).join(',');
      const edges = await worker.evaluate(() => globalThis.toolbarFixture.frames.at(-1));
      assert.deepEqual(edges, Array.from({ length: 2 }, () => Array(4).fill(color)));
    };
    await waitForTitle('Desktop disconnected');
    await checkOutline('ffbe52');
    await worker.evaluate(async () => {
      globalThis.toolbarFixture.frames = [];
      await chrome.storage.session.set({ toolbarJob: crypto.randomUUID() });
    });
    await waitForTitle('Analysis running');
    await new Promise(resolve => setTimeout(resolve, 1600));
    const pulse = await worker.evaluate(() => globalThis.toolbarFixture.frames);
    assert.ok(new Set(pulse.map(frame => frame[0][0])).size >= 2);
    assert.ok(pulse.every(frame => frame.every(edges => edges.every(edge => edge === edges[0]))));
    assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '');
    await worker.evaluate(() => Object.assign(globalThis.toolbarFixture, { state: 'complete', connected: true }));
    await waitForTitle('AI signal flagged');
    await checkOutline('ff5366');
    await waitForTitle('Desktop connected');
    await checkOutline('40dc84');
    await worker.evaluate(async () => {
      globalThis.toolbarFixture.outcome = 'clear';
      await chrome.storage.session.set({ toolbarJob: crypto.randomUUID() });
    });
    await waitForTitle('No AI signal flagged');
    await checkOutline('ffffff');
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a submitted run hands progress to the original page after five seconds', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'kd-handoff-'));
  const extension = path.resolve('dist-image-extension');
  const { createServer } = await import('node:http');
  const server = createServer((_, reply) => reply.end('<!doctype html><title>Analysis fixture</title><p>Analysis fixture</p>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: process.env.KALDRISHTI_TEST_BROWSER || 'chromium',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10_000 });
    await worker.evaluate(() => {
      globalThis.cardFixture = { state: 'running', done: 2, closedAt: 0 };
      chrome.sidePanel.close = async () => { globalThis.cardFixture.closedAt = Date.now(); };
      chrome.runtime.sendNativeMessage = async () => ({
        ok: true, caseId: 'fixture', mode: 'quick', total: 7, stage: 'Checking model responses',
        state: globalThis.cardFixture.state, done: globalThis.cardFixture.done,
        assessments: [{ title: 'AI generation likely', outcome: 'flagged',
          findings: [{ title: 'Combined synthesis assessment', status: 'flagged' }] }],
      });
    });
    const origin = 'chrome-extension://' + new URL(worker.url()).hostname;
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    const panel = await context.newPage();
    await panel.goto(origin + '/panel.html');
    await page.bringToFront();
    const start = await panel.evaluate(async () => {
      const id = crypto.randomUUID();
      const windowId = (await chrome.windows.getCurrent()).id;
      await chrome.storage.local.set({ ['job-' + id]: { id, mode: 'quick', at: new Date().toISOString() } });
      const preview = document.createElement('canvas').toDataURL('image/jpeg');
      chrome.runtime.sendMessage({ type: 'run-card-start', id, mode: 'quick', windowId, preview }).catch(() => {});
      return Date.now();
    });

    const devtools = await context.newCDPSession(page);
    async function waitForPageCard(text) {
      for (let count = 0; count < 100; count++) {
        const { root } = await devtools.send('DOM.getDocument', { depth: -1, pierce: true });
        if (JSON.stringify(root).includes(text)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.fail('Page card did not show ' + text);
    }
    assert.equal(await worker.evaluate(() => globalThis.cardFixture.closedAt), 0);
    await waitForPageCard('2 / 7 checks');
    const closedAt = await worker.evaluate(() => globalThis.cardFixture.closedAt);
    assert.ok(closedAt >= start + 4800, 'sidebar closes after the preview period');
    await worker.evaluate(() => Object.assign(globalThis.cardFixture, { state: 'complete', done: 7 }));
    await waitForPageCard('AI generation likely');
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
