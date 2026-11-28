// Minimal PromptShield chat example (Node 20+, no dependencies).
//   node examples/node/chat.mjs
const BASE = process.env.PROMPTSHIELD_URL ?? 'http://localhost:8080';
const KEY = process.env.PROMPTSHIELD_KEY ?? 'psk_dev_local';

const res = await fetch(`${BASE}/v1/chat`, {
  method: 'POST',
  headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    provider: process.env.PROVIDER ?? 'mock',
    model: process.env.MODEL ?? 'mock-1',
    messages: [{ role: 'user', content: 'Explain what PromptShield does in one sentence.' }],
    params: { temperature: 0 },
    metadata: { app: 'example', feature: 'demo' },
  }),
});

if (!res.ok) {
  console.error('error', res.status, await res.text());
  process.exit(1);
}
const data = await res.json();
console.log('assistant:', data.message.content);
console.log('usage:', data.usage, 'cost:', data.cost, 'cache:', data.cache);
