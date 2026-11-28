{{- define "promptshield.labels" -}}
app.kubernetes.io/part-of: promptshield
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/* Shared env: config values + the required secret reference (JWT_SECRET and
     DASHBOARD_ADMIN_PASSWORD are mandatory; provider keys optional). */}}
{{- define "promptshield.env" -}}
{{- $secret := required "existingSecret is required: name a Secret holding JWT_SECRET (openssl rand -hex 32) and DASHBOARD_ADMIN_PASSWORD" .Values.existingSecret }}
{{- range $k, $v := .Values.config }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
- name: JWT_SECRET
  valueFrom: { secretKeyRef: { name: {{ $secret }}, key: JWT_SECRET } }
- name: DASHBOARD_ADMIN_PASSWORD
  valueFrom: { secretKeyRef: { name: {{ $secret }}, key: DASHBOARD_ADMIN_PASSWORD } }
- name: OPENAI_API_KEY
  valueFrom: { secretKeyRef: { name: {{ $secret }}, key: OPENAI_API_KEY, optional: true } }
- name: ANTHROPIC_API_KEY
  valueFrom: { secretKeyRef: { name: {{ $secret }}, key: ANTHROPIC_API_KEY, optional: true } }
{{- end -}}
