import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type Role,
  ForbiddenError,
  roleAllows,
  UnauthorizedError,
} from '@promptshield/core';

/** Require at least `min` role (owner > admin > member > viewer). See docs/15-development-plan.md (P4.5). */
export function requireRole(min: Role) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const principal = res.locals.principal as AuthPrincipal | undefined;
    if (!principal) return next(new UnauthorizedError('not authenticated'));
    if (!roleAllows(principal.role, min)) {
      return next(new ForbiddenError(`this action requires the '${min}' role or higher`));
    }
    next();
  };
}
