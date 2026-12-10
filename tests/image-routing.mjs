import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import { Workspace } from '../dist-main/store.js';
import { WorkerClient, sha256 } from '../dist-main/worker-client.js';
import { imageFinding } from '../dist-main/image-routing.js';
import { fitsGpuPair, imageValidation } from '../dist-main/image-gpu.js';
import { visionDigest, visionModel } from '../dist-main/image-scene.js';

test('image routing persists its specialist, reports missing benchmark inputs, and exports scene findings', async t => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'kd-image-routing-'));
  const workerPath = path.resolve('worker/analyze.py');
  const store = new Workspace(scratch, workerPath, process.env.KALDRISHTI_TEST_PYTHON || 'py');
  try {
    const file = path.resolve('tests/fixtures/c2pa-ca.jpg');
    const digest = await sha256(file);
    const pack = path.join(scratch, 'manifest.json');
    await writeFile(pack, JSON.stringify({ schema: 1, profiles: Object.fromEntries(['tamper', 'screen', 'detectra', 'commfor'].map(check => [check, {
      root: path.dirname(file), files: { [path.basename(file)]: digest },
    }])) }));
    store.saveSettings({ packPath: pack, useGpu: false });
    const record = store.create('Image routing fixture');
    const { evidence: [evidence] } = await store.add(record.id, file, 'questioned');
    const calls = [];
    t.mock.method(WorkerClient.prototype, 'run', async check => {
      calls.push(check);
      return { state: 'completed', summary: check + ' completed',
        score: check === 'screen' ? 0.95 : undefined };
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: visionModel, digest: visionDigest }] });
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      assert.equal(JSON.parse(init.body).options.num_gpu, 0);
      return Response.json({ message: { content: JSON.stringify({
        imageType: 'photo-like', observation: 'The caption describes an unrelated scene.', anomaly: true, captionFit: 'uncertain',
        alternatives: ['Mislabeled photo'], suggestions: ['tamper'],
      }) } });
    });
    const initial = store.start(record.id, undefined, 'quick', [evidence.id], { focus: 'edits', caption: 'Astronomy' });
    let latest = initial;
    for (let index = 0; latest.state === 'running' && index < 120; index++) {
      await sleep(25);
      latest = store.getRun(record.id, initial.id);
    }
    assert.equal(latest.state, 'complete', JSON.stringify(latest.tasks.map(task => [task.check, task.state, task.reason])));
    assert.deepEqual(calls, ['inspect', 'screen', 'detectra', 'commfor', 'tamper']);
    assert.equal(latest.imageRoutes[evidence.id].inputSha256, digest);
    assert.deepEqual(latest.imageRoutes[evidence.id].choices.filter(item => item.selected).map(item => item.check), ['tamper']);
    assert.equal(latest.tasks.find(item => item.check === 'synthesis').state, 'inconclusive');
    assert.equal(latest.tasks.find(item => item.check === 'synthesis').observation.score, undefined);
    assert.equal(imageFinding(latest.tasks).title, 'Inconclusive');
    assert.equal(imageFinding(latest.tasks, true).title, 'Review suggested');
    const output = await store.exportRun(record.id, latest.id, scratch, true);
    const html = await readFile(path.join(output, 'index.html'), 'utf8');
    assert.match(html, /Scene needs review/);
    assert.match(html, /caption describes an unrelated scene/);
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('a validated GPU pair still requires the current device and 512 MiB of free headroom', async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'kd-image-gpu-'));
  try {
    const pack = path.join(scratch, 'manifest.json');
    const worker = path.resolve('worker/analyze.py');
    await writeFile(pack, '{}');
    const settings = { packPath: pack };
    assert.equal(imageValidation(settings, worker).pair('GPU-test', 'screen', 'swin', 1600, 900), undefined);
    await writeFile(path.join(scratch, 'image-validation.json'), JSON.stringify({
      schema: 1, librarySha256: await sha256(pack), workerSha256: await sha256(worker),
      pairs: [{ gpu: 'GPU-test', checks: ['screen', 'swin'], peaksMiB: [2100, 1500],
        speedGain: 0.2, p95Increase: 0, equivalent: true, maxSide: 1600 }],
    }));
    const validated = imageValidation(settings, worker);
    const budget = validated.pair('GPU-test', 'swin', 'screen', 1600, 900);
    assert.deepEqual(budget, [2100, 1500]);
    assert.equal(fitsGpuPair({ uuid: 'GPU-test', freeMiB: 4111 }, ...budget), false);
    assert.equal(fitsGpuPair({ uuid: 'GPU-test', freeMiB: 4112 }, ...budget), true);
    assert.equal(fitsGpuPair(undefined, ...budget), false);
    assert.equal(validated.pair('GPU-test', 'swin', 'screen', 1600, 900, 'case'), undefined);
    assert.equal(validated.pair('GPU-other', 'swin', 'screen', 1600, 900), undefined);
    assert.equal(validated.pair('GPU-test', 'swin', 'screen', 3200, 900), undefined);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});


