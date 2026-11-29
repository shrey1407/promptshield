/**
 * Value objects — small immutable types with explicit invariants.
 */

export type ProviderName = string;
export type ModelId = string;

/** Token accounting for a single request. */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** true when reconstructed by a TokenCounter rather than reported by the provider. */
  estimated?: boolean;
}

export const emptyUsage = (): TokenUsage => ({
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
});

export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
  totalTokens: a.totalTokens + b.totalTokens,
  estimated: a.estimated || b.estimated,
});

/**
 * Money is stored as integer micro-units (1 unit = 1e-6 of the currency) to avoid
 * floating-point drift. See docs/16-edge-cases.md §money.
 */
export interface Cost {
  amountMicros: number;
  currency: string;
}

export const MICROS_PER_UNIT = 1_000_000;

export const zeroCost = (currency = 'USD'): Cost => ({ amountMicros: 0, currency });

/** Build a Cost from a decimal amount (e.g. 0.0021 USD). Rounds to nearest micro-unit. */
export const costFromDecimal = (amount: number, currency = 'USD'): Cost => ({
  amountMicros: Math.round(amount * MICROS_PER_UNIT),
  currency,
});

export const costToDecimal = (c: Cost): number => c.amountMicros / MICROS_PER_UNIT;

export const addCost = (a: Cost, b: Cost): Cost => {
  if (a.currency !== b.currency) {
    throw new Error(`cannot add costs of different currencies: ${a.currency} + ${b.currency}`);
  }
  return { amountMicros: a.amountMicros + b.amountMicros, currency: a.currency };
};

/** Per-1K-token pricing used by cost estimators. */
export interface ModelPricing {
  /** micro-units per 1K prompt tokens */
  inputPer1kMicros: number;
  /** micro-units per 1K completion tokens */
  outputPer1kMicros: number;
  currency: string;
}
