export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown) => Array.isArray(value) ? value.slice(0, 64) : value == null ? [] : [value];
export const credentialText = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 300) : '';
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].slice(0, 32);

export function safeManifestUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Leave malformed references unlinked. */ }
  return undefined;
}

export function manifestAttribution(manifest: unknown) {
  const claim = record(manifest);
  const authors: string[] = [];
  const identities: string[] = [];
  const softBindings: string[] = [];
  for (const item of list(claim.assertions).map(record)) {
    const label = credentialText(item.label);
    const data = record(item.data);
    if (/^(?:stds\.schema-org\.CreativeWork|(?:c2pa|cawg)\.metadata)(?:[._]\w+)*$/i.test(label)) {
      for (const field of [data.author, data.creator, data['schema:author'], data['schema:creator'], data['dc:creator']]) {
        for (const entry of list(field)) authors.push(credentialText(record(entry).name ?? record(entry)['@value'] ?? entry));
      }
    }
    if (/^cawg\.identity(?:[._]\w+)*$/.test(label)) {
      for (const entry of list(data.verifiedIdentities ?? record(data.credentialSubject).verifiedIdentities).map(record)) {
        const identity = credentialText(entry.displayName ?? entry.name ?? entry.username);
        const provider = credentialText(record(entry.provider).name);
        if (identity) identities.push(provider ? identity + ' (' + provider + ')' : identity);
      }
    }
    if (/^c2pa\.soft-binding(?:[._]\w+)*$/.test(label)) softBindings.push(credentialText(data.alg));
  }
  const tools = list(claim.claim_generator_info).map(record).map(tool => [credentialText(tool.name), credentialText(tool.version)].filter(Boolean).join(' '));
  if (!tools.some(Boolean)) tools.push(credentialText(claim.claim_generator));
  return { authors: unique(authors), tools: unique(tools), identities: unique(identities), softBindings: unique(softBindings) };
}

export function linkedManifestAttribution(store: unknown, active: unknown) {
  const manifests = record(record(store).manifests);
  const origin = record(active);
  const linked: Array<{
    label: string; title: string; relationship: string; signer?: string; issuer?: string;
    attribution: ReturnType<typeof manifestAttribution>; digitalSourceTypes: string[]; signals: string[];
  }> = [];
  const seen = new Set([credentialText(origin.label)]);
  const queue = list(origin.ingredients).map(record);
  while (queue.length && linked.length < 24 && seen.size < 100) {
    const entry = queue.shift()!;
    const label = credentialText(entry.active_manifest ?? entry.activeManifest);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    if (!Object.hasOwn(manifests, label)) continue;
    const manifest = record(manifests[label]);
    const signature = record(manifest.signature_info);
    const actions = list(manifest.assertions).map(record).filter(item => /^c2pa\.actions(?:[._]\w+)*$/.test(credentialText(item.label)))
      .flatMap(item => list(record(item.data).actions).map(record));
    const types = unique(actions.map(action => credentialText(action.digitalSourceType ?? action.digital_source_type)));
    const claims = unique(actions.filter(action => /^(c2pa\.created|c2pa\.edited)$/.test(credentialText(action.action)))
      .map(action => credentialText(record(action.softwareAgent).name ?? action.softwareAgent)));
    linked.push({ label, title: credentialText(entry.title ?? manifest.title), relationship: credentialText(entry.relationship),
      signer: credentialText(signature.common_name ?? signature.commonName) || undefined,
      issuer: credentialText(signature.issuer) || undefined,
      attribution: manifestAttribution(manifest), digitalSourceTypes: types, signals: claims });
    queue.push(...list(manifest.ingredients).map(record));
  }
  return linked;
}

export function credentialRows(value: unknown): Array<[string, string]> {
  const result = record(value);
  const provenance = record(result.provenance);
  const unsigned = record(provenance.unsigned);
  const join = (field: unknown, separator = ', ') => list(field).map(credentialText).filter(Boolean).join(separator);
  const linked = list(provenance.linkedManifests).map(record).map(entry => {
    const claims = record(entry.attribution);
    return [credentialText(entry.title || entry.label), credentialText(entry.relationship), credentialText(entry.signer),
      credentialText(entry.issuer), join(claims.authors), join(claims.tools), join(entry.signals),
      join(entry.digitalSourceTypes)].filter(Boolean).join(' · ');
  });
  const timestamp = [credentialText(provenance.signedAt), credentialText(result.timestampStatus)].filter(Boolean).join(' · ');
  const rows: Array<[string, string]> = [
    ['Manifest source', credentialText(result.origin) || (result.manifestPresent ? (result.embedded ? 'embedded' : 'present') : '')],
    ['Claimed author / creator', join(provenance.authors)],
    ['Certificate signer', credentialText(provenance.signer)],
    ['Certificate issuer', credentialText(provenance.issuer)],
    ['Signing time / timestamp status', timestamp],
    ['Claim generator', join(provenance.tools)],
    ['Generation signals', credentialText(result.generatorSummary)],
    ['Recorded action types', join(provenance.actionTypes)],
    ['Declared digital source type', join(provenance.digitalSourceTypes)],
    ['CAWG identity claims', join(provenance.identities)],
    ['CAWG validation codes', join(result.cawgCodes)],
    ['Linked ingredient manifests (historical claims)', linked.filter(Boolean).join(' | ')],
    ['Soft-binding methods declared', join(provenance.softBindings)],
    ['Unsigned metadata authors', join(unsigned.authors)],
    ['Unsigned metadata software', join(unsigned.software)],
    ['Unsigned metadata source type', join(unsigned.sourceTypes)],
    ['Remote manifest URL', safeManifestUrl(result.remoteManifestUrl) || ''],
    ['Signature', credentialText(result.signatureStatus)],
    ['File binding', credentialText(result.assetBindingStatus)],
    ['Signer trust', credentialText(result.signerTrustStatus)],
    ['Trust policy', credentialText(result.trustPolicy)],
    ['Validation issues', join(result.failure)],
  ];
  return rows.filter(([, text]) => text);
}

