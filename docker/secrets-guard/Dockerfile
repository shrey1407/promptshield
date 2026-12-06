# PromptShield secrets-guard: Gitleaks-based secret scanner sidecar. Small (no ML/torch).
FROM python:3.11-slim

ARG GITLEAKS_VERSION=8.30.1
# Set by BuildKit to the platform being built (amd64 or arm64).
ARG TARGETARCH
WORKDIR /app

# Install the Gitleaks binary for this image's architecture.
RUN apt-get update && apt-get install -y --no-install-recommends wget ca-certificates \
 && case "${TARGETARCH:-amd64}" in \
      amd64) GL_ARCH=x64 ;; \
      arm64) GL_ARCH=arm64 ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && wget -qO /tmp/gl.tar.gz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_${GL_ARCH}.tar.gz" \
 && tar -xzf /tmp/gl.tar.gz -C /usr/local/bin gitleaks \
 && rm /tmp/gl.tar.gz \
 && apt-get purge -y wget && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY service.py .

# Run unprivileged; the service only writes short-lived temp files.
RUN useradd --system --no-create-home scanner
USER scanner

EXPOSE 8093
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8093", "--workers", "2"]
