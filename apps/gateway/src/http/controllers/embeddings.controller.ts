import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  costToDecimal,
  ForbiddenError,
  InvalidRequestError,
} from '@promptshield/core';
import type { EmbeddingsService } from '../../services/embeddings.service';
import { embeddingRequestSchema, toNormalizedEmbeddingRequest } from '../dto';

/** POST /v1/embeddings — provider-agnostic embeddings. */
export function embeddingsController(embeddings: EmbeddingsService, defaultProvider: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = embeddingRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }

      const principal = res.locals.principal as AuthPrincipal;
      const request = toNormalizedEmbeddingRequest(parsed.data, defaultProvider);

      if (!principal.scopes.includes('embeddings')) {
        throw new ForbiddenError("api key lacks 'embeddings' scope");
      }
      if (principal.allowedProviders && !principal.allowedProviders.includes(request.provider)) {
        throw new ForbiddenError(`api key is not allowed to use provider '${request.provider}'`);
      }

      const result = await embeddings.embed(
        principal,
        request,
        res.locals.correlationId as string,
        res.locals.receivedAt as number,
      );

      res.status(200).json({
        id: res.locals.correlationId,
        provider: request.provider,
        model: request.model,
        data: result.response.embeddings.map((embedding, index) => ({ index, embedding })),
        usage: {
          prompt_tokens: result.response.usage.promptTokens,
          total_tokens: result.response.usage.totalTokens,
        },
        cost: { amount: costToDecimal(result.cost), currency: result.cost.currency },
        latency_ms: result.latencyMs,
      });
    } catch (err) {
      next(err);
    }
  };
}
