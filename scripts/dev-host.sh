#!/usr/bin/env bash
# Runs scenario 1 end to end WITHOUT mimOE, using the offline dev host
# (fake mesh with two nodes + a rule-based stand-in model). For development only.
#   ./scripts/dev-host.sh            then, in another terminal:
#   cd scenario-1-hri/sidecar && HRI_API_KEY=dev-hri-key .venv/bin/python -m hri_sidecar --mim-url http://127.0.0.1:18083/api/hri-intent/v1
set -euo pipefail
cd "$(dirname "$0")/.."
for d in scenario-1-hri/mim robot-arm-mock; do
  [ -f "$d/build/index.js" ] || (cd "$d" && npm install --no-audit --no-fund --silent && npm run --silent build)
done
exec node shared/dev-host/dev-host.js --node a:18083:scenario-1-hri/mim --node b:18084:robot-arm-mock
