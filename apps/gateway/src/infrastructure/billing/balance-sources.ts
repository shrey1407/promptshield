/**
 * Built-in balance sources for non-LLM AI services. Each is enabled by its API-key env var and
 * knows its own endpoint + auth + parser. Add a service = one class here. See the Health page's
 * "Billing & credits" section. (LLM-provider balances come from ProviderAdapter.getBilling.)
 */
import type { BalanceSource, BillingInfo } from '@promptshield/core';

abstract class HttpBalanceSource implements BalanceSource {
  abstract readonly name: string;
  abstract readonly category: string;
  constructor(protected readonly key?: string) {}
  enabled(): boolean {
    return !!this.key;
  }
  async fetch(signal: AbortSignal): Promise<BillingInfo> {
    if (!this.key)
      return {
        provider: this.name,
        category: this.category,
        available: false,
        detail: 'missing credential',
      };
    try {
      return await this.query(signal);
    } catch (err) {
      return {
        provider: this.name,
        category: this.category,
        available: false,
        detail: err instanceof Error ? err.message : 'error',
      };
    }
  }
  protected abstract query(signal: AbortSignal): Promise<BillingInfo>;
  protected fail(detail: string): BillingInfo {
    return { provider: this.name, category: this.category, available: false, detail };
  }
  /** Surface the provider's own error message (e.g. "missing permission user_read"). */
  protected async failFromResponse(res: Response): Promise<BillingInfo> {
    const body = await res.text().catch(() => '');
    let msg = `HTTP ${res.status}`;
    try {
      const j = JSON.parse(body) as {
        detail?: { message?: string } | string;
        error?: { message?: string };
        message?: string;
      };
      msg =
        (typeof j.detail === 'object' ? j.detail?.message : undefined) ??
        (typeof j.detail === 'string' ? j.detail : undefined) ??
        j.error?.message ??
        j.message ??
        msg;
    } catch {
      /* non-JSON body */
    }
    return this.fail(msg);
  }
}

/** ElevenLabs (TTS) — character quota. GET /v1/user/subscription (xi-api-key). */
export class ElevenLabsSource extends HttpBalanceSource {
  readonly name = 'elevenlabs';
  readonly category = 'voice';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
      headers: { 'xi-api-key': this.key! },
      signal,
    });
    if (!res.ok) return this.failFromResponse(res);
    const d = (await res.json()) as {
      character_count?: number;
      character_limit?: number;
      tier?: string;
    };
    if (d.character_limit == null) return this.fail('no quota in response');
    const left = Math.max(0, d.character_limit - (d.character_count ?? 0));
    return {
      provider: this.name,
      category: this.category,
      available: true,
      display: `${left.toLocaleString()} / ${d.character_limit.toLocaleString()} chars`,
      detail: d.tier ? `tier: ${d.tier}` : undefined,
    };
  }
}

/** Apify (scraping) — monthly USD usage vs cap. GET /v2/users/me/limits (Bearer). */
export class ApifySource extends HttpBalanceSource {
  readonly name = 'apify';
  readonly category = 'scrape';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch('https://api.apify.com/v2/users/me/limits', {
      headers: { authorization: `Bearer ${this.key!}` },
      signal,
    });
    if (!res.ok) return this.failFromResponse(res);
    const d = (await res.json()) as {
      data?: { limits?: { maxMonthlyUsageUsd?: number }; current?: { monthlyUsageUsd?: number } };
    };
    const cap = d.data?.limits?.maxMonthlyUsageUsd;
    const used = d.data?.current?.monthlyUsageUsd ?? 0;
    if (cap == null) return this.fail('no usage limit in response');
    return {
      provider: this.name,
      category: this.category,
      available: true,
      balanceMicros: Math.max(0, Math.round((cap - used) * 1_000_000)),
      currency: 'USD',
      display: `$${(cap - used).toFixed(2)} of $${cap.toFixed(2)} left this month`,
    };
  }
}

/** Parallel (web research) — best-effort; only an add-to-balance API is documented publicly. */
export class ParallelSource extends HttpBalanceSource {
  readonly name = 'parallel';
  readonly category = 'search';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch('https://api.parallel.ai/v1beta/balance', {
      headers: { 'x-api-key': this.key! },
      signal,
    });
    if (!res.ok) return this.fail('no public GET balance endpoint');
    const d = (await res.json()) as { balance?: number; currency?: string };
    if (d.balance == null) return this.fail('no balance in response');
    return {
      provider: this.name,
      category: this.category,
      available: true,
      balanceMicros: Math.round(d.balance * 1_000_000),
      currency: d.currency ?? 'USD',
    };
  }
}

