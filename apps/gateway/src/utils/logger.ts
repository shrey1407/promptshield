/**
 * Structured logger (pino) with secret/PII redaction. Every hot-path log carries a
 * correlationId via child bindings. See docs/17-production-readiness.md §obs.
 */
import pino from 'pino';
import type { Logger } from '@promptshield/core';

export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: {
      paths: [
        'apiKey',
        'credential',
        'credential.apiKey',
        'authorization',
        'headers.authorization',
        '*.apiKey',
        '*.authorization',
      ],
      censor: '[redacted]',
    },
    base: { service: 'gateway' },
  }) as unknown as Logger;
}
