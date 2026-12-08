import { useState } from 'react';
import { credentialRows, record, safeManifestUrl } from './credential-attribution';
import { credentialStateBadge } from './credential-badge';
import './credential-details.css';

export function CredentialDetails({ value }: { value: unknown }) {
  const [copyStatus, setCopyStatus] = useState('');
  if (!value) return null;

  const result = record(value);
  const provenance = record(result.provenance);
  const url = safeManifestUrl(result.remoteManifestUrl);
  const badge = credentialStateBadge(result.state);
  const rows = credentialRows(value);
  const names = (input: unknown) => Array.isArray(input) ? input.filter(item => typeof item === 'string' && item.trim()).join(', ') : '';
  const signer = typeof provenance.signer === 'string' ? provenance.signer : '';
  const author = names(provenance.authors);
  const generator = typeof result.generatorSummary === 'string' ? result.generatorSummary : '';
  const signature = result.signatureStatus === 'validated' ? 'Validated'
    : result.signatureStatus === 'invalid' ? 'Invalid' : result.signatureStatus === 'missing' ? 'Not present' : 'Not established';
  const binding = result.assetBindingStatus === 'matched' ? 'Matches file'
    : result.assetBindingStatus === 'mismatch' ? 'Does not match' : result.assetBindingStatus === 'missing' ? 'Not present' : 'Not established';
  const trust = result.signerTrustStatus === 'trusted' ? 'Trusted by selected policy'
    : result.signerTrustStatus === 'untrusted' ? 'Outside selected trust lists' : result.signerTrustStatus === 'invalid' ? 'Validation failed' : 'Not established';
  const hasChecks = typeof result.signatureStatus === 'string' || typeof result.assetBindingStatus === 'string' || typeof result.signerTrustStatus === 'string';

  return <div className="credential-details kd-credentials">
    <span className={'qa-pill tone-' + badge.tone}>{badge.label}</span>
    {(signer || author || generator) && <div className="kd-credentials-summary">
      {generator && <div><span>Recorded generation information</span><strong>{generator}</strong></div>}
      {signer && <div><span>Certificate signer</span><strong>{signer}</strong></div>}
      {author && <div><span>Claimed creator</span><strong>{author}</strong></div>}
    </div>}
    {hasChecks && <dl className="kd-credentials-checks">
      <div><dt>Signature</dt><dd>{signature}</dd></div>
      <div><dt>File binding</dt><dd>{binding}</dd></div>
      <div><dt>Signer trust</dt><dd>{trust}</dd></div>
    </dl>}
    {result.signerTrustStatus === 'untrusted' && <p className="kd-credentials-explanation">The signature can be checked, but the signer is outside the selected trust lists. Signer and creator names are claims from the credential.</p>}
    {rows.length > 0 && <details className="kd-credentials-more">
      <summary>Show credential details</summary>
      <dl className="kd-credentials-rows">{rows.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      {Array.isArray(result.limitations) && result.limitations.length > 0 && <div className="kd-credentials-limits">
        <strong>Validation limits</strong>
        <ul>{result.limitations.filter((item): item is string => typeof item === 'string').map(item => <li key={item}>{item}</li>)}</ul>
      </div>}
      {url && <div className="actions">
        <button type="button" className="secondary small" onClick={() => {
          void navigator.clipboard.writeText(url).then(() => setCopyStatus('Manifest URL copied.'), () => setCopyStatus('Copy the manifest URL shown above.'));
        }}>Copy remote manifest URL</button>
        {copyStatus && <span role="status">{copyStatus}</span>}
      </div>}
    </details>}
  </div>;
}
