import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, type PolicyPatch } from '../../lib/api';
import type { EffectivePolicy } from '../../lib/types';
import { roleAtLeast } from '../../lib/roles';
import { Card, StateBlock } from '../../components/ui';
import { useAuth } from '../../components/auth-context';
import { FieldGroup, NumberField, SelectField, ToggleField } from './PolicyFields';
import { diffPolicy, isEmptyPatch } from './policyDiff';

export function RuntimePolicyCard() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const canEdit = roleAtLeast(user.role, 'admin');
  const policy = useQuery({ queryKey: ['policy'], queryFn: () => api.getPolicy() });
  // Unsaved edits. Null until a field changes, so the form shows the live policy until then and a
  // background refetch can't clobber edits in progress.
  const [draft, setDraft] = useState<EffectivePolicy | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: (patch: PolicyPatch) => api.updatePolicy(patch),
    onSuccess: (fresh) => {
      qc.setQueryData(['policy'], fresh);
      setDraft(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  if (policy.isError) {
    return (
      <Card title="Runtime policy">
        <StateBlock tone="error" label={`Couldn't load: ${errorMessage(policy.error)}`} />
      </Card>
    );
  }
  if (!policy.data) {
    return (
      <Card title="Runtime policy">
        <StateBlock label="Loading…" />
      </Card>
    );
  }

  const current = draft ?? policy.data;
  const patch = diffPolicy(policy.data, current);
  const dirty = !isEmptyPatch(patch);
  const set = (p: Partial<EffectivePolicy>) => setDraft({ ...current, ...p });
  const setCache = (p: Partial<EffectivePolicy['cache']>) =>
    set({ cache: { ...current.cache, ...p } });
  const setSecurity = (p: Partial<EffectivePolicy['security']>) =>
    set({ security: { ...current.security, ...p } });

  return (
    <Card
      title={canEdit ? 'Runtime policy (editable)' : 'Runtime policy (read-only — requires admin)'}
      action={
        canEdit ? (
          <div className="flex items-center gap-2">
            {saved && !dirty && (
              <span role="status" className="text-xs" style={{ color: '#4ade80' }}>
                Saved · live in ~30s
              </span>
            )}
            {dirty && (
              <button
                onClick={() => setDraft(null)}
                disabled={save.isPending}
                className="btn disabled:opacity-50"
              >
                Discard
              </button>
            )}
            <button
              onClick={() => save.mutate(patch)}
              disabled={!dirty || save.isPending}
              title={dirty ? undefined : 'No changes to save'}
              className="btn-primary disabled:opacity-50"
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        ) : (
          <span className="text-xs text-ink-3">view-only</span>
        )
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        Tune limits, caching, and security <strong>without a restart</strong>. Saved as an org-level
        overlay that overrides the env defaults below — only the fields you change — and applies to
        all keys within ~30s. (Backends & auth stay env-only.)
      </p>
      {/* A disabled fieldset disables every control inside it for read-only roles. */}
      <fieldset disabled={!canEdit} className="min-w-0">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <FieldGroup title="Rate limit">
            <NumberField
              label="Requests / min"
              value={current.rateLimit.requestsPerMin}
              min={1}
              onChange={(v) => set({ rateLimit: { requestsPerMin: v } })}
            />
          </FieldGroup>

          <FieldGroup title="Caching">
            <ToggleField
              label="Enabled"
              value={current.cache.enabled}
              onChange={(v) => setCache({ enabled: v })}
            />
            <NumberField
              label="TTL (seconds)"
              value={current.cache.ttlSeconds}
              min={0}
              onChange={(v) => setCache({ ttlSeconds: v })}
            />
            <SelectField
              label="Scope"
              value={current.cache.scope}
              options={['global', 'org', 'project']}
              onChange={(v) => setCache({ scope: v as EffectivePolicy['cache']['scope'] })}
            />
            <ToggleField
              label="Semantic"
              value={current.cache.semantic}
              onChange={(v) => setCache({ semantic: v })}
            />
          </FieldGroup>

          <FieldGroup title="Security">
            <ToggleField
              label="Enabled"
              value={current.security.enabled}
              onChange={(v) => setSecurity({ enabled: v })}
            />
            <SelectField
              label="On violation"
              value={current.security.onViolation}
              options={['log', 'redact', 'block']}
              onChange={(v) =>
                setSecurity({ onViolation: v as EffectivePolicy['security']['onViolation'] })
              }
              hint="Prompt injection is blocked in redact and block modes; log mode only records it."
            />
            <ToggleField
              label="Scan responses"
              value={current.security.scanResponses}
              onChange={(v) => setSecurity({ scanResponses: v })}
              hint="Redact secrets/PII the model echoes back (non-streaming responses)."
            />
            <ToggleField
              label="Advanced injection check"
              value={current.security.injectionLlm}
              onChange={(v) => setSecurity({ injectionLlm: v })}
              hint="Model 2nd pass for obfuscated injections (Prompt Guard / Lakera classifier if configured, else LLM-judge). One call per request."
            />
            <ToggleField
              label="Multilingual PII (NER)"
              value={current.security.piiNer}
              onChange={(v) => setSecurity({ piiNer: v })}
              hint="NER model detects addresses/orgs/locations across languages (needs the pii-guard sidecar). Regex already covers IDs + secrets."
            />
            <ToggleField
              label="Exhaustive secret scan"
              value={current.security.secretsScanner}
              onChange={(v) => setSecurity({ secretsScanner: v })}
              hint="Gitleaks sidecar (150+ rules) for the long tail of token formats beyond the built-in regex."
            />
            <ToggleField
              label="Cross-layer fusion"
              value={current.security.fusion}
              onChange={(v) => setSecurity({ fusion: v })}
              hint="Fuse regex + NER + secrets + injection confidences into one calibrated risk per span → fewer false positives/negatives."
            />
          </FieldGroup>
        </div>
      </fieldset>
      {save.isError && (
        <div role="alert" className="mt-3 text-xs text-serious">
          Couldn't save policy: {errorMessage(save.error)}
        </div>
      )}
    </Card>
  );
}
