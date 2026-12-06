/**
 * Composition root — wires ports to concrete adapters based on config. This is the ONE
 * place that knows which backend is in use; everything else depends on ports.
 * Also starts role-appropriate background work (event consumers + monitor).
 * See docs/11-design-patterns.md §11.3 and docs/17-production-readiness.md §deploy.
 */
import { randomBytes } from 'node:crypto';
import {
  type AlertRepository,
  type ApiKeyRepository,
  type AuditRepository,
  type AuthStrategy,
  type BudgetRepository,
  type CacheEntryRepository,
  type CacheStore,
  type CredentialResolver,
  type EventBus,
  type Logger,
  type Organization,
  type PolicyRepository,
  type Project,
  type ProviderHealthRepository,
  type PromptTemplateRepository,
  type ProviderRegistry,
  type RateLimiter,
  type Repository,
  type RequestRepository,
  type RollupRepository,
  type ScorecardRepository,
  type SecurityEventRepository,
  type SpendStore,
  type ThresholdRepository,
  type UserRepository,
} from '@promptshield/core';
import { InMemoryProviderRegistry, registerBuiltInProviders } from '@promptshield/providers';
import type { Db } from 'mongodb';
import type { Config } from './config';
import { createLogger } from './utils/logger';
import { ApiKeyAuthStrategy } from './infrastructure/auth/api-key-auth-strategy';
import { JwtAuthStrategy } from './infrastructure/auth/jwt-auth-strategy';
import { CompositeAuthStrategy } from './infrastructure/auth/composite-auth-strategy';
import { EnvCredentialResolver } from './infrastructure/credential/env-credential-resolver';
import { FileCredentialResolver } from './infrastructure/credential/file-credential-resolver';
import {
  InMemoryRoutingStrategyRegistry,
  registerBuiltInRoutingStrategies,
} from './infrastructure/routing/routing-strategies';
import { InMemorySemanticCache } from './infrastructure/cache/semantic-cache';
import {
  InMemoryPromptTemplateRepository,
  MongoPromptTemplateRepository,
} from './infrastructure/prompts/prompt-template-repositories';
import {
  InMemoryScorecardRepository,
  MongoScorecardRepository,
} from './infrastructure/eval/scorecard-repositories';
import { InMemoryCacheStore } from './infrastructure/memory/in-memory-cache';
import { InMemoryEventBus } from './infrastructure/memory/in-memory-event-bus';
import { RedisStreamsEventBus } from './infrastructure/events/redis-streams-event-bus';
import {
  InMemoryApiKeyRepository,
  InMemoryRepository,
  InMemoryRequestRepository,
  InMemoryUserRepository,
} from './infrastructure/memory/in-memory-repositories';
import { connectMongo, type MongoHandle } from './infrastructure/mongo/mongo-client';
import {
  MongoApiKeyRepository,
  MongoRepository,
  MongoRequestRepository,
  MongoUserRepository,
} from './infrastructure/mongo/mongo-repositories';
import { createRedis } from './infrastructure/redis/redis-client';
import { RedisCacheStore } from './infrastructure/redis/redis-cache';
import { InMemoryRateLimiter } from './infrastructure/ratelimit/in-memory-rate-limiter';
import { RedisRateLimiter } from './infrastructure/ratelimit/redis-rate-limiter';
import { InMemoryPolicyRepository } from './infrastructure/policy/in-memory-policy-repository';
import { MongoPolicyRepository } from './infrastructure/policy/mongo-policy-repository';
import { InMemoryCacheEntryRepository } from './infrastructure/analytics/in-memory-cache-entry-repository';
import { MongoCacheEntryRepository } from './infrastructure/analytics/mongo-cache-entry-repository';
import { InMemoryRollupRepository } from './infrastructure/analytics/in-memory-rollup-repository';
import { MongoRollupRepository } from './infrastructure/analytics/mongo-rollup-repository';
import {
  InMemoryDetectorRegistry,
  registerBuiltInDetectors,
} from './infrastructure/security/detectors';
import {
  InMemorySecurityEventRepository,
  MongoSecurityEventRepository,
} from './infrastructure/security/security-event-repositories';
import {
  InMemoryThresholdRepository,
  MongoThresholdRepository,
} from './infrastructure/security/threshold-repositories';
import { InMemorySpendStore, RedisSpendStore } from './infrastructure/budget/spend-store';
import {
  InMemoryBudgetRepository,
  MongoBudgetRepository,
} from './infrastructure/budget/budget-repositories';
import {
  InMemoryAlertRepository,
  MongoAlertRepository,
} from './infrastructure/alerting/alert-repositories';
import {
  InMemoryAlertChannelRegistry,
  LogAlertChannel,
  WebhookAlertChannel,
} from './infrastructure/alerting/alert-channels';
import {
  InMemoryAuditRepository,
  MongoAuditRepository,
} from './infrastructure/audit/audit-repositories';
import {
  InMemoryProviderHealthRepository,
  MongoProviderHealthRepository,
} from './infrastructure/health/provider-health-repositories';
import { buildBalanceSources } from './infrastructure/billing/balance-sources';
import { ChatService } from './services/chat.service';
import { EmbeddingsService } from './services/embeddings.service';
import { PolicyService } from './services/policy.service';
import { AnalyticsService } from './services/analytics.service';
import { SecurityService } from './services/security.service';
import { ThresholdService } from './services/threshold.service';
import { HttpInjectionClassifier, LlmInjectionClassifier } from './services/injection-classifier';
import { HttpPiiNerDetector } from './services/pii-ner-detector';
import { HttpSecretsScanner } from './services/secrets-scanner';
import { BudgetService } from './services/budget.service';
import { AuditService } from './services/audit.service';
import { HealthService } from './services/health.service';
import { BillingService } from './services/billing.service';
import { RoutingService } from './services/routing.service';
import { PromptOptimizer } from './services/prompt-optimizer';
import { TemplateService } from './services/template.service';
import { EvalService } from './services/eval.service';
import { WorkflowService } from './services/workflow.service';
import { PromptAnalyzer } from './services/prompt-analyzer';
import { ErrorExplainerService } from './services/error-explainer';
import { ComparisonService } from './services/comparison.service';
import { ApiKeyService } from './services/api-key.service';
import { SettingsService } from './services/settings.service';
import { AuthService } from './services/auth.service';
import { UserService } from './services/user.service';
import { registerUsageRecorder } from './workers/usage-recorder';
import { registerAggregator } from './workers/aggregator';
import { registerSecurityRecorder } from './workers/security-recorder';
import { registerAlertEngine } from './workers/alert-engine';
import { registerAlertDispatcher } from './workers/alert-dispatcher';
import { registerAuditRecorder } from './workers/audit-recorder';
import { startMonitor } from './workers/monitor';

