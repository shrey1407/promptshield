import express, { type Express } from 'express';
import compression from 'compression';
import type { Container } from '../container';
import { authenticate } from './middleware/authenticate';
import { rateLimit } from './middleware/rate-limit';
import { securityScan } from './middleware/security-scan';
import { requestContext } from './middleware/request-context';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requireRole } from './middleware/rbac';
import { apiRateLimit, loginRateLimit, securityHeaders } from './middleware/hardening';
import { chatController } from './controllers/chat.controller';
import { openaiChatController } from './controllers/openai-compat.controller';
import { anthropicMessagesController } from './controllers/anthropic-compat.controller';
import { embeddingsController } from './controllers/embeddings.controller';
import { analyticsController } from './controllers/analytics.controller';
import { governanceController } from './controllers/governance.controller';
import { healthApiController } from './controllers/health.controller';
import { enterpriseController } from './controllers/enterprise.controller';
import { aiController } from './controllers/ai.controller';
import { settingsController } from './controllers/settings.controller';
import { authController } from './controllers/auth.controller';
import { workflowController } from './controllers/workflow.controller';
import { audioTranscriptionController } from './controllers/audio.controller';
import {
  healthController,
  liveModelsController,
  metaController,
  modelsController,
  providersController,
} from './controllers/meta.controller';

