/**
 * Boot-time seeding.
 *   ensureAdminUser — always run (any storage mode) so the dashboard admin login works. Upserts
 *     org/project + the admin user, (re)setting its password each boot. Idempotent.
 *   seedDevKey — memory mode + `pnpm seed` only: creates the known psk_ dev key so curl works.
 *   seedDevTenant — both of the above; used by scripts/seed.ts.
 */
import type { ApiKey, Logger, Organization, Project, User } from '@promptshield/core';
import type { Repositories } from './container';
import { sha256 } from './utils/id';
import { hashPassword } from './utils/auth';

export interface AdminCredentials {
  email: string;
  password: string;
}

const ORG_ID = 'org_dev';
const PROJECT_ID = 'proj_dev';
const ADMIN_USER_ID = 'user_dev';

async function insertIfAbsent<T extends { id: string }>(
  repo: { findById(id: string): Promise<T | null>; insert(e: T): Promise<T> },
  entity: T,
): Promise<void> {
  const found = await repo.findById(entity.id);
  if (!found) await repo.insert(entity);
}

/**
 * Ensure the default org/project and the dashboard admin user exist, with the given password
 * set (or reset) — so `email` + `password` can always log in. Safe to run on every boot.
 */
export async function ensureAdminUser(
  repos: Repositories,
  admin: AdminCredentials,
  logger?: Logger,
): Promise<{ organization: Organization; project: Project; user: User }> {
  const now = new Date();
  const organization: Organization = {
    id: ORG_ID,
    name: 'Dev Organization',
    slug: 'dev',
    createdAt: now,
  };
  const project: Project = {
    id: PROJECT_ID,
    organizationId: ORG_ID,
    name: 'Default',
    slug: 'default',
    createdAt: now,
  };
  await insertIfAbsent(repos.organizations, organization);
  await insertIfAbsent(repos.projects, project);

  const email = admin.email.trim().toLowerCase();
  const passwordHash = await hashPassword(admin.password);
  const existing = await repos.users.findById(ADMIN_USER_ID);
  if (existing) {
    // Refresh email + password each boot so a changed DASHBOARD_ADMIN_PASSWORD takes effect.
    await repos.users.update(ADMIN_USER_ID, {
      email,
      passwordHash,
      role: 'owner',
      projectId: PROJECT_ID,
    });
  } else {
    await repos.users.insert({
      id: ADMIN_USER_ID,
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      email,
      name: 'Admin',
      role: 'owner',
      passwordHash,
      createdAt: now,
    });
  }
  const user = (await repos.users.findById(ADMIN_USER_ID))!;
  logger?.info({ email }, 'dashboard admin user ensured');
  return { organization, project, user };
}

/** Create the known psk_ dev API key (memory mode / seed script). Idempotent by hash. */
export async function seedDevKey(
  repos: Repositories,
  devKey: string,
  logger?: Logger,
): Promise<ApiKey> {
  const hash = sha256(devKey);
  const existing = await repos.apiKeys.findByHash(hash);
  if (existing) return existing;
  const apiKey: ApiKey = {
    id: 'key_dev',
    organizationId: ORG_ID,
    projectId: PROJECT_ID,
    userId: ADMIN_USER_ID,
    name: 'Dev key',
    role: 'owner',
    prefix: devKey.slice(0, 12),
    hash,
    scopes: ['chat', 'embeddings', 'completions'],
    allowedProviders: null,
    status: 'active',
    createdAt: new Date(),
    expiresAt: null,
    lastUsedAt: null,
  };
  await repos.apiKeys.insert(apiKey);
  logger?.info({ apiKeyPrefix: apiKey.prefix }, 'dev API key seeded');
  return apiKey;
}

export interface SeededTenant {
  organization: Organization;
  project: Project;
  user: User;
  apiKey: ApiKey;
}

/** Admin user + dev API key together. Used by scripts/seed.ts (mongo) and memory-mode boot. */
export async function seedDevTenant(
  repos: Repositories,
  devKey: string,
  logger?: Logger,
  admin: AdminCredentials = { email: 'admin@promptshield.local', password: 'admin' },
): Promise<SeededTenant> {
  const { organization, project, user } = await ensureAdminUser(repos, admin, logger);
  const apiKey = await seedDevKey(repos, devKey, logger);
  return { organization, project, user, apiKey };
}
