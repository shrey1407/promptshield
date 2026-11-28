import { describe, expect, it } from 'vitest';
import { addCost, costFromDecimal, costToDecimal, zeroCost, addUsage } from './value-objects';

describe('Cost (integer micro-units)', () => {
  it('round-trips a decimal without float drift', () => {
    const c = costFromDecimal(0.0021, 'USD');
    expect(c.amountMicros).toBe(2100);
    expect(costToDecimal(c)).toBeCloseTo(0.0021, 9);
  });

  it('sums many sub-cent costs exactly', () => {
    let total = zeroCost('USD');
    for (let i = 0; i < 1000; i += 1) {
      total = addCost(total, costFromDecimal(0.0000011, 'USD')); // 1.1 micros -> rounds to 1
    }
    // Each rounds to 1 micro-unit; 1000 of them = 1000 micros = $0.001.
    expect(total.amountMicros).toBe(1000);
  });

  it('refuses to add mismatched currencies', () => {
    expect(() => addCost(zeroCost('USD'), zeroCost('EUR'))).toThrow();
  });
});

describe('TokenUsage', () => {
  it('adds and propagates the estimated flag', () => {
    const a = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
    const b = { promptTokens: 1, completionTokens: 2, totalTokens: 3, estimated: true };
    const sum = addUsage(a, b);
    expect(sum.totalTokens).toBe(18);
    expect(sum.estimated).toBe(true);
  });
});
