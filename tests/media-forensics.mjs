import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const python = process.platform === 'win32' ? path.resolve('runtime/python.exe') : 'python3';
const analyzeScript = path.resolve('worker/analyze.py');

function runWorker(payload) {
  const proc = spawnSync(python, ['-s', '-B', '-u', analyzeScript], {
    input: JSON.stringify(payload) + '\n',
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(proc.status, 0, proc.stderr || 'Worker failed');
  return JSON.parse(proc.stdout.trim());
}

test('video inspect extracts 5 keyframes, FPS, duration, and physical analysis computes temporal timeline', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kd-video-test-'));
  try {
    const videoPath = path.join(dir, 'clip.avi');
    execFileSync(python, ['-c', `
import cv2, numpy as np
w = cv2.VideoWriter(r"${videoPath.replaceAll('\\', '\\\\')}", cv2.VideoWriter_fourcc(*'MJPG'), 10.0, (160, 120))
for i in range(12):
    frame = np.full((120, 160, 3), 40, dtype=np.uint8)
    if i >= 6:
        cv2.rectangle(frame, (30, 20), (110, 95), (20, 20, 230), -1)
    w.write(frame)
w.release()
`]);
    const outInspect = path.join(dir, 'inspect');
    const outPhys = path.join(dir, 'phys');
    execFileSync(python, ['-c', `import os; os.makedirs(r"${outInspect.replaceAll('\\', '\\\\')}", exist_ok=True); os.makedirs(r"${outPhys.replaceAll('\\', '\\\\')}", exist_ok=True)`]);

    const inspected = runWorker({ schema: 1, check: 'inspect', input: videoPath, output: outInspect });
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.metadata.mediaKind, 'video');
    assert.equal(inspected.width, 160);
    assert.equal(inspected.height, 120);
    assert.ok(inspected.metadata.durationSec > 1.0);
    assert.ok(inspected.metadata.fps >= 9.0);
    assert.equal(inspected.metadata.keyFrames.length, 5);
    for (const kf of inspected.metadata.keyFrames) {
      assert.ok(existsSync(path.join(outInspect, kf.file)));
    }
    assert.ok(existsSync(path.join(outInspect, 'preview.jpg')));

    const phys = runWorker({ schema: 1, check: 'physical', input: videoPath, output: outPhys });
    assert.equal(phys.state, 'completed');
    assert.ok(Array.isArray(phys.metadata.temporalSegments));
    assert.ok(phys.metadata.temporalSegments.length >= 2);
    assert.ok(phys.files.some(f => f.file.includes('difference') || f.file.includes('optical-flow')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('audio WAV inspect extracts sample rate, channels, waveform preview, and spectral timeline', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kd-audio-test-'));
  try {
    const wavPath = path.join(dir, 'sample.wav');
    execFileSync(python, ['-c', `
import wave, math, struct
with wave.open(r"${wavPath.replaceAll('\\', '\\\\')}", 'wb') as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(16000)
    frames = b''.join(struct.pack('<h', int((14000 if i > 16000 else 3000) * math.sin(2 * math.pi * (880 if i > 16000 else 220) * i / 16000))) for i in range(32000))
    wf.writeframes(frames)
`]);
    const outInspect = path.join(dir, 'inspect');
    const outPhys = path.join(dir, 'phys');
    execFileSync(python, ['-c', `import os; os.makedirs(r"${outInspect.replaceAll('\\', '\\\\')}", exist_ok=True); os.makedirs(r"${outPhys.replaceAll('\\', '\\\\')}", exist_ok=True)`]);

    const inspected = runWorker({ schema: 1, check: 'inspect', input: wavPath, output: outInspect });
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.metadata.mediaKind, 'audio');
    assert.equal(inspected.metadata.sampleRate, 16000);
    assert.equal(inspected.metadata.channels, 1);
    assert.ok(inspected.metadata.durationSec >= 1.9);
    assert.ok(existsSync(path.join(outInspect, 'preview.jpg')));

    const phys = runWorker({ schema: 1, check: 'physical', input: wavPath, output: outPhys });
    assert.equal(phys.state, 'completed');
    assert.ok(Array.isArray(phys.metadata.temporalSegments));
    assert.ok(phys.metadata.temporalSegments.length >= 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('document PDF inspect counts incremental EOF markers and corrupt files fail cleanly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kd-doc-test-'));
  try {
    const pdfPath = path.join(dir, 'doc.pdf');
    await writeFile(pdfPath, '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n/Producer (TestGen)\n%%EOF\n2 0 obj\n<< >>\nendobj\n%%EOF\n');
    const outInspect = path.join(dir, 'inspect');
    const outPhys = path.join(dir, 'phys');
    execFileSync(python, ['-c', `import os; os.makedirs(r"${outInspect.replaceAll('\\', '\\\\')}", exist_ok=True); os.makedirs(r"${outPhys.replaceAll('\\', '\\\\')}", exist_ok=True)`]);

    const inspected = runWorker({ schema: 1, check: 'inspect', input: pdfPath, output: outInspect });
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.metadata.mediaKind, 'document');
    assert.equal(inspected.metadata.incrementalSaves, 2);
    assert.ok(existsSync(path.join(outInspect, 'preview.jpg')));

    const phys = runWorker({ schema: 1, check: 'physical', input: pdfPath, output: outPhys });
    assert.equal(phys.state, 'completed');
    assert.ok(phys.score >= 0.4);

    const corruptPath = path.join(dir, 'broken.mp4');
    await writeFile(corruptPath, 'not a real video container');
    const bad = runWorker({ schema: 1, check: 'inspect', input: corruptPath, output: outInspect });
    assert.equal(bad.state, 'failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
