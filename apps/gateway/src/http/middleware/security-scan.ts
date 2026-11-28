import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type EffectivePolicy,
  type EventBus,
  type SecurityAction,
  type SecurityViolationPayload,
  makeEvent,
  SecurityBlockedError,
} from '@promptshield/core';
import type { SecurityService } from '../../services/security.service';

/**
 * Stage 6: scan request text with the configured detectors and apply the policy action
 * (log / redact / block). Runs before cache lookup so a blocked prompt is never served, and
 * redaction happens before the cache key is computed. See docs/08-middleware-pipeline.md.
 */
export function securityScan(
  security: SecurityService,
  events: EventBus,
  defaultProvider: string,
  storeSample = true,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const policy = res.locals.policy as EffectivePolicy | undefined;
      const sec = policy?.security;
      if (!sec || !sec.enabled) return next();

      const extracted = extractTexts(req.body);
      if (extracted.texts.length === 0) return next();

      const principal = res.locals.principal as AuthPrincipal;
      const result = await security.scan(extracted.texts, sec, principal.organizationId);
      if (result.clean) return next();

      const payload: SecurityViolationPayload = {
        correlationId: res.locals.correlationId as string,
        organizationId: principal.organizationId,
        projectId: principal.projectId,
        apiKeyId: principal.apiKeyId,
        userId: principal.userId,
        provider: (req.body?.provider as string) ?? defaultProvider,
        model: (req.body?.model as string) ?? 'unknown',
        action: result.decision as SecurityAction,
        severity: result.severity,
        categories: result.categories,
        sample: storeSample ? result.sample : undefined,
        fusedScore: result.fusedScore,
        topCategory: result.topCategory,
      };
      await events.publish(
        makeEvent('security.violation', principal.organizationId, payload, Date.now(), payload.correlationId),
      );

      if (result.decision === 'block') {
        const cats = result.categories.map((c) => c.category).join(', ');
        throw new SecurityBlockedError(`request blocked by security policy (detected: ${cats})`);
      }
      if (result.decision === 'redact' && result.redactedTexts) {
        extracted.writeBack(req.body, result.redactedTexts);
        res.locals.redacted = true;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

interface Extracted {
  texts: string[];
  writeBack: (body: unknown, redacted: string[]) => void;
}

function extractTexts(body: unknown): Extracted {
  const b = body as { messages?: Array<{ content?: unknown }>; input?: string | string[] };
  if (Array.isArray(b?.messages)) {
    const isString = b.messages.map((m) => typeof m?.content === 'string');
    return {
      texts: b.messages.map((m, i) => (isString[i] ? (m.content as string) : '')),
      writeBack: (target, redacted) => {
        const t = target as { messages: Array<{ content?: unknown }> };
        redacted.forEach((text, i) => {
          // Only write back messages whose original content was a string — never clobber a
          // non-string (e.g. multimodal array) message to '' just because another message redacted.
          if (isString[i] && t.messages[i]) t.messages[i]!.content = text;
        });
      },
    };
  }
  if (b?.input !== undefined) {
    const arr = Array.isArray(b.input) ? b.input : [b.input];
    return {
      texts: arr,
      writeBack: (target, redacted) => {
        const t = target as { input: string | string[] };
        t.input = Array.isArray(t.input) ? redacted : (redacted[0] ?? '');
      },
    };
  }
  return { texts: [], writeBack: () => undefined };
}
