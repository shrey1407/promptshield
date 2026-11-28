import type { NextFunction, Request, Response } from 'express';
import type { HealthService } from '../../services/health.service';
import type { BillingService } from '../../services/billing.service';

/** GET /api/health/providers and /api/billing/providers. */
export function healthApiController(health: HealthService, billing: BillingService) {
  const wrap =
    (fn: () => Promise<unknown>) =>
    async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        res.json(await fn());
      } catch (err) {
        next(err);
      }
    };

  return {
    providers: wrap(() => health.comparison()),
    billing: wrap(async () => {
      const snapshot = await billing.snapshot();
      return snapshot.map((b) => ({
        provider: b.provider,
        available: b.available,
        category: b.category ?? 'llm',
        balance:
          b.balanceMicros != null
            ? { amount: b.balanceMicros / 1_000_000, currency: b.currency ?? 'USD' }
            : null,
        display: b.display ?? null,
        detail: b.detail ?? null,
      }));
    }),
  };
}
