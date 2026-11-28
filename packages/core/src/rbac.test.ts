import { describe, expect, it } from 'vitest';
import { roleAllows, ROLE_RANK } from './entities';

describe('RBAC role hierarchy', () => {
  it('ranks owner > admin > member > viewer', () => {
    expect(ROLE_RANK.owner).toBeGreaterThan(ROLE_RANK.admin);
    expect(ROLE_RANK.admin).toBeGreaterThan(ROLE_RANK.member);
    expect(ROLE_RANK.member).toBeGreaterThan(ROLE_RANK.viewer);
  });

  it('allows a higher or equal role and denies a lower one', () => {
    expect(roleAllows('owner', 'admin')).toBe(true);
    expect(roleAllows('admin', 'admin')).toBe(true);
    expect(roleAllows('member', 'admin')).toBe(false);
    expect(roleAllows('viewer', 'member')).toBe(false);
    expect(roleAllows('viewer', 'viewer')).toBe(true);
  });
});
