import type { Task } from './contracts.js';

export function credentialBadge(task?: Task): { label: string; tone: 'green' | 'amber' | 'rose' | 'slate' } {
  if (!task) return { label: 'Pending', tone: 'slate' };
  switch (task.observation?.metadata?.state) {
    case 'trusted': return { label: 'Trusted signer', tone: 'green' };
    case 'valid': return { label: 'Valid, signer untrusted', tone: 'amber' };
    case 'invalid': return { label: 'Invalid manifest', tone: 'rose' };
    case 'no_manifest': return { label: 'No embedded credentials', tone: 'slate' };
    case 'remote_unavailable': return { label: 'Remote credentials unavailable', tone: 'amber' };
    case 'unsupported': return { label: 'Format unsupported', tone: 'amber' };
    case 'read_error': return { label: 'Reader error', tone: 'rose' };
  }
  const label = task.state === 'completed' ? 'Review validation details' : task.state[0].toUpperCase() + task.state.slice(1);
  return { label, tone: 'slate' };
}
