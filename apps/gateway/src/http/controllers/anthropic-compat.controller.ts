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
import {
  authorizeChat,
  flattenContent,
  headerProvider,
  openChatStream,
  resolveTarget,
  startSse,
} from './compat-shared';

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
    case 'content_filter':
      return 'refusal';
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

export function anthropicMessagesController(
  chat: ChatService,
  registry: ProviderRegistry,
  defaultProvider: string,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = anthropicSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }
      const dto = parsed.data;
      const principal = res.locals.principal as AuthPrincipal;
      authorizeChat(principal);
      const { provider, model } = resolveTarget(
        dto.model,
        dto.provider,
        headerProvider(req.header('x-promptshield-provider')),
        registry,
        defaultProvider,
      );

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
        await streamMessage(chat, ctx, res, id);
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
        usage: {
          input_tokens: result.usage.promptTokens,
          output_tokens: result.usage.completionTokens,
        },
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

/** Pre-first-token failures reject from openChatStream (→ the caller's next(err), real status). */
async function streamMessage(
  chat: ChatService,
  ctx: RequestContext,
  res: Response,
  id: string,
): Promise<void> {
  const event = (name: string, data: unknown) =>
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  const stream = await openChatStream(chat, ctx, res);
  startSse(res);
  try {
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
    event('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    });

    let usage: TokenUsage | undefined;
    let finish: FinishReason | undefined;
    for await (const chunk of stream) {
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
    // Stream already open (a mid-stream failure) — report it in-band and close.
    const message = err instanceof Error ? err.message : 'stream error';
    event('error', { type: 'error', error: { type: 'api_error', message } });
    res.end();
  }
}
