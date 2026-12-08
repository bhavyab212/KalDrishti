import { open } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
export { GENERATOR_PROFILE_COVERAGE } from './contracts.js';

const profiles = [
  ['OpenAI GPT Image / ChatGPT', /\b(?:gpt[- _]?image(?:[- ][\d.]+)?|gpt[- _]?4o|chatgpt(?: images?)?)\b/i],
  ['OpenAI DALL·E', /\bdall[- ·._]?e\b/i],
  ['Adobe Firefly', /\b(?:adobe\s+)?firefly\b/i],
  ['Google Gemini Image / Nano Banana', /\b(?:nano[- ]banana|gemini(?:[- ]\d+(?:\.\d+)?(?:[- ](?:pro|flash))?)?[- ]image)\b/i],
  ['Google Imagen', /\bimagen(?:[- ]\d+)?\b/i],
  ['Google Veo', /\bveo(?:[- ]\d+(?:\.\d+)?)?\b/i],
  ['Microsoft Image Creator', /\b(?:bing image creator|(?:microsoft )?designer image creator|image creator (?:from|by) (?:bing|microsoft)|microsoft image creator)\b/i],
  ['Midjourney', /\bmidjourney\b/i],
  ['Stable Diffusion', /(?:^|[^a-z0-9])(?:stable[-_ ]diffusion|sdxl|sd[-_ ]?v?1[-_.]5|sd3(?:[-_. ]?5)?)(?=$|[^a-z0-9])/i],
  ['Black Forest Labs FLUX', /(?:^|[^a-z0-9])flux(?:[-_. ]?[12](?:[-_. ]?(?:dev|schnell|pro|klein|kontext|fill))?|[-_. ](?:dev|schnell|pro|klein|kontext|fill))(?=$|[^a-z0-9])/i],
] as const;

export type GeneratorSignal = { profile: string; source: 'manifest action' | 'manifest tool' | 'PNG metadata' | 'Unsigned metadata'; level: 'trusted action claim' | 'signed untrusted action claim' | 'unverified clue' };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function items(value: unknown): unknown[] { return Array.isArray(value) ? value.slice(0, 256) : []; }

function name(value: unknown): string {
  const field = typeof value === 'string' ? value : record(value).name;
  return typeof field === 'string' ? field.slice(0, 256) : '';
}

function match(value: string, source: GeneratorSignal['source'], level: GeneratorSignal['level']): GeneratorSignal[] {
  return profiles.filter(([, pattern]) => pattern.test(value)).map(([profile]) => ({ profile, source, level }));
}

export function metadataGeneratorSignals(software: string[]) {
  return software.flatMap(value => match(value.replace(/_/g, ' '), 'Unsigned metadata', 'unverified clue'));
}

export function manifestGeneratorSignals(manifest: unknown, state: string, success: string[]) {
  const active = record(manifest);
  const signature = record(active.signature_info ?? active.signatureInfo);
  const digitalSourceTypes = new Set<string>();
  const actionTypes = new Set<string>();
  const signals: GeneratorSignal[] = [];
  const verified = success.includes('claimSignature.validated') && success.some(code =>
    /^(?:assertion\.(?:dataHash|bmffHash|boxesHash|collectionHash)\.match)$/.test(code));
  for (const assertion of items(active.assertions).map(record)) {
    if (!/^c2pa\.actions(?:\.v\d+)?(?:__\d+)?$/.test(name(assertion.label))) continue;
    const actionData = record(assertion.data);
    for (const action of items(actionData.actions).map(record)) {
      const actName = name(action.action);
      if (actName) actionTypes.add(actName);
      const type = name(action.digitalSourceType ?? action.digital_source_type);
      if (type) digitalSourceTypes.add(type);
      const agents = items(actionData.softwareAgents ?? actionData.software_agents);
      const reference = action.softwareAgentIndex ?? action.software_agent_index;
      const agent = name(action.softwareAgent ?? action.software_agent) || (typeof reference === 'number' ? name(agents[reference]) : '');
      if (!agent) continue;
      const generationClaim = /^(?:c2pa\.created|c2pa\.edited)$/.test(actName) &&
        /^(?:https?:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\/)?(?:trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia)$/.test(type);
      const level = generationClaim && verified && state === 'trusted' ? 'trusted action claim'
        : generationClaim && verified && state === 'valid' ? 'signed untrusted action claim' : 'unverified clue';
      signals.push(...match(agent, generationClaim ? 'manifest action' : 'manifest tool', level));
    }
  }
  for (const tool of [...items(active.claim_generator_info), active.claim_generator]) {
    signals.push(...match(name(tool), 'manifest tool', 'unverified clue'));
  }
  return {
    signer: name(signature.common_name ?? signature.commonName) || undefined,
    issuer: name(signature.issuer) || undefined,
    signedAt: name(signature.time) || undefined,
    actionTypes: [...actionTypes],
    digitalSourceTypes: [...digitalSourceTypes],
    signals: [...new Map(signals.map(signal => [JSON.stringify(signal), signal])).values()],
  };
}

