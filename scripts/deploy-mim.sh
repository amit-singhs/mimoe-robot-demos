#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# deploy-mim.sh — build (optional), upload and start one mim on a mimOE node
# (this machine by default, or any device on the network with --host).
#
#   ./scripts/deploy-mim.sh scenario-1-hri/mim            deploy existing build
#   ./scripts/deploy-mim.sh scenario-1-hri/mim --build    npm install + build + package first
#   ./scripts/deploy-mim.sh robot-arm-mock --build --redeploy   replace a running copy
#   ./scripts/deploy-mim.sh scenario-1-hri/gesture-control --host 192.168.1.20 --key-var MCM_API_KEY_PI
#        deploy to another device's mimOE, using that device's MCM key (stored in .env as MCM_API_KEY_PI)
#   ./scripts/deploy-mim.sh scenario-2-maintenance/joint-health --host-var PHONE_HOST --key-var MCM_API_KEY_PHONE
#        same, but the device's address is read from .env too (PHONE_HOST=192.168.1.8)
#
# Reads <mim>/config/mim.json for the mim's name and env, and the repo's .env
# for secrets. Secret values are passed straight to mimOE and NEVER printed —
# the script shows only which keys are set.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
MIM_DIR="${1:?usage: deploy-mim.sh <mim-dir> [--build] [--redeploy] [--host <ip-or-name>[:port] | --host-var <ENV_NAME>] [--key-var <ENV_NAME>]}"
shift
if [ -d "$REPO/$MIM_DIR" ]; then MIM_DIR="$(cd "$REPO/$MIM_DIR" && pwd)"; else MIM_DIR="$(cd "$MIM_DIR" && pwd)"; fi

DO_BUILD=false; DO_REDEPLOY=false; HOST_ARG=""; HOST_VAR=""; KEY_VAR="MCM_API_KEY"
while [ $# -gt 0 ]; do
  case "$1" in
    --build) DO_BUILD=true ;;
    --redeploy) DO_REDEPLOY=true ;;
    --host) HOST_ARG="${2:?--host needs an IP or name}"; shift ;;
    --key-var) KEY_VAR="${2:?--key-var needs an .env key name}"; shift ;;
    --host-var) HOST_VAR="${2:?--host-var needs an .env key name}"; shift ;;
    *) echo "unknown option: $1"; exit 1 ;;
  esac
  shift
done
case "$KEY_VAR" in *[!A-Za-z0-9_]*|"") echo "ERROR: --key-var must be an .env key name like MCM_API_KEY_PI"; exit 1 ;; esac
if [ -n "$HOST_VAR" ]; then
  case "$HOST_VAR" in *[!A-Za-z0-9_]*) echo "ERROR: --host-var must be an .env key name like PHONE_HOST"; exit 1 ;; esac
fi

if [ ! -f "$REPO/.env" ]; then
  echo "ERROR: $REPO/.env not found. Copy .env.example to .env and fill it in."
  exit 1
fi
set -a; source "$REPO/.env"; set +a

if [ -n "$HOST_VAR" ]; then
  HOST_ARG="${!HOST_VAR:-}"
  if [ -z "$HOST_ARG" ]; then echo "ERROR: $HOST_VAR is empty in .env (set it to the device's IP, e.g. 192.168.1.8)"; exit 1; fi
fi
PORT="${MIMOE_PORT:-8083}"
HOST="${HOST_ARG:-${MIMOE_HOST:-localhost}}"
case "$HOST" in *:*) MIMOE="http://$HOST" ;; *) MIMOE="http://$HOST:$PORT" ;; esac
MCM_API_KEY="${!KEY_VAR:-}"   # the chosen node's MCM key; never printed
NAME=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['name'])" "$MIM_DIR/config/mim.json")
IMAGE=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['image'])" "$MIM_DIR/config/mim.json")
CLIENT_ID="api"

echo "=== $NAME → mimOE at $MIMOE ==="
if [ -z "$MCM_API_KEY" ]; then echo "ERROR: $KEY_VAR is empty in .env"; exit 1; fi
if ! curl -sf "$MIMOE/mcm/v1/mims" -H "Authorization: Bearer $MCM_API_KEY" > /dev/null; then
  echo "ERROR: mimOE not reachable at $MIMOE (is mimOE running there? same network? is $KEY_VAR that node's MCM key?)"
  exit 1
fi

if $DO_BUILD; then
  echo "[build] npm install + build + package"
  (cd "$MIM_DIR" && npm install --no-audit --no-fund --silent && npm run --silent build && npm run --silent package) | tail -3
fi

TAR=$(ls -t "$MIM_DIR"/deploy/*.tar 2>/dev/null | head -1 || true)
if [ -z "$TAR" ]; then echo "ERROR: no deploy/*.tar in $MIM_DIR — run with --build"; exit 1; fi

if $DO_REDEPLOY; then
  echo "[redeploy] removing existing $NAME"
  curl -s -X DELETE "$MIMOE/mcm/v1/mims/${CLIENT_ID}-${NAME}" -H "Authorization: Bearer $MCM_API_KEY" > /dev/null || true
  sleep 1
  curl -s -X DELETE "$MIMOE/mcm/v1/images/${IMAGE}" -H "Authorization: Bearer $MCM_API_KEY" > /dev/null || true
fi

echo "[1/3] uploading $(basename "$TAR")"
curl -sf -X POST "$MIMOE/mcm/v1/images" -H "Authorization: Bearer $MCM_API_KEY" -F "image=@$TAR" > /dev/null \
  || { echo "ERROR: image upload failed (already uploaded? use --redeploy)"; exit 1; }

echo "[2/3] starting mim (env from config/mim.json + .env)"
BODY_FILE="$(mktemp)"; trap 'rm -f "$BODY_FILE"' EXIT
python3 - "$MIM_DIR/config/mim.json" "$CLIENT_ID" "$BODY_FILE" <<'PY'
import json, os, sys
cfg = json.load(open(sys.argv[1]))
env = dict(cfg.get("env", {}))
for target, source in cfg.get("env_from_dotenv", {}).items():
    value = os.environ.get(source, "")
    if value:
        env[target] = value
    print(f"      {target:<18} ← .env {source:<18} {'set' if value else '(empty, skipped)'}")
body = {"name": cfg["name"], "clientId": sys.argv[2], "image": cfg["image"], "env": env}
with open(sys.argv[3], "w") as f:
    json.dump(body, f)
PY
curl -sf -X POST "$MIMOE/mcm/v1/mims" -H "Authorization: Bearer $MCM_API_KEY" \
  -H 'Content-Type: application/json' --data @"$BODY_FILE" > /dev/null \
  || { echo "ERROR: mim start failed (already running? use --redeploy)"; exit 1; }

echo "[3/3] waiting for $NAME"
for _ in $(seq 1 30); do
  if curl -sf "$MIMOE/api/$NAME/v1/healthcheck" > /dev/null 2>&1; then
    echo "OK: $NAME is running at $MIMOE/api/$NAME/v1"
    exit 0
  fi
  sleep 1
done
echo "WARNING: $NAME did not answer its healthcheck within 30 s — check mimOE Studio's logs"
exit 1
