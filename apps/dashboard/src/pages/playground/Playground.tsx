import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { PageHeader } from '../../components/ui';
import { GuardrailDemos, type GuardrailDemo } from './GuardrailDemos';
import { RequestComposer } from './RequestComposer';
import { ResponsePanel } from './ResponsePanel';
import { INITIAL_DRAFT, type ChatDraft } from './request';
import { useChatRun } from './useChatRun';

export function Playground() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const [draft, setDraft] = useState<ChatDraft>(INITIAL_DRAFT);
  const update = useCallback(
    (patch: Partial<ChatDraft>) => setDraft((d) => ({ ...d, ...patch })),
    [],
  );
  const run = useChatRun();
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // A demo card fills the composer; focusing the message brings it into view (it's above the cards).
  const tryDemo = (patch: GuardrailDemo['patch']) => {
    update(patch);
    promptRef.current?.focus();
  };

  return (
    <>
      <PageHeader
        title="Playground"
        subtitle="Send a live request through the gateway and inspect what it added — cache, cost, routing, security."
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <RequestComposer
          meta={meta.data}
          draft={draft}
          onChange={update}
          promptRef={promptRef}
          busy={run.busy}
          canStop={run.busy && run.output?.mode === 'stream'}
          onSend={(body) => void run.send(body, { stream: draft.stream, optimize: draft.optimize })}
          onStop={run.stop}
        />
        <ResponsePanel busy={run.busy} error={run.error} output={run.output} />
      </div>

      <GuardrailDemos onTry={tryDemo} />
    </>
  );
}
