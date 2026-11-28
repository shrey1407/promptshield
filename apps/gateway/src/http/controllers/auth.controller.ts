import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { type AuthPrincipal, InvalidRequestError } from '@promptshield/core';
import type { AuthService } from '../../services/auth.service';

const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });

export function authController(authService: AuthService) {
  return {
    /** POST /api/auth/login — public. Email + password → session JWT. */
    login: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = loginSchema.safeParse(req.body);
        if (!parsed.success) throw new InvalidRequestError('email and password are required');
        res.json(await authService.login(parsed.data.email, parsed.data.password));
      } catch (err) {
        next(err);
      }
    },

    /** GET /api/auth/me — authenticated. Who am I (from the bearer token). */
    me: (_req: Request, res: Response): void => {
      const p = res.locals.principal as AuthPrincipal;
      res.json({
        userId: p.userId,
        organizationId: p.organizationId,
        projectId: p.projectId,
        role: p.role,
        scopes: p.scopes,
      });
    },
  };
}
