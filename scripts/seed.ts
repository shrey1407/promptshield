/**
 * Seed a dev tenant (org/project/user/api-key) into the configured store.
 * Useful for STORAGE=mongo (memory mode auto-seeds at boot). Run: `pnpm seed`.
 */
import { loadConfig } from '../apps/gateway/src/config';
import { buildContainer } from '../apps/gateway/src/container';
import { seedDevTenant } from '../apps/gateway/src/bootstrap';
import { loadDotEnv } from '../apps/gateway/src/utils/dotenv';

loadDotEnv();
const config = loadConfig();
const container = await buildContainer(config);
const tenant = await seedDevTenant(container.repos, config.PROMPTSHIELD_DEV_KEY, container.logger, {
  email: config.DASHBOARD_ADMIN_EMAIL,
  password: config.DASHBOARD_ADMIN_PASSWORD,
});

container.logger.info(
  {
    organizationId: tenant.organization.id,
    projectId: tenant.project.id,
    apiKeyId: tenant.apiKey.id,
    userId: tenant.user.id,
  },
  'seed complete',
);
// The raw dev key is intentionally printed here for local development only.
console.log(`\nDev API key (Bearer token): ${config.PROMPTSHIELD_DEV_KEY}\n`);

await container.close();
process.exit(0);
