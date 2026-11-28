/**
 * Anthropic-wire-compatible endpoint: POST /v1/messages.
 *
 * Lets any Anthropic-SDK client talk to PromptShield by changing base_url + key. Translates the
 * Anthropic Messages request into the gateway's NormalizedChatRequest, runs the SAME ChatService
 * pipeline as /v1/chat (auth, rate-limit, security scan, budget, cache, routing, metering), and
 * translates the result back into Anthropic's `message` response / streaming-event envelope.
 *
 * Provider selection (Anthropic clients send only `model`): `provider` field → X-PromptShield-Provider
 * header → `provider/model` slug (first segment a known provider) → default. See compat-shared.ts.
 *
 * Streaming emits Anthropic's named SSE events (message_start → content_block_start →
 * content_block_delta* → content_block_stop → message_delta → message_stop). Note: `input_tokens` is
 * unknown when message_start is sent (the provider reports usage at the end), so it's 0 there and the
 * real counts arrive in message_delta.usage.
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

const textBlock = z.object({ type: z.literal('text'), text: z.string() });
const contentBlock = z.union([textBlock, z.object({ type: z.string() }).passthrough()]);
const anthropicMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.union([z.string(), z.array(contentBlock)]),
});

const anthropicSchema = z
  .object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive(),
    messages: z.array(anthropicMessage).min(1),
    system: z.union([z.string(), z.array(contentBlock)]).optional(),
    temperature: z.number().min(0).max(1).optional(),
    top_p: z.number().min(0).max(1).optional(),
    stop_sequences: z.array(z.string()).optional(),
    stream: z.boolean().optional(),
    // PromptShield extension:
    provider: z.string().min(1).optional(),
  })
  .passthrough();

type AnthropicDto = z.infer<typeof anthropicSchema>;

/** Core finish reason → Anthropic stop_reason. */
function mapStop(reason: FinishReason | undefined): string {
  switch (reason) {
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
      return 'tool_use';
    default:
      return 'end_turn';
  }
}

function toNormalized(dto: AnthropicDto, provider: string, model: string): NormalizedChatRequest {
  const messages: NormalizedChatRequest['messages'] = [];
  if (dto.system !== undefined) {
    const sys = flattenContent(dto.system);
    if (sys) messages.push({ role: 'system', content: sys });
  }
  for (const m of dto.messages) messages.push({ role: m.role, content: flattenContent(m.content) });
  return {
    provider,
    model,
    messages,
    params: {
      temperature: dto.temperature,
      maxTokens: dto.max_tokens,
      topP: dto.top_p,
      stop: dto.stop_sequences,
      stream: dto.stream,
    },
  };
}

export function anthropicMessagesController(chat: ChatService, registry: ProviderRegistry, defaultProvider: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = anthropicSchema.safeParse(req.body);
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
      const id = `msg_${ctx.correlationId}`;

      if (dto.stream) {
        await streamMessage(chat, ctx, req, res, next, id);
        return;
      }

      const result = await chat.handle(ctx);
      res.status(200).json({
        id,
        type: 'message',
        role: 'assistant',
        model: ctx.request.model,
        content: [{ type: 'text', text: result.response.message.content }],
        stop_reason: mapStop(result.response.finishReason),
        stop_sequence: null,
        usage: { input_tokens: result.usage.promptTokens, output_tokens: result.usage.completionTokens },
        promptshield: {
          provider: ctx.request.provider,
          cache_hit: result.cacheHit,
          cost: { amount_micros: result.cost.amountMicros, currency: result.cost.currency },
          latency_ms: result.latencyMs,
        },
      });
    } catch (err) {
      next(err);
    }
  };
}

async function streamMessage(
  chat: ChatService,
  ctx: RequestContext,
  req: Request,
  res: Response,
  next: NextFunction,
  id: string,
): Promise<void> {
  const abort = new AbortController();
  req.on('close', () => abort.abort());

  const event = (name: string, data: unknown) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  try {
    res.status(200);
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders?.();

    event('message_start', {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model: ctx.request.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });

    let usage: TokenUsage | undefined;
    let finish: FinishReason | undefined;
    for await (const chunk of chat.handleStream(ctx, abort.signal)) {
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) finish = chunk.finishReason;
      if (chunk.delta) {
        event('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: chunk.delta },
        });
      }
    }
    event('content_block_stop', { type: 'content_block_stop', index: 0 });
    event('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: mapStop(finish), stop_sequence: null },
      usage: {
        input_tokens: usage?.promptTokens ?? 0,
        output_tokens: usage?.completionTokens ?? 0,
      },
    });
    event('message_stop', { type: 'message_stop' });
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : 'stream error';
    event('error', { type: 'error', error: { type: 'api_error', message } });
    res.end();
  }
}
