import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { validateCredentials } from '../dist-main/c2pa-service.js';

test('reports absent C2PA credentials without claiming authenticity', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-c2pa-'));
  const python = process.env.KALDRISHTI_TEST_PYTHON || 'py';
  execFileSync(python, [...(python === 'py' ? ['-3'] : []), 'tests/fixtures.py', folder]);
  const result = await validateCredentials(path.join(folder, 'questioned.png'), 'image/png');
  assert.equal(result.state, 'no_manifest');
  assert.equal(result.network, 'offline');
  await rm(folder, { recursive: true, force: true });
});

test('validates a signed fixture and reports its untrusted signer separately', async () => {
  const result = await validateCredentials(path.resolve('tests/fixtures/c2pa-ca.jpg'), 'image/jpeg');
  assert.equal(result.state, 'valid');
  assert.ok(result.success.includes('claimSignature.validated'));
  assert.ok(result.success.includes('assertion.dataHash.match'));
  assert.ok(result.failure.includes('signingCredential.untrusted'));
});

test('malformed sidecar cannot be accepted as trusted', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-sidecar-'));
  const sidecar = path.join(folder, 'invalid.c2pa');
  await writeFile(sidecar, 'invalid manifest');
  await assert.rejects(validateCredentials(path.resolve('tests/fixtures/c2pa-ca.jpg'), 'image/jpeg', sidecar));
  await rm(folder, { recursive: true, force: true });
});

test('detects modification of a signed image', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-c2pa-altered-'));
  const bytes = await readFile('tests/fixtures/c2pa-ca.jpg');
  bytes[bytes.length - 100] ^= 1;
  const image = path.join(folder, 'altered.jpg');
  await writeFile(image, bytes);
  const result = await validateCredentials(image, 'image/jpeg');
  assert.equal(result.state, 'invalid');
  assert.ok(result.failure.includes('assertion.dataHash.mismatch'));
  await rm(folder, { recursive: true, force: true });
});

test('recognizes ten generator profiles and preserves claim scope', async () => {
  const { manifestGeneratorSignals } = await import('../dist-main/generator-provenance.js');
  const software = ['GPT Image', 'DALL-E 3', 'Adobe Firefly', 'Nano Banana Pro', 'Google Imagen', 'Google Veo 3',
    'Bing Image Creator', 'Midjourney', 'Stable Diffusion XL', 'flux1-dev.safetensors'];
  const actions = software.map(softwareAgent => ({ action: 'c2pa.created', digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia', softwareAgent }));
  const manifest = { assertions: [{ label: 'c2pa.actions.v2', data: { actions } }] };
  const checks = ['claimSignature.validated', 'assertion.bmffHash.match'];
  const result = manifestGeneratorSignals(manifest, 'trusted', checks);
  assert.equal(new Set(result.signals.map(signal => signal.profile)).size, 10);
  assert.ok(result.signals.every(signal => signal.level === 'trusted action claim'));
  assert.ok(manifestGeneratorSignals(manifest, 'valid', checks).signals.every(signal => signal.level === 'signed untrusted action claim'));
  assert.ok(manifestGeneratorSignals(manifest, 'trusted', checks.slice(0, 1)).signals.every(signal => signal.level === 'unverified clue'));
  const forwarded = { claim_generator_info: [{ name: 'Adobe Firefly' }], ingredients: [manifest] };
  assert.deepEqual(manifestGeneratorSignals(forwarded, 'trusted', checks).signals,
    [{ profile: 'Adobe Firefly', source: 'manifest tool', level: 'unverified clue' }]);
});

test('reads PNG model metadata without treating prompt words as provenance', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-png-provenance-'));
  try {
    const python = process.env.KALDRISHTI_TEST_PYTHON || 'py';
    const script = [
      'import sys',
      'from pathlib import Path',
      'from PIL import Image, PngImagePlugin',
      'image = Image.new("RGB", (10, 10))',
      'meta = PngImagePlugin.PngInfo()',
      'meta.add_text("parameters", "draw an Adobe Firefly poster\\nSteps: 20, Model: flux1-dev", zip=True)',
      'meta.add_itxt("model", "SDXL", zip=True)',
      'image.save(Path(sys.argv[1]) / "workflow.png", pnginfo=meta)',
    ].join('\n');
    execFileSync(python, [...(python === 'py' ? ['-3'] : []), '-c', script, folder]);
    const result = await validateCredentials(path.join(folder, 'workflow.png'), 'image/png');
    assert.equal(result.state, 'no_manifest');
    assert.deepEqual(result.provenance.signals.map(signal => signal.profile).sort(), ['Black Forest Labs FLUX', 'Stable Diffusion']);
    assert.ok(result.provenance.signals.every(signal => signal.level === 'unverified clue'));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('separates typed C2PA state, signature, binding, trust, and 10-profile coverage table', async () => {
  const { GENERATOR_PROFILE_COVERAGE } = await import('../dist-main/generator-provenance.js');
  assert.equal(GENERATOR_PROFILE_COVERAGE.length, 10);

  const validUntrusted = await validateCredentials(path.resolve('tests/fixtures/c2pa-ca.jpg'), 'image/jpeg');
  assert.equal(validUntrusted.manifestPresent, true);
  assert.equal(validUntrusted.signatureStatus, 'validated');
  assert.equal(validUntrusted.assetBindingStatus, 'matched');
  assert.equal(validUntrusted.signerTrustStatus, 'untrusted');
  assert.ok(Array.isArray(validUntrusted.limitations) && validUntrusted.limitations.length >= 2);

  const folder = await mkdtemp(path.join(os.tmpdir(), 'kaldrishti-c2pa-typed-'));
  try {
    const bytes = await readFile('tests/fixtures/c2pa-ca.jpg');
    bytes[bytes.length - 100] ^= 1;
    const altered = path.join(folder, 'altered.jpg');
    await writeFile(altered, bytes);
    const invalid = await validateCredentials(altered, 'image/jpeg');
    assert.equal(invalid.state, 'invalid');
    assert.equal(invalid.manifestPresent, true);
    assert.equal(invalid.assetBindingStatus, 'mismatch');
    assert.equal(invalid.signerTrustStatus, 'invalid');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
