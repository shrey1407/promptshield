import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Icon, ShieldMark } from './icons';
import { SIDEBAR_ID, Sidebar } from './Sidebar';
import { StateBlock } from './ui';

export function Layout() {
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);

  // Dismissing the drawer (Escape, backdrop, close button) hands focus back to the menu button.
  const closeNav = () => {
    setNavOpen(false);
    menuRef.current?.focus();
  };

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNavOpen(false);
        menuRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  return (
    <div className="flex min-h-screen">
      <Sidebar open={navOpen} onClose={closeNav} onNavigate={() => setNavOpen(false)} />
      {navOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 md:hidden"
          onClick={closeNav}
          aria-hidden="true"
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Below md the sidebar is a drawer; this bar opens it. */}
        <header className="sticky top-0 z-20 flex items-center gap-2.5 border-b border-line bg-bg/85 px-4 py-3 backdrop-blur md:hidden">
          <button
            ref={menuRef}
            type="button"
            onClick={() => setNavOpen(true)}
            aria-label="Open navigation"
            aria-controls={SIDEBAR_ID}
            aria-expanded={navOpen}
            className="-ml-1.5 rounded-md p-1.5 text-ink-2 transition hover:bg-surface-hover hover:text-ink"
          >
            <Icon name="menu" />
          </button>
          <ShieldMark />
          <span className="brand-text text-[15px] font-semibold">PromptShield</span>
        </header>

        <main
          key={location.pathname}
          className="flex-1 overflow-x-hidden px-4 py-5 animate-fade-up md:px-8 md:py-7"
        >
          <div className="mx-auto max-w-[1400px]">
            {/* Pages are lazy route chunks (see App.tsx). */}
            <Suspense fallback={<StateBlock label="Loading…" />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
