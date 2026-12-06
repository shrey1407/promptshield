import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type ChatRole,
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
 * (log / redact / block). Runs before the handler so a blocked prompt is never sent, and redacts
 * the body in place. Mounted on /v1/embeddings — chat surfaces scan inside ChatService.
 * See docs/08-middleware-pipeline.md.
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

      const slots = textSlots(req.body);
      if (slots.length === 0) return next();

      const principal = res.locals.principal as AuthPrincipal;
      const result = await security.scan(
        slots.map((s) => s.text),
        sec,
        principal.organizationId,
        slots.map((s) => s.role),
      );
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
        makeEvent(
          'security.violation',
          principal.organizationId,
          payload,
          Date.now(),
          payload.correlationId,
        ),
      );

      if (result.decision === 'block') {
        const cats = result.categories.map((c) => c.category).join(', ');
        throw new SecurityBlockedError(`request blocked by security policy (detected: ${cats})`);
      }
      if (result.decision === 'redact' && result.redactedTexts) {
        slots.forEach((slot, i) => {
          const redacted = result.redactedTexts![i];
          if (redacted != null) slot.write(redacted);
        });
        res.locals.redacted = true;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** One scannable string in the body and how to write its redacted form back in place. */
interface TextSlot {
  text: string;
  role?: ChatRole;
  write: (redacted: string) => void;
}

/**
 * Every string a provider could receive: the embeddings `input` (string or array) AND, if present,
 * chat-style `messages`. Collecting both closes the bypass where `{"input":"<secret>","messages":[]}`
 * scanned only the empty messages. Non-string values (multimodal content, token arrays) are skipped
 * and never overwritten.
 */
function textSlots(body: unknown): TextSlot[] {
  const b = body as { messages?: unknown; input?: unknown } | null | undefined;
  const slots: TextSlot[] = [];
  if (Array.isArray(b?.messages)) {
    for (const m of b.messages as Array<{ role?: unknown; content?: unknown } | null>) {
      if (m && typeof m.content === 'string') {
        const role = typeof m.role === 'string' ? (m.role as ChatRole) : undefined;
        slots.push({
          text: m.content,
          role,
          write: (v) => {
            m.content = v;
          },
        });
      }
    }
  }
  if (b && typeof b.input === 'string') {
    slots.push({
      text: b.input,
      write: (v) => {
        b.input = v;
      },
    });
  } else if (b && Array.isArray(b.input)) {
    const items = b.input as unknown[];
    items.forEach((item, i) => {
      if (typeof item === 'string')
        slots.push({
          text: item,
          write: (v) => {
            items[i] = v;
          },
        });
    });
  }
  return slots;
}