export interface Repositories {
  apiKeys: ApiKeyRepository;
  requests: RequestRepository;
  organizations: Repository<Organization>;
  projects: Repository<Project>;
  users: UserRepository;
  budgets: BudgetRepository;
  alerts: AlertRepository;
  audit: AuditRepository;
  securityEvents: SecurityEventRepository;
  providerHealth: ProviderHealthRepository;
  promptTemplates: PromptTemplateRepository;
  scorecards: ScorecardRepository;
}

export interface Container {
  config: Config;
  logger: Logger;
  registry: ProviderRegistry;
  cache: CacheStore;
  events: EventBus;
  repos: Repositories;
  authStrategy: AuthStrategy;
  credentials: CredentialResolver;
  rateLimiter: RateLimiter;
  policyService: PolicyService;
  chatService: ChatService;
  embeddingsService: EmbeddingsService;
  analyticsService: AnalyticsService;
  securityService: SecurityService;
  /** Present only when SECURITY_FUSION_ADAPTIVE=true — the adaptive-threshold feedback loop. */
  thresholdService?: ThresholdService;
  budgetService: BudgetService;
  auditService: AuditService;
  healthService: HealthService;
  billingService: BillingService;
  templateService: TemplateService;
  evalService: EvalService;
  workflowService: WorkflowService;
  promptAnalyzer: PromptAnalyzer;
  errorExplainer: ErrorExplainerService;
  comparisonService: ComparisonService;
  apiKeyService: ApiKeyService;
  settingsService: SettingsService;
  authService: AuthService;
  userService: UserService;
  close(): Promise<void>;
}

