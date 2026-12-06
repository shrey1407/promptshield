import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type EffectivePolicy,
  type RequestContext,
  costToDecimal,
  InvalidRequestError,
} from '@promptshield/core';
import type { ChatService } from '../../services/chat.service';
import type { TemplateService } from '../../services/template.service';
import { chatRequestSchema, toNormalizedChatRequest } from '../dto';
import { authorizeChat, openChatStream, startSse } from './compat-shared';

/** The calling app's own end-user id (`metadata.user`), if it sent one. */
function endUserId(metadata: Record<string, unknown> | undefined): string | undefined {
  const user = metadata?.user;
  return typeof user === 'string' && user.trim() ? user.trim() : undefined;
}

/** POST /v1/chat — the primary data-plane endpoint (non-streaming + SSE streaming). */
export function chatController(
  chat: ChatService,
  templates: TemplateService,
  defaultProvider: string,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = chatRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }

      const principal = res.locals.principal as AuthPrincipal;
      authorizeChat(principal);
      const request = toNormalizedChatRequest(parsed.data, defaultProvider);

      // Phase 6: render a versioned prompt template + assign an A/B variant. Sticky per end user
      // (metadata.user) — the key's owner is the same for every caller, so it can't be the key.
      let abVariant: string | undefined;
      if (parsed.data.prompt_template) {
        const pt = parsed.data.prompt_template;
        const rendered = await templates.render(
          principal.organizationId,
          pt.id,
          pt.variables ?? {},
          endUserId(parsed.data.metadata),
        );
        request.messages = rendered.messages;
        abVariant = rendered.variantLabel;
        request.metadata = { ...request.metadata, prompt_template: pt.id, ab_variant: abVariant };
      }
      if (request.messages.length === 0) {
        throw new InvalidRequestError('messages or prompt_template is required');
      }

      const ctx: RequestContext = {
        correlationId: res.locals.correlationId as string,
        receivedAt: res.locals.receivedAt as number,
        principal,
        request,
        policy: res.locals.policy as EffectivePolicy | undefined,
        flags: {},
      };

      if (request.params?.stream) {
        await streamResponse(chat, ctx, res);
        return;
      }

      const result = await chat.handle(ctx);
      res.status(200).json({
        id: ctx.correlationId,
        provider: request.provider,
        model: request.model,
        message: result.response.message,
        usage: usageDto(result.usage),
        cost: { amount: costToDecimal(result.cost), currency: result.cost.currency },
        cache: { hit: result.cacheHit },
        finish_reason: result.response.finishReason,
        latency_ms: result.latencyMs,
        ...(abVariant ? { ab_variant: abVariant } : {}),
      });
    } catch (err) {
      next(err);
    }
  };
}

/** Pre-first-token failures reject from openChatStream (→ the caller's next(err), real status). */
async function streamResponse(
  chat: ChatService,
  ctx: RequestContext,
  res: Response,
): Promise<void> {
  const stream = await openChatStream(chat, ctx, res);
  startSse(res);
  try {
    for await (const chunk of stream) {
      const payload: Record<string, unknown> = { delta: chunk.delta };
      if (chunk.finishReason) payload.finish_reason = chunk.finishReason;
      if (chunk.usage) payload.usage = usageDto(chunk.usage);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    // Stream already open (a mid-stream failure) — surface the error as an SSE event and close.
    const message = err instanceof Error ? err.message : 'stream error';
    res.write(`event: error\ndata: ${JSON.stringify({ error: { message } })}\n\n`);
    res.end();
  }
}

function usageDto(usage: {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated?: boolean;
}) {
  return {
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.totalTokens,
    estimated: usage.estimated ?? false,
  };
}
