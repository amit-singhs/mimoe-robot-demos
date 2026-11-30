#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# check-mimoe.sh — preflight for this Mac: is mimOE up, which model does it
# serve, does the model answer, and which mimOE nodes are visible on the LAN?
# Uses keys from .env; never prints them.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$REPO/.env" ] || { echo "ERROR: .env not found (copy .env.example)"; exit 1; }
set -a; source "$REPO/.env"; set +a
M="http://localhost:${MIMOE_PORT:-8083}"

ok()   { echo "  ✔ $*"; }
bad()  { echo "  ✘ $*"; }

echo "mimOE at $M"
curl -sf "$M/mcm/v1/mims" -H "Authorization: Bearer ${MCM_API_KEY:-}" > /tmp/mimoe-mims.json \
  && ok "mimOE running; deployed mims: $(python3 -c "import json;print(', '.join(m.get('name','?') for m in json.load(open('/tmp/mimoe-mims.json')).get('data',[])) or 'none')")" \
  || bad "mimOE not reachable, or MCM_API_KEY wrong"

echo "Models served"
MODELS=$(curl -sf "$M/mimik-ai/openai/v1/models" -H "Authorization: Bearer ${INFERENCE_API_KEY:-}") \
  && ok "$(echo "$MODELS" | python3 -c "import json,sys;d=json.load(sys.stdin);print(', '.join(m.get('id','?') for m in d.get('data',d.get('models',[]))) or 'none — install one in mimOE Studio')")" \
  || bad "inference API not reachable, or INFERENCE_API_KEY wrong"

MODEL="${INFERENCE_MODEL:-$(echo "${MODELS:-{}}" | python3 -c "import json,sys,re
d=json.load(sys.stdin); l=[m['id'] for m in d.get('data',d.get('models',[])) if not re.search('embed',m.get('id',''),re.I)]
print(l[0] if l else '')" 2>/dev/null)}"
if [ -n "$MODEL" ]; then
  echo "Model answers? ($MODEL)"
  START=$(python3 -c "import time;print(time.time())")
  REPLY=$(curl -sf "$M/mimik-ai/openai/v1/chat/completions" -H "Authorization: Bearer ${INFERENCE_API_KEY:-}" \
    -H 'Content-Type: application/json' \
    -d "{\"model\":\"$MODEL\",\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"Reply with the single word ready. /no_think\"}]}")
  if [ -n "$REPLY" ]; then
    ok "$(echo "$REPLY" | python3 -c "import json,sys,time;d=json.load(sys.stdin);print(repr(d['choices'][0]['message']['content'].strip()[:60]),'in',round(time.time()-$START,2),'s')" 2>/dev/null || echo 'replied')"
  else
    bad "no reply from the model"
  fi
fi

echo "Mesh peers (link-local discovery)"
curl -sf "$M/mimik-mesh/insight/v1/nodes?type=linkLocal" -H "Authorization: Bearer ${INSIGHT_API_KEY:-}" > /tmp/mimoe-nodes.json \
  && ok "$(python3 -c "import json;d=json.load(open('/tmp/mimoe-nodes.json'));n=d.get('data',d.get('nodes',d if isinstance(d,list) else []));print(len(n),'node(s) visible')")  — raw: /tmp/mimoe-nodes.json" \
  || bad "insight API not reachable, or INSIGHT_API_KEY wrong"
