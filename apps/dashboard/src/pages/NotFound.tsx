import { Link, useLocation } from 'react-router-dom';
import { Card, PageHeader } from '../components/ui';

export function NotFound() {
  const { pathname } = useLocation();
  return (
    <>
      <PageHeader title="Page not found" />
      <Card>
        <div className="flex flex-col items-center gap-4 py-10 text-center">
          <p className="text-sm text-ink-2">
            There's no dashboard page at{' '}
            <code className="rounded bg-surface-hover px-1.5 py-0.5 text-xs text-ink">
              {pathname}
            </code>
            .
          </p>
          <Link to="/" className="btn-primary">
            Back to Overview
          </Link>
        </div>
      </Card>
    </>
  );
}
