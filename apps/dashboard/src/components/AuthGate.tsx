import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  clearSession,
  getSession,
  setSession,
  setUnauthorizedHandler,
  type Session,
  type SessionUser,
} from '../lib/auth';
import { Login } from '../pages/Login';

interface AuthCtx {
  user: SessionUser;
  logout: () => void;
}
const Ctx = createContext<AuthCtx | null>(null);

/** Access the logged-in user + logout. Only valid inside AuthGate's authed subtree. */
export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthGate');
  return v;
}

/** Gates the whole app on a valid session. No session → login screen. */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSessionState] = useState<Session | null>(() => getSession());

  useEffect(() => {
    // API client calls this on any 401 → drop to login.
    setUnauthorizedHandler(() => {
      setSessionState(null);
      qc.clear();
    });
  }, [qc]);

  if (!session) {
    return (
      <Login
        onLogin={(s) => {
          setSession(s);
          setSessionState(s);
        }}
      />
    );
  }

  const logout = () => {
    clearSession();
    qc.clear();
    setSessionState(null);
  };

  return <Ctx.Provider value={{ user: session.user, logout }}>{children}</Ctx.Provider>;
}
