import { describe, expect, it } from 'vitest';
import { parseTrustProxy } from './app';

describe('parseTrustProxy (TRUST_PROXY → Express "trust proxy")', () => {
  it.each([
    ['false', false],
    ['', false],
    ['FALSE', false],
    ['true', true],
    ['1', 1],
    ['2', 2],
    ['loopback, 10.0.0.0/8', 'loopback, 10.0.0.0/8'],
  ] as const)('%j → %j', (raw, expected) => {
    expect(parseTrustProxy(raw)).toBe(expected);
  });
});
