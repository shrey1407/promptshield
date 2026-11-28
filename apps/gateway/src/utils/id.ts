import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { API_KEY_PREFIX } from '@promptshield/shared';

/** Prefixed, sortable-ish correlation/request id. */
export const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`;

export const correlationId = (): string => newId('req');

/** sha-256 hex — used to store API keys as hashes, never raw. */
export const sha256 = (input: string): string => createHash('sha256').update(input).digest('hex');

/** Generate a new API key secret + its prefix + hash. Secret is shown to the user once. */
export function generateApiKey(): { secret: string; prefix: string; hash: string } {
  const secret = `${API_KEY_PREFIX}${randomBytes(24).toString('hex')}`;
  return { secret, prefix: secret.slice(0, 12), hash: sha256(secret) };
}