export async function buildContainer(config: Config): Promise<Container> {
  const logger = createLogger(config.LOG_LEVEL);

  if (config.ROLE !== 'all' && config.EVENT_BUS !== 'redis') {
    throw new Error(
      'ROLE split (gateway/worker) requires EVENT_BUS=redis for cross-process events',
    );
  }
  const runsWorkers = config.ROLE !== 'gateway';

  const registry = new InMemoryProviderRegistry();
  registerBuiltInProviders(registry);
  const detectors = new InMemoryDetectorRegistry();
  registerBuiltInDetectors(detectors);

  const closers: Array<() => Promise<void>> = [];

  // ── Storage ────────────────────────────────────────────────────────────
  let repos: Repositories;
  let policyRepo: PolicyRepository;
  let thresholdRepo: ThresholdRepository;
  let cacheEntries: CacheEntryRepository;
  let rollupRepo: RollupRepository;
  if (config.STORAGE === 'mongo') {
    const mongo: MongoHandle = await connectMongo(config.MONGO_URI, config.MONGO_DB);
    closers.push(() => mongo.close());
    const db: Db = mongo.db;
    const apiKeys = new MongoApiKeyRepository(db);
    const requests = new MongoRequestRepository(db);
    const rollups = new MongoRollupRepository(db);
    const alerts = new MongoAlertRepository(db);
    const audit = new MongoAuditRepository(db);
    const securityEvents = new MongoSecurityEventRepository(db);
    const users = new MongoUserRepository(db);
    await Promise.all([
      apiKeys.ensureIndexes(),
      requests.ensureIndexes(),
      rollups.ensureIndexes(),
      alerts.ensureIndexes(),
      audit.ensureIndexes(),
      securityEvents.ensureIndexes(),
      users.ensureIndexes(),
    ]);
    repos = {
      apiKeys,
      requests,
      organizations: new MongoRepository<Organization>(db, 'organizations'),
      projects: new MongoRepository<Project>(db, 'projects'),
      users,
      budgets: new MongoBudgetRepository(db),
      alerts,
      audit,
      securityEvents,
      providerHealth: new MongoProviderHealthRepository(db),
      promptTemplates: new MongoPromptTemplateRepository(db),
      scorecards: new MongoScorecardRepository(db),
    };
    policyRepo = new MongoPolicyRepository(db);
    thresholdRepo = new MongoThresholdRepository(db);
    cacheEntries = new MongoCacheEntryRepository(db);
    rollupRepo = rollups;
    logger.info({ db: config.MONGO_DB }, 'storage: mongo');
  } else {
    repos = {
      apiKeys: new InMemoryApiKeyRepository(),
      requests: new InMemoryRequestRepository(),
      organizations: new InMemoryRepository<Organization>(),
      projects: new InMemoryRepository<Project>(),
      users: new InMemoryUserRepository(),
      budgets: new InMemoryBudgetRepository(),
      alerts: new InMemoryAlertRepository(),
      audit: new InMemoryAuditRepository(),
      securityEvents: new InMemorySecurityEventRepository(),
      providerHealth: new InMemoryProviderHealthRepository(),
      promptTemplates: new InMemoryPromptTemplateRepository(),
      scorecards: new InMemoryScorecardRepository(),
    };
    policyRepo = new InMemoryPolicyRepository();
    thresholdRepo = new InMemoryThresholdRepository();
    cacheEntries = new InMemoryCacheEntryRepository();
    rollupRepo = new InMemoryRollupRepository();
    logger.info({}, 'storage: memory');
  }

  // ── Redis (shared, non-blocking) — created if cache or event bus needs it ──
  let redis: ReturnType<typeof createRedis> | undefined;
  if (config.CACHE === 'redis' || config.EVENT_BUS === 'redis') {
    redis = createRedis(config.REDIS_URL);
    const r = redis;
    closers.push(async () => {
      r.disconnect();
    });
  }

  const cache: CacheStore =
    config.CACHE === 'redis' ? new RedisCacheStore(redis!, logger) : new InMemoryCacheStore();
  const rateLimiter: RateLimiter =
    config.CACHE === 'redis' ? new RedisRateLimiter(redis!) : new InMemoryRateLimiter();
  const spendStore: SpendStore =
    config.CACHE === 'redis' ? new RedisSpendStore(redis!) : new InMemorySpendStore();
  logger.info({ backend: config.CACHE }, 'cache + rate-limit + spend');

  // ── Event bus ────────────────────────────────────────────────────────────
  let events: EventBus;
  let redisBus: RedisStreamsEventBus | undefined;
  if (config.EVENT_BUS === 'redis') {
    redisBus = new RedisStreamsEventBus(
      redis!,
      () => createRedis(config.REDIS_URL),
      logger,
      `${config.ROLE}-${process.pid}`,
    );
    events = redisBus;
    logger.info({}, 'event bus: redis-streams');
  } else {
    events = new InMemoryEventBus(logger);
    logger.info({}, 'event bus: memory');
  }

  // ── Alert channels ─────────────────────────────────────────────────────────
  const alertChannels = new InMemoryAlertChannelRegistry();
  alertChannels.register(new LogAlertChannel(logger));
  if (config.ALERT_WEBHOOK_URL) {
    alertChannels.register(new WebhookAlertChannel(config.ALERT_WEBHOOK_URL, logger));
  }

  // ── Workers (event consumers) — registered when this process runs workers ──
  if (runsWorkers) {
    registerUsageRecorder(events, repos.requests, logger);
    registerAggregator(events, rollupRepo, logger);
    registerSecurityRecorder(events, repos.securityEvents, logger);
    registerAlertEngine(events, repos.alerts, logger);
    registerAlertDispatcher(events, alertChannels, repos.alerts, logger);
    registerAuditRecorder(events, repos.audit, logger);
    if (redisBus) {
      await redisBus.startConsumer();
      closers.push(() => redisBus!.stop());
    }
  }

  // ── Credentials (env or file/secret-manager stand-in) ──────────────────────
  const envResolver = new EnvCredentialResolver();
  const credentials: CredentialResolver =
    config.CREDENTIAL_SOURCE === 'file' && config.CREDENTIALS_FILE
      ? new FileCredentialResolver(config.CREDENTIALS_FILE, envResolver)
      : envResolver;

  // ── Policy ────────────────────────────────────────────────────────────────
  const policyService = new PolicyService(policyRepo, cache, {
    requestsPerMin: config.RATE_LIMIT_RPM,
    cacheEnabled: config.CACHE_ENABLED,
    cacheTtlSeconds: config.CACHE_TTL_SECONDS,
    cacheScope: config.CACHE_SCOPE,
    cacheSemantic: config.CACHE_SEMANTIC,
    cacheSemanticThreshold: config.CACHE_SEMANTIC_THRESHOLD,
    securityEnabled: config.SECURITY_ENABLED,
    securityOnViolation: config.SECURITY_ON_VIOLATION,
    securityScanResponses: config.SECURITY_SCAN_RESPONSES,
    securityDetectors: [],
    securityInjectionLlm: config.SECURITY_INJECTION_LLM,
    securityPiiNer: config.SECURITY_PII_NER,
    securitySecretsScanner: config.SECURITY_SECRETS,
    securityFusion: config.SECURITY_FUSION,
  });

  // ── Services ────────────────────────────────────────────────────────────────
  const analyticsService = new AnalyticsService(rollupRepo, repos.requests);
  // Always wire a classifier (cheap — no calls at construction). Whether it runs is decided per
  // request by the effective policy's `security.injectionLlm` (env default, org-overridable at
  // runtime). Prefer the low-latency HTTP classifier (Prompt Guard / Lakera) when a URL is set;
  // otherwise fall back to the LLM-as-judge.
  const injectionBackend = config.SECURITY_INJECTION_URL ? 'http' : 'llm';
  const injectionClassifier =
    injectionBackend === 'http'
      ? new HttpInjectionClassifier(
          config.SECURITY_INJECTION_URL!,
          config.SECURITY_INJECTION_API_KEY,
          config.SECURITY_INJECTION_INPUT_KEY,
          config.SECURITY_INJECTION_THRESHOLD,
          Math.min(config.PROVIDER_TIMEOUT_MS, 5_000),
        )
      : new LlmInjectionClassifier(
          registry,
          credentials,
          config.SECURITY_INJECTION_PROVIDER ?? config.DEFAULT_PROVIDER,
          config.SECURITY_INJECTION_MODEL ?? '',
          Math.min(config.PROVIDER_TIMEOUT_MS, 10_000),
        );
  logger.info(
    { default: config.SECURITY_INJECTION_LLM, backend: injectionBackend },
    'advanced injection detection wired (runtime-toggleable via policy)',
  );
  // Multilingual NER PII detector (opt-in) — wired when a sidecar URL is configured.
  const piiNer = config.SECURITY_PII_NER_URL
    ? new HttpPiiNerDetector(
        config.SECURITY_PII_NER_URL,
        config.SECURITY_PII_NER_API_KEY,
        config.SECURITY_PII_NER_THRESHOLD,
        Math.min(config.PROVIDER_TIMEOUT_MS, 5_000),
      )
    : undefined;
  if (piiNer)
    logger.info({ default: config.SECURITY_PII_NER }, 'multilingual NER PII detection wired');
  const secretsScanner = config.SECURITY_SECRETS_URL
    ? new HttpSecretsScanner(
        config.SECURITY_SECRETS_URL,
        config.SECURITY_SECRETS_API_KEY,
        Math.min(config.PROVIDER_TIMEOUT_MS, 5_000),
      )
    : undefined;
  if (secretsScanner)
    logger.info({ default: config.SECURITY_SECRETS }, 'exhaustive secret scanning wired');
  // Adaptive-threshold feedback loop (opt-in) — needs fusion on to have any effect. When the flag is
  // off, thresholdService is undefined and scans use the static fusion thresholds (today's behavior).
  const thresholdService = config.SECURITY_FUSION_ADAPTIVE
    ? new ThresholdService(
        thresholdRepo,
        config.SECURITY_FUSION_ADAPTIVE_ETA,
        config.SECURITY_FUSION_ADAPTIVE_WARMUP,
        logger,
      )
    : undefined;
  if (thresholdService) {
    logger.info(
      { warmup: config.SECURITY_FUSION_ADAPTIVE_WARMUP, eta: config.SECURITY_FUSION_ADAPTIVE_ETA },
      config.SECURITY_FUSION
        ? 'adaptive fusion thresholds wired'
        : 'adaptive thresholds wired but SECURITY_FUSION is off (no effect until fusion on)',
    );
  }
  const securityService = new SecurityService(
    detectors,
    injectionClassifier,
    piiNer,
    secretsScanner,
    {
      redact: config.SECURITY_FUSION_REDACT_THRESHOLD,
      block: config.SECURITY_FUSION_BLOCK_THRESHOLD,
    },
    thresholdService,
  );
  const budgetService = new BudgetService(repos.budgets, spendStore, events);
  const auditService = new AuditService(events);
  const healthService = new HealthService(repos.providerHealth, registry);
  const billingService = new BillingService(
    registry,
    credentials,
    config.PROVIDER_TIMEOUT_MS,
    buildBalanceSources(process.env),
  );

  const routingStrategies = new InMemoryRoutingStrategyRegistry();
  registerBuiltInRoutingStrategies(routingStrategies);
  const routingService = new RoutingService(
    routingStrategies,
    registry,
    repos.providerHealth,
    config.DEFAULT_ROUTING_STRATEGY,
  );
  const semanticCache = new InMemorySemanticCache();

  // ── Phase 6 (AI-native) services ────────────────────────────────────────
  const promptOptimizer = new PromptOptimizer();
  const templateService = new TemplateService(repos.promptTemplates);
  const evalService = new EvalService(
    registry,
    credentials,
    repos.scorecards,
    repos.providerHealth,
    config.PROVIDER_TIMEOUT_MS,
  );
  const promptAnalyzer = new PromptAnalyzer(detectors);
  const errorExplainer = new ErrorExplainerService(
    registry,
    credentials,
    config.DEFAULT_PROVIDER,
    config.PROVIDER_TIMEOUT_MS,
  );
  const comparisonService = new ComparisonService(
    registry,
    credentials,
    config.DEFAULT_PROVIDER,
    config.PROVIDER_TIMEOUT_MS,
    config.DEFAULT_MAX_TOKENS,
  );
  const apiKeyService = new ApiKeyService(repos.apiKeys, cache);
  const settingsService = new SettingsService(policyRepo, policyService, cache);
  const userService = new UserService(repos.users);

  // ── Auth strategy (api-key + JWT dashboard sessions) ──────────────────────
  // Dashboard sessions are HS256-signed with JWT_SECRET (validated as strong in config.ts).
  // Never fall back to a fixed string: anyone who read the source could mint an owner session.
  // Unset → an ephemeral random secret, so zero-config dev still works; sessions then reset on
  // restart and don't validate across replicas. Unless AUTH_STRATEGY=jwt (JWT-only), both
  // strategies are accepted.
  const jwtSecret = config.JWT_SECRET ?? randomBytes(32).toString('hex');
  if (!config.JWT_SECRET && config.ROLE !== 'worker') {
    logger.warn(
      {},
      'JWT_SECRET not set — using an ephemeral random secret: dashboard sessions reset on restart and are not shared across replicas. Set JWT_SECRET (openssl rand -hex 32) for any deployment.',
    );
  }
  const apiKeyStrategy = new ApiKeyAuthStrategy(repos.apiKeys, cache);
  const jwtStrategy = new JwtAuthStrategy(jwtSecret, repos.users);
  const authStrategy: import('@promptshield/core').AuthStrategy =
    config.AUTH_STRATEGY === 'jwt'
      ? jwtStrategy
      : config.AUTH_STRATEGY === 'apikey'
        ? apiKeyStrategy // API keys ONLY — no session tokens accepted anywhere
        : new CompositeAuthStrategy([apiKeyStrategy, jwtStrategy]); // 'both'
  const authService = new AuthService(repos.users, jwtSecret, config.SESSION_TTL_HOURS * 3600);
  logger.info(
    { auth: config.AUTH_STRATEGY, routing: config.DEFAULT_ROUTING_STRATEGY },
    'auth + routing',
  );

  const chatService = new ChatService({
    registry,
    cache,
    events,
    logger,
    credentials,
    policy: policyService,
    security: securityService,
    budget: budgetService,
    routing: routingService,
    semantic: semanticCache,
    optimizer: promptOptimizer,
    cacheEntries,
    timeoutMs: config.PROVIDER_TIMEOUT_MS,
    retryMax: config.RETRY_MAX,
    defaultMaxTokens: config.DEFAULT_MAX_TOKENS,
    logPrompts: config.LOG_PROMPTS,
    logPromptsMaxChars: config.LOG_PROMPTS_MAX_CHARS,
    securityStoreSample: config.SECURITY_STORE_SAMPLE,
  });
  const workflowService = new WorkflowService(chatService, config.DEFAULT_PROVIDER);
  const embeddingsService = new EmbeddingsService({
    registry,
    credentials,
    events,
    budget: budgetService,
    logger,
    timeoutMs: config.PROVIDER_TIMEOUT_MS,
  });

  // ── Monitor (health + billing) — runs where workers run ────────────────────
  if (runsWorkers && config.HEALTH_PROBE_ENABLED) {
    const monitor = startMonitor({
      registry,
      credentials,
      healthRepo: repos.providerHealth,
      alertRepo: repos.alerts,
      billing: billingService,
      events,
      logger,
      intervalMs: config.HEALTH_PROBE_INTERVAL_MS,
      timeoutMs: Math.min(config.PROVIDER_TIMEOUT_MS, 10_000),
      lowCreditMicros: Math.round(config.BILLING_LOW_CREDIT_USD * 1_000_000),
    });
    closers.push(async () => monitor.stop());
  }

  return {
    config,
    logger,
    registry,
    cache,
    events,
    repos,
    authStrategy,
    credentials,
    rateLimiter,
    policyService,
    chatService,
    embeddingsService,
    analyticsService,
    securityService,
    thresholdService,
    budgetService,
    auditService,
    healthService,
    billingService,
    templateService,
    evalService,
    workflowService,
    promptAnalyzer,
    errorExplainer,
    comparisonService,
    apiKeyService,
    settingsService,
    authService,
    userService,
    async close() {
      for (const c of closers) await c().catch(() => undefined);
    },
  };
}
