# mimOE robot-arm demos

Three demo scenarios showing what **mimOE** (mimik's Agentix Operating Engine) can do with a robot arm:
on-device agents, MCP tools, and discovery between devices on a local network, with no cloud round trip.

| # | Scenario | Status |
|---|----------|--------|
| 1 | **Pinch or speak to grip**: a camera pinch or a spoken command makes the robot grip, hold, set down | ✅ built — [`scenario-1-hri/`](scenario-1-hri/README.md) |
| 2 | **Preventive maintenance**: a read-only diagnostic agent spots Joint 2 working harder | planned |
| 3 | **Local task handoff**: Robot 2 discovers Robot 1 and copies its *task* (not its motion) | planned |

## Design principle

**Agents don't know which model or machine makes them work.** mimOE supplies both:

- The model is whichever chat model mimOE is serving (installed via mimOE Studio). Agents call mimOE's local
  OpenAI-compatible endpoint and never name a model.
- The robot is found through mimOE discovery: this node first, then link-local peers. Agents never hold an IP.
- Agents talk to robots only through **logical actions** (`grip`, `lift`, `set_down`, `release`) defined in
  [`shared/contracts/robot-contract.json`](shared/contracts/robot-contract.json). That file is the single place
  that maps them to the robot's MCP tool names.

## Layout

```
.env.example            template for secrets (copy to .env — git-ignored, never printed)
shared/
  contracts/            robot contract + intent event schema (shared by all scenarios)
  mim-lib/              helpers for mims: platform, MCP client, mesh discovery
  dev-host/             offline stand-in for mimOE, for development and tests only
robot-arm-mock/         stand-in robot mim with the same MCP tools as the 3D simulator
scenario-1-hri/
  mim/                  hri-intent mim (agent-kit agent + safety guard + MCP tools)
  sidecar/              Python perception: MediaPipe pinch + Vosk speech, any camera/mic
scripts/
  check-mimoe.sh        preflight: mimOE up? model served and answering? mesh peers?
  deploy-mim.sh         build + upload + start a mim on the local mimOE
  setup-sidecar.sh      Python venv + dependencies for the sidecar
  dev-host.sh           run scenario 1 without mimOE (development only)
```

## Secrets

Copy `.env.example` to `.env` and fill it in yourself. Every script reads `.env` inside its own process and passes
values straight to mimOE; nothing echoes or logs them. `.env` is git-ignored.

## Requirements

- mimOE Studio running on each Mac, with a chat model installed (e.g. `qwen3-1.7b`)
- Node.js 18+ (to build mims), Python 3.10+ (sidecar)
- Both Macs on the same Wi-Fi for cross-device discovery
