// Streaming (SSE) example (Node 20+, no dependencies).
//   node examples/node/stream.mjs
const BASE = process.env.PROMPTSHIELD_URL ?? 'http://localhost:8080';
const KEY = process.env.PROMPTSHIELD_KEY ?? 'psk_dev_local';

const res = await fetch(`${BASE}/v1/chat`, {
  method: 'POST',
  headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    provider: process.env.PROVIDER ?? 'mock',
    model: process.env.MODEL ?? 'mock-1',
    messages: [{ role: 'user', content: 'Stream a short greeting.' }],
    params: { stream: true },
  }),
});

if (!res.ok) {
  console.error('error', res.status, await res.text());
  process.exit(1);
}

const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
process.stdout.write('assistant: ');
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') {
      process.stdout.write('\n');
      process.exit(0);
    }
    const chunk = JSON.parse(payload);
    if (chunk.delta) process.stdout.write(chunk.delta);
    if (chunk.usage) console.log('\n[usage]', chunk.usage);
  }
}
