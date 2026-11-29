/**
 * Typed domain errors. The HTTP error-handler maps these to status + envelope
 * (see docs/06-api-design.md). Every error carries a stable `type` and `code`.
 */
export abstract class DomainError extends Error {
  abstract readonly type: string;
  abstract readonly code: string;
  abstract readonly httpStatus: number;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidRequestError extends DomainError {
  readonly type = 'invalid_request';
  readonly code = 'INVALID_REQUEST';
  readonly httpStatus = 400;
}

export class UnauthorizedError extends DomainError {
  readonly type = 'unauthorized';
  readonly code = 'UNAUTHORIZED';
  readonly httpStatus = 401;
}

export class ForbiddenError extends DomainError {
  readonly type = 'forbidden';
  readonly code = 'FORBIDDEN';
  readonly httpStatus = 403;
}

export class NotFoundError extends DomainError {
  readonly type = 'not_found';
  readonly code = 'NOT_FOUND';
  readonly httpStatus = 404;
}

/** 409 — the request conflicts with current state. `code` names the specific conflict. */
export class ConflictError extends DomainError {
  readonly type = 'conflict';
  readonly httpStatus = 409;
  constructor(
    message: string,
    readonly code: string = 'CONFLICT',
  ) {
    super(message);
  }
}

export class SecurityBlockedError extends DomainError {
  readonly type = 'security_blocked';
  readonly code = 'SECURITY_BLOCKED';
  readonly httpStatus = 422;
}

export class RateLimitedError extends DomainError {
  readonly type = 'rate_limited';
  readonly code = 'RATE_LIMITED';
  readonly httpStatus = 429;
  constructor(
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export class BudgetExceededError extends DomainError {
  readonly type = 'budget_exceeded';
  readonly code = 'BUDGET_EXCEEDED';
  readonly httpStatus = 402;
}

/** A blocking budget applies but the model has no known price, so its spend can't be metered. */
export class BudgetUnenforceableError extends DomainError {
  readonly type = 'budget_unenforceable';
  readonly code = 'BUDGET_UNENFORCEABLE';
  readonly httpStatus = 402;
}

export class ProviderError extends DomainError {
  readonly type = 'provider_error';
  readonly code = 'PROVIDER_ERROR';
  readonly httpStatus = 502;
  constructor(
    message: string,
    readonly provider?: string,
    readonly retryable = false,
    /** Upstream HTTP status, when the provider answered with one. */
    readonly status?: number,
  ) {
    super(message);
  }
}

export class ProviderUnavailableError extends DomainError {
  readonly type = 'provider_unavailable';
  readonly code = 'PROVIDER_UNAVAILABLE';
  readonly httpStatus = 503;
}

export class ProviderTimeoutError extends DomainError {
  readonly type = 'provider_timeout';
  readonly code = 'PROVIDER_TIMEOUT';
  readonly httpStatus = 504;
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;
