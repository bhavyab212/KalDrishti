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

test('PyAV decodes VFR + non-zero start PTS timestamps accurately and video reference compare flags overlap', async () => {
  const py312 = String.raw`C:\Users\bhavy\AppData\Local\Programs\Python\Python312\python.exe`;
  if (!existsSync(py312)) return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kd-vfr-test-'));
  try {
    const refVid = path.join(dir, 'vfr-ref.mp4');
    const edVid = path.join(dir, 'vfr-edited.mp4');
    execFileSync(py312, ['-c', `
import av, numpy as np
from fractions import Fraction

def write_clip(out_path, edit_box=False):
    c = av.open(out_path, mode='w')
    s = c.add_stream('mpeg4', rate=30)
    s.width, s.height, s.pix_fmt = 192, 144, 'yuv420p'
    s.time_base = Fraction(1, 90000)
    pts_offsets = [90000, 93000, 96000, 105000, 108000, 120000, 123000, 126000]
    for idx, p in enumerate(pts_offsets):
        arr = np.full((144, 192, 3), 80, dtype=np.uint8)
        arr[20:40, 20 + idx*12:40 + idx*12] = [200, 220, 40]
        if edit_box and idx >= 3:
            arr[60:115, 70:135] = [235, 30, 30]
        f = av.VideoFrame.from_ndarray(arr, format='rgb24')
        f.pts = p
        f.time_base = Fraction(1, 90000)
        for pkt in s.encode(f):
            c.mux(pkt)
    for pkt in s.encode():
        c.mux(pkt)
    c.close()

write_clip(r"${refVid.replaceAll('\\', '\\\\')}", False)
write_clip(r"${edVid.replaceAll('\\', '\\\\')}", True)
`]);
    const runPy312 = (payload) => {
      const p = spawnSync(py312, ['-s', '-B', '-u', analyzeScript], { input: JSON.stringify(payload) + '\n', encoding: 'utf8', timeout: 60_000 });
      assert.equal(p.status, 0, p.stderr || 'py312 worker failed');
      return JSON.parse(p.stdout.trim());
    };
    const outInsp = path.join(dir, 'insp');
    const outPhys = path.join(dir, 'phys');
    const outCmp = path.join(dir, 'cmp');
    execFileSync(py312, ['-c', `import os; [os.makedirs(x, exist_ok=True) for x in [r"${outInsp}", r"${outPhys}", r"${outCmp}"]]`]);

    const insp = runPy312({ schema: 1, check: 'inspect', input: edVid, output: outInsp, mediaKind: 'video' });
    assert.equal(insp.state, 'completed');
    assert.equal(insp.metadata.decoder, 'pyav');
    assert.equal(insp.metadata.isVfr, true);
    assert.equal(insp.metadata.hasAudio, false);
    assert.ok(insp.metadata.keyFrames[0].pts >= 90000, 'Must preserve non-zero integer PTS');
    assert.ok(insp.metadata.keyFrames[0].timeSec >= 0.99, 'Must compute timeSec from PTS + timebase');

    const phys = runPy312({ schema: 1, check: 'physical', input: edVid, output: outPhys, mediaKind: 'video' });
    assert.equal(phys.state, 'completed');
    assert.ok(Array.isArray(phys.metadata.a5Leads));

    const cmp = runPy312({ schema: 1, check: 'compare', input: edVid, reference: refVid, output: outCmp, mediaKind: 'video' });
    assert.equal(cmp.state, 'completed');
    assert.equal(cmp.metadata.pairing, 'video-to-video');
    assert.ok(cmp.score > 0.05, 'Edited box must register positive aligned diff ratio');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
