# PromptShield injection-guard: a self-hosted prompt-injection classifier sidecar.
# CPU-only (no GPU needed). The model is baked into the image so startup is instant and offline.
FROM python:3.11-slim

WORKDIR /app

# CPU-only PyTorch (keeps the image far smaller than the CUDA build).
RUN pip install --no-cache-dir torch==2.4.1 --index-url https://download.pytorch.org/whl/cpu

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY service.py .

# Pre-download the classifier at build time → no cold-start download, works offline at runtime.
ARG MODEL=protectai/deberta-v3-base-prompt-injection-v2
ENV MODEL=${MODEL}
RUN python -c "from transformers import pipeline; pipeline('text-classification', model='${MODEL}')"

EXPOSE 8091
# 1 worker is plenty; the model is CPU-bound and the gateway calls it once per request.
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8091", "--workers", "1"]
