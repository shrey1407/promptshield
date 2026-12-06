/**
 * Streaming contract across the adapters, against stubbed SSE bodies: the terminal chunk carries
 * the provider's real finish reason (never a hard-coded 'stop'), and an in-stream error event
 * fails the stream instead of passing off partial text as a success.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdapterContext, NormalizedChatRequest, NormalizedChunk } from '@promptshield/core';
import { ProviderError } from '@promptshield/core';
import { AnthropicAdapter } from './anthropic/anthropic.adapter';
import { GeminiAdapter } from './gemini/gemini.adapter';
import { OpenAICompatibleAdapter } from './base/openai-compatible.adapter';

const encoder = new TextEncoder();

/** A 200 SSE response whose body emits `events` (each a block of `field: value` lines). */
function sse(events: string[], onCancel?: () => void, keepOpen = false): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`${e}\n\n`));
      if (!keepOpen) controller.close();
    },
    cancel: () => onCancel?.(),
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const stubFetch = (res: Response) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => res),
  );

const req = (provider: string, model: string): NormalizedChatRequest => ({
  provider,
  model,
  messages: [{ role: 'user', content: 'hello' }],
  params: { maxTokens: 2 },
});
const ctx: AdapterContext = {
  credential: { apiKey: 'test-key' },
  signal: new AbortController().signal,
  correlationId: 't',
};

async function collect(
  stream: AsyncIterable<NormalizedChunk>,
): Promise<{ text: string; last: NormalizedChunk }> {
  let text = '';
  let last: NormalizedChunk = { delta: '' };
  for await (const chunk of stream) {
    text += chunk.delta;
    last = chunk;
  }
  return { text, last };
}

const openai = () =>
  new OpenAICompatibleAdapter({
    name: 'openai',
    defaultBaseUrl: 'https://openai.test/v1',
    models: [],
  });

afterEach(() => vi.unstubAllGlobals());

describe('OpenAI-compatible stream', () => {
  it('passes through a length truncation and the reported usage', async () => {
    stubFetch(
      sse([
        'data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}',
        'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"length"}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}',
        'data: [DONE]',
      ]),
    );
    const { text, last } = await collect(openai().stream(req('openai', 'gpt-4o-mini'), ctx));
    expect(text).toBe('Hello');
    expect(last.finishReason).toBe('length');
    expect(last.usage).toMatchObject({ promptTokens: 3, completionTokens: 2, totalTokens: 5 });
  });

  it('maps content_filter instead of reporting stop', async () => {
    stubFetch(
      sse(['data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}', 'data: [DONE]']),
    );
    const { last } = await collect(openai().stream(req('openai', 'gpt-4o-mini'), ctx));
    expect(last.finishReason).toBe('content_filter');
  });

  it('fails on an in-stream error payload (e.g. OpenRouter mid-stream failure)', async () => {
    stubFetch(
      sse([
        'data: {"choices":[{"delta":{"content":"par"}}]}',
        'data: {"error":{"code":502,"message":"upstream overloaded"},"choices":[{"delta":{},"finish_reason":"error"}]}',
      ]),
    );
    await expect(collect(openai().stream(req('openai', 'gpt-4o-mini'), ctx))).rejects.toThrow(
      /upstream overloaded/,
    );
  });

  it('cancels the upstream body when the consumer stops early', async () => {
    let cancelled = false;
    stubFetch(
      sse(['data: {"choices":[{"delta":{"content":"a"}}]}'], () => (cancelled = true), true),
    );
    for await (const _chunk of openai().stream(req('openai', 'gpt-4o-mini'), ctx)) break;
    expect(cancelled).toBe(true);
  });
});

describe('Anthropic stream', () => {
  it('reports max_tokens as length, with usage from message_start + message_delta', async () => {
    stubFetch(
      sse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7}}}',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":2}}',
        'event: message_stop\ndata: {"type":"message_stop"}',
      ]),
    );
    const { text, last } = await collect(
      new AnthropicAdapter().stream(req('anthropic', 'claude-haiku-5-5'), ctx),
    );
    expect(text).toBe('Hi');
    expect(last.finishReason).toBe('length');
    expect(last.usage).toMatchObject({ promptTokens: 7, completionTokens: 2 });
  });

  it('throws a retryable ProviderError on `event: error` instead of recording partial text', async () => {
    stubFetch(
      sse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}',
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      ]),
    );
    const seen: string[] = [];
    const run = async () => {
      for await (const chunk of new AnthropicAdapter().stream(
        req('anthropic', 'claude-haiku-5-5'),
        ctx,
      )) {
        seen.push(chunk.delta);
      }
    };
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).message).toMatch(/overloaded_error/);
    expect((err as ProviderError).retryable).toBe(true);
    expect(seen).toEqual(['partial']); // no terminal "success" chunk after the error
  });
});

describe('Gemini stream', () => {
  it('reports MAX_TOKENS as length', async () => {
    stubFetch(
      sse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}',
        'data: {"candidates":[{"content":{"parts":[{"text":"!"}]},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2,"totalTokenCount":6}}',
      ]),
    );
    const { text, last } = await collect(
      new GeminiAdapter().stream(req('gemini', 'gemini-3.8-flash'), ctx),
    );
    expect(text).toBe('Hi!');
    expect(last.finishReason).toBe('length');
    expect(last.usage).toMatchObject({ promptTokens: 4, completionTokens: 2, totalTokens: 6 });
  });

  it('reports a safety stop or a blocked prompt as content_filter', async () => {
    stubFetch(sse(['data: {"candidates":[{"content":{"parts":[]},"finishReason":"SAFETY"}]}']));
    expect(
      (await collect(new GeminiAdapter().stream(req('gemini', 'gemini-3.8-flash'), ctx))).last
        .finishReason,
    ).toBe('content_filter');

    stubFetch(sse(['data: {"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}']));
    expect(
      (await collect(new GeminiAdapter().stream(req('gemini', 'gemini-3.8-flash'), ctx))).last
        .finishReason,
    ).toBe('content_filter');
  });

  it('fails on an in-stream error payload', async () => {
    stubFetch(sse(['data: {"error":{"code":500,"status":"INTERNAL","message":"backend error"}}']));
    await expect(
      collect(new GeminiAdapter().stream(req('gemini', 'gemini-3.8-flash'), ctx)),
    ).rejects.toThrow(/INTERNAL.*backend error/);
  });
});
