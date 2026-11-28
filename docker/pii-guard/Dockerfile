# PromptShield pii-guard: multilingual PII NER sidecar (CPU-only). Model baked in for offline start.
FROM python:3.11-slim

WORKDIR /app

RUN pip install --no-cache-dir torch==2.4.1 --index-url https://download.pytorch.org/whl/cpu

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY service.py .

ARG MODEL=urchade/gliner_multi_pii-v1
ENV MODEL=${MODEL}
RUN python -c "from gliner import GLiNER; GLiNER.from_pretrained('${MODEL}')"

EXPOSE 8092
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8092", "--workers", "1"]
