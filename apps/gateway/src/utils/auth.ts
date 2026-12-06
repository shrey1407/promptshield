/**
 * Password hashing (scrypt) + HS256 JWT signing — dependency-free (node:crypto). The signer
 * mirrors JwtAuthStrategy's verifier so a token issued here validates there. Used for dashboard
 * login: verify a user's password, then mint a short-lived session JWT.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Async scrypt runs on libuv's threadpool. The sync variant blocked the event loop (~30 ms per
// login), so a burst of login attempts stalled every in-flight request.
const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

/** Hash a password as "scrypt:<saltHex>:<hashHex>". */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 32)).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

/** Constant-time verify against a "scrypt:salt:hash" string. */
export async function verifyPassword(password: string, stored?: string | null): Promise<boolean> {
  if (!stored) return false;
  const [scheme, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const computed = await scryptAsync(password, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

const b64url = (obj: unknown): string => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** Sign an HS256 JWT. `ttlSeconds` sets `exp`. Claims match JwtAuthStrategy (org/sub/role/…). */
export function signJwt(
  claims: Record<string, unknown>,
  secret: string,
  ttlSeconds: number,
  nowMs: number,
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ ...claims, iat, exp: iat + ttlSeconds });
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}