const metadataLimit = 256 * 1024;
function pngText(tag: string, chunk: Buffer): [string, string] | undefined {
  const end = chunk.indexOf(0);
  if (end < 1 || end > 79) return;
  const key = chunk.toString('latin1', 0, end).toLowerCase();
  if (!['software', 'generator', 'model', 'parameters', 'prompt'].includes(key)) return;
  let value = chunk.subarray(end + 1);
  if (tag === 'zTXt') {
    if (value[0] !== 0) return;
    value = inflateSync(value.subarray(1), { maxOutputLength: metadataLimit });
  } else if (tag === 'iTXt') {
    const compressed = value[0];
    const languageEnd = value.indexOf(0, 2);
    const translatedEnd = languageEnd < 0 ? -1 : value.indexOf(0, languageEnd + 1);
    if (translatedEnd < 0 || compressed > 1 || value[1] !== 0) return;
    value = value.subarray(translatedEnd + 1);
    if (compressed) value = inflateSync(value, { maxOutputLength: metadataLimit });
  }
  return [key, value.toString(tag === 'iTXt' ? 'utf8' : 'latin1')];
}

export async function scanPngGeneratorSignals(filePath: string) {
  const file = await open(filePath, 'r');
  const signals: GeneratorSignal[] = [];
  try {
    const header = Buffer.alloc(8);
    const size = (await file.stat()).size;
    if ((await file.read(header, 0, 8, 0)).bytesRead !== 8 || header.toString('hex') !== '89504e470d0a1a0a') return signals;
    let textChunks = 0;
    for (let offset = 8, inspected = 0; offset + 12 <= size && inspected < 4096 && textChunks < 24; inspected++) {
      if ((await file.read(header, 0, 8, offset)).bytesRead !== 8) break;
      const length = header.readUInt32BE(0);
      const tag = header.toString('ascii', 4);
      const start = offset + 8;
      offset = start + length + 4;
      if (offset > size || tag === 'IEND') break;
      if (!['tEXt', 'zTXt', 'iTXt'].includes(tag) || length > metadataLimit) continue;
      textChunks++;
      const data = Buffer.alloc(length);
      if ((await file.read(data, 0, length, start)).bytesRead !== length) break;
      try {
        const entry = pngText(tag, data);
        if (!entry) continue;
        const [key, value] = entry;
        // Avoid treating words in a generation prompt as provider evidence.
        const fields = key === 'parameters' ? [...value.matchAll(/(?:^|,\s*)Model:\s*([^,\r\n]+)/gim)].map(m => m[1])
          : key === 'prompt' ? Object.values(record(JSON.parse(value))).slice(0, 256).flatMap(node => {
            const inputs = record(record(node).inputs);
            return [inputs.ckpt_name, inputs.unet_name].filter((candidate): candidate is string => typeof candidate === 'string');
          })
          : [value];
        for (const field of fields) signals.push(...match(field.slice(0, 256), 'PNG metadata', 'unverified clue'));
      } catch {
        // A malformed optional chunk does not prevent other chunks from being checked.
      }
    }
    return [...new Map(signals.map(signal => [signal.profile, signal])).values()];
  } finally {
    await file.close();
  }
}

export function summarizeGeneratorSignals(signals: GeneratorSignal[]): string {
  return signals.map(({ profile, source, level }) => profile + ' (' + level + ', ' + source + ')').join(', ');
}
