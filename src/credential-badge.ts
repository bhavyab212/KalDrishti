import type { Task } from './contracts.js';

export function credentialStateBadge(state: unknown, fallback = 'Pending'): { label: string; tone: 'green' | 'amber' | 'rose' | 'slate' } {
  switch (state) {
    case 'trusted': return { label: 'Trusted signer', tone: 'green' };
    case 'valid': return { label: 'Valid, signer untrusted', tone: 'amber' };
    case 'invalid': return { label: 'Manifest validation failed', tone: 'rose' };
    case 'unverified': return { label: 'Manifest found, validation incomplete', tone: 'amber' };
    case 'no_manifest': return { label: 'No embedded credentials', tone: 'slate' };
    case 'remote_unavailable': return { label: 'Remote credentials unavailable', tone: 'amber' };
    case 'unsupported': return { label: 'Format unsupported', tone: 'amber' };
    case 'read_error': return { label: 'Reader error', tone: 'rose' };
  }
  return { label: fallback, tone: 'slate' };
}

export function credentialBadge(task?: Task) {
  const fallback = !task ? 'Pending' : task.state === 'completed' ? 'Review validation details'
    : task.state[0].toUpperCase() + task.state.slice(1);
  return credentialStateBadge(task?.observation?.metadata?.state, fallback);
}
