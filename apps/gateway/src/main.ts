/**
 * Entrypoint. Loads config (fail-fast), builds the DI container (which starts role-appropriate
 * workers), seeds the dev tenant in memory mode, and — unless ROLE=worker — starts the HTTP
 * server. Graceful shutdown drains in-flight requests and stops consumers/monitor.
 *
 *   ROLE=all     (default) http + workers in one process
 *   ROLE=gateway http only (requires EVENT_BUS=redis; workers run separately)
 *   ROLE=worker  workers only, no http (`pnpm worker`)
 */
import type { Server } from 'node:http';
import { DEFAULT_ADMIN_PASSWORD, DEFAULT_DEV_KEY, loadConfig } from './config';
import { buildContainer } from './container';
import { createApp } from './http/app';
import { ensureAdminUser, seedDevKey } from './bootstrap';
import { loadDotEnv } from './utils/dotenv';

async function main(): Promise<void> {
  loadDotEnv(); // populate process.env from ./.env if present (real env still wins)
  const config = loadConfig();
  const container = await buildContainer(config);
  const { logger } = container;

  // Ensure the dashboard admin login exists (any storage mode) on the processes that serve HTTP.
  if (config.ROLE !== 'worker') {
    await ensureAdminUser(
      container.repos,
      { email: config.DASHBOARD_ADMIN_EMAIL, password: config.DASHBOARD_ADMIN_PASSWORD },
      logger,
    );
    logger.info({ adminEmail: config.DASHBOARD_ADMIN_EMAIL }, 'dashboard admin login is active');
    if (config.DASHBOARD_ADMIN_PASSWORD === DEFAULT_ADMIN_PASSWORD) {
      // config.ts refuses this when NODE_ENV=production; in dev, make the risk impossible to miss.
      logger.warn(
        { adminEmail: config.DASHBOARD_ADMIN_EMAIL },
        `dashboard admin is using the default password "${DEFAULT_ADMIN_PASSWORD}" — fine for local dev; set DASHBOARD_ADMIN_PASSWORD before exposing this gateway`,
      );
    }
  }

  // The known psk_ dev key only auto-seeds in memory mode (mongo: use `pnpm seed`) — and never the
  // public default under NODE_ENV=production, where it would be a well-known owner credential.
  if (config.STORAGE === 'memory') {
    if (config.NODE_ENV === 'production' && config.PROMPTSHIELD_DEV_KEY === DEFAULT_DEV_KEY) {
      logger.warn(
        {},
        `NODE_ENV=production: not seeding the public dev key "${DEFAULT_DEV_KEY}" — sign in to the dashboard and create a key (or set PROMPTSHIELD_DEV_KEY to a private value)`,
      );
    } else {
      await seedDevKey(container.repos, config.PROMPTSHIELD_DEV_KEY, logger);
      logger.info(
        { key: config.PROMPTSHIELD_DEV_KEY },
        'memory mode: dev API key is active (Bearer token)',
      );
    }
  }

  let server: Server | undefined;
  if (config.ROLE !== 'worker') {
    const app = createApp(container);
    server = app.listen(config.PORT, () => {
      logger.info(
        { port: config.PORT, role: config.ROLE, defaultProvider: config.DEFAULT_PROVIDER },
        'PromptShield gateway listening',
      );
    });
  } else {
    logger.info({ role: 'worker' }, 'PromptShield worker started (no HTTP)');
  }

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'shutting down');
    const finish = () => void container.close().then(() => process.exit(0));
    if (server) server.close(finish);
    else void finish();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
