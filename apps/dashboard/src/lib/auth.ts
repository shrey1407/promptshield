/**
 * Dashboard session (human login). Stores the JWT issued by POST /api/auth/login and exposes it
 * to the API client. Replaces the old "paste a psk_ key" flow — apps still use psk_ keys for
 * /v1/*, but the dashboard operator logs in.
 */
const SESSION_KEY = 'promptshield_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  organizationId: string;
}

export interface Session {
  token: string;
  expiresAt: string;
  user: SessionUser;
}

export function getSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (s.expiresAt && new Date(s.expiresAt).getTime() < Date.now()) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function getToken(): string {
  return getSession()?.token ?? '';
}

export function setSession(s: Session): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

/** POST /api/auth/login — no bearer required. Returns the session on success. */
export async function login(email: string, password: string): Promise<Session> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message ?? `login failed (${res.status})`);
  }
  return (await res.json()) as Session;
}

// Registered by AuthGate so the API client can force a re-login on 401.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}
export function handleUnauthorized(): void {
  clearSession();
  onUnauthorized?.();
}
