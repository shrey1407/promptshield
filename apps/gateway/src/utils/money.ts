/** Format integer micro-units as a human-readable USD-style amount. */
export function usdFromMicros(micros: number): string {
  const value = micros / 1_000_000;
  if (value !== 0 && Math.abs(value) < 0.01) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(2)}`;
}