/** Assemble the Express app from a built container. */
export function createApp(c: Container): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind nginx/an ingress, trust the proxy hop(s) so req.ip — and so the per-IP login throttle —
  // sees the real client instead of the proxy (otherwise every user shares one bucket).
  app.set('trust proxy', parseTrustProxy(c.config.TRUST_PROXY));
  app.use(securityHeaders());
  app.use(compression());

  // Stage 1 for every request — before body parsing, so a rejected body still gets a correlation id.
  app.use(requestContext(c.logger));
  app.use(express.json({ limit: '2mb' }));

  // Public liveness.
  app.get('/health', healthController());

  // Public: dashboard login (no bearer required). Registered before the /api router so it
  // bypasses the control-plane auth middleware — so it gets its own brute-force throttle.
  const auth = authController(c.authService);
  app.post('/api/auth/login', loginRateLimit(c.rateLimiter), auth.login);

  // ── Data plane (/v1/*) — authenticated ───────────────────────────────────
  const v1 = express.Router();
  v1.use(authenticate(c.authStrategy));
  const limiter = rateLimit(c.rateLimiter, c.policyService, c.events);
  const scan = securityScan(
    c.securityService,
    c.events,
    c.config.DEFAULT_PROVIDER,
    c.config.SECURITY_STORE_SAMPLE,
  );
  // /v1/chat + /v1/chat/completions scan inside ChatService (the choke point that also covers
  // template-rendered + workflow prompts), so no `scan` middleware here. Embeddings still use it.
  v1.post(
    '/chat',
    limiter,
    chatController(c.chatService, c.templateService, c.config.DEFAULT_PROVIDER),
  );
  // OpenAI-wire-compatible surface — existing OpenAI SDKs work by swapping base_url + key.
  v1.post(
    '/chat/completions',
    limiter,
    openaiChatController(c.chatService, c.registry, c.config.DEFAULT_PROVIDER),
  );
  // Anthropic-wire-compatible surface — Anthropic SDKs work the same way.
  v1.post(
    '/messages',
    limiter,
    anthropicMessagesController(c.chatService, c.registry, c.config.DEFAULT_PROVIDER),
  );
  v1.post(
    '/embeddings',
    limiter,
    scan,
    embeddingsController(c.embeddingsService, c.config.DEFAULT_PROVIDER),
  );
  v1.post('/workflows/run', limiter, workflowController(c.workflowService));
  v1.post(
    '/audio/transcriptions',
    limiter,
    audioTranscriptionController({
      registry: c.registry,
      credentials: c.credentials,
      events: c.events,
      defaultProvider: c.config.DEFAULT_PROVIDER,
      timeoutMs: c.config.PROVIDER_TIMEOUT_MS,
    }),
  );
  v1.get('/models', modelsController(c.registry));
  v1.get('/providers', providersController(c.registry));
  app.use('/v1', v1);

  // ── Control plane (/api/*) — authenticated + RBAC + its own rate limit ────
  const api = express.Router();
  api.use(authenticate(c.authStrategy));
  api.use(apiRateLimit(c.rateLimiter, c.config.API_RATE_LIMIT_RPM));
  api.get('/auth/me', auth.me);
  const a = analyticsController(c.analyticsService);
  api.get('/analytics/overview', a.overview);
  api.get('/analytics/usage', a.usage);
  api.get('/analytics/cost', a.cost);
  api.get('/analytics/latency', a.latency);
  api.get('/analytics/forecast', a.forecast);
  api.get('/analytics/top-requests', a.topRequests);
  api.get('/analytics/top-teams', a.topTeams);
  api.get('/logs', a.logs);
  api.get('/providers', providersController(c.registry));
  api.get('/models', modelsController(c.registry));
  api.get('/models/live', liveModelsController(c.registry, c.credentials));
  api.get('/meta', metaController(c.registry, c.credentials, c.config));

  const gov = governanceController({
    budgets: c.repos.budgets,
    alerts: c.repos.alerts,
    audit: c.repos.audit,
    auditService: c.auditService,
    securityEvents: c.repos.securityEvents,
    thresholdService: c.thresholdService,
    fusionRedactDefault: c.config.SECURITY_FUSION_REDACT_THRESHOLD,
  });
  api.get('/budgets', gov.listBudgets);
  api.post('/budgets', requireRole('admin'), gov.createBudget);
  api.get('/alerts', gov.listAlerts);
  api.patch('/alerts/:id', requireRole('member'), gov.updateAlert);
  api.get('/audit-logs', requireRole('admin'), gov.listAuditLogs);
  api.get('/security/events', gov.listSecurityEvents);
  // Adaptive-threshold feedback loop (SECURITY_FUSION_ADAPTIVE) — operators train, owner resets.
  api.post('/security/events/:id/feedback', requireRole('member'), gov.submitSecurityFeedback);
  api.get('/security/thresholds', gov.listThresholds);
  api.post('/security/thresholds/:category/reset', requireRole('owner'), gov.resetThreshold);

  const h = healthApiController(c.healthService, c.billingService);
  api.get('/health/providers', h.providers);
  api.get('/billing/providers', h.billing);

  const ent = enterpriseController({
    analytics: c.analyticsService,
    requests: c.repos.requests,
    auditService: c.auditService,
  });
  api.get('/export/chargeback', requireRole('admin'), ent.chargeback);
  api.post('/erasure', requireRole('owner'), ent.erasure);

  const ai = aiController({
    templates: c.repos.promptTemplates,
    evalService: c.evalService,
    scorecards: c.repos.scorecards,
    analyzer: c.promptAnalyzer,
    explainer: c.errorExplainer,
    comparison: c.comparisonService,
    auditService: c.auditService,
  });
  api.get('/prompts', ai.listTemplates);
  api.post('/prompts', requireRole('admin'), ai.createTemplate);
  api.get('/eval/scorecards', ai.listScorecards);
  api.post('/eval/run', requireRole('admin'), ai.runEval);
  api.post('/security/analyze', ai.analyze);
  // Explain calls a model on the gateway's keys, so it needs member+ like compare.
  api.post('/logs/explain', requireRole('member'), ai.explainError);
  // Provider comparison — runs the same prompt across selected providers (real calls, so member+).
  api.post('/compare', requireRole('member'), ai.compare);

  const set = settingsController({
    apiKeys: c.apiKeyService,
    settings: c.settingsService,
    users: c.userService,
    auditService: c.auditService,
  });
  api.get('/keys', requireRole('admin'), set.listKeys);
  api.post('/keys', requireRole('admin'), set.createKey);
  api.delete('/keys/:id', requireRole('admin'), set.revokeKey);
  api.get('/settings/policy', set.getPolicy);
  api.put('/settings/policy', requireRole('admin'), set.updatePolicy);
  api.get('/users', requireRole('admin'), set.listUsers);
  api.post('/users', requireRole('admin'), set.createUser);
  api.delete('/users/:id', requireRole('admin'), set.deleteUser);
  app.use('/api', api);

  app.use(notFoundHandler());
  app.use(errorHandler(c.logger));
  return app;
}

/**
 * TRUST_PROXY → Express `trust proxy`: "false" (default), a hop count ("1" behind one proxy), or a
 * comma-separated list of proxy IPs/CIDRs ("loopback, 10.0.0.0/8"). "true" trusts every hop, which
 * lets any client spoof X-Forwarded-For — only use it when nothing can reach the gateway directly.
 */
export function parseTrustProxy(raw: string): boolean | number | string {
  const value = raw.trim();
  if (value === '' || value.toLowerCase() === 'false') return false;
  if (value.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
