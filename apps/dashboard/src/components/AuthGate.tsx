import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  clearSession,
  getSession,
  setSession,
  setUnauthorizedHandler,
  type Session,
} from '../lib/auth';
import { Login } from '../pages/Login';
import { AuthContext } from './auth-context';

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

  return (
    <AuthContext.Provider value={{ user: session.user, logout }}>{children}</AuthContext.Provider>
  );
}
