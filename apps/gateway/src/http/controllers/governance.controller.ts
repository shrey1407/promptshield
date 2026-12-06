import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  type AlertRepository,
  type AlertStatus,
  type AuditRepository,
  type AuthPrincipal,
  type Budget,
  type BudgetRepository,
  type SecurityCategory,
  type SecurityEventRepository,
  ConflictError,
  InvalidRequestError,
  NotFoundError,
  roleAllows,
} from '@promptshield/core';
import type { AuditService } from '../../services/audit.service';
import type { ThresholdService } from '../../services/threshold.service';
import { newId } from '../../utils/id';

const budgetSchema = z.object({
  projectId: z.string().optional(),
  window: z.enum(['daily', 'monthly']),
  limitUsd: z.number().positive(),
  onExceed: z.enum(['warn', 'block']).default('block'),
  thresholds: z.array(z.number().min(0).max(1)).default([0.8]),
});

const alertPatchSchema = z.object({ status: z.enum(['acknowledged', 'resolved']) });
const feedbackSchema = z.object({ label: z.enum(['tp', 'fp']) });

export interface GovernanceDeps {
  budgets: BudgetRepository;
  alerts: AlertRepository;
  audit: AuditRepository;
  auditService: AuditService;
  securityEvents: SecurityEventRepository;
  /** Present only when SECURITY_FUSION_ADAPTIVE=true. */
  thresholdService?: ThresholdService;
  /** Static fusion redact threshold — the cold-start default the feedback loop nudges from. */
  fusionRedactDefault: number;
}

export function governanceController(deps: GovernanceDeps) {
  const org = (res: Response) => (res.locals.principal as AuthPrincipal).organizationId;
  const principal = (res: Response) => res.locals.principal as AuthPrincipal;
  const limit = (req: Request, def = 50) => {
    const n = Number(req.query.limit);
    return Number.isFinite(n) && n > 0 ? Math.min(200, Math.floor(n)) : def;
  };
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const body = await fn(req, res);
        res.json(body);
      } catch (err) {
        next(err);
      }
    };

  return {
    listBudgets: wrap((_req, res) => deps.budgets.list(org(res))),

    createBudget: wrap(async (req, res) => {
      const parsed = budgetSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InvalidRequestError(parsed.error.issues.map((i) => i.message).join('; '));
      }
      const now = new Date();
      const budget: Budget = {
        id: newId('budget'),
        organizationId: org(res),
        projectId: parsed.data.projectId ?? null,
        window: parsed.data.window,
        limitMicros: Math.round(parsed.data.limitUsd * 1_000_000),
        currency: 'USD',
        onExceed: parsed.data.onExceed,
        thresholds: parsed.data.thresholds,
        createdAt: now,
        updatedAt: now,
      };
      await deps.budgets.insert(budget);
      await deps.auditService.record(
        principal(res),
        'budget.created',
        { type: 'budget', id: budget.id },
        { after: budget },
      );
      return budget;
    }),

    listAlerts: wrap((req, res) => deps.alerts.list(org(res), limit(req))),

    updateAlert: wrap(async (req, res) => {
      const parsed = alertPatchSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError('status must be acknowledged|resolved');
      // Scoped to alerts this org can see, so ids from other tenants 404. Gateway-wide alerts are
      // shared by every tenant: only admins may acknowledge/resolve them.
      const canManageGlobal = roleAllows(principal(res).role, 'admin');
      const alert = await deps.alerts.setStatus(
        org(res),
        req.params.id!,
        parsed.data.status as AlertStatus,
        canManageGlobal,
      );
      if (!alert) {
        throw new NotFoundError(
          canManageGlobal
            ? 'alert not found'
            : 'alert not found (gateway-wide alerts need an admin)',
        );
      }
      await deps.auditService.record(principal(res), `alert.${parsed.data.status}`, {
        type: 'alert',
        id: alert.id,
      });
      return alert;
    }),

    listAuditLogs: wrap((req, res) => deps.audit.list(org(res), limit(req))),

    listSecurityEvents: wrap((req, res) => deps.securityEvents.list(org(res), limit(req))),

    // ── Adaptive-threshold feedback loop (SECURITY_FUSION_ADAPTIVE) ──────────────
    // Operator labels an event ✅ correct (tp) / ❌ false-positive (fp); the loop nudges that
    // (org, category) redact threshold. No-op-safe when the flag is off.
    submitSecurityFeedback: wrap(async (req, res) => {
      if (!deps.thresholdService) {
        throw new InvalidRequestError(
          'adaptive thresholds are disabled (set SECURITY_FUSION_ADAPTIVE=true)',
        );
      }
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError('label must be "tp" or "fp"');
      const ev = await deps.securityEvents.findById(org(res), req.params.id!);
      if (!ev) throw new NotFoundError('security event not found');
      const category = (ev.topCategory ?? ev.categories[0]?.category) as
        SecurityCategory | undefined;
      if (ev.fusedScore == null || !category) {
        throw new InvalidRequestError(
          'this event has no fused score to learn from (only cross-layer fusion events do)',
        );
      }
      // One vote per (event, user), claimed atomically before the threshold moves — otherwise one
      // caller could replay a label and drag the org's threshold wherever they like.
      const vote = {
        userId: principal(res).userId,
        label: parsed.data.label,
        createdAt: new Date(),
      };
      if (!(await deps.securityEvents.addFeedback(org(res), ev.id, vote))) {
        throw new ConflictError('you have already labelled this event', 'ALREADY_LABELLED');
      }
      const learned = await deps.thresholdService.recordFeedback(
        org(res),
        category,
        ev.fusedScore,
        parsed.data.label,
        deps.fusionRedactDefault,
      );
      await deps.auditService.record(
        principal(res),
        'security.feedback',
        { type: 'securityEvent', id: ev.id },
        { after: { label: parsed.data.label, category, ...learned } },
      );
      return { category, ...learned };
    }),

    listThresholds: wrap((_req, res) =>
      deps.thresholdService
        ? deps.thresholdService.view(org(res), deps.fusionRedactDefault)
        : Promise.resolve([]),
    ),

    resetThreshold: wrap(async (req, res) => {
      if (!deps.thresholdService) throw new InvalidRequestError('adaptive thresholds are disabled');
      await deps.thresholdService.reset(org(res), req.params.category as SecurityCategory);
      await deps.auditService.record(principal(res), 'security.threshold.reset', {
        type: 'threshold',
        id: req.params.category!,
      });
      return { ok: true };
    }),
  };
}
