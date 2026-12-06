# secrets-guard — exhaustive secret scanning (Gitleaks)

Scans prompt text with **Gitleaks** (150+ rules) for the long tail of token/secret formats beyond
the gateway's built-in regex. Findings become spans the gateway redacts through the normal
pipeline. **No API key**, text stays local, and secrets are **never verified** (we don't call out
to validate a key — that would leak it). Lightweight (no ML/torch).

- **Engine**: Gitleaks. Swappable — any endpoint returning `{findings:[{rule,start,end}]}` works
  (TruffleHog with a wrapper, detect-secrets, …).

## Run it

```bash
docker compose -f docker/docker-compose.yml up -d --build secrets-guard
```

## Point the gateway at it

`.env`, then restart (or toggle **Exhaustive secret scan** live in Settings → Runtime policy):

```bash
SECURITY_SECRETS_URL=http://localhost:8093/scan
SECURITY_SECRETS=true
```

(In Docker-compose networking: `http://secrets-guard:8093/scan`.)

## Test directly

```bash
curl -s localhost:8093/health
curl -s -X POST localhost:8093/scan -H 'content-type: application/json' \
  -d '{"text":"deploy with token ghp_<36 random characters>"}'
# -> {"findings":[{"rule":"github-pat","start":18,"end":58,"match":"ghp_…"}]}
```

Gitleaks (8.30) skips obvious placeholders such as `ghp_1234567890abcdef…` or alphabet runs to cut
false positives, so test with a realistic random value (e.g. `ghp_` + 36 random alphanumerics).

## Custom rules

Mount a `gitleaks.toml` and set `GITLEAKS_CONFIG` to extend/limit the ruleset for your org.
