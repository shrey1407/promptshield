/**
 * PromptShield client SDK. Thin, dependency-free wrapper over the /v1 data plane so apps
 * don't hand-roll HTTP. Works in Node 20+ and modern browsers (global fetch). See
 * docs/06-api-design.md.
 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  name?: string;
}

export interface ChatParams {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stop?: string[];
  stream?: boolean;
}

export interface ChatRequest {
  provider?: string;
  model: string;
  messages: ChatMessage[];
  params?: Omit<ChatParams, 'stream'>;
  metadata?: Record<string, unknown>;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated?: boolean;
}

export interface ChatResponse {
  id: string;
  provider: string;
  model: string;
  message: { role: 'assistant'; content: string };
  usage: Usage;
  cost: { amount: number; currency: string };
  cache: { hit: boolean };
  finish_reason: string;
  latency_ms: number;
}

export interface StreamChunk {
  delta: string;
  finish_reason?: string;
  usage?: Usage;
}

export interface EmbeddingRequest {
  provider?: string;
  model: string;
  input: string | string[];
  metadata?: Record<string, unknown>;
}

export interface EmbeddingResponse {
  id: string;
  provider: string;
  model: string;
  data: Array<{ index: number; embedding: number[] }>;
  usage: { prompt_tokens: number; total_tokens: number };
  cost: { amount: number; currency: string };
  latency_ms: number;
}

export interface PromptShieldOptions {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export class PromptShieldError extends Error {
  constructor(
    message: string,
    readonly type: string,
    readonly status: number,
    readonly correlationId?: string,
  ) {
    super(message);
    this.name = 'PromptShieldError';
  }
}

export class PromptShield {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: PromptShieldOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const res = await this.post('/v1/chat', req);
    return (await this.json(res)) as ChatResponse;
  }

  async *chatStream(req: ChatRequest): AsyncGenerator<StreamChunk> {
    const res = await this.post('/v1/chat', { ...req, params: { ...req.params, stream: true } });
    if (!res.ok) throw await this.error(res);
    if (!res.body) return;
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        yield JSON.parse(payload) as StreamChunk;
      }
    }
  }

  async embeddings(req: EmbeddingRequest): Promise<EmbeddingResponse> {
    const res = await this.post('/v1/embeddings', req);
    return (await this.json(res)) as EmbeddingResponse;
  }

  async models(): Promise<{ data: unknown[] }> {
    const res = await this.get('/v1/models');
    return (await this.json(res)) as { data: unknown[] };
  }

  async providers(): Promise<{ data: unknown[] }> {
    const res = await this.get('/v1/providers');
    return (await this.json(res)) as { data: unknown[] };
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.opts.apiKey}`, 'content-type': 'application/json' };
  }

  private post(path: string, body: unknown): Promise<Response> {
    return this.fetchImpl(`${this.opts.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
  }

  private get(path: string): Promise<Response> {
    return this.fetchImpl(`${this.opts.baseUrl}${path}`, { headers: this.headers() });
  }

  private async json(res: Response): Promise<unknown> {
    if (!res.ok) throw await this.error(res);
    return res.json();
  }

  private async error(res: Response): Promise<PromptShieldError> {
    const body = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; type?: string; correlationId?: string };
    };
    const e = body.error ?? {};
    return new PromptShieldError(
      e.message ?? `request failed (${res.status})`,
      e.type ?? 'error',
      res.status,
      e.correlationId,
    );
  }
}
