import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpPiiNerDetector } from './pii-ner-detector';

/** Stub the sidecar's POST /detect response. */
function stubSidecar(
  entities: Array<{ label: string; text: string; start: number; end: number; score: number }>,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ entities }), { status: 200 })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('HttpPiiNerDetector', () => {
  const detector = new HttpPiiNerDetector('http://pii-guard:8092/detect', undefined, 0.5, 1000);

  it('maps names, addresses and organizations to redactable categories', async () => {
    const text = 'Contact María García at Calle Mayor 12, Madrid (Acme Corp).';
    stubSidecar([
      { label: 'person', text: 'María García', start: 8, end: 20, score: 0.97 },
      { label: 'full address', text: 'Calle Mayor 12, Madrid', start: 24, end: 46, score: 0.91 },
      { label: 'organization', text: 'Acme Corp', start: 48, end: 57, score: 0.88 },
    ]);
    const found = await detector.detect(text);
    expect(found.map((d) => [d.category, text.slice(d.start, d.end)])).toEqual([
      ['person', 'María García'],
      ['location', 'Calle Mayor 12, Madrid'],
      ['organization', 'Acme Corp'],
    ]);
  });

  it('drops unknown labels and low-confidence spans', async () => {
    stubSidecar([
      { label: 'date of birth', text: '1990-01-01', start: 0, end: 10, score: 0.99 },
      { label: 'person', text: 'Sam', start: 11, end: 14, score: 0.2 },
    ]);
    expect(await detector.detect('1990-01-01 Sam')).toEqual([]);
  });
});
