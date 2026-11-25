import { readFile } from 'node:fs/promises';
import { manifestGeneratorSignals, scanPngGeneratorSignals, summarizeGeneratorSignals } from './generator-provenance.js';

export async function validateCredentials(assetPath: string, mimeType: string, sidecarPath?: string, trustAnchors?: string) {
  const { Reader, Context } = await import('@contentauth/c2pa-node');
  const context = new Context({ verify: { verifyAfterReading: true, verifyTrust: true, verifyTimestampTrust: true, remoteManifestFetch: false, ocspFetch: false },
    ...(trustAnchors ? { trust: { trustAnchors } } : {}) });
  const asset = { path: assetPath, mimeType };
  const trustPolicy = trustAnchors ? 'Custom PEM trust anchors' : 'SDK default trust policy';
  const offlineLimitations = [
    'Offline validation: remote manifest URLs are not fetched automatically.',
    'Online OCSP/CRL revocation status is not checked offline.',
  ];
  const pngSignals = mimeType === 'image/png' ? await scanPngGeneratorSignals(assetPath) : [];
  const missing = (state: 'no_manifest' | 'remote_unavailable' | 'unsupported' | 'read_error', summary: string) => ({
    state, network: 'offline', summary,
    manifestPresent: false,
    signatureStatus: 'missing' as const,
    assetBindingStatus: 'missing' as const,
    signerTrustStatus: 'unknown' as const,
    trustPolicy,
    limitations: [summary, ...offlineLimitations],
    provenance: { signals: pngSignals, digitalSourceTypes: [] as string[], actionTypes: [] as string[] },
    generatorSummary: summarizeGeneratorSignals(pngSignals), success: [] as string[], failure: [] as string[], informational: [] as string[],
  });
  const reader = await (sidecarPath
    ? Reader.fromManifestDataAndAsset(await readFile(sidecarPath), asset, context)
    : Reader.fromAsset(asset, context).catch((error: unknown) => {
      const code = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
      if (/RemoteManifest|Remote.*Url|Manifest.*Remote/i.test(code)) return missing('remote_unavailable', 'A remote credential reference was found. Supply the manifest as a sidecar to validate offline.');
      if (/UnsupportedType|UnsupportedFormat|Unsupported/i.test(code)) return missing('unsupported', 'The C2PA reader did not support this file format.');
      return missing('read_error', 'The C2PA reader could not inspect this file.');
    }));
  if (!reader) return missing('no_manifest', 'No embedded Content Credentials were found.');
  if (!('json' in reader)) return reader;
  const manifest = reader.json();
  const details = manifest as unknown as Record<string, unknown>;
  const results = details.validation_results as { activeManifest?: { success?: Array<{ code: string }>; failure?: Array<{ code: string }>; informational?: Array<{ code: string }> } } | undefined;
  const success = results?.activeManifest?.success?.map(item => item.code) || [];
  const failure = results?.activeManifest?.failure?.map(item => item.code) || [];
  const state = String(details.validation_state || 'unknown').toLowerCase();
  const signatureStatus = success.includes('claimSignature.validated') ? 'validated' as const
    : failure.some(c => /^claimSignature\./.test(c)) ? 'invalid' as const : 'unverified' as const;
  const assetBindingStatus = success.some(c => /^assertion\.(?:dataHash|bmffHash|boxesHash|collectionHash)\.match$/.test(c)) ? 'matched' as const
    : failure.some(c => /^assertion\.(?:dataHash|bmffHash|boxesHash|collectionHash)\.mismatch$/.test(c)) ? 'mismatch' as const : 'unverified' as const;
  const signerTrustStatus = state === 'trusted' ? 'trusted' as const
    : state === 'valid' ? 'untrusted' as const
    : state === 'invalid' ? 'invalid' as const : 'unknown' as const;
  const summary = state === 'trusted' ? 'Credentials are valid under the configured trust policy.'
    : state === 'valid' ? 'Credentials are valid. A trusted signer has not been established.'
    : state === 'invalid' ? 'Credential validation reported an invalid manifest.'
    : 'Credentials were found. Review the validation details and limitations.';
  const manifestProvenance = manifestGeneratorSignals(reader.getActive(), state, success);
  const provenance = { ...manifestProvenance, signals: [...manifestProvenance.signals, ...pngSignals] };
  const generatorSummary = summarizeGeneratorSignals(provenance.signals);
  const limitations = [
    ...offlineLimitations,
    ...(state === 'valid' ? ['Signer certificate is not in the configured trust list (valid signature, untrusted signer).'] : []),
    ...(state === 'invalid' ? ['Manifest failed cryptographic or binding validation; treat all claims as invalid.'] : []),
  ];
  return {
    provenance, generatorSummary, informational: results?.activeManifest?.informational?.map(item => item.code) || [],
    state, manifestPresent: true, signatureStatus, assetBindingStatus, signerTrustStatus, trustPolicy, limitations,
    network: 'offline', summary, embedded: reader.isEmbedded(), success, failure, manifest,
  };
}
