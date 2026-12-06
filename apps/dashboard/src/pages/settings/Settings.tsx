import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { roleAtLeast } from '../../lib/roles';
import { Card, PageHeader, StateBlock } from '../../components/ui';
import { useAuth } from '../../components/auth-context';
import { AccountCard } from './AccountCard';
import { ConfigReference } from './ConfigReference';
import { ConnectCard } from './ConnectCard';
import { ProvidersCard } from './ProvidersCard';
import { RuntimePolicyCard } from './RuntimePolicyCard';
import { TeamCard } from './TeamCard';

export function Settings() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const { user } = useAuth();

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Connect your app, and inspect the gateway's active configuration"
      />

      <div className="space-y-4">
        <AccountCard />
        {roleAtLeast(user.role, 'admin') && <TeamCard />}
        <ConnectCard meta={meta.data} />
        {meta.isError && (
          <Card>
            <StateBlock
              tone="error"
              label={`Can't reach the gateway: ${errorMessage(meta.error)}`}
            />
          </Card>
        )}
        <RuntimePolicyCard />
        {meta.data && (
          <>
            <ConfigReference meta={meta.data} />
            <ProvidersCard meta={meta.data} />
          </>
        )}
      </div>
    </>
  );
}
