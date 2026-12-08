import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { credentialText, linkedManifestAttribution, manifestAttribution, record, safeManifestUrl } from './credential-attribution.js';
import { readUnsignedMetadata } from './credential-metadata.js';
import { manifestGeneratorSignals, metadataGeneratorSignals, scanPngGeneratorSignals, summarizeGeneratorSignals } from './generator-provenance.js';

export const credentialsFormats: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  tif: 'image/tiff', tiff: 'image/tiff', dng: 'image/x-adobe-dng', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif', jxl: 'image/jxl', svg: 'image/svg+xml',
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo',
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', pdf: 'application/pdf',
};
const verify = { verifyAfterReading: true, verifyTrust: true, verifyTimestampTrust: true, remoteManifestFetch: false, ocspFetch: false };
const officialPolicy = 'Official C2PA signer and timestamp lists';
const bindings = /^assertion\.(?:dataHash|bmffHash|boxesHash|collectionHash|assetHash)\./;
const offlineLimitations = ['Remote manifests require a local sidecar or provider-specific retrieval.', 'Online certificate revocation was not checked.'];

async function readBundled(name: string) {
  const packaged = path.join(__dirname, '../dist/credentials', name);
  try { return await readFile(packaged, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return readFile(path.join(__dirname, '../public/credentials', name), 'utf8');
  }
}
let bundle: Promise<string[]> | undefined;
function policies() {
  return bundle ??= Promise.all(['C2PA-TRUST-LIST.pem', 'C2PA-TSA-TRUST-LIST.pem', 'legacy-anchors.pem', 'legacy-allowed.pem'].map(readBundled));
}

type StatusEntry = { code?: string; explanation?: string; url?: string };
function entries(value: unknown): StatusEntry[] {
  return Array.isArray(value) ? value.filter(item => typeof item?.code === 'string').slice(0, 512) : [];
}
function validation(store: unknown) {
  const payload = record(store);
  const result = record(record(payload.validation_results).activeManifest);
  return { state: credentialText(payload.validation_state).toLowerCase() || 'unverified',
    success: entries(result.success), failure: entries(result.failure ?? payload.validation_status), informational: entries(result.informational) };
}

export async function validateCredentials(assetPath: string, mimeType: string, sidecarPath?: string, customAnchors?: string) {
  const { Reader, Context } = await import('@contentauth/c2pa-node');
  const [official, tsa, legacy, allowed] = await policies();
  // Context accepts URLs as trust inputs. This workspace accepts certificate PEM only.
  const customPem = customAnchors?.includes('-----BEGIN CERTIFICATE-----') ? customAnchors : undefined;
  const extension = path.extname(assetPath).slice(1).toLowerCase();
  const asset = { path: assetPath, mimeType: credentialsFormats[extension] || mimeType };
  const [unsigned, pngSignals] = await Promise.all([
    readUnsignedMetadata(assetPath, asset.mimeType),
    asset.mimeType === 'image/png' ? scanPngGeneratorSignals(assetPath).catch(() => []) : [],
  ]);
  const metadataSignals = [...pngSignals, ...metadataGeneratorSignals(unsigned.software)];
  const sidecar = sidecarPath ? await readFile(sidecarPath) : undefined;
  const officialContext = new Context({ verify, trust: { trustAnchors: official }, tsaTrust: { trustAnchors: tsa } });
  const read = (context: InstanceType<typeof Context>) => sidecar
    ? Reader.fromManifestDataAndAsset(sidecar, asset, context) : Reader.fromAsset(asset, context);
  let trustPolicy = officialPolicy;
  let trustPolicySha256 = createHash('sha256').update(official).update(tsa).digest('hex');
  const emptyProvenance = {
    ...manifestGeneratorSignals(undefined, '', []), ...manifestAttribution(undefined), linkedManifests: [], unsigned, signals: metadataSignals,
  };
  const missing = (state: 'no_manifest' | 'remote_unavailable' | 'unsupported' | 'read_error', summary: string, remoteManifestUrl?: string) => ({
    state, summary, remoteManifestUrl, network: 'offline', manifestPresent: false,
    signatureStatus: 'missing' as const, assetBindingStatus: 'missing' as const, signerTrustStatus: 'unknown' as const,
    timestampStatus: 'missing' as const, trustPolicy, trustPolicySha256, limitations: [...offlineLimitations],
    provenance: emptyProvenance, generatorSummary: summarizeGeneratorSignals(metadataSignals),
    success: [] as string[], failure: [] as string[], informational: [] as string[],
  });
  let reader;
  try {
    reader = await read(officialContext);
  } catch (error) {
    if (sidecar) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/remote.?manifest|manifest.*(?:remote|url)/i.test(message)) {
      const reference = unsigned.remoteManifestUrl || safeManifestUrl(message.match(/https?:\/\/[^\s"'<>]+/i)?.[0]);
      return missing('remote_unavailable', 'This file points to a remote manifest. Import its .c2pa sidecar to validate the original.', reference);
    }
    if (/unsupported|not supported/i.test(message)) return missing('unsupported', 'The installed C2PA reader does not support this file format.');
    return missing('read_error', 'The C2PA reader could not parse this file.');
  }
  if (!reader) return unsigned.remoteManifestUrl
    ? missing('remote_unavailable', 'File metadata contains a remote manifest reference. Import its .c2pa sidecar to validate the original.', unsigned.remoteManifestUrl)
    : missing('no_manifest', 'No embedded Content Credentials found in this copy.');

  let manifest = reader.json();
  let status = validation(manifest);
  if (status.state !== 'trusted' && status.failure.some(entry => entry.code === 'signingCredential.untrusted')) {
    const alternatives = [
      ...(customPem ? [{ name: 'Custom PEM trust anchors', roots: customPem, allowedList: undefined, tsa }] : []),
      { name: 'Legacy Content Authenticity Initiative trust list', roots: legacy, allowedList: allowed, tsa: undefined },
    ];
    for (const policy of alternatives) {
      try {
        const candidate = await read(new Context({
          verify, trust: { trustAnchors: policy.roots, ...(policy.allowedList ? { allowedList: policy.allowedList } : {}) },
          ...(policy.tsa ? { tsaTrust: { trustAnchors: policy.tsa } } : {}),
        }));
        if (candidate && validation(candidate.json()).state === 'trusted') {
          reader = candidate;
          manifest = candidate.json();
          status = validation(manifest);
          trustPolicy = policy.name;
          trustPolicySha256 = createHash('sha256').update(policy.roots).update(policy.allowedList || '').update(policy.tsa || '').digest('hex');
          break;
        }
      } catch { /* Preserve the official validation result if another trust policy cannot be evaluated. */ }
    }
  }
  const { state } = status;
  const success = status.success.map(item => item.code!);
  const failure = status.failure.map(item => item.code!);
  const informational = status.informational.map(item => item.code!);
  const signatureStatus = failure.some(code => /^claimSignature\.(?:mismatch|missing|invalid)/.test(code)) ? 'invalid' as const
    : success.includes('claimSignature.validated') ? 'validated' as const : 'unverified' as const;
  const assetBindingStatus = failure.some(code => bindings.test(code) && /\.(?:mismatch|missing)$/.test(code)) ? 'mismatch' as const
    : success.some(code => bindings.test(code) && code.endsWith('.match')) ? 'matched' as const : 'unverified' as const;
  const signerTrustStatus = state === 'trusted' || success.includes('signingCredential.trusted') ? 'trusted' as const
    : state === 'invalid' ? 'invalid' as const : failure.includes('signingCredential.untrusted') || state === 'valid' ? 'untrusted' as const : 'unknown' as const;
  const timestampStatus = success.includes('timeStamp.trusted') ? 'trusted' as const
    : success.includes('timeStamp.validated') ? 'validated' as const
    : failure.some(code => code.startsWith('timeStamp.')) ? 'invalid' as const : 'missing' as const;
  const summary = state === 'trusted' ? 'Credentials validated under the selected trust policy.'
    : state === 'valid' ? 'Signature and credential checks passed. The signer is outside the configured trust lists.'
    : assetBindingStatus === 'mismatch' ? 'A manifest was found, but its binding does not match this file.'
    : failure.includes('signingCredential.expired') ? 'A manifest was found. The signing certificate did not pass its validity-period check.'
    : state === 'invalid' ? 'A manifest was found. Credential validation failed.'
    : 'Credentials were found. The validator could not establish their validity.';
  const active = reader.getActive();
  const manifestProvenance = manifestGeneratorSignals(active, state, success);
  const provenance = { ...manifestProvenance, ...manifestAttribution(active),
    linkedManifests: linkedManifestAttribution(manifest, active), unsigned, signals: [...manifestProvenance.signals, ...metadataSignals] };
  const cawgCodes = [...success, ...failure, ...informational].filter(code => /^(?:cawg|identity)\./.test(code));
  return {
    provenance, generatorSummary: summarizeGeneratorSignals(provenance.signals), cawgCodes,
    state, manifestPresent: true, signatureStatus, assetBindingStatus, signerTrustStatus, timestampStatus, trustPolicy,
    trustPolicySha256, limitations: offlineLimitations, network: 'offline', summary,
    origin: sidecar ? 'sidecar' : reader.isEmbedded() ? 'embedded' : 'external',
    embedded: reader.isEmbedded(), success, failure, informational, manifest,
  };
}

