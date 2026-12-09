# gesture-control: pinch or "grip" → robot pick-and-place, on mimOE

A **mim** (mimik microservice) that turns a hand **pinch** or the spoken word **"grip"** into one
pick-and-place on the robot arm, one command at a time.

- Detected → the screen says **Sent to the robot**. Until the robot finishes, new pinches/"grip"s are
  **ignored**, from every device.
- The robot reports back → the screen says **Action completed** (or why it wasn't done).
- Runs as a normal mimik image on **any device that runs mimOE**: laptops and desktops (macOS, Windows,
  Linux), Raspberry Pi, NVIDIA Jetson, Android and iOS devices. Other mimOE nodes and agents can find and use it.

Contents: [Architecture](#architecture) · [Quick start](#quick-start-from-scratch) ·
[Run it on other devices](#run-it-on-other-devices) · [Using it](#using-it) ·
[Configuration](#configuration) · [Develop and test without mimOE](#develop-and-test-without-mimoe) ·
[Troubleshooting](#troubleshooting)

---

## Architecture

```mermaid
flowchart LR
  subgraph CAP["Capture: any device with a camera or mic"]
    A["Python capture app<br/>MediaPipe pinch + Vosk 'grip'"]
    B["Browser page served by the mim<br/>phone · tablet · laptop"]
  end
  AG["Any mimOE agent<br/>(MCP client)"]
  subgraph N1["mimOE node A: any device"]
    GC["<b>gesture-control mim</b><br/>one-command lock · MCP tools"]
    ST[("mim storage<br/>lock + last result")]
    GC --- ST
  end
  DISC{{"mimOE mesh discovery<br/>insight API"}}
  subgraph N2["mimOE node B: simulator laptop, later the real arm"]
    TS["<b>task-skills mim</b><br/>POST /gesture/pick-place"]
    SIM["3D simulator / robot arm"]
    TS --> SIM
  end
  A -->|"POST /events<br/>GET /status"| GC
  B -->|"POST /events<br/>GET /status"| GC
  AG -->|"POST /mcp"| GC
  GC -.->|"where is task-skills?"| DISC
  GC -->|"POST /gesture/pick-place<br/>← 200 {ok, summary, steps}"| TS
```

### Components

| Component | Where it runs | What it does |
|-----------|---------------|--------------|
| **gesture-control mim** (this folder) | mimOE on any node | Accepts pinch/"grip" events, holds the one-command lock, finds task-skills, calls it, keeps the result. Also serves the browser page and MCP tools. |
| **Python capture app** (`../sidecar`) | any laptop/desktop/Jetson/Pi with a camera or mic | Detects the pinch (MediaPipe hand landmarks) and the word "grip" (Vosk, offline). Sends events, shows status on the camera window. |
| **Browser page** (served by the mim at `/`) | any modern browser | Same detection in the browser (MediaPipe for the web + Web Speech API). Handy on phones and tablets. |
| **task-skills mim** (simulator repo) | mimOE on the simulator/robot node | Runs the actual pick-and-place on the 3D simulator now, the real arm later. Answers `200 {ok, summary, steps}`, or `409` if busy. |

### What from mimik is used

| mimik piece | How this project uses it |
|-------------|--------------------------|
| **mimOE runtime** | Hosts the mim. Same image on every OS and CPU, no device-specific code. |
| **mim** (serverless JS microservice, ES5) | `src/` is the mim. It exports `function (context, req, res)`; mimOE runs it per request. |
| **`context.env`** | Configuration (`TASK_SKILLS_URL`, `API_KEY`, timeouts…) set when the mim is started. |
| **`context.storage`** | The one-command lock and the last result, shared by all requests and all devices. |
| **`context.http`** | Calls task-skills (on this node or another) and the discovery API. |
| **mimOE mesh discovery** (`/mimik-mesh/insight/v1/nodes?type=linkLocal`) | Finds task-skills: this node first, then link-local mimOE peers. No IP addresses in code. Needs `INSIGHT_API_KEY`. |
| **`@mimik/mcp-kit`** | Exposes MCP tools `trigger_pick_place` and `get_gesture_status` at `POST /mcp`, so any mimOE agent can drive it. |
| **`@mimik/edge-ms-packager`** | Packages the webpack bundle into the mimik image `deploy/gesture-control-v1-<version>.tar`. |
| **MCM API** (`/mcm/v1/images`, `/mcm/v1/mims`) | Uploads the image and starts the mim. `scripts/deploy-mim.sh` (or `npm run mim:deploy`) wraps it. |
| **API alias** (`MCM.API_ALIAS`, `MCM.BASE_API_PATH`) | Serves the mim at `http://<node>:8083/api/gesture-control/v1`, where other nodes and agents find it. |
| **`MCM.MAX_EXECUTION_TIME_SEC`** | Set to 120 so a request can wait for the ~10 s pick-and-place. |

### What happens on a pinch

```mermaid
sequenceDiagram
  participant C as Capture app / page
  participant G as gesture-control mim
  participant D as mimOE discovery
  participant T as task-skills mim
  C->>G: POST /events {gesture: pinch}
  G->>G: lock free? → phase "sent" (in mim storage)
  G-->>C: (status) Sent to the robot
  G->>D: where is task-skills? (unless TASK_SKILLS_URL is set, cached 60 s)
  D-->>G: http://<node>:8083/api/task-skills/v1
  G->>T: POST /gesture/pick-place
  Note over C,G: pinch / "grip" now → 409 Ignored
  T-->>G: 200 {ok:true, summary, steps}
  G->>G: phase "complete", lock released
  G-->>C: Action completed
```

The lock lives in the mim, not on a screen, so it holds for every device and agent using the same mim. If the
robot never answers, the lock clears itself after `BUSY_TIMEOUT_MS` (default 2 min). An event detected while
the previous command was still running but delivered late is ignored too.

---

## Quick start (from scratch)

You need: **git**, **Node.js 18+** (to build the mim), **Python 3.10+** (for the capture app), and **mimOE**
on the machine that will host the mim. task-skills must be running somewhere on the same network (here: the
simulator laptop).

**1. Get the code**

```bash
cd ~/dev
git clone git@github.com:amit-singhs/mimoe-robot-demos.git
cd mimoe-robot-demos
git checkout feature/scenario1-task-skills-trigger      # until it is merged to main
```

**2. Install and start mimOE** on this machine. Either:

- **mimOE Studio** (macOS, Windows): download it from <https://developer.mimik.com> and start it, or
- the **standalone runtime** (macOS Apple Silicon, Linux x86_64/ARM64, Windows x64):
  ```bash
  curl -L https://raw.githubusercontent.com/mimik-mimOE/mimOE-SE/main/install-mimOE-ai.sh | bash
  ```
  (Windows: see [mimOE-SE](https://github.com/mimik-mimOE/mimOE-SE).) It listens on `http://localhost:8083`.

**3. Check you can reach task-skills** (replace the IP with the simulator laptop's):

```bash
curl http://192.168.1.5:8083/api/task-skills/v1/healthcheck        # → "status":"ok"
```

**4. Create `.env`** in the repo root and fill it in with your editor:

```bash
cp .env.example .env
```

| Key | Needed? | Value |
|-----|---------|-------|
| `MCM_API_KEY` | **yes** | This node's MCM API key (mimOE Studio → Settings) |
| `TASK_SKILLS_URL` | recommended | `http://<simulator-ip>:8083/api/task-skills/v1`. Blank = find it by discovery |
| `INSIGHT_API_KEY` | if `TASK_SKILLS_URL` is blank | mimOE Studio → Settings |
| `HRI_API_KEY` | optional | Any random string (`openssl rand -hex 16`). Blank = no key needed (lab only) |
| `MIMOE_PORT` | optional | Only if mimOE isn't on 8083 |

**5. Build and deploy the mim**

```bash
cd scenario-1-hri/gesture-control
npm install            # first time only
npm run mim:deploy     # first time; ends with "OK: gesture-control is running at …"
```

Later, after any change (code or `.env`): `npm run mim:redeploy`.

**6. Install the capture app** (first time only)

```bash
cd ~/dev/mimoe-robot-demos
./scripts/setup-sidecar.sh          # makes scenario-1-hri/sidecar/.venv; ends with "OK: mediapipe …"
```

**7. Check every link**

```bash
cd scenario-1-hri/sidecar
.venv/bin/python -m hri_sidecar --check
```

```
[1] mim reachable ........ yes (gesture-control 1.0.0)
[2] key accepted ......... yes (phase: idle, accepting commands: True)
[3] task-skills found .... yes: http://192.168.1.5:8083/api/task-skills/v1 (configured URL, via TASK_SKILLS_URL from .env)
[4] task-skills answers .. yes (HTTP 200)
All good: pinch or say "grip".
```

**8. Run it**

```bash
.venv/bin/python -m hri_sidecar
```

Allow camera and microphone access when asked. Pinch (thumb + index finger) or say "grip": the window shows
**Sent to the robot**, the arm moves, then **Action completed**. Press `q` or `Esc` to quit.

No Python? Open the mim's page instead: `http://localhost:8083/api/gesture-control/v1/#key=<HRI_API_KEY>`.

---

## Run it on other devices

The mim is the same mimik image everywhere; only how you install mimOE and how you capture differ.
For every device:

1. **Install and start mimOE on the device** (table below).
2. **Add that device's MCM key to your `.env`** under a name of your choice, e.g. `MCM_API_KEY_PI=…`
   (each mimOE node has its own key).
3. **Deploy from your laptop/desktop** (the device only needs mimOE, not Node or this repo):
   ```bash
   cd scenario-1-hri/gesture-control
   npm run mim:deploy -- --host <device-ip> --key-var MCM_API_KEY_PI
   # after changes:
   npm run mim:redeploy -- --host <device-ip> --key-var MCM_API_KEY_PI
   ```
   The other `.env` values (`TASK_SKILLS_URL`, `HRI_API_KEY`…) go to that device's mim the same way.
4. **Check it**: `curl http://<device-ip>:8083/api/gesture-control/v1/healthcheck`, then
   `.venv/bin/python -m hri_sidecar --check --mim-url http://<device-ip>:8083/api/gesture-control/v1`.
5. **Capture** on that device, or on any other device pointed at it (`--mim-url …`).

| Device | Install mimOE | Capture on it |
|--------|---------------|---------------|
| **macOS laptop/desktop** (Apple Silicon) | mimOE Studio, or the standalone runtime (`install-mimOE-ai.sh`) | Python app (macOS 14+), or the browser page via `localhost` |
| **Windows laptop/desktop** (x64) | mimOE Studio, or [mimOE-SE](https://github.com/mimik-mimOE/mimOE-SE) (`install-mimOE-ai.bat`, then `start.bat`) | Python app, set up by hand (below), or the browser page via `localhost`. Run the `npm run mim:*` commands from Git Bash or WSL, or deploy from another machine with `--host` |
| **Linux PC** (x86_64, CPU with AVX2) | standalone runtime: `install-mimOE-ai.sh`, or the `linux-x86_64` release + `./start.sh` | Python app (`./scripts/setup-sidecar.sh`) or the browser page |
| **Raspberry Pi** (64-bit OS, Pi 4/5) | standalone runtime, `linux-ARM64` release + `./start.sh` | Python app with `--headless` (USB or Pi camera, USB mic). Or let the Pi only host the mim and capture elsewhere |
| **NVIDIA Jetson** (Orin Nano/AGX, Ubuntu 22.04+) | standalone runtime, `linux-ARM64` release (a CUDA build exists too) + `./start.sh` | Python app with `--headless`, or the browser page in Jetson's desktop browser |
| **Android phone/tablet** | **mimOE Studio** from Google Play, or embedded in your app via the mimOE Android SDK (API 24+) | Browser page in Chrome at `http://localhost:8083/api/gesture-control/v1/#key=…` (camera + mic work on `localhost`) |
| **iPhone/iPad** | **mimOE Studio** from the App Store, or embedded via the mimOE iOS SDK | See the iOS note below. Use the Manual button, or capture on another device |
| **Any other device running mimOE** | follow mimik's docs for that platform | anything that can send `POST /events` or MCP calls |

Notes:

- **Phones and the browser page:** browsers only allow the camera and microphone on `localhost` or HTTPS.
  So on a phone, open the page from mimOE running **on that phone**. Opened from another device over plain
  HTTP, the page still shows status and the **Send one command** button works. The first load downloads
  MediaPipe (~10 MB) from the internet; after that the browser caches it.
- **iOS:** iOS pauses apps in the background, so mimOE inside Studio may pause while Safari is in front.
  Verify on your device; if it pauses, host the mim on another node and use the iPhone for the page's
  manual button, or as an MCP client.
- **Deploying to a phone or tablet:** `--host` needs that device's mimOE to accept MCM calls from the
  network, on its IP and port, with the MCM key Studio shows. Not yet verified on Android/iOS Studio; if it
  refuses, deploy the `.tar` from `deploy/` with whatever Studio offers on that device.
- **Python app on Windows** (no bash):
  ```powershell
  cd scenario-1-hri\sidecar
  py -3.12 -m venv .venv
  .venv\Scripts\pip install -r requirements.txt
  .venv\Scripts\python -m hri_sidecar --check
  .venv\Scripts\python -m hri_sidecar
  ```
- **Python app on a Pi or Jetson:** `./scripts/setup-sidecar.sh`, then
  `.venv/bin/python -m hri_sidecar --headless --mim-url http://<node-ip>:8083/api/gesture-control/v1`.
- **More than one gesture-control on the network:** each copy has its own lock. task-skills still refuses
  overlapping commands (`409`), and the screen shows "Not done" with that reason. For one shared lock,
  point all capture devices at the same mim.
- **Hosting only:** a node doesn't need a camera. A Pi or Jetson can host the mim while a laptop or phone
  captures and sends events to it.

---

## Using it

### On screen

| Moment | Camera window / page shows |
|--------|----------------------------|
| Idle | **Ready**: pinch or say "grip" |
| Pinch or "grip" detected | **Sent to the robot**, a seconds counter, "New commands are ignored until it finishes" |
| Another pinch/"grip" meanwhile | **IGNORED: the robot is still running the previous command** |
| Robot answers `200 {ok:true}` | **Action completed** |
| Robot busy, failed or unreachable | **Not done**, with a one-line reason. The lock is released, the next command is accepted |
| mim can't be reached | **mimOE offline**, with the reason (wrong port, mim not deployed, wrong key…) |

The robot's full reply (`summary`, `steps`) isn't shown on screen; it stays in `GET /status` → `result` for
anyone who needs it.

### API (`http://<node>:8083/api/gesture-control/v1`)

Every call except `/healthcheck` and the page needs `x-api-key: <HRI_API_KEY>` (or `Authorization: Bearer …`)
when a key is set.

| Call | Purpose |
|------|---------|
| `GET /` | The browser capture page |
| `GET /healthcheck` | `{"status":"ok","mim":"gesture-control",…}`. Other nodes use this to find it |
| `POST /events` | A capture event: `{"modality":"gesture","gesture":"pinch"}` or `{"modality":"speech","transcript":"grip"}`. Waits for the robot, then answers `200`. `409` if a command is already running |
| `POST /trigger` | One command, no detection needed |
| `GET /status` | `phase` (`idle`/`sent`/`complete`/`error`), `busy`, `accepting_commands`, last `result`, which `robot` was used |
| `GET /diagnostics` | Can the mim find and reach task-skills? (used by `--check`) |
| `POST /control` `{"action":"reset"}` | Clear a stuck lock by hand |
| `POST /mcp` | MCP (JSON-RPC): tools `trigger_pick_place`, `get_gesture_status` |

```bash
H="x-api-key: <HRI_API_KEY>"; B=http://localhost:8083/api/gesture-control/v1
curl -s -X POST -H "$H" -H 'content-type: application/json' -d '{"modality":"gesture","gesture":"pinch"}' $B/events
curl -s -H "$H" $B/status
curl -s -X POST -H "$H" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"trigger_pick_place","arguments":{}}}' $B/mcp
```

### Capture app options

```bash
.venv/bin/python -m hri_sidecar --check                  # test every link, then exit
.venv/bin/python -m hri_sidecar --mim-url http://<ip>:8083/api/gesture-control/v1   # mim on another node
.venv/bin/python -m hri_sidecar --headless               # no window (Pi, Jetson, SSH)
.venv/bin/python -m hri_sidecar --video 1                # another camera (also RTSP/HTTP URLs, files)
.venv/bin/python -m hri_sidecar --list-audio             # list microphones
.venv/bin/python -m hri_sidecar --dry-run                # detect only, send nothing
```

More camera and microphone options: [scenario 1 README](../README.md#any-camera-any-mic).

---

## Configuration

**`.env`** (repo root; you fill it in, the scripts only say *set* or *empty*):

| Key | Goes to | Meaning |
|-----|---------|---------|
| `MCM_API_KEY` | deploy script | MCM key of the node you deploy to (default) |
| `MCM_API_KEY_<NAME>` | deploy script | Keys of other nodes, picked with `--key-var` |
| `MIMOE_PORT` | deploy script, capture app | mimOE's port, if not 8083 |
| `MIMOE_HOST` | deploy script | Default node to deploy to (default `localhost`; `--host` overrides it) |
| `TASK_SKILLS_URL` | mim | Pin task-skills, e.g. `http://192.168.1.5:8083/api/task-skills/v1`. A full `…/gesture/pick-place` URL also works. Blank = discovery |
| `INSIGHT_API_KEY` | mim | Needed for discovery |
| `HRI_API_KEY` | mim + capture app | Shared key for the API. Redeploy after changing it |
| `TARGET_OBJECT` | mim | Which object to pick, e.g. `cube-1`. Blank = task-skills chooses |

**`config/mim.json`** (fixed settings, no secrets): `TASK_SKILLS_MIM_NAME` (default `task-skills`),
`ACCEPT_GESTURES` (default `pinch`), `BUSY_TIMEOUT_MS` (default `120000`), and the mimOE `MCM.*` settings.

**`../sidecar/config.yaml`**: capture settings (camera, microphone, pinch thresholds, `mim.url`).

**npm commands** (run inside this folder; extra options after `--`):

| Command | Does |
|---------|------|
| `npm run mim:build` | Build + package the image → `deploy/gesture-control-v1-<version>.tar` |
| `npm run mim:deploy` | Upload + start the image (add `-- --host <ip> --key-var <KEY>` for another node) |
| `npm run mim:redeploy` | Build, then replace the running copy |

---

## Develop and test without mimOE

`shared/dev-host` runs mims in Node with a fake mimOE (storage, http, discovery), so you can work offline.

```bash
cd scenario-1-hri/gesture-control && npm run build && cd ../..
# task-skills found by (fake) discovery as a mesh peer:
node shared/dev-host/dev-host.js --node a:18083:scenario-1-hri/gesture-control --peer http://<task-skills host:port>
# or pinned:
TASK_SKILLS_URL=http://<host:port>/api/task-skills/v1 node shared/dev-host/dev-host.js --node a:18083:scenario-1-hri/gesture-control
# then open http://127.0.0.1:18083/api/gesture-control/v1/   (DEV_NO_AUTH=1 skips the key)

cd scenario-1-hri/sidecar && .venv/bin/python -m pytest -q    # 24 tests, incl. a fake task-skills
```

---

## Troubleshooting

**Start with `--check`.** It tests each link in order and marks the first broken one `NO`:

```bash
cd scenario-1-hri/sidecar && .venv/bin/python -m hri_sidecar --check
```

Then, by symptom:

| Symptom | Cause → fix |
|---------|-------------|
| `npm run mim:deploy`: `.env not found` | `cp .env.example .env` in the repo root, then fill it in |
| `npm run mim:deploy`: `MCM_API_KEY is empty` / `mimOE not reachable` | mimOE isn't running on that node, the IP/port is wrong, or the key isn't that node's MCM key |
| `npm run mim:deploy`: `already uploaded` / `already running` | Use `npm run mim:redeploy` |
| `zsh: permission denied: ./scripts/…sh` | `chmod +x scripts/*.sh`, or run it with `bash scripts/….sh` |
| Camera window: **mimOE offline** + "Nothing is listening on …" | mimOE isn't running, or runs on another port (`MIMOE_PORT`, `--mim-url`) |
| Camera window: **mimOE offline** + "… mim isn't running there" | Deploy it: `npm run mim:deploy` |
| Camera window: **Unauthorized** | `HRI_API_KEY` in `.env` differs from the key the mim was deployed with: `npm run mim:redeploy` |
| **Not done**: "Could not reach task-skills" | Simulator laptop off or on another network, wrong `TASK_SKILLS_URL`, or its firewall blocks 8083. Test: `curl http://<ip>:8083/api/task-skills/v1/healthcheck` |
| `--check` step 3 `NO` with discovery | Set `INSIGHT_API_KEY`, or just set `TASK_SKILLS_URL`, then `npm run mim:redeploy` |
| **Not done**: "The robot was busy…" | Another client is using the robot; try again when it's done |
| Stuck on **Sent to the robot** | Wait for `BUSY_TIMEOUT_MS` (2 min), or `POST /control {"action":"reset"}` |
| Setup: `Symbol not found … built for macOS 15.0` (`libmediapipe.dylib`) | Old setup installed MediaPipe 1.3+. Re-run `./scripts/setup-sidecar.sh` (needs macOS 14+) |
| No pinch detected | Better light, hand 30–80 cm from the camera, palm towards it; try `--video 1` for another camera |
| "grip" not heard | Pick the right mic (`--list-audio`, then `--mic-device <n>`); allow microphone access in system settings |
| Page: "Camera blocked" | Open it via `localhost` (mimOE on the same device) or HTTPS |
| Page: "Could not load the MediaPipe hand model" | The device needs internet once to download it |
| Capture app talks to the old hri-intent mim | `mim.url` in `../sidecar/config.yaml`, or `--mim-url` |

Still stuck: look at mimOE's logs (Studio's log view, or the runtime's terminal), and `GET /status` on the mim.
