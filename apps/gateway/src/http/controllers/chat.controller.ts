import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type EffectivePolicy,
  type RequestContext,
  costToDecimal,
  ForbiddenError,
  InvalidRequestError,
} from '@promptshield/core';
import type { ChatService } from '../../services/chat.service';
import type { TemplateService } from '../../services/template.service';
import { chatRequestSchema, toNormalizedChatRequest } from '../dto';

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
      const request = toNormalizedChatRequest(parsed.data, defaultProvider);

      // Phase 6: render a versioned prompt template + assign an A/B variant (sticky per user).
      let abVariant: string | undefined;
      if (parsed.data.prompt_template) {
        const pt = parsed.data.prompt_template;
        const rendered = await templates.render(
          principal.organizationId,
          pt.id,
          pt.variables ?? {},
          `${principal.userId}:${pt.id}`,
        );
        request.messages = rendered.messages;
        abVariant = rendered.variantLabel;
        request.metadata = { ...request.metadata, prompt_template: pt.id, ab_variant: abVariant };
      }
      if (request.messages.length === 0) {
        throw new InvalidRequestError('messages or prompt_template is required');
      }
      authorize(principal, request.provider);

      const ctx: RequestContext = {
        correlationId: res.locals.correlationId as string,
        receivedAt: res.locals.receivedAt as number,
        principal,
        request,
        policy: res.locals.policy as EffectivePolicy | undefined,
        flags: {},
      };

      if (request.params?.stream) {
        await streamResponse(chat, ctx, req, res, next);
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

async function streamResponse(
  chat: ChatService,
  ctx: RequestContext,
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const abort = new AbortController();
  req.on('close', () => abort.abort());

  try {
    res.status(200);
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    res.setHeader('x-accel-buffering', 'no'); // don't let proxies buffer SSE
    res.flushHeaders?.();

    for await (const chunk of chat.handleStream(ctx, abort.signal)) {
      const payload: Record<string, unknown> = { delta: chunk.delta };
      if (chunk.finishReason) payload.finish_reason = chunk.finishReason;
      if (chunk.usage) payload.usage = usageDto(chunk.usage);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      next(err);
      return;
    }
    // Stream already open — surface the error as an SSE event and close.
    const message = err instanceof Error ? err.message : 'stream error';
    res.write(`event: error\ndata: ${JSON.stringify({ error: { message } })}\n\n`);
    res.end();
  }
}

function usageDto(usage: { promptTokens: number; completionTokens: number; totalTokens: number; estimated?: boolean }) {
  return {
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.totalTokens,
    estimated: usage.estimated ?? false,
  };
}

function authorize(principal: AuthPrincipal, provider: string): void {
  if (!principal.scopes.includes('chat')) {
    throw new ForbiddenError("api key lacks 'chat' scope");
  }
  if (principal.allowedProviders && !principal.allowedProviders.includes(provider)) {
    throw new ForbiddenError(`api key is not allowed to use provider '${provider}'`);
  }
}
