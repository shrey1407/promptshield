/**
 * HTTP-level tests for the three chat surfaces (/v1/chat, /v1/chat/completions, /v1/messages)
 * against a stubbed ChatService: streaming error statuses, client-disconnect abort, and the A/B
 * end-user key.
 */
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import type {
  AuthPrincipal,
  DomainError,
  Logger,
  NormalizedChunk,
  RequestContext,
} from '@promptshield/core';
import {
  BudgetExceededError,
  ForbiddenError,
  ProviderError,
  ProviderUnavailableError,
  SecurityBlockedError,
} from '@promptshield/core';
import { InMemoryProviderRegistry, registerBuiltInProviders } from '@promptshield/providers';
import type { ChatResult, ChatService } from '../../services/chat.service';
import type { TemplateService } from '../../services/template.service';
import { errorHandler } from '../middleware/error-handler';
import { anthropicMessagesController } from './anthropic-compat.controller';
import { chatController } from './chat.controller';
import { openaiChatController } from './openai-compat.controller';

const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child: () => noopLogger,
};

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'key-owner',
  role: 'owner',
  scopes: ['chat'],
  allowedProviders: null,
};

type StreamImpl = (ctx: RequestContext, signal?: AbortSignal) => AsyncGenerator<NormalizedChunk>;

const usage = { promptTokens: 3, completionTokens: 2, totalTokens: 5 };

function stubChat(stream: StreamImpl): ChatService {
  return {
    handleStream: stream,
    async handle(ctx: RequestContext): Promise<ChatResult> {
      return {
        response: {
          message: { role: 'assistant', content: `echo ${ctx.request.messages.at(-1)?.content}` },
          usage,
          finishReason: 'stop',
        },
        cacheHit: false,
        usage,
        cost: { amountMicros: 0, currency: 'USD' },
        latencyMs: 1,
      };
    },
  } as unknown as ChatService;
}

const registry = new InMemoryProviderRegistry();
registerBuiltInProviders(registry);

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function serve(chat: ChatService, templates = {} as TemplateService): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.principal = principal;
    res.locals.correlationId = 'c1';
    res.locals.receivedAt = Date.now();
    next();
  });
  app.post('/v1/chat', chatController(chat, templates, 'mock'));
  app.post('/v1/chat/completions', openaiChatController(chat, registry, 'mock'));
  app.post('/v1/messages', anthropicMessagesController(chat, registry, 'mock'));
  app.use(errorHandler(noopLogger));

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push({
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections(); // a failed test may leave a stream open
        server.close(() => r());
      }),
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const messages = [{ role: 'user', content: 'hi' }];
const SURFACES = [
  { path: '/v1/chat', body: { model: 'mock-1', messages, params: { stream: true } } },
  { path: '/v1/chat/completions', body: { model: 'mock-1', messages, stream: true } },
  { path: '/v1/messages', body: { model: 'mock-1', max_tokens: 16, messages, stream: true } },
];

const post = (base: string, path: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

describe.each(SURFACES)('streaming $path', ({ path, body }) => {
  it.each<[string, () => DomainError, number]>([
    ['security block', () => new SecurityBlockedError('request blocked by security policy'), 422],
    ['allowlist', () => new ForbiddenError("api key is not allowed to use provider 'openai'"), 403],
    ['budget', () => new BudgetExceededError('daily budget exceeded'), 402],
    ['provider error', () => new ProviderError('openai responded 500', 'openai', true, 500), 502],
    [
      'no candidate left',
      () => new ProviderUnavailableError('all streaming candidates failed'),
      503,
    ],
  ])(
    'a pre-first-token %s gets its real HTTP status, not a 200 stream',
    async (_label, error, status) => {
      const base = await serve(
        // eslint-disable-next-line require-yield -- the stream fails before its first token on purpose
        stubChat(async function* () {
          throw error();
        }),
      );
      const res = await post(base, path, body);
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(error().code);
    },
  );

  it('delivers every chunk, including the one pulled before the headers', async () => {
    const base = await serve(
      stubChat(async function* () {
        yield { delta: 'Hel' };
        yield { delta: 'lo' };
        yield { delta: '', finishReason: 'length', usage };
      }),
    );
    const res = await post(base, path, body);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text();
    expect(text).toContain('Hel');
    expect(text).toContain('lo');
    expect(text).toMatch(/"(finish_reason|stop_reason)":"(length|max_tokens)"/);
  });

  it('a failure after the first token is reported in-band on the open stream', async () => {
    const base = await serve(
      stubChat(async function* () {
        yield { delta: 'partial' };
        throw new ProviderError('stream reset', 'openai', true);
      }),
    );
    const res = await post(base, path, body);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('partial');
    expect(text).toContain('stream reset');
  });

  it('aborts the upstream signal when the client disconnects — and not before', async () => {
    // Regression: a `req` 'close' listener fires right after the body is consumed, so the old code
    // aborted every stream a few ms in and never noticed the client actually leaving.
    const abortedWhileConnected: boolean[] = [];
    let resolveAborted!: () => void;
    const aborted = new Promise<void>((r) => (resolveAborted = r));
    const base = await serve(
      stubChat(async function* (_ctx, signal) {
        signal!.addEventListener('abort', () => resolveAborted(), { once: true });
        yield { delta: 'first' };
        await new Promise((r) => setTimeout(r, 30));
        abortedWhileConnected.push(signal!.aborted);
        yield { delta: 'second' };
        await new Promise<void>((r) =>
          signal!.addEventListener('abort', () => r(), { once: true }),
        );
      }),
    );

    const client = new AbortController();
    const res = await post(base, path, body, client.signal);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('second')) received += decoder.decode((await reader.read()).value);
    expect(abortedWhileConnected).toEqual([false]);

    client.abort();
    await expect(
      Promise.race([
        aborted.then(() => 'aborted'),
        new Promise((r) => setTimeout(() => r('timed out'), 2000)),
      ]),
    ).resolves.toBe('aborted');
  });
});

describe('/v1/chat prompt templates', () => {
  const capture = () => {
    const calls: Array<string | undefined> = [];
    const templates = {
      async render(_org: string, _id: string, _vars: Record<string, string>, endUserId?: string) {
        calls.push(endUserId);
        return {
          messages: [{ role: 'user' as const, content: 'rendered' }],
          variantId: 'a',
          variantLabel: 'A',
        };
      },
    } as unknown as TemplateService;
    return { calls, templates };
  };
  const noStream = stubChat(async function* () {});

  it('assigns the A/B variant by the caller’s end user (metadata.user), never the key owner', async () => {
    const { calls, templates } = capture();
    const base = await serve(noStream, templates);
    const res = await post(base, '/v1/chat', {
      model: 'mock-1',
      prompt_template: { id: 't1' },
      metadata: { user: 'alice' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ab_variant: string }).ab_variant).toBe('A');
    expect(calls).toEqual(['alice']);
  });

  it('passes no sticky key without an end-user id (assigned per request)', async () => {
    const { calls, templates } = capture();
    const base = await serve(noStream, templates);
    await post(base, '/v1/chat', { model: 'mock-1', prompt_template: { id: 't1' } });
    expect(calls).toEqual([undefined]);
  });
});
