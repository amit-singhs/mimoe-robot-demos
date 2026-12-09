# Scenario 1: pinch or speak to grip

> mimOE agents on the AI PC read a pinch from the camera or "Grip" from the microphone.
> Either one sends the same command to the robot controller, processed on the PC with no cloud round trip.
>
> Two ways to run it: **hri-intent** (agent + safety guard, robot via MCP) or **gesture-control**
> (one pick-and-place on the simulator's task-skills mim, see [gesture-control](gesture-control/README.md)).
>
> **Proof test:** try each input. Verify "Sent to robot", a five-second hold, a set-down and "Pick complete".

## How it works

```
 Device A: AI PC role (any laptop/desktop)                Device B: robot role
 ┌──────────────────────────────────────────────┐          ┌────────────────────────┐
 │ camera + mic (any device)                    │          │ mimOE                  │
 │   ↓                                          │          │  robot-arm mim (MCP)   │
 │ perception sidecar (Python)                  │          │   ↓                    │
 │   MediaPipe pinch · Vosk speech              │          │ 3D simulator / arm     │
 │   ↓ intent event                             │          └───────────▲────────────┘
 │ mimOE                                        │                      │
 │  hri-intent mim                              │  MCP over LAN        │
 │   intent agent (agent-kit + local LLM) ─→ safety guard ────────────┘
 │   status ─→ overlay                          │   (robot found via mimOE discovery)
 └──────────────────────────────────────────────┘
```

1. **Sidecar** (Python, outside mimOE because mims can't open cameras or microphones): it only *perceives*.
   - Pinch: MediaPipe Hand Landmarker; thumb–index gap ÷ palm size, held 3 frames, with hysteresis.
   - Speech: Vosk, offline, full vocabulary. The word "grip" is sent the moment it is heard; any other short
     phrase ("grab the cube", "let go") is sent when the phrase ends, for the agent to interpret.
2. **hri-intent mim** (on mimOE) decides and acts:
   - **Intent agent**: an `@mimik/agent-kit` agent on mimOE's local model. It answers each input by calling one of
     its own MCP tools: `grip_object`, `release_object` or `no_action`. It's restricted to those three by
     agent-kit's include-list and an approval callback.
   - **Safety guard**: the only code that moves the robot. One pick at a time; fixed sequence grip + lift →
     hold 5 s → set down → release → "Pick complete"; timings from the shared contract.
   - **Fallback**: if the agent hasn't answered within 1.5 s (or no model is available) and the input was a
     pinch or the word "grip", the rule acts instead. The overlay shows who decided.
3. **robot-arm mim** (robot device): the 3D simulator's mim, or `robot-arm-mock` until it's ready.

The mim also exposes `get_hri_status`, `set_trigger_enabled`, `grip_object` and `release_object` as MCP tools, so
other mimOE agents on the mesh can use it too.

## Setup

### Both devices
1. mimOE running (Studio or the standalone runtime); install a chat model (recommended: `qwen3-1.7b`).
2. `cp .env.example .env` in the repo root and fill it in (Studio → Settings for `MCM_API_KEY`/`INSIGHT_API_KEY`,
   Studio → Model View → API for `INFERENCE_API_KEY`; choose your own `HRI_API_KEY` and `ROBOT_API_KEY`;
   `ROBOT_API_KEY` must match on both devices).
3. `./scripts/check-mimoe.sh`: confirms mimOE, the model (with a timed reply) and visible mesh peers.

### Device B: the robot
```bash
./scripts/deploy-mim.sh robot-arm-mock --build      # until the 3D simulator's mim is ready
```

### Device A: the AI PC
```bash
./scripts/deploy-mim.sh scenario-1-hri/mim --build
./scripts/setup-sidecar.sh
cd scenario-1-hri/sidecar
.venv/bin/python -m hri_sidecar            # first run downloads the models (~45 MB)
```
Your system may ask for camera and microphone access for your terminal or Cursor. Allow both.

Single-device demo: deploy both mims on the same device; discovery finds the robot on "this node".

## Running the proof test

| Step | Expect on the overlay |
|------|-----------------------|
| Pinch thumb and index finger | `GESTURE PINCH`, then "Sent to robot - holding 5 s" with a countdown, "decided by: on-device agent" |
| Wait | "Setting down" → "Pick complete" → "Ready" |
| Say "grip" | `VOICE heard "grip"` in green, then the same sequence |
| Say "grab the cube" | heard in amber (not a keyword) → the agent still decides to grip |
| Say "what's for lunch" | "No action: …"; nothing reaches the robot |
| Say "let go" during the hold | early set-down |

Evidence that commands reached the robot: `GET /api/robot-arm/v1/state` on the robot device shows the command log.

## Any camera, any mic

| Source | Command |
|--------|---------|
| Built-in / USB camera | `--video 0` (or `1`, `2`, …) |
| Raspberry Pi / IP camera / phone camera app | `--video rtsp://host:8554/stream` or `--video http://host:8080/video` |
| Recorded clip (rehearsal) | `--video demo.mp4` |
| **Any browser** (phone, tablet, laptop) | `--video browser --audio browser`, then open `https://<this-device-ip>:8765` on the device |
| Choose microphone | `--list-audio`, then `--mic-device 3` |
| No screen (e.g. on a Pi) | `--headless` |
| Detectors only, no mimOE | `--dry-run` |

Phones only give a web page camera/mic access over HTTPS. For the browser source, create a local certificate once
(install [mkcert](https://github.com/FiloSottile/mkcert), then `mkcert -install && mkcert -cert-file cert.pem -key-file key.pem <this-device-ip> localhost`)
and set `browser.cert` / `browser.key` in `config.yaml`. The `*.pem` files are git-ignored.

## Connecting the 3D simulator

Make the simulator's mim reachable as `robot-arm` (or set `ROBOT_MIM_NAME` in `mim/config/mim.json` → `env`), give it a `/healthcheck` returning
`{"status":"ok","mim":"robot-arm"}`, and map its tool names in `shared/contracts/robot-contract.json`. No agent
code changes.

## Development without mimOE

`./scripts/dev-host.sh` runs both mims on an offline stand-in for mimOE (two fake nodes, a fake mesh, and a
rule-based stand-in model that speaks the real OpenAI tool-call protocol). Tests:

```bash
cd scenario-1-hri/sidecar && .venv/bin/python -m pytest -q
```

## gesture-control: pinch or "grip" → task-skills pick-and-place

`gesture-control/` is a second mim for scenario 1. A pinch or the spoken word **"grip"** sends one
pick-and-place to the simulator's **task-skills** mim. The screen shows **Sent to the robot**, ignores new
commands until the robot finishes, then shows **Action completed**. It runs as a mimik image on any device
with mimOE (laptops, desktops, Raspberry Pi, Jetson, Android, iOS), and finds task-skills on the network itself.

**Full guide: [gesture-control/README.md](gesture-control/README.md)** (architecture and the mimik pieces
used, quick start, running it on other devices, API, troubleshooting).

Short version (repo root `.env` needs `MCM_API_KEY`, plus `TASK_SKILLS_URL` or `INSIGHT_API_KEY`):

```bash
cd scenario-1-hri/gesture-control && npm install && npm run mim:deploy
cd ../sidecar && .venv/bin/python -m hri_sidecar --check && .venv/bin/python -m hri_sidecar
```

## Things to confirm on real mimOE (hri-intent)

These were built from mimik's kits and reference mims but haven't run on your mimOE install yet:

1. **Discovery across devices:** the format of mimOE's link-local node list, and whether a mim on the other device
   answers at `http://<ip>:8083/api/...`. The parser accepts any URL in the node record. If discovery can't
   see the robot, set `ROBOT_MCP_URL` in `.env` (and say so in the demo).
2. **Model listing:** if `/mimik-ai/openai/v1/models` doesn't list Studio's models, set `INFERENCE_MODEL`.
3. **Agent latency:** `check-mimoe.sh` times one reply; the overlay shows the agent's ms per decision. If it's
   regularly over 1.5 s, raise `mim.fallback_ms` or keep thinking off.

## Tuning

`sidecar/config.yaml`: pinch thresholds (`pinch_on`/`pinch_off`), frames to confirm, speech keywords and
confidence. The Vosk large model (`vosk-model-en-us-0.22`, 1.8 GB) is more accurate in noisy halls.
