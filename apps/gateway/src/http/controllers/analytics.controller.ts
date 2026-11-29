import type { NextFunction, Request, Response } from 'express';
import { type AuthPrincipal, type RequestQuery, costToDecimal } from '@promptshield/core';
import type { AnalyticsService, GroupBy } from '../../services/analytics.service';

const GROUP_BYS: GroupBy[] = ['provider', 'projectId', 'userId', 'model'];

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

/** Handlers for /api/analytics/* and /api/logs. Scoped to the caller's organization. */
export function analyticsController(service: AnalyticsService) {
  const org = (res: Response) => (res.locals.principal as AuthPrincipal).organizationId;
  const range = (req: Request) => ({
    from: (req.query.from as string) || daysAgo(30),
    to: (req.query.to as string) || today(),
  });
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        res.json(await fn(req, res));
      } catch (err) {
        next(err);
      }
    };

  return {
    overview: wrap((req, res) => {
      const { from, to } = range(req);
      return service.overview(org(res), from, to);
    }),

    usage: wrap((req, res) => {
      const { from, to } = range(req);
      return service.usageTimeseries(org(res), from, to);
    }),

    cost: wrap((req, res) => {
      const { from, to } = range(req);
      const groupBy = (req.query.groupBy as GroupBy) || 'provider';
      if (!GROUP_BYS.includes(groupBy)) {
        throw new Error(`invalid groupBy '${groupBy}'`);
      }
      return service.costBreakdown(org(res), from, to, groupBy);
    }),

    latency: wrap((req, res) => {
      const { from, to } = range(req);
      return service.latency(org(res), from, to);
    }),

    forecast: wrap((_req, res) => service.forecast(org(res))),

    topRequests: wrap(async (req, res) => {
      const { from, to } = range(req);
      const limit = clampLimit(req.query.limit, 10);
      const rows = await service.topRequests(org(res), from, to, limit);
      return rows.map((r) => ({
        correlation_id: r.correlationId,
        provider: r.provider,
        model: r.model,
        cost: { amount: costToDecimal(r.cost), currency: r.cost.currency },
        total_tokens: r.usage.totalTokens,
        latency_ms: r.latencyMs,
        created_at: r.createdAt,
      }));
    }),

    topTeams: wrap((req, res) => {
      const { from, to } = range(req);
      return service.topTeams(org(res), from, to, clampLimit(req.query.limit, 10));
    }),

    logs: wrap(async (req, res) => {
      const { from, to } = range(req);
      const query: RequestQuery = {
        organizationId: org(res),
        projectId: (req.query.projectId as string) || undefined,
        provider: (req.query.provider as string) || undefined,
        model: (req.query.model as string) || undefined,
        status: (req.query.status as string) || undefined,
        from: new Date(`${from}T00:00:00.000Z`),
        to: new Date(`${to}T23:59:59.999Z`),
      };
      const limit = clampLimit(req.query.limit, 50);
      const page = await service.logs(query, limit, req.query.cursor as string | undefined);
      return {
        items: page.items.map((r) => ({
          correlation_id: r.correlationId,
          provider: r.provider,
          model: r.model,
          status: r.status,
          cache_hit: r.cacheHit,
          latency_ms: r.latencyMs,
          usage: r.usage,
          cost: { amount: costToDecimal(r.cost), currency: r.cost.currency },
          pricing_unknown: r.pricingUnknown ?? false,
          error: r.error ?? null,
          prompt: r.prompt ?? null,
          response: r.response ?? null,
          created_at: r.createdAt,
        })),
        next_cursor: page.nextCursor,
      };
    }),
  };
}

function clampLimit(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(200, Math.floor(n));
}
