import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { BrowserImages } from '../dist-main/browser-images.js';
import { Workspace } from '../dist-main/store.js';

test('browser evidence survives Quick, Forensic handoff, and package round trip', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'kd-browser-'));
  const folder = path.join(root, 'browser-images');
  const bundled = path.resolve('runtime/python.exe');
  const python = process.env.KALDRISHTI_TEST_PYTHON || (existsSync(bundled) ? bundled : 'py');
  const worker = path.resolve('worker/analyze.py');
  let service;
  let workspace;
  let restored;
  try {
    execFileSync(python, [...(python === 'py' ? ['-3'] : []), 'tests/fixtures.py', root]);
    const image = await readFile(path.join(root, 'questioned.png'));
    const ref = await readFile(path.join(root, 'reference.png'));
    const sha256 = createHash('sha256').update(image).digest('hex');
    const opened = [];
    workspace = new Workspace(path.join(root, 'workspace'), worker, python, run => {
      void service.publish(run);
    });
    service = new BrowserImages(folder, workspace, transfer => opened.push(transfer));
    await service.start();
    const quickId = randomUUID();
    const quickInput = { version: 1, id: quickId, mode: 'quick', items: [{
      name: 'image.png', format: 'png', bytes: image.toString('base64'),
      acquisition: { method: 'crop', at: '2026-12-12T00:00:00Z', site: 'https://example.test', crop: [0, 0, 256, 256] },
    }] };
    const request = async input => {
      await writeFile(path.join(folder, input.id + '.request.json'), JSON.stringify(input));
      await service.submit(input.id);
      return JSON.parse(await readFile(path.join(folder, input.id + '.result.json'), 'utf8'));
    };
    const first = await request(quickInput);
    assert.ok(first.ok, first.error);
    assert.equal(workspace.getCase(first.caseId).evidence[0].sha256, sha256);
    const replay = await request(quickInput);
    assert.equal(first.runId, replay.runId);
    assert.equal(workspace.getCase(first.caseId).evidence.length, 1);

    const prepared = await request({ version: 1, id: randomUUID(), mode: 'prepare', fromId: quickId, focus: 'edits', caption: 'Example claim', items: [
      { name: 'reference.png', format: 'png', bytes: ref.toString('base64'), role: 'reference' },
    ] });
    assert.equal(prepared.state, 'prepared');
    assert.equal(opened[0].caseId, first.caseId);
    assert.deepEqual(opened[0].browserPlan, { focus: 'edits', caption: 'Example claim' });
    assert.equal(workspace.runs(first.caseId).length, 1);

    const readStatus = async id => JSON.parse(await readFile(path.join(folder, id + '.result.json'), 'utf8'));
    const untilDone = async id => {
      for (let attempt = 0; attempt < 500; attempt++) {
        const result = await readStatus(id);
        if (result.state !== 'running') return result;
        await pause(150);
      }
      assert.fail('Browser analysis timed out');
    };
    const quick = await untilDone(quickId);
    assert.equal(quick.assessments[0].sha256, sha256);
    assert.equal(quick.assessments[0].outcome, 'inconclusive');
    assert.equal(quick.assessments[0].method, 'crop');

    const forensic = await request({ version: 1, id: randomUUID(), mode: 'case', fromId: quickId, focus: 'edits', items: [] });
    assert.ok(forensic.ok, forensic.error);
    assert.equal(forensic.caseId, first.caseId);
    assert.equal(workspace.getRun(first.caseId, forensic.runId).imageOptions.focus, 'edits');
    const result = await untilDone(forensic.runId);
    assert.equal(result.assessments[0].sha256, sha256);
    const report = await workspace.exportRun(first.caseId, forensic.runId, root, true);
    restored = new Workspace(path.join(root, 'restored'), worker, python);
    await restored.importPackage(path.join(report, 'report.json'));
    assert.equal(restored.getCase(first.caseId).evidence.find(item => item.sha256 === sha256).acquisition.method, 'crop');
  } finally {
    await service?.close();
    workspace?.close();
    restored?.close();
    await rm(root, { recursive: true, force: true });
  }
});
