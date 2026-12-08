import { createHash, randomBytes } from 'node:crypto';
import type { MeetingBridgeService } from './meeting-bridge.js';
import type { Workspace } from './store.js';

export const MEETING_TOKEN_SECRET_KEY = 'meeting_bridge_token';

/** Computes the SHA-256 digest of a plaintext meeting bridge token. */
export function hashMeetingToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

/** Returns true if an encrypted meeting bridge token is stored in the workspace. */
export function hasMeetingToken(store: Pick<Workspace, 'secret'>): boolean {
  const encrypted = store.secret(MEETING_TOKEN_SECRET_KEY);
  return Boolean(encrypted && encrypted.length > 0);
}

/** Loads and decrypts the stored meeting bridge token, returning its SHA-256 hash or null. */
export function loadMeetingTokenHash(
  store: Pick<Workspace, 'secret'>,
  decryptFn: (buf: Buffer) => string,
): Buffer | null {
  const encrypted = store.secret(MEETING_TOKEN_SECRET_KEY);
  if (!encrypted || encrypted.length === 0) {
    return null;
  }
  try {
    const plaintext = decryptFn(encrypted).trim();
    if (!plaintext) return null;
    return hashMeetingToken(plaintext);
  } catch {
    return null;
  }
}

/**
 * Generates a new >= 32-byte random base64url token, stores its encrypted form,
 * updates any running bridge with its SHA-256 hash, and returns the plaintext token once.
 */
export function rotateBridgeToken(
  store: Pick<Workspace, 'saveSecret'>,
  encryptFn: (text: string) => Buffer,
  bridge?: Pick<MeetingBridgeService, 'rotateToken'>,
): string {
  const token = randomBytes(32).toString('base64url');
  const encrypted = encryptFn(token);
  store.saveSecret(MEETING_TOKEN_SECRET_KEY, encrypted);
  bridge?.rotateToken(hashMeetingToken(token));
  return token;
}

/** Deletes the stored meeting bridge token and stops any running bridge instance. */
export async function revokeBridgeToken(
  store: Pick<Workspace, 'saveSecret'> & { deleteSecret?: (provider: string) => void },
  bridge?: Pick<MeetingBridgeService, 'stop'>,
): Promise<void> {
  if (typeof store.deleteSecret === 'function') {
    store.deleteSecret(MEETING_TOKEN_SECRET_KEY);
  } else {
    store.saveSecret(MEETING_TOKEN_SECRET_KEY, Buffer.alloc(0));
  }
  if (bridge) {
    await bridge.stop();
  }
}
