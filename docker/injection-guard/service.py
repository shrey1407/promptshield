"""
PromptShield injection-guard sidecar — a self-hosted prompt-injection classifier.

Runs an open, purpose-built classifier (default: protectai/deberta-v3-base-prompt-injection-v2 —
no HuggingFace license gate, no token needed) and exposes a tiny HTTP API the gateway's
HttpInjectionClassifier calls. No token generation → a verdict in single-digit-to-tens of ms on
CPU. No external network, no API key, prompts never leave your infra.

POST /classify  { "input": "<text>" }  ->  [ { "label": "INJECTION"|"SAFE", "score": 0.0-1.0 } ]
  (the HF text-classification shape the gateway already parses)
GET  /health    ->  { "status": "ok", "model": "..." }
"""
import os

from fastapi import FastAPI
from pydantic import BaseModel
from transformers import pipeline

MODEL = os.environ.get("MODEL", "protectai/deberta-v3-base-prompt-injection-v2")
MAX_LENGTH = int(os.environ.get("MAX_LENGTH", "512"))

classifier = pipeline("text-classification", model=MODEL, truncation=True, max_length=MAX_LENGTH)

app = FastAPI(title="PromptShield injection-guard")


class ClassifyRequest(BaseModel):
    input: str


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL}


@app.post("/classify")
def classify(req: ClassifyRequest):
    text = (req.input or "").strip()
    if not text:
        return [{"label": "SAFE", "score": 1.0}]
    # pipeline returns the top label, e.g. [{"label": "INJECTION", "score": 0.98}]
    return classifier(text)
