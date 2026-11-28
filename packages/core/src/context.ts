/**
 * RequestContext — the single correlation object threaded through the pipeline and
 * into ChatService. See docs/04-request-lifecycle.md#the-requestcontext-object.
 */
import type { NormalizedChatRequest } from './chat';
import type { AuthPrincipal } from './ports';
import type { EffectivePolicy } from './policy';
import type { Cost, TokenUsage } from './value-objects';

export interface RequestContext {
  correlationId: string;
  receivedAt: number;
  principal: AuthPrincipal;
  request: NormalizedChatRequest;
  /** Effective policy, resolved once by the pipeline and reused downstream. */
  policy?: EffectivePolicy;
  flags: { cacheHit?: boolean; redacted?: boolean; degraded?: boolean };
  usage?: TokenUsage;
  cost?: Cost;
}
