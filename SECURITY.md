# Security Policy

PromptShield is security software — we take vulnerabilities seriously.

## Reporting a vulnerability

**Do not open a public issue for security vulnerabilities.**

- Use GitHub's private vulnerability reporting: [**Report a vulnerability**](https://github.com/shrey1407/promptshield/security/advisories/new)
  (Security tab → Report a vulnerability), or
- contact the maintainer, [@shrey1407](https://github.com/shrey1407), privately.

Please include: affected version/commit, a description, reproduction steps, and impact. We aim to
acknowledge within 72 hours and to ship a fix or mitigation as fast as the severity warrants.

## Scope

In scope: the gateway (`apps/gateway`), the provider adapters (`packages/providers`), the security
detection pipeline and sidecars (`docker/*-guard`), auth, and the dashboard. Out of scope: issues that
require a misconfiguration explicitly warned against in the docs (e.g. exposing a gateway running with
`NODE_ENV=development` defaults — the `admin` password and the public `psk_dev_local` key — to an
untrusted network), or vulnerabilities in third-party LLM providers themselves.

## Hardening checklist for operators

- Set a strong `JWT_SECRET` (`openssl rand -hex 32`) and a real `DASHBOARD_ADMIN_PASSWORD`. The
  gateway enforces both: weak/placeholder secrets are rejected at boot, and `NODE_ENV=production`
  (the Docker image default) refuses the default admin password and doesn't seed the public
  `psk_dev_local` key. Unset `JWT_SECRET` falls back to an ephemeral random secret — never a fixed
  one (set it explicitly when running more than one replica).
- Give each app its own `psk_` key with the least privilege it needs: role, scopes, and a provider
  allowlist (enforced on every routing candidate and workflow step). Revocation is immediate.
- Dashboard login is throttled per IP and per account (`429` + `Retry-After`).
- Keep provider credentials in the gateway environment (or a secrets file via `CREDENTIAL_SOURCE=file`)
  — never in client apps.
- Front the gateway with TLS; do not expose it to untrusted networks unauthenticated.
- Review the security policy (`SECURITY_ON_VIOLATION`, injection/PII/secrets layers) for your data
  sensitivity — see [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) and [docs/17-production-readiness.md](docs/17-production-readiness.md).

## Supported versions

Pre-1.0: the latest `main` receives security fixes. Once tagged releases begin, this section will list
supported version ranges.
