# PromptShield secrets-guard: Gitleaks-based secret scanner sidecar. Small (no ML/torch).
FROM python:3.11-slim

ARG GITLEAKS_VERSION=8.18.4
WORKDIR /app

# Install the Gitleaks binary.
RUN apt-get update && apt-get install -y --no-install-recommends wget ca-certificates \
 && wget -qO /tmp/gl.tar.gz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
 && tar -xzf /tmp/gl.tar.gz -C /usr/local/bin gitleaks \
 && rm /tmp/gl.tar.gz \
 && apt-get purge -y wget && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY service.py .

EXPOSE 8093
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8093", "--workers", "2"]
