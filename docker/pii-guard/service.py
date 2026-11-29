"""
PromptShield pii-guard sidecar — multilingual free-form PII detection (NER).

Runs a multilingual PII NER model (default: GLiNER `urchade/gliner_multi_pii-v1`) that finds
names, addresses, organizations, etc. across languages (Chinese, Hindi, Spanish, French,
Portuguese, English, …) — the free-form PII that regex can't match. Returns character spans the
gateway's HttpPiiNerDetector maps to categories and redacts. No API key; prompts stay on your infra.

POST /detect  { "text": "...", "threshold": 0.5 }
  -> { "entities": [ { "label": "person", "start": 8, "end": 18, "score": 0.98 }, ... ] }
GET  /health  -> { "status": "ok", "model": "...", "labels": [...] }
"""
import os

from fastapi import FastAPI
from pydantic import BaseModel
from gliner import GLiNER

MODEL = os.environ.get("MODEL", "urchade/gliner_multi_pii-v1")
# Entity types to extract. GLiNER is zero-shot, so these can be tuned without retraining.
LABELS = [s.strip() for s in os.environ.get(
    "LABELS", "person,full address,location,organization"
).split(",") if s.strip()]

model = GLiNER.from_pretrained(MODEL)

app = FastAPI(title="PromptShield pii-guard")


class DetectRequest(BaseModel):
    text: str
    threshold: float = 0.5


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL, "labels": LABELS}


@app.post("/detect")
def detect(req: DetectRequest):
    text = req.text or ""
    if not text.strip():
        return {"entities": []}
    ents = model.predict_entities(text, LABELS, threshold=req.threshold)
    # ents: [{"text","label","start","end","score"}] — character offsets.
    return {
        "entities": [
            {
                "label": e["label"],
                "start": e["start"],
                "end": e["end"],
                "score": e.get("score", 1.0),
                # The matched substring — the gateway re-locates it in UTF-16 space (offset bases differ).
                "text": e.get("text", ""),
            }
            for e in ents
        ]
    }
