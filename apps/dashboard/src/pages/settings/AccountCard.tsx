import { Link } from 'react-router-dom';
import { Badge, Card } from '../../components/ui';
import { useAuth } from '../../components/auth-context';

export function AccountCard() {
  const { user, logout } = useAuth();
  return (
    <Card title="Account">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-ink-2">
          Signed in as <span className="font-medium text-ink">{user.email}</span>{' '}
          <Badge tone="info" dot={false}>
            {user.role}
          </Badge>
          <span className="ml-2 text-xs text-ink-3">
            You authenticate the dashboard by logging in — no key to paste. Apps use their own keys
            from{' '}
            <Link to="/keys" className="text-accent hover:underline">
              API Keys
            </Link>
            .
          </span>
        </div>
        <button onClick={logout} className="btn">
          Sign out
        </button>
      </div>
    </Card>
  );
}
