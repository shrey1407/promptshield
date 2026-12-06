import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { type AuthPrincipal, InvalidRequestError } from '@promptshield/core';
import type { ApiKeyService } from '../../services/api-key.service';
import type { SettingsService } from '../../services/settings.service';
import type { UserService } from '../../services/user.service';
import type { AuditService } from '../../services/audit.service';

const createKeySchema = z.object({
  name: z.string().min(1).max(120),
  role: z.enum(['owner', 'admin', 'member', 'viewer']).optional(),
  scopes: z.array(z.enum(['chat', 'embeddings', 'completions'])).optional(),
  allowedProviders: z.array(z.string().min(1)).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const policyPatchSchema = z.object({
  rateLimit: z.object({ requestsPerMin: z.number().int().positive() }).partial().optional(),
  cache: z
    .object({
      enabled: z.boolean(),
      ttlSeconds: z.number().int().nonnegative(),
      scope: z.enum(['global', 'org', 'project']),
      semantic: z.boolean(),
      semanticThreshold: z.number().min(0).max(1),
    })
    .partial()
    .optional(),
  security: z
    .object({
      enabled: z.boolean(),
      onViolation: z.enum(['log', 'redact', 'block']),
      scanResponses: z.boolean(),
      injectionLlm: z.boolean(),
      piiNer: z.boolean(),
      secretsScanner: z.boolean(),
      fusion: z.boolean(),
    })
    .partial()
    .optional(),
});

const createUserSchema = z.object({
  email: z.string().min(3),
  password: z.string().min(6),
  name: z.string().optional(),
  role: z.enum(['owner', 'admin', 'member', 'viewer']).optional(),
});

export interface SettingsDeps {
  apiKeys: ApiKeyService;
  settings: SettingsService;
  users: UserService;
  auditService: AuditService;
}

export function settingsController(deps: SettingsDeps) {
  const principal = (res: Response) => res.locals.principal as AuthPrincipal;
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
    listKeys: wrap((_req, res) => deps.apiKeys.list(principal(res).organizationId)),

    createKey: wrap(async (req, res) => {
      const parsed = createKeySchema.safeParse(req.body);
      if (!parsed.success)
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      const result = await deps.apiKeys.create(principal(res), {
        ...parsed.data,
        allowedProviders: parsed.data.allowedProviders ?? null,
      });
      await deps.auditService.record(principal(res), 'apikey.created', {
        type: 'apikey',
        id: result.apiKey.id,
      });
      // The `secret` is returned exactly once here and never stored in the clear.
      return result;
    }),

    revokeKey: wrap(async (req, res) => {
      const id = req.params.id;
      const masked = await deps.apiKeys.revoke(principal(res), id);
      await deps.auditService.record(principal(res), 'apikey.revoked', { type: 'apikey', id });
      return masked;
    }),

    getPolicy: wrap((_req, res) => deps.settings.getPolicy(principal(res))),

    updatePolicy: wrap(async (req, res) => {
      const parsed = policyPatchSchema.safeParse(req.body);
      if (!parsed.success)
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      const effective = await deps.settings.updatePolicy(principal(res), parsed.data);
      await deps.auditService.record(principal(res), 'policy.updated', {
        type: 'policy',
        id: principal(res).organizationId,
      });
      return effective;
    }),

    listUsers: wrap((_req, res) => deps.users.list(principal(res).organizationId)),

    createUser: wrap(async (req, res) => {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success)
        throw new InvalidRequestError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      const user = await deps.users.create(principal(res), parsed.data);
      await deps.auditService.record(principal(res), 'user.created', { type: 'user', id: user.id });
      return user;
    }),

    deleteUser: wrap(async (req, res) => {
      await deps.users.remove(principal(res), req.params.id);
      await deps.auditService.record(principal(res), 'user.deleted', {
        type: 'user',
        id: req.params.id,
      });
      return { ok: true };
    }),
  };
}
