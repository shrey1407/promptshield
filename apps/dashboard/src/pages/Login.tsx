import { useState, type FormEvent } from 'react';
import { login, type Session } from '../lib/auth';
import { ShieldMark } from '../components/icons';

// The dev-default credentials are only hinted (and prefilled) in `vite dev` — never in a
// production build, where they'd advertise a working owner login to anyone who opens the page.
const SHOW_DEV_DEFAULTS = import.meta.env.DEV;

export function Login({ onLogin }: { onLogin: (s: Session) => void }) {
  const [email, setEmail] = useState(SHOW_DEV_DEFAULTS ? 'admin@promptshield.local' : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin(await login(email.trim(), password));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <ShieldMark className="h-8 w-8" />
          <div className="brand-text text-xl font-semibold">PromptShield</div>
          <div className="text-xs uppercase tracking-[0.18em] text-ink-3">Dashboard sign in</div>
        </div>

        <form onSubmit={submit} className="card space-y-4 p-6">
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Email</span>
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              autoComplete="username"
              className="field w-full"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Password</span>
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              autoComplete="current-password"
              className="field w-full"
            />
          </label>

          {error && (
            <div
              className="rounded-lg border p-2.5 text-sm"
              style={{
                borderColor: 'rgba(208,59,59,0.35)',
                background: 'rgba(208,59,59,0.06)',
                color: '#f26d6d',
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !password}
            className="btn-primary w-full disabled:opacity-50"
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {SHOW_DEV_DEFAULTS && (
          <p className="mt-4 text-center text-[11px] leading-relaxed text-ink-3">
            Dev default:{' '}
            <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">
              admin@promptshield.local
            </code>{' '}
            / password <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">admin</code>.
            Set{' '}
            <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">
              DASHBOARD_ADMIN_PASSWORD
            </code>{' '}
            on the gateway to change it.
          </p>
        )}
      </div>
    </div>
  );
}