test('paired image workers keep the successful peer and retry an out-of-memory worker in isolation', async t => {
  const { readGpuMemory } = await import('../dist-main/image-gpu.js');
  const memory = await readGpuMemory(new AbortController().signal);
  if (!memory || memory.freeMiB < 768) return t.skip('Requires NVIDIA telemetry with free headroom');
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'kd-image-oom-'));
  const worker = path.resolve('worker/analyze.py');
  const store = new Workspace(scratch, worker, process.env.KALDRISHTI_TEST_PYTHON || 'py');
  try {
    const input = path.resolve('tests/fixtures/c2pa-ca.jpg');
    const pack = path.join(scratch, 'manifest.json');
    const fileHash = await sha256(input);
    await writeFile(pack, JSON.stringify({schema: 1, profiles: Object.fromEntries(['screen', 'detectra'].map(check => [check, {
      root: path.dirname(input), files: { [path.basename(input)]: fileHash },
    }]))}));
    await writeFile(path.join(scratch, 'image-validation.json'), JSON.stringify({
      schema: 1, librarySha256: await sha256(pack), workerSha256: await sha256(worker),
      pairs: [{ gpu: memory.uuid, checks: ['screen', 'detectra'], peaksMiB: [32, 32],
        speedGain: 0.2, p95Increase: 0, equivalent: true, maxSide: 4000 }],
    }));
    store.saveSettings({ packPath: pack, useGpu: true });
    const item = store.create('GPU retry fixture');
    const { evidence } = await store.add(item.id, input, 'questioned');
    t.mock.method(globalThis, 'fetch', async () => Response.json({ models: [] }));
    let peerRunning = false;
    let peerCalls = 0;
    const screenCalls = [];
    t.mock.method(WorkerClient.prototype, 'run', async (check, inputPath, output, reference, signal, forensic, mediaKind, options) => {
      if (check === 'detectra') {
        peerCalls++;
        peerRunning = true;
        await sleep(80);
        peerRunning = false;
      }
      if (check === 'screen') {
        await sleep(12);
        screenCalls.push({ useGpu: options.useGpu ?? true, peerRunning });
        if (options.useGpu !== false) return { state: 'failed', summary: 'CUDA out of memory' };
      }
      return { state: 'completed', summary: 'Check completed', score: 0.1 };
    });
    const run = store.start(item.id, undefined, 'quick', [evidence[0].id]);
    let latest = run;
    for (let index = 0; latest.state === 'running' && index < 160; index++) {
      await sleep(25);
      latest = store.getRun(item.id, run.id);
    }
    assert.equal(latest.tasks.find(task => task.check === 'screen').state, 'completed');
    assert.equal(latest.tasks.find(task => task.check === 'synthesis').state, 'inconclusive');
    assert.equal(peerCalls, 1);
    assert.deepEqual(latest.tasks.find(task => task.check === 'screen').memoryRetries.map(retry => retry.nextDevice), ['GPU', 'CPU']);
    assert.deepEqual(screenCalls, [
      { useGpu: true, peerRunning: true },
      { useGpu: true, peerRunning: false },
      { useGpu: false, peerRunning: false },
    ]);
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('Forensic keeps specialist cross-checks while Quick remains a bounded baseline', async () => {
  const { selectImageChecks, imageBlendDetails } = await import('../dist-main/image-routing.js');
  const { combineSynthesis } = await import('../dist-main/analysis-catalog.js');
  const tasks = [
    { check: 'inspect', observation: { metadata: { eligibleFaces: 1 } } },
    { check: 'scene', observation: { metadata: { suggestions: [] } } },
  ];
  const selected = (mode, eligible) => selectImageChecks(mode, 'automatic', true, tasks, eligible, new Set())
    .filter(choice => choice.selected).map(choice => choice.check);
  assert.deepEqual(selected('case', () => true), ['tamper', 'mvss', 'generative', 'faces', 'gend', 'sbi', 'compare']);
  assert.deepEqual(selected('quick', () => true), ['compare']);
  assert.ok(!selected('case', check => check !== 'sbi').includes('sbi'));
  const scores = { screen: 0.9, swin: 0.7, detectra: 0.12, commfor: 0.2, dima: 0.1 };
  const synthesis = combineSynthesis(Object.entries(scores).map(([check, score]) => ({
    check, state: 'completed', observation: { score },
  })), true);
  assert.equal(synthesis.state, 'inconclusive');
  assert.deepEqual(synthesis.blends.map(blend => blend.id), ['W4', 'W1']);
  assert.equal(imageBlendDetails([{ check: 'synthesis', observation: synthesis }])[1].value, '0.220');
});
