import { useQuery } from '@tanstack/react-query';
import { api, type Range } from './api';
import type { UsagePoint } from './types';

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The last `days` days (plus today) as UTC dates — the buckets the aggregator rolls up by. */
export function lastDays(days: number, now = Date.now()): Required<Range> {
  return { from: isoDay(now - days * DAY_MS), to: isoDay(now) };
}

/**
 * /api/analytics/usage returns only days that had traffic. Insert a zero point for every other
 * day in the range so charts keep a true time axis instead of drawing sparse days side by side.
 */
export function zeroFillDays(points: UsagePoint[], { from, to }: Required<Range>): UsagePoint[] {
  const byDay = new Map(points.map((p) => [p.period, p]));
  const filled: UsagePoint[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    const period = isoDay(t);
    filled.push(
      byDay.get(period) ?? {
        period,
        requests: 0,
        costMicros: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHits: 0,
      },
    );
  }
  return filled;
}

/**
 * Daily usage over the last `days` days: `points` holds only days with traffic (tables, empty
 * checks), `series` every day in the range (charts). Both come from one request, so they always
 * describe the same range.
 */
export function useDailyUsage(days = 30) {
  return useQuery({
    queryKey: ['usage', days],
    queryFn: async () => {
      const range = lastDays(days);
      const points = await api.usage(range);
      return { points, series: zeroFillDays(points, range) };
    },
  });
}
