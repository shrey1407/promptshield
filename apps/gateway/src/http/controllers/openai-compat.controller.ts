/**
 * OpenAI-wire-compatible chat endpoint: POST /v1/chat/completions.
 *
 * Lets any OpenAI-SDK client (official SDKs, LangChain, LlamaIndex, curl, etc.) talk to PromptShield
 * by changing only base_url + api key — no PromptShield SDK required. Translates the OpenAI request
 * shape into the gateway's NormalizedChatRequest, runs it through the SAME ChatService pipeline as
 * /v1/chat (auth, rate-limit, security scan, budget, cache, routing, metering), and translates the
 * result back into the OpenAI `chat.completion` / `chat.completion.chunk` envelope.
 *
 * Provider selection (OpenAI clients send only `model`): in priority order —
 *   1. a `provider` field (PromptShield extension),
 *   2. an `X-PromptShield-Provider` header,
 *   3. a `provider/model` slug when the first segment is a known provider (OpenRouter-style),
 *   4. the gateway default provider.
 */
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  type AuthPrincipal,
  type EffectivePolicy,
  type FinishReason,
  type NormalizedChatRequest,
  type ProviderRegistry,
  type RequestContext,
  type TokenUsage,
  InvalidRequestError,
} from '@promptshield/core';
import type { ChatService } from '../../services/chat.service';
import { authorizeChat, flattenContent, headerProvider, resolveTarget } from './compat-shared';

// ── OpenAI request schema (permissive — tolerate fields we don't use) ─────────────
const textPart = z.object({ type: z.literal('text'), text: z.string() });
const contentPart = z.union([textPart, z.object({ type: z.string() }).passthrough()]);
const openaiMessage = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant', 'tool', 'function']),
  content: z.union([z.string(), z.array(contentPart)]).nullable().optional(),
  name: z.string().optional(),
});

const openaiChatSchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(openaiMessage).min(1),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    max_tokens: z.number().int().positive().optional(),
    max_completion_tokens: z.number().int().positive().optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
    stream: z.boolean().optional(),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
    n: z.number().int().positive().optional(),
    user: z.string().optional(),
    // PromptShield extensions:
    provider: z.string().min(1).optional(),
    routing: z
      .object({
        strategy: z.enum(['explicit', 'cheapest', 'fastest', 'fallback', 'balanced']).optional(),
        candidates: z.array(z.object({ provider: z.string(), model: z.string() })).optional(),
      })
      .optional(),
  })
  .passthrough();

type OpenAIChatDto = z.infer<typeof openaiChatSchema>;

/** OpenAI roles → normalized ChatRole (developer≈system, function≈tool). */
const ROLE_MAP: Record<string, 'system' | 'user' | 'assistant' | 'tool'> = {
  system: 'system',
  developer: 'system',
  user: 'user',
  assistant: 'assistant',
  tool: 'tool',
  function: 'tool',
};

/** Core finish reason → OpenAI finish_reason (OpenAI has no 'error'). */
function mapFinish(reason: FinishReason | undefined): string {
  switch (reason) {
    case 'length':
      return 'length';
    case 'tool_calls':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'stop';
  }
}

function toNormalized(dto: OpenAIChatDto, provider: string, model: string): NormalizedChatRequest {
  return {
    provider,
    model,
    messages: dto.messages.map((m) => ({ role: ROLE_MAP[m.role]!, content: flattenContent(m.content) })),
    params: {
      temperature: dto.temperature,
      maxTokens: dto.max_completion_tokens ?? dto.max_tokens,
      topP: dto.top_p,
      stop: typeof dto.stop === 'string' ? [dto.stop] : dto.stop,
      stream: dto.stream,
    },
    routing: dto.routing,
  };
}

function usageDto(usage: TokenUsage) {
  return {
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.totalTokens,
  };
}

export function openaiChatController(chat: ChatService, registry: ProviderRegistry, defaultProvider: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = openaiChatSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InvalidRequestError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      }
      const dto = parsed.data;
      const principal = res.locals.principal as AuthPrincipal;
      const { provider, model } = resolveTarget(
        dto.model,
        dto.provider,
        headerProvider(req.header('x-promptshield-provider')),
        registry,
        defaultProvider,
      );
      authorizeChat(principal, provider);

      const request = toNormalized(dto, provider, model);
      const ctx: RequestContext = {
        correlationId: res.locals.correlationId as string,
        receivedAt: res.locals.receivedAt as number,
        principal,
        request,
        policy: res.locals.policy as EffectivePolicy | undefined,
        flags: {},
      };
      const created = Math.floor(Date.now() / 1000);
      const id = `chatcmpl-${ctx.correlationId}`;

      if (dto.stream) {
        await streamCompletion(chat, ctx, req, res, next, id, created, !!dto.stream_options?.include_usage);
        return;
      }

      const result = await chat.handle(ctx);
      res.status(200).json({
        id,
        object: 'chat.completion',
        created,
        model: ctx.request.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: result.response.message.content },
            logprobs: null,
            finish_reason: mapFinish(result.response.finishReason),
          },
        ],
        usage: usageDto(result.usage),
        // Namespaced PromptShield metadata — OpenAI clients ignore unknown fields.
        promptshield: {
          provider: ctx.request.provider,
          cache_hit: result.cacheHit,
          cost: { amount_micros: result.cost.amountMicros, currency: result.cost.currency },
          latency_ms: result.latencyMs,
          ab_variant: (ctx.request.metadata?.ab_variant as string | undefined) ?? undefined,
        },
      });
    } catch (err) {
      next(err);
    }
  };
}

async function streamCompletion(
  chat: ChatService,
  ctx: RequestContext,
  req: Request,
  res: Response,
  next: NextFunction,
  id: string,
  created: number,
  includeUsage: boolean,
): Promise<void> {
  const abort = new AbortController();
  req.on('close', () => abort.abort());

  const frame = (choices: unknown[], usage?: TokenUsage) => {
    const body: Record<string, unknown> = { id, object: 'chat.completion.chunk', created, model: ctx.request.model, choices };
    if (usage) body.usage = usageDto(usage);
    res.write(`data: ${JSON.stringify(body)}\n\n`);
  };

  try {
    res.status(200);
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders?.();

    // OpenAI opens the stream with a role delta.
    frame([{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);

    let usage: TokenUsage | undefined;
    let finish: FinishReason | undefined;
    for await (const chunk of chat.handleStream(ctx, abort.signal)) {
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) finish = chunk.finishReason;
      if (chunk.delta) frame([{ index: 0, delta: { content: chunk.delta }, finish_reason: null }]);
    }
    // Terminal content frame carrying finish_reason, then (optionally) a usage-only frame.
    frame([{ index: 0, delta: {}, finish_reason: mapFinish(finish) }]);
    if (includeUsage && usage) frame([], usage);
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : 'stream error';
    res.write(`data: ${JSON.stringify({ error: { message, type: 'stream_error' } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }
}
