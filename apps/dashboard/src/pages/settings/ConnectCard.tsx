import { Link } from 'react-router-dom';
import type { MetaInfo } from '../../lib/types';
import { Card } from '../../components/ui';

export function ConnectCard({ meta }: { meta?: MetaInfo }) {
  // Prefer a real, credentialed provider for the example (not mock/local).
  const provider =
    meta?.providers.find((p) => p.name === meta.defaultProvider && p.configured && !p.local)
      ?.name ??
    meta?.providers.find((p) => p.configured && !p.local)?.name ??
    meta?.defaultProvider ??
    'deepseek';
  // The gateway is reachable at the dashboard's own origin: the Vite proxy in dev, nginx in prod.
  const origin = window.location.origin;
  const curl = `curl -X POST ${origin}/v1/chat \\
  -H "Authorization: Bearer psk_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "provider": "${provider}", "model": "<model-id>",
        "messages": [{ "role": "user", "content": "Hello!" }] }'`;
  const sdk = `import { PromptShield } from '@promptshield/sdk';

const ai = new PromptShield({
  baseUrl: '${origin}',
  apiKey: 'psk_YOUR_KEY',          // create one on the API Keys page
});

const res = await ai.chat({
  provider: '${provider}',
  model: '<model-id>',
  messages: [{ role: 'user', content: 'Hello!' }],
});
console.log(res.message.content, res.cost, res.cache.hit);`;
  return (
    <Card title="Connect your app">
      <p className="mb-3 text-sm text-ink-2">
        Point your app at PromptShield instead of the provider. Create a key on the{' '}
        <Link to="/keys" className="text-accent hover:underline">
          API Keys
        </Link>{' '}
        page and send it as the Bearer token — provider keys stay server-side in the gateway's env.
        Same request shape for every provider. Try it in the{' '}
        <Link to="/playground" className="text-accent hover:underline">
          Playground
        </Link>
        .
      </p>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-1 text-[10px] uppercase tracking-wide text-ink-3">cURL</div>
          <pre className="overflow-x-auto rounded-lg border border-line bg-surface-raised p-3 text-[11.5px] leading-relaxed text-ink-2">
            {curl}
          </pre>
        </div>
        <div className="min-w-0">
          <div className="mb-1 text-[10px] uppercase tracking-wide text-ink-3">TypeScript SDK</div>
          <pre className="overflow-x-auto rounded-lg border border-line bg-surface-raised p-3 text-[11.5px] leading-relaxed text-ink-2">
            {sdk}
          </pre>
        </div>
      </div>
    </Card>
  );
}
