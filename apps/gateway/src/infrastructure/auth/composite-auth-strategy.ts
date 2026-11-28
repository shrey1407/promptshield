import type { AuthPrincipal, AuthStrategy } from '@promptshield/core';

/** Tries each strategy in order; first non-null principal wins. Lets api-key and JWT coexist. */
export class CompositeAuthStrategy implements AuthStrategy {
  constructor(private readonly strategies: AuthStrategy[]) {}
  async authenticate(token: string): Promise<AuthPrincipal | null> {
    for (const strategy of this.strategies) {
      const principal = await strategy.authenticate(token);
      if (principal) return principal;
    }
    return null;
  }
}
