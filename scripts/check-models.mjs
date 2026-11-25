import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WorkerClient, profileStatuses } from '../dist-main/worker-client.js';

const [pack, image, face = image, only] = process.argv.slice(2);
if (!pack || !image) throw new Error('Pass a manifest, a still image, and optionally an image with a detectable face.');
const storage = path.resolve('.verification/models');
const settings = { packPath: path.resolve(pack), storage, python: 'py', useGpu: true };
const worker = new WorkerClient(path.resolve('worker/analyze.py'), settings);
await mkdir(storage, { recursive: true });
const results = [];
for (const profile of profileStatuses(settings).filter(item => !only || only.split(',').includes(item.check))) {
  const output = path.join(storage, profile.check);
  await mkdir(output, { recursive: true });
  const start = Date.now();
  let result;
  try { result = await worker.run(profile.check, path.resolve(['faces', 'sbi'].includes(profile.check) ? face : image), output); }
  catch (error) { result = { state: 'failed', summary: error.message }; }
  const record = { check: profile.check, seconds: (Date.now() - start) / 1000, ...result };
  results.push(record);
  console.log(profile.check, result.state, result.device || '-', result.precision || '-', result.peakVramMb ?? '-', result.score ?? '-', result.summary, record.seconds + 's');
  await writeFile(path.join(storage, only ? 'summary-' + only + '.json' : 'summary.json'), JSON.stringify(results, null, 2));
}
if (results.some(item => item.state === 'failed' || item.state === 'unavailable')) process.exitCode = 1;
