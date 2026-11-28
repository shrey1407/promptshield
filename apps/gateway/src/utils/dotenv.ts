/**
 * Loads a .env file into process.env at startup using Node's built-in loader (no dependency).
 * Real/inline environment variables take precedence; a missing .env is a no-op. Available on
 * Node 20.12+ / 21.7+ / 24; older runtimes silently skip and use the ambient environment.
 */
export function loadDotEnv(path = '.env'): void {
  try {
    const proc = process as unknown as { loadEnvFile?: (p?: string) => void };
    proc.loadEnvFile?.(path);
  } catch {
    // no .env file, or unsupported Node — fall back to the existing environment
  }
}
