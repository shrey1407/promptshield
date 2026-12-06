import { useEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, ShieldMark } from './icons';
import { api } from '../lib/api';
import { roleAtLeast, type Role } from '../lib/roles';
import { useAuth } from './auth-context';

type NavItem = { to: string; label: string; icon: string; end?: boolean; minRole?: Role };

const NAV_GROUPS: Array<{ heading: string; items: NavItem[] }> = [
  {
    heading: 'Gateway',
    items: [
      { to: '/start', label: 'Get Started', icon: 'start' },
      { to: '/playground', label: 'Playground', icon: 'playground' },
      { to: '/compare', label: 'Compare', icon: 'compare' },
      { to: '/models', label: 'Models', icon: 'models' },
      { to: '/keys', label: 'API Keys', icon: 'keys', minRole: 'admin' },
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

export const SIDEBAR_ID = 'app-sidebar';

/**
 * App navigation: a sticky column from the md breakpoint up; below it, an off-canvas drawer that
 * the Layout's top bar opens (`open`). Off-screen it's `invisible`, so its links leave the tab order.
 */
export function Sidebar({
  open,
  onClose,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: () => void;
}) {
  const { user } = useAuth();
  const closeRef = useRef<HTMLButtonElement>(null);

  // Opening the drawer moves focus into it (only ever true below md).
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  return (
    <aside
      id={SIDEBAR_ID}
      aria-label="Main navigation"
      className={`flex w-60 shrink-0 flex-col border-r border-line bg-surface px-4 py-6 glass md:sticky md:top-0 md:h-screen max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:transition-[transform,visibility] max-md:duration-200 ${
        open ? '' : 'max-md:invisible max-md:-translate-x-full'
      }`}
    >
      <div className="mb-7 flex items-center gap-2.5 px-2">
        <ShieldMark />
        <div className="leading-tight">
          <div className="brand-text text-[15px] font-semibold">PromptShield</div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-ink-3">AI Gateway</div>
        </div>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close navigation"
          className="ml-auto rounded-md p-1.5 text-ink-3 transition hover:bg-surface-hover hover:text-ink md:hidden"
        >
          <Icon name="close" />
        </button>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto">
        {NAV_GROUPS.map((group) => (
          <div key={group.heading}>
            <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3/70">
              {group.heading}
            </div>
            <div className="space-y-0.5">
              {group.items
                .filter((item) => !item.minRole || roleAtLeast(user.role, item.minRole))
                .map((item) => (
                  <NavItemLink key={item.to} item={item} onNavigate={onNavigate} />
                ))}
            </div>
          </div>
        ))}
      </nav>

      <NavLink
        to="/settings"
        onClick={onNavigate}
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
  );
}

function NavItemLink({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  return (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onNavigate}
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
  );
}

function ConnectionStatus() {
  const meta = useQuery({
    queryKey: ['meta'],
    queryFn: () => api.meta(),
    refetchInterval: 20_000,
    retry: false,
  });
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
          {ok && (
            <span
              className="absolute inline-flex h-full w-full animate-pulse-soft rounded-full opacity-70"
              style={{ background: color }}
            />
          )}
          <span
            className="relative inline-flex h-2 w-2 rounded-full"
            style={{ background: color }}
          />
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
      <button
        onClick={logout}
        title="Sign out"
        className="rounded-md px-2 py-1 text-[11px] text-ink-3 transition hover:bg-surface-hover hover:text-ink"
      >
        Sign out
      </button>
    </div>
  );
}
