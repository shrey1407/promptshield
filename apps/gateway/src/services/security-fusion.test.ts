import { describe, expect, it } from 'vitest';
import type { Detection } from '@promptshield/core';
import { fuseSignals } from './security-fusion';

const TH = { redact: 0.5, block: 0.8 };
const span = (
  start: number,
  end: number,
  confidence: number,
  category: Detection['category'] = 'national_id',
): Detection => ({
  category,
  severity: 'medium',
  start,
  end,
  confidence,
});

describe('cross-layer fusion', () => {
  it('ignores a single weak signal (below the redact threshold → fewer false positives)', () => {
    const text = 'order 415207361 today';
    const r = fuseSignals([text], [[span(6, 15, 0.3)]], false, undefined, 'redact', TH);
    expect(r.clean).toBe(true);
    expect(r.decision).toBe('allow');
  });

  it('two agreeing weak signals on the same span combine past threshold (fewer false negatives)', () => {
    const text = 'value 415207361 here';
    // Two independent 0.3 signals on the same region → noisy-OR = 1 − 0.7·0.7 = 0.51 ≥ 0.5.
    const r = fuseSignals(
      [text],
      [[span(6, 15, 0.3), span(6, 15, 0.3)]],
      false,
      undefined,
      'redact',
      TH,
    );
    expect(r.clean).toBe(false);
    expect(r.redactedTexts?.[0]).toContain('[REDACTED:');
  });

  it('redacts a strong single signal', () => {
    const text = 'key sk-abc';
    const r = fuseSignals([text], [[span(4, 10, 0.9, 'api_key')]], false, undefined, 'redact', TH);
    expect(r.redactedTexts?.[0]).toBe('key [REDACTED:api_key]');
  });

  it('blocks on the regex injection prior alone', () => {
    const r = fuseSignals(['x'], [[]], true, undefined, 'redact', TH);
    expect(r.decision).toBe('block');
  });

  it('does NOT block on a weak classifier-only injection signal', () => {
    const r = fuseSignals(['x'], [[]], false, 0.6, 'redact', TH); // 0.6 < 0.8
    expect(r.clean).toBe(true);
  });

  it('blocks on a confident classifier-only injection signal (regex missed it)', () => {
    const r = fuseSignals(['x'], [[]], false, 0.95, 'redact', TH);
    expect(r.decision).toBe('block');
  });

  it('honors log mode: an injection is recorded, never blocked (matches the non-fusion path)', () => {
    const r = fuseSignals(['x'], [[]], true, 0.95, 'log', TH);
    expect(r.clean).toBe(false);
    expect(r.decision).toBe('log');
    expect(r.categories.map((c) => c.category)).toContain('prompt_injection');
    expect(r.redactedTexts).toBeUndefined();
  });

  it('block mode blocks a span finding too, as without fusion', () => {
    const r = fuseSignals(
      ['key sk-abc'],
      [[span(4, 10, 0.9, 'api_key')]],
      false,
      undefined,
      'block',
      TH,
    );
    expect(r.decision).toBe('block');
  });

  it('reports the top region fused score + category for adaptive feedback', () => {
    const text = 'key sk-abc';
    const r = fuseSignals([text], [[span(4, 10, 0.9, 'api_key')]], false, undefined, 'redact', TH);
    expect(r.topCategory).toBe('api_key');
    expect(r.fusedScore).toBeCloseTo(0.9, 5);
  });

  it('a learned per-category threshold suppresses a region below it (adaptive path)', () => {
    const text = 'value 415207361 here';
    const dets = [span(6, 15, 0.6, 'national_id')];
    // Static 0.5 would redact 0.6; a learned 0.75 for national_id leaves it alone.
    const learned = (c: Detection['category']) => (c === 'national_id' ? 0.75 : 0.5);
    expect(fuseSignals([text], [dets], false, undefined, 'redact', TH, 0.5).clean).toBe(false);
    expect(fuseSignals([text], [dets], false, undefined, 'redact', TH, learned).clean).toBe(true);
  });
});
