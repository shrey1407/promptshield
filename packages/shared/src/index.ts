/**
 * Cross-cutting constants shared by gateway, SDK, and dashboard.
 * Kept dependency-free so any package (and the browser) can import it.
 */
export const PROMPTSHIELD_VERSION = '0.1.0';

export const HEADER_CORRELATION_ID = 'x-promptshield-correlation-id';
export const HEADER_RATELIMIT_LIMIT = 'x-ratelimit-limit';
export const HEADER_RATELIMIT_REMAINING = 'x-ratelimit-remaining';
export const HEADER_RATELIMIT_RESET = 'x-ratelimit-reset';

export const API_KEY_PREFIX = 'psk_';
