import type { SessionUser } from './auth';

export type Role = SessionUser['role'];

export const ROLES: readonly Role[] = ['viewer', 'member', 'admin', 'owner'];

// Mirrors the gateway's role ladder (owner > admin > member > viewer). The gateway enforces it;
// the dashboard uses it only to hide actions that would be refused.
const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export function outranks(role: Role, other: Role): boolean {
  return RANK[role] > RANK[other];
}

/** Roles the given user may grant: their own and below. */
export function grantableRoles(role: Role): Role[] {
  return ROLES.filter((r) => !outranks(r, role));
}
