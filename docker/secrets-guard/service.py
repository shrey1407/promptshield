"""
PromptShield secrets-guard sidecar — exhaustive secret scanning via Gitleaks (150+ rules).

Covers the long tail of token/secret formats beyond the gateway's built-in regex. Runs the
Gitleaks engine over the request text and returns character spans the gateway maps to categories
and redacts. No API key; text never leaves your infra. Verification is intentionally NOT performed
(we never call out to validate a key — that would leak it).

POST /scan  { "text": "..." }  ->  { "findings": [ { "rule": "github-pat", "start": 8, "end": 48 }, ... ] }
GET  /health -> { "status": "ok", "engine": "gitleaks" }
"""
import json
import os
import subprocess
import tempfile

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="PromptShield secrets-guard")


class ScanRequest(BaseModel):
    text: str


def char_offsets(text: str):
    """Cumulative character offset at the start of each 1-based line."""
    offs = [0]
    for line in text.split("\n"):
        offs.append(offs[-1] + len(line) + 1)  # +1 for the '\n'
    return offs


@app.get("/health")
def health():
    return {"status": "ok", "engine": "gitleaks"}


@app.post("/scan")
def scan(req: ScanRequest):
    text = req.text or ""
    if not text.strip():
        return {"findings": []}

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as f:
        f.write(text)
        path = f.name
    try:
        proc = subprocess.run(
            ["gitleaks", "detect", "--no-git", "--no-banner", "-f", "json", "-r", "/dev/stdout", "--source", path],
            capture_output=True,
            text=True,
            timeout=15,
        )
        out = (proc.stdout or "").strip()
        findings = json.loads(out) if out.startswith("[") else []
    except Exception:
        findings = []
    finally:
        os.unlink(path)

    offs = char_offsets(text)

    def to_offset(line: int, col: int) -> int:
        return offs[line - 1] + (col - 1)

    result = []
    for f in findings:
        try:
            start = to_offset(f["StartLine"], f["StartColumn"])
            end = to_offset(f["EndLine"], f["EndColumn"]) + 1  # EndColumn is inclusive
            if end > start:
                result.append({
                    "rule": f.get("RuleID", "secret"),
                    "start": start,
                    "end": end,
                    # The matched secret — the gateway re-locates it in UTF-16 space (Go byte offsets differ).
                    "match": f.get("Secret") or f.get("Match", ""),
                })
        except Exception:
            continue
    return {"findings": result}
