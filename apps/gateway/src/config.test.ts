import { describe, expect, it } from 'vitest';
import { DEFAULT_ADMIN_PASSWORD, isStrongSecret, loadConfig } from './config';

const STRONG = 'b1946ac92492d2347c6235b4d2611184b1946ac92492d2347c6235b4d2611184'; // 64 hex chars

describe('JWT_SECRET validation', () => {
  it('is optional — unset means an ephemeral random secret is generated at boot', () => {
    expect(loadConfig({}).JWT_SECRET).toBeUndefined();
  });

  it('treats an empty value (as copied from .env.example) as unset', () => {
    expect(loadConfig({ JWT_SECRET: '' }).JWT_SECRET).toBeUndefined();
  });

  it('accepts a long random secret', () => {
    expect(loadConfig({ JWT_SECRET: STRONG }).JWT_SECRET).toBe(STRONG);
  });

  it.each([
    'change-me',
    'short-secret',
    'promptshield-dev-secret-change-me', // the old hard-coded fallback (33 chars)
    'your-jwt-secret-goes-here-0123456789abcdef',
  ])('refuses to boot with a weak or placeholder secret: %s', (secret) => {
    expect(isStrongSecret(secret)).toBe(false);
    expect(() => loadConfig({ JWT_SECRET: secret })).toThrow(/JWT_SECRET/);
  });
});

describe('dashboard admin password', () => {
  it('defaults to the dev password outside production', () => {
    expect(loadConfig({}).DASHBOARD_ADMIN_PASSWORD).toBe(DEFAULT_ADMIN_PASSWORD);
    expect(loadConfig({ DASHBOARD_ADMIN_PASSWORD: '' }).DASHBOARD_ADMIN_PASSWORD).toBe(
      DEFAULT_ADMIN_PASSWORD,
    );
  });

  it.each([{}, { DASHBOARD_ADMIN_PASSWORD: 'admin' }, { DASHBOARD_ADMIN_PASSWORD: 'short' }])(
    'refuses a default or weak password when NODE_ENV=production: %o',
    (env) => {
      expect(() => loadConfig({ NODE_ENV: 'production', ...env })).toThrow(
        /DASHBOARD_ADMIN_PASSWORD/,
      );
    },
  );

  it('accepts a real password in production', () => {
    const c = loadConfig({
      NODE_ENV: 'production',
      DASHBOARD_ADMIN_PASSWORD: 'correct horse battery',
    });
    expect(c.DASHBOARD_ADMIN_PASSWORD).toBe('correct horse battery');
  });

  it('does not require the admin password on worker processes (they never serve login)', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', ROLE: 'worker' })).not.toThrow();
  });
});
