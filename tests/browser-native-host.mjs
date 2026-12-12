import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';

test('packaged Windows host cold-starts KalDrishti and returns Quick results', async () => {
  const appDir = path.resolve('release/win-unpacked');
  const id = randomUUID();
  const root = await mkdtemp(path.join(os.tmpdir(), 'kd-native-'));
  const config = JSON.parse(await readFile(path.join(appDir, 'com.kaldrishti.images.json')));
  function native(action, args = {}) {
    const message = Buffer.from(JSON.stringify({ version: 1, action, ...args }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(message.length);
    const result = spawnSync(path.join(appDir, 'KalDrishtiBrowserHost.exe'), config.allowed_origins, {
      input: Buffer.concat([header, message]), env: { ...process.env, KALDRISHTI_DATA_DIR: root, KALDRISHTI_NO_TRAY: '1' }, timeout: 10_000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr?.toString());
    return JSON.parse(result.stdout.subarray(4).toString());
  }
  try {
    execFileSync(path.join(appDir, 'resources', 'runtime', 'python.exe'), ['tests/fixtures.py', root]);
    const image = await readFile(path.join(root, 'questioned.png'));
    assert.deepEqual(native('ping'), { ok: true, connected: false });
    assert.equal(native('submit', { id, mode: 'quick', items: [{ name: 'fixture.png', format: 'png', bytes: image.toString('base64') }] }).ok, true);
    let current;
    for (let attempt = 0; attempt < 90; attempt++) {
      current = native('status', { id });
      if (!['pending', 'running'].includes(current.state)) break;
      await pause(750);
    }
    assert.equal(current?.ok, true, current?.error);
    assert.ok(['complete', 'partial'].includes(current?.state), JSON.stringify(current));
    assert.equal(current.assessments[0].name, 'fixture.png');
    assert.equal(native('ping').connected, true);
    assert.equal(native('submit', { id, mode: 'quick', items: [] }).ok, true);
    assert.equal(native('status', { id }).runId, id);
  } finally {
    const processes = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='KalDrishti.exe'" | Where-Object { $_.CommandLine -like '*--browser-submit ${id}*' } | Select-Object -ExpandProperty ProcessId`],
      { encoding: 'utf8' }).trim().split(/\s+/);
    for (const pid of processes) {
      if (/^\d+$/.test(pid)) spawnSync('taskkill.exe', ['/PID', pid, '/T', '/F']);
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