/** Firecrawl (scraping) — team credit balance. GET /v2/team/credit-usage (Bearer). */
export class FirecrawlSource extends HttpBalanceSource {
  readonly name = 'firecrawl';
  readonly category = 'scrape';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch('https://api.firecrawl.dev/v2/team/credit-usage', {
      headers: { authorization: `Bearer ${this.key!}` },
      signal,
    });
    if (!res.ok) return this.failFromResponse(res);
    const j = (await res.json()) as {
      remainingCredits?: number;
      planCredits?: number;
      data?: { remainingCredits?: number; planCredits?: number };
    };
    const remaining = j.remainingCredits ?? j.data?.remainingCredits;
    const plan = j.planCredits ?? j.data?.planCredits;
    if (remaining == null) return this.fail('no credits in response');
    return {
      provider: this.name,
      category: this.category,
      available: true,
      display:
        plan != null
          ? `${remaining.toLocaleString()} / ${plan.toLocaleString()} credits`
          : `${remaining.toLocaleString()} credits`,
    };
  }
}

/** SerpAPI (search) — plan searches left. GET /account.json?api_key= (query-param auth). */
export class SerpApiSource extends HttpBalanceSource {
  readonly name = 'serpapi';
  readonly category = 'search';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch(
      `https://serpapi.com/account.json?api_key=${encodeURIComponent(this.key!)}`,
      { signal },
    );
    if (!res.ok) return this.failFromResponse(res);
    const d = (await res.json()) as { plan_searches_left?: number; total_searches_left?: number };
    const left = d.plan_searches_left ?? d.total_searches_left;
    if (left == null) return this.fail('no searches left in response');
    return {
      provider: this.name,
      category: this.category,
      available: true,
      display: `${left.toLocaleString()} searches left`,
    };
  }
}

/**
 * Jina AI (embeddings / reader / reranker) — token balance. UNOFFICIAL: Jina exposes no
 * documented balance API; this hits the same internal endpoint the dashboard uses
 * (embeddings-dashboard-api.jina.ai). Undocumented + unversioned → may break anytime, so we
 * parse defensively and fail gracefully. Auth via ?api_key= (dashboard-style) + Bearer header.
 */
export class JinaSource extends HttpBalanceSource {
  readonly name = 'jina';
  readonly category = 'embeddings';
  protected async query(signal: AbortSignal): Promise<BillingInfo> {
    const res = await fetch(
      `https://embeddings-dashboard-api.jina.ai/api/v1/api_key/user?api_key=${encodeURIComponent(this.key!)}`,
      {
        headers: { authorization: `Bearer ${this.key!}`, accept: 'application/json' },
        signal,
      },
    );
    if (!res.ok) return this.fail(`unofficial endpoint: HTTP ${res.status}`);
    const d = (await res.json()) as {
      wallet?: { total_tokens?: number; used_tokens?: number; remaining_tokens?: number };
      total_tokens?: number;
      used_tokens?: number;
      remaining_tokens?: number;
    };
    const w = d.wallet ?? d;
    const total = w.total_tokens ?? d.total_tokens;
    const used = w.used_tokens ?? d.used_tokens ?? 0;
    const remaining =
      w.remaining_tokens ?? d.remaining_tokens ?? (total != null ? total - used : undefined);
    if (remaining == null) return this.fail('unofficial endpoint: unrecognized response');
    return {
      provider: this.name,
      category: this.category,
      available: true,
      display:
        total != null
          ? `${remaining.toLocaleString()} / ${total.toLocaleString()} tokens`
          : `${remaining.toLocaleString()} tokens`,
      detail: 'unofficial endpoint',
    };
  }
}

/** Build the enabled balance sources from env (only those with an API key configured). */
export function buildBalanceSources(env: NodeJS.ProcessEnv): BalanceSource[] {
  return [
    new ElevenLabsSource(env.ELEVENLABS_API_KEY),
    new ApifySource(env.APIFY_API_KEY ?? env.APIFY_TOKEN),
    new ParallelSource(env.PARALLEL_API_KEY),
    new FirecrawlSource(env.FIRECRAWL_API_KEY),
    new SerpApiSource(env.SERPAPI_API_KEY),
    new JinaSource(env.JINA_API_KEY),
  ].filter((s) => s.enabled());
}
