import { createContext, useContext } from 'react';
import type { SessionUser } from '../lib/auth';

export interface AuthCtx {
  user: SessionUser;
  logout: () => void;
}

export const AuthContext = createContext<AuthCtx | null>(null);

/** Access the logged-in user + logout. Only valid inside AuthGate's authed subtree. */
export function useAuth(): AuthCtx {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth outside AuthGate');
  return value;
}
