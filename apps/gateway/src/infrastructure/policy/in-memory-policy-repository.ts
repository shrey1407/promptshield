import type { Policy, PolicyRepository } from '@promptshield/core';

/** In-memory policy overlays. Empty by default → the config defaults apply. */
export class InMemoryPolicyRepository implements PolicyRepository {
  private readonly policies: Policy[] = [];

  add(policy: Policy): void {
    this.policies.push(policy);
  }

  async findForScope(organizationId: string, projectId?: string | null): Promise<Policy[]> {
    return this.policies.filter(
      (p) =>
        p.organizationId === organizationId && (p.projectId == null || p.projectId === projectId),
    );
  }

  async getOrgPolicy(organizationId: string): Promise<Policy | null> {
    return (
      this.policies.find((p) => p.organizationId === organizationId && p.projectId == null) ?? null
    );
  }

  async upsertOrgPolicy(policy: Policy): Promise<void> {
    const i = this.policies.findIndex(
      (p) => p.organizationId === policy.organizationId && p.projectId == null,
    );
    if (i >= 0) this.policies[i] = policy;
    else this.policies.push(policy);
  }
}
