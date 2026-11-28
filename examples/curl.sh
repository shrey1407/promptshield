#!/usr/bin/env bash
# PromptShield curl examples. Requires the gateway running (pnpm dev).
set -euo pipefail
BASE="${PROMPTSHIELD_URL:-http://localhost:8080}"
KEY="${PROMPTSHIELD_KEY:-psk_dev_local}"

echo "== chat =="
curl -s -X POST "$BASE/v1/chat" \
  -H "authorization: Bearer $KEY" -H "content-type: application/json" \
  -d '{"provider":"mock","model":"mock-1","messages":[{"role":"user","content":"hi"}],"params":{"temperature":0}}'
echo

echo "== stream =="
curl -sN -X POST "$BASE/v1/chat" \
  -H "authorization: Bearer $KEY" -H "content-type: application/json" \
  -d '{"provider":"mock","model":"mock-1","messages":[{"role":"user","content":"stream hi"}],"params":{"stream":true}}'
echo

echo "== providers =="
curl -s "$BASE/v1/providers" -H "authorization: Bearer $KEY"
echo

echo "== models =="
curl -s "$BASE/v1/models" -H "authorization: Bearer $KEY"
echo
