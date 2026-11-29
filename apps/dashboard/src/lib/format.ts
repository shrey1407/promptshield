export function usdFromMicros(micros: number): string {
  const usd = micros / 1_000_000;
  if (usd === 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(6)}`;
  return `$${usd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A decimal amount in its own currency ("$4.27", "CN¥12.50"). */
export function currency(amount: number, code: string, fractionDigits = 2): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amount);
  } catch {
    // Not an ISO 4217 code (e.g. a provider's "credits") — Intl rejects it.
    return `${amount.toFixed(fractionDigits)} ${code}`;
  }
}

/** A per-request cost: sub-cent amounts keep enough digits to stay non-zero. */
export function requestCost(amount: number, code: string): string {
  if (amount === 0) return currency(0, code);
  return currency(amount, code, amount < 0.01 ? 6 : 4);
}

export function num(n: number): string {
  return n.toLocaleString();
}

export function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

export function ms(n: number): string {
  return `${num(Math.round(n))} ms`;
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** A UTC calendar day ("2026-11-28") as "Nov 28" — chart axis ticks. */
export function dayLabel(isoDay: string): string {
  return new Date(`${isoDay}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
