# pii-guard — multilingual PII NER sidecar

Detects **free-form PII across languages** — names, addresses, organizations in Chinese, Hindi,
Spanish, French, Portuguese, English, and more — the PII that **regex cannot** match. The gateway's
regex/checksum detectors already cover structured IDs + secrets (Aadhaar, PAN, SSN, IBAN, API keys,
…); this sidecar adds the free-form, multilingual layer.

- **Model**: GLiNER `urchade/gliner_multi_pii-v1` (multilingual, zero-shot entity types). Open, no
  API key. Prompts stay on your infra.
- **Default labels**: `person`, `full address`, `location`, `organization` (override with `LABELS`).
- **Output**: character spans + the matched text; the gateway maps labels to security categories
  and redacts them in the existing pipeline.

## Run it

```bash
docker compose -f docker/docker-compose.yml up -d --build pii-guard
```

Or without Docker (Python 3.11):

```bash
cd docker/pii-guard
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
uvicorn service:app --host 0.0.0.0 --port 8092
```

## Point the gateway at it

`.env`, then restart (or toggle **Multilingual PII (NER)** live in Settings → Runtime policy):

```bash
SECURITY_PII_NER_URL=http://localhost:8092/detect
SECURITY_PII_NER=true                 # default for the runtime toggle
# SECURITY_PII_NER_THRESHOLD=0.5
```

(In Docker-compose networking: `http://pii-guard:8092/detect`.)

## Test directly

```bash
curl -s localhost:8092/health
curl -s -X POST localhost:8092/detect -H 'content-type: application/json' \
  -d '{"text":"客户张伟住在北京市朝阳区。Contact María García at Calle Mayor 12, Madrid."}'
# -> {"entities":[{"label":"person","start":..,"end":..,"score":..,"text":"张伟"}, ...]}
```

## Label → category mapping

The gateway's `HttpPiiNerDetector` (`apps/gateway/src/services/pii-ner-detector.ts`) maps sidecar
labels to categories and drops any label it doesn't know:

| Sidecar label | Gateway category |
|---|---|
| `full address`, `address`, `location`, `gpe` | `location` |
| `organization`, `org`, `company` | `organization` |
| `person`, `name` | `person` |

Names are high-variance, so if they over-trigger for your traffic, raise `SECURITY_PII_NER_THRESHOLD`
or let the adaptive per-category thresholds (`SECURITY_FUSION_ADAPTIVE`) learn from feedback.

## Tune

`LABELS` (comma-separated) sets which entity types to extract, e.g.
`LABELS="person,full address,organization,date of birth,medical condition"`. `MODEL` swaps the GLiNER
checkpoint. New labels need a matching entry in the gateway map above to be redacted.
