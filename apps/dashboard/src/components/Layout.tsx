import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, ShieldMark } from './icons';
import { api } from '../lib/api';
import { useAuth } from './AuthGate';

type NavItem = { to: string; label: string; icon: string; end?: boolean; adminOnly?: boolean };

const NAV_GROUPS: Array<{ heading: string; items: NavItem[] }> = [
  {
    heading: 'Gateway',
    items: [
      { to: '/start', label: 'Get Started', icon: 'start' },
      { to: '/playground', label: 'Playground', icon: 'playground' },
      { to: '/compare', label: 'Compare', icon: 'compare' },
      { to: '/models', label: 'Models', icon: 'models' },
      { to: '/keys', label: 'API Keys', icon: 'keys', adminOnly: true },
    ],
  },
  {
    heading: 'Analytics',
    items: [
      { to: '/', label: 'Overview', icon: 'overview', end: true },
      { to: '/usage', label: 'Usage', icon: 'usage' },
      { to: '/cost', label: 'Cost', icon: 'cost' },
      { to: '/logs', label: 'Logs', icon: 'logs' },
    ],
  },
  {
    heading: 'Operations',
    items: [
      { to: '/health', label: 'Health', icon: 'health' },
      { to: '/security', label: 'Security', icon: 'security' },
      { to: '/budgets', label: 'Budgets', icon: 'budgets' },
      { to: '/alerts', label: 'Alerts', icon: 'alerts' },
    ],
  },
  {
    heading: 'Build',
    items: [{ to: '/labs', label: 'Labs', icon: 'labs' }],
  },
];

function ConnectionStatus() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta(), refetchInterval: 20_000, retry: false });
  const ok = meta.isSuccess;
  const color = ok ? '#0ca30c' : meta.isLoading ? '#64646f' : '#ec835a';
  const label = ok
    ? `Connected · v${meta.data.version}`
    : meta.isLoading
      ? 'Connecting…'
      : 'Gateway unreachable';
  return (
    <div className="mt-6 space-y-1 px-3 text-[11px] text-ink-3">
      <div className="flex items-center gap-2">
        <span className="relative flex h-2 w-2">
          {ok && <span className="absolute inline-flex h-full w-full animate-pulse-soft rounded-full opacity-70" style={{ background: color }} />}
          <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: color }} />
        </span>
        <span style={{ color: ok ? undefined : color }}>{label}</span>
      </div>
      {ok && (
        <div className="pl-4 text-[10px] uppercase tracking-wide text-ink-3/80">
          {meta.data.backends.storage} · {meta.data.backends.cache} · {meta.data.backends.eventBus}
        </div>
      )}
    </div>
  );
}

function Account() {
  const { user, logout } = useAuth();
  return (
    <div className="mt-4 flex items-center gap-2 border-t border-line pt-3">
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-hover text-[11px] font-semibold text-ink">
        {user.email.slice(0, 1).toUpperCase()}
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-xs text-ink">{user.email}</div>
        <div className="text-[10px] uppercase tracking-wide text-ink-3">{user.role}</div>
      </div>
      <button onClick={logout} title="Sign out" className="rounded-md px-2 py-1 text-[11px] text-ink-3 transition hover:bg-surface-hover hover:text-ink">
        Sign out
      </button>
    </div>
  );
}

export function Layout() {
  const location = useLocation();
  const { user } = useAuth();
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-surface px-4 py-6 glass">
        <div className="mb-7 flex items-center gap-2.5 px-2">
          <ShieldMark />
          <div className="leading-tight">
            <div className="brand-text text-[15px] font-semibold">PromptShield</div>
            <div className="text-[10px] uppercase tracking-[0.18em] text-ink-3">AI Gateway</div>
          </div>
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto">
          {NAV_GROUPS.map((group) => (
            <div key={group.heading}>
              <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3/70">
                {group.heading}
              </div>
              <div className="space-y-0.5">
                {group.items
                  .filter((item) => !item.adminOnly || user.role === 'admin' || user.role === 'owner')
                  .map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                        isActive ? 'text-ink' : 'text-ink-2 hover:bg-surface-hover hover:text-ink'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span
                            className="absolute inset-0 -z-0 rounded-lg"
                            style={{
                              background: 'linear-gradient(90deg, rgba(57,135,229,0.16), rgba(144,133,233,0.06))',
                              boxShadow: 'inset 0 0 0 1px rgba(57,135,229,0.25)',
                            }}
                          />
                        )}
                        {isActive && (
                          <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-accent" />
                        )}
                        <Icon
                          name={item.icon}
                          className={`relative z-10 transition ${isActive ? 'text-accent' : 'text-ink-3 group-hover:text-ink-2'}`}
                        />
                        <span className="relative z-10">{item.label}</span>
                      </>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <NavLink
          to="/settings"
          className={({ isActive }) =>
            `mt-4 flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
              isActive ? 'text-ink' : 'text-ink-2 hover:bg-surface-hover hover:text-ink'
            }`
          }
        >
          <Icon name="settings" className="text-ink-3" />
          <span>Settings</span>
        </NavLink>

        <Account />
        <ConnectionStatus />
      </aside>

      <main key={location.pathname} className="flex-1 overflow-x-hidden px-8 py-7 animate-fade-up">
        <div className="mx-auto max-w-[1400px]">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
