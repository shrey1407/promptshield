import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type RequestRepository,
  InvalidRequestError,
} from '@promptshield/core';
import type { AnalyticsService } from '../../services/analytics.service';
import type { AuditService } from '../../services/audit.service';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

export interface EnterpriseDeps {
  analytics: AnalyticsService;
  requests: RequestRepository;
  auditService: AuditService;
}

/** Chargeback export (P5.7) + right-to-erasure (P5.7). */
export function enterpriseController(deps: EnterpriseDeps) {
  const org = (res: Response) => (res.locals.principal as AuthPrincipal).organizationId;

  return {
    // GET /api/export/chargeback?from&to&format=json|csv
    chargeback: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const from = (req.query.from as string) || daysAgo(30);
        const to = (req.query.to as string) || today();
        const byProject = await deps.analytics.costBreakdown(org(res), from, to, 'projectId');
        const rows = byProject.map((r) => ({
          project: r.key,
          cost_usd: r.costMicros / 1_000_000,
          requests: r.requests,
          tokens: r.totalTokens,
        }));

        if ((req.query.format as string) === 'csv') {
          const header = 'project,cost_usd,requests,tokens';
          const body = rows
            .map((r) => `${r.project},${r.cost_usd},${r.requests},${r.tokens}`)
            .join('\n');
          res.setHeader('content-type', 'text/csv');
          res.setHeader('content-disposition', 'attachment; filename="chargeback.csv"');
          res.send(`${header}\n${body}\n`);
          return;
        }
        res.json({ period: { from, to }, rows });
      } catch (err) {
        next(err);
      }
    },

    // POST /api/erasure { userId }  — GDPR right-to-erasure of raw request rows.
    erasure: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const userId = (req.body?.userId as string) ?? '';
        if (!userId) throw new InvalidRequestError('userId is required');
        const removed = await deps.requests.deleteByUser(org(res), userId);
        await deps.auditService.record(
          res.locals.principal as AuthPrincipal,
          'user.erasure',
          { type: 'user', id: userId },
          { after: { requestsDeleted: removed } },
        );
        res.json({
          userId,
          requestsDeleted: removed,
          note: 'cache entries expire by TTL; cost rollups retain anonymized aggregates',
        });
      } catch (err) {
        next(err);
      }
    },
  };
}
