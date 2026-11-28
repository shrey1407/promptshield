import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type CredentialResolver,
  type EventBus,
  type RequestCompletedPayload,
  emptyUsage,
  ForbiddenError,
  makeEvent,
  ProviderError,
  zeroCost,
} from '@promptshield/core';

/** Base URLs for providers that serve OpenAI-compatible /audio/transcriptions (Whisper). */
const AUDIO_BASE: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
};

export interface AudioDeps {
  credentials: CredentialResolver;
  events: EventBus;
  defaultProvider: string;
  timeoutMs: number;
}

/**
 * POST /v1/audio/transcriptions — Whisper (speech-to-text). Streams the multipart body through
 * to the chosen provider's transcription endpoint, so no file buffering. Auth + rate-limit +
 * usage metering apply; per-minute cost isn't known here, so cost is recorded as 0.
 */
export function audioTranscriptionController(deps: AudioDeps) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const receivedAt = (res.locals.receivedAt as number) ?? Date.now();
    const principal = res.locals.principal as AuthPrincipal;
    const provider = (req.query.provider as string) || 'openai';
    try {
      if (!principal.scopes.includes('chat')) throw new ForbiddenError("api key lacks 'chat' scope");

      const credential = await deps.credentials.resolve(provider);
      if (!credential.apiKey) throw new ProviderError(`missing ${provider} API key`, provider);
      const baseUrl = credential.baseUrl ?? AUDIO_BASE[provider] ?? AUDIO_BASE.openai;

      // `duplex: 'half'` + a Node Readable body streams the multipart upload without buffering.
      const init = {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential.apiKey}`,
          'content-type': req.headers['content-type'] ?? 'multipart/form-data',
        },
        body: req,
        signal: AbortSignal.timeout(deps.timeoutMs),
        duplex: 'half',
      } as unknown as RequestInit;
      const upstream = await fetch(`${baseUrl}/audio/transcriptions`, init);

      const bodyText = await upstream.text();
      res
        .status(upstream.status)
        .type(upstream.headers.get('content-type') ?? 'application/json')
        .send(bodyText);

      // Meter as one request (tokens/cost unknown for audio — recorded as 0).
      if (upstream.ok) {
        const payload: RequestCompletedPayload = {
          correlationId: res.locals.correlationId as string,
          organizationId: principal.organizationId,
          projectId: principal.projectId,
          apiKeyId: principal.apiKeyId,
          userId: principal.userId,
          provider,
          model: 'whisper',
          status: 'success',
          cacheHit: false,
          latencyMs: Math.max(0, Date.now() - receivedAt),
          usage: emptyUsage(),
          cost: zeroCost(),
        };
        await deps.events.publish(
          makeEvent('request.completed', principal.organizationId, payload, Date.now(), payload.correlationId),
        );
      }
    } catch (err) {
      next(err);
    }
  };
}
