/**
 * Data-plane DTOs + validation. Wire format is snake_case (familiar to OpenAI users);
 * mapped to the camelCase NormalizedChatRequest. See docs/06-api-design.md.
 */
import { z } from 'zod';
import type { NormalizedChatRequest, NormalizedEmbeddingRequest } from '@promptshield/core';

const messageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string(),
  name: z.string().optional(),
});

export const chatRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1),
  messages: z.array(messageSchema).min(1).optional(),
  prompt_template: z
    .object({ id: z.string().min(1), variables: z.record(z.string()).optional() })
    .optional(),
  params: z
    .object({
      temperature: z.number().min(0).max(2).optional(),
      max_tokens: z.number().int().positive().optional(),
      top_p: z.number().min(0).max(1).optional(),
      stop: z.array(z.string()).optional(),
      stream: z.boolean().optional(),
      optimize: z.boolean().optional(),
    })
    .optional(),
  routing: z
    .object({
      strategy: z.enum(['explicit', 'cheapest', 'fastest', 'fallback', 'balanced']).optional(),
      candidates: z
        .array(z.object({ provider: z.string().min(1), model: z.string().min(1) }))
        .optional(),
    })
    .optional(),
  metadata: z.record(z.unknown()).optional(),
});

export type ChatRequestDto = z.infer<typeof chatRequestSchema>;

export function toNormalizedChatRequest(
  dto: ChatRequestDto,
  defaultProvider: string,
): NormalizedChatRequest {
  return {
    provider: dto.provider ?? defaultProvider,
    model: dto.model,
    messages: dto.messages ?? [],
    params: dto.params
      ? {
          temperature: dto.params.temperature,
          maxTokens: dto.params.max_tokens,
          topP: dto.params.top_p,
          stop: dto.params.stop,
          stream: dto.params.stream,
          optimize: dto.params.optimize,
        }
      : undefined,
    routing: dto.routing,
    metadata: dto.metadata,
  };
}

export const embeddingRequestSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1),
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  metadata: z.record(z.unknown()).optional(),
});

export type EmbeddingRequestDto = z.infer<typeof embeddingRequestSchema>;

export function toNormalizedEmbeddingRequest(
  dto: EmbeddingRequestDto,
  defaultProvider: string,
): NormalizedEmbeddingRequest {
  return {
    provider: dto.provider ?? defaultProvider,
    model: dto.model,
    input: Array.isArray(dto.input) ? dto.input : [dto.input],
    metadata: dto.metadata,
  };
}
