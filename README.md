# mimOE robot-arm demos

Three demo scenarios showing what **mimOE** (mimik's Agentix Operating Engine) can do with a robot arm:
on-device agents, MCP tools, and discovery between devices on a local network, with no cloud round trip.

| # | Scenario | Status |
|---|----------|--------|
| 1 | **Pinch or speak to grip**: a camera pinch or a spoken command makes the robot grip, hold, set down | ✅ built — [`scenario-1-hri/`](scenario-1-hri/README.md) (hri-intent, and [gesture-control](scenario-1-hri/gesture-control/README.md) for the simulator's task-skills) |
| 2 | **Preventive maintenance**: a read-only diagnostic agent spots Joint 2 working harder; alerts on a phone | ✅ built — [`scenario-2-maintenance/`](scenario-2-maintenance/README.md) (joint-health mim next to the robot, page on the phone; the simulator's telemetry and wear panel) |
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
  gesture-control/      gesture-control mim: pinch/"grip" → task-skills pick-and-place, one at a time, own web page
  sidecar/              Python capture app: MediaPipe pinch + Vosk speech, any camera/mic
scenario-2-maintenance/
  joint-health/         joint-health mim: read-only telemetry → learns normal → wear alerts, LLM explanations
                        + chat (agent-kit), own health page to open on a phone (npm run page:url)
scripts/
  check-mimoe.sh        preflight: mimOE up? model served and answering? mesh peers?
  deploy-mim.sh         build + upload + start a mim on this mimOE node, or another one with --host
                        (or, inside any mim folder: npm run mim:build | mim:deploy | mim:redeploy)
  setup-sidecar.sh      Python venv + dependencies for the sidecar
  dev-host.sh           run scenario 1 without mimOE (development only)
```

## Secrets

Copy `.env.example` to `.env` and fill it in yourself. Every script reads `.env` inside its own process and passes
values straight to mimOE; nothing echoes or logs them. `.env` is git-ignored.

## Requirements

- mimOE running on each device, with a chat model installed (e.g. `qwen3-1.7b`)
- Node.js 18+ (to build mims), Python 3.10+ (sidecar)
- All devices on the same network for cross-device discovery

## First-time installation on a new machine

Works on any laptop or desktop that runs mimOE, Node.js and Python. So far tested on two MacBooks, with
Python 3.12–3.14. Notes for Linux and Raspberry Pi are at the end of the troubleshooting table.

### 1. Install the tools

```bash
git --version                 # any recent git
node --version                # need 18+   → install from https://nodejs.org or your OS's package manager
python3 --version             # need 3.10+ → install from https://www.python.org or your OS's package manager
```

Any Python from 3.10 up works, including 3.14. Some Python installers ship without root certificates; the sidecar
handles that itself, but if other Python tools fail on HTTPS downloads, run the certificate step your installer
provides.

### 2. Get the code

```bash
mkdir -p ~/dev && cd ~/dev
git clone <this-repo-url> mimoe-robot-demos
cd mimoe-robot-demos
```

### 3. Try pinch and "grip" detection (no mimOE, no `.env`, no robot needed)

```bash
./scripts/setup-sidecar.sh
cd scenario-1-hri/sidecar
.venv/bin/python -m hri_sidecar --dry-run
```

- `setup-sidecar.sh` builds a fresh virtualenv every time, so re-running it after a failed attempt is safe.
  It installs prebuilt packages only and stops with a clear message if one is missing for your machine,
  rather than trying to compile anything.
- The first run downloads two models into `scenario-1-hri/sidecar/models/` (Vosk speech ~40 MB, MediaPipe hand
  ~8 MB), so it needs internet once. After that it works offline.
- Your system may ask for **camera** and **microphone** access for the app you run it from (your terminal or
  Cursor). Allow both. If you refused, turn it on in your system's privacy settings for camera and microphone,
  then quit and reopen that app.
- Pinch thumb and index finger: the bottom bar shows "PINCH detected". Say "grip": "GRIP heard". Press `q` to quit.
- Narrow down problems with `--audio none` (pinch only) or `--video none` (voice only).

### 4. Run the full scenario with mimOE

1. Install and start **mimOE** (mimOE Studio or the standalone runtime), then install a chat model (recommended: `qwen3-1.7b`).
2. `cp .env.example .env` and fill in the values yourself (the comments in the file say where each comes from).
   Use the same `ROBOT_API_KEY` on every machine.
3. `./scripts/check-mimoe.sh` confirms mimOE is up, which model it serves (with a timed reply), and which other
   mimOE nodes are visible on the network.
4. Deploy and run as described in [`scenario-1-hri/README.md`](scenario-1-hri/README.md#setup). In short: deploy
   `robot-arm-mock` on the robot machine, deploy `scenario-1-hri/mim` on the AI PC, then run the sidecar
   without `--dry-run`.

## Troubleshooting first-time setup

| Symptom | Cause | Fix |
|---------|-------|-----|
| `AssertionError: Python 3.10–3.12 needed … found 3.14` | An older `setup-sidecar.sh` only accepted 3.10–3.12 | Pull the latest code; any Python 3.10+ is supported now |
| `No matching distribution found for vosk>=0.3.45` | Vosk 0.3.45 has no build for some platforms; 0.3.44 has builds for all of them | Pull the latest code (requirements pin `vosk>=0.3.44,<0.4`) and re-run `setup-sidecar.sh` |
| `Symbol not found … newer than running OS` (from `libmediapipe`) | An older setup installed MediaPipe 1.3+, whose library needs a newer OS version than this device has | Requirements now pin `mediapipe<1.3`. Re-run `./scripts/setup-sidecar.sh`. If it still fails, update the OS |
| Setup tries to build OpenCV from source, or takes a very long time | OpenCV 5.1+ has no prebuilt package for older OS versions on some platforms | Already capped at `<5.1` in requirements. If a package still has no build for your device/Python, try another Python: `PYTHON=python3.12 ./scripts/setup-sidecar.sh` |
| `cv2` import errors or two OpenCV versions installed | `opencv-python` installed next to `opencv-contrib-python` (MediaPipe needs contrib) | Re-run `setup-sidecar.sh`; it rebuilds the virtualenv cleanly. Don't `pip install opencv-python` into it |
| `CERTIFICATE_VERIFY_FAILED … unable to get local issuer certificate` while downloading models | Some Python installers ship without root certificates | Fixed in the code (downloads use `certifi`). Pull the latest code |
| `[models] download failed …` | No internet, or a network that blocks the model sites | Download manually: [hand_landmarker.task](https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task) → `scenario-1-hri/sidecar/models/hand_landmarker.task`; [vosk-model-small-en-us-0.15.zip](https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip) → unzip into `scenario-1-hri/sidecar/models/` |
| `Could not open video source '0'` or a black window | No camera permission, or another app is using the camera | Allow camera access (step 3), close video-call apps, or try `--video 1` |
| Pinches show, but nothing happens when you speak | No microphone permission, or the wrong input device | Allow microphone access; run `--list-audio`, then `--mic-device <n>` |
| `PortAudio library not found` (Linux / Raspberry Pi) | Linux needs the system audio library; other platforms' builds include it | `sudo apt install libportaudio2`, or use `--audio browser` / `--audio none` |
