# Scenario 2: preventive maintenance, with alerts on a phone

> A read-only diagnostics agent watches the robot arm's joints and warns **before** something breaks. It runs as
> a mim on mimOE next to the robot, reads each joint's motor current through the robot's **read-only** MCP door
> (so it can never move the arm), and serves a health page that you open on your phone. When Joint 2 (the
> shoulder) starts working harder than a healthy joint should, the phone vibrates and shows the alert, and a local
> LLM explains it in plain words.
>
> **Proof test:** raise Joint 2's wear slowly in the simulator. The phone goes from *Normal* to *Watch* to
> *Alert*, names J2, and explains it, while the arm keeps working. Nothing in the diagnostics can move the arm.

Contents: [In one minute](#in-one-minute) · [Architecture](#architecture) · [Run it step by step](#run-it-step-by-step) ·
[Build and deploy the image](#build-and-deploy-the-image) · [Using it](#using-it) ·
[Configuration](#configuration) · [Develop and test without mimOE](#develop-and-test-without-mimoe) ·
[Troubleshooting](#troubleshooting)

---

## In one minute

**The idea:** a robot's motor needs more current as a joint wears out. A small "health" program keeps reading that
current. When it climbs above normal, your phone shows an alert, and a local AI explains it in plain words. The
health program can only **read**. It cannot move the arm.

**The pieces (two mims plus a model, all on mimOE):**

| Piece | What it does | Runs on (demo) |
|---|---|---|
| **cobot-sim** mim | The robot (simulated). Has two MCP doors: full control (`/mcp`), and **read-only** (`/observe/mcp`), which only offers telemetry and status | Laptop |
| **joint-health** mim | Reads current through the read-only door every 2 s, learns "normal", raises *Watch*/*Alert*, serves the health page, chats about the arm | Laptop |
| **LLM** (mimOE AI Foundation) | Explains alerts in plain words. Optional: without it, a coded explanation is shown | Laptop |
| **Phone** | Just a browser opening `http://<laptop-ip>:8083/api/joint-health/v1` | Phone |
| **Simulator page** | 3D arm, plus a wear slider to fake Joint 2 wear | Laptop browser |

```
 Phone browser ──(Wi-Fi, page + alerts)──►  joint-health mim ──(read-only MCP)──► cobot-sim mim
                                                  │
                                                  └──(explain alert)──► local LLM
                        all three on the laptop's mimOE
```

**How they find each other:** mimOE discovery. joint-health looks for `cobot-sim` and the model on its own node
first, then on the other mimOE nodes on the network. No addresses are needed when everything is on one machine.

**Putting them on different machines:** each piece is separate (two mims and a model), so each can move on its own.
- joint-health: `npm run mim:redeploy` deploys to this computer; `npm run phone:redeploy` deploys to another mimOE
  device (its address and MCM key go in `PHONE_HOST` / `MCM_API_KEY_PHONE` in `.env`).
- If joint-health runs on a different device from the robot or the model, set `ROBOT_OBSERVE_URL` and/or
  `INFERENCE_URL` in `.env` to that device's address (examples in
  [Optional: run joint-health on the phone itself](#optional-run-joint-health-on-the-phone-itself)). Then redeploy.
- Example layouts: everything on one edge box next to the real arm; or the robot on the arm's controller,
  joint-health plus the LLM on a nearby AI box, and phones simply open the page.

## Architecture

**One laptop** runs everything on mimOE: the simulator and its viewer, the **joint-health** diagnostics mim and
the local LLM (scenario 1 keeps running there unchanged). **A phone** opens joint-health's page in its browser,
over Wi-Fi, and shows the alerts. The phone needs no app, only a browser.

```
 Laptop · mimOE                                             Phone
┌──────────────────────────────────────────┐               ┌──────────────────────────────┐
│ 3D viewer + wear panel (browser)         │               │                              │
│    │ /sim/wear (simulator only)          │               │                              │
│    ▼                                     │               │                              │
│ cobot-sim mim                            │               │ Browser: health page         │
│   /mcp          full door ◀── scenario 1 │               │   status, joints, chart,     │
│   /observe/mcp  read-only door           │               │   alert + explanation, chat; │
│         ▲ MCP get_joint_telemetry        │               │   vibrates and beeps         │
│         │ (read-only)                    │  page + polls │   on a new alert             │
│ joint-health mim                         │◀──────────────│                              │
│   learns normal, detects wear,           │   every 2 s   │ Opened at                    │
│   agent-kit chat, MCP tools              │               │   http://<laptop-ip>:8083/   │
│         │ explain + chat                 │               │   api/joint-health/v1/       │
│         ▼                                │               │                              │
│ Local LLM (qwen3-1.7b)                   │               │                              │
│   mimOE AI Foundation                    │               │                              │
└──────────────────────────────────────────┘               └──────────────────────────────┘
```

### Components

| Component | Runs on | What it does |
|-----------|---------|--------------|
| **joint-health mim** (`joint-health/`) | mimOE on the laptop (any mimOE device works) | Reads telemetry every 2 s, learns what normal looks like per joint, detects extra current and heat, keeps history, raises alerts, gets explanations from the LLM, answers questions (agent-kit), exposes read-only MCP tools |
| **Health page** (served by the mim at `/`) | the phone's browser (any browser) | Live status, the six joints, a current chart, alert with explanation, a chat box. Vibrates and beeps on a new alert |
| **cobot-sim mim** ([cobot-sim repo](https://github.com/amit-singhs/cobot-sim), section 4b) | mimOE on the laptop | The simulated arm. New: `get_joint_telemetry` tool, a read-only MCP door, and simulated wear |
| **3D viewer, maintenance mode** | laptop browser | Shows the arm. In maintenance mode only, a panel to raise a joint's wear (jump or slow ramp) |
| **Local LLM** | mimOE AI Foundation on the laptop | Explains alerts and answers questions; joint-health finds it on its own node (or on another mesh node) |

### What from mimik is used

| mimik piece | How scenario 2 uses it |
|-------------|------------------------|
| **mimOE** | Runs the robot, the diagnostics mim and the model side by side on the laptop |
| **mim** (serverless JS, ES5) | `joint-health` is a mim: `mimikModule.exports = function (context, req, res)` |
| **`context.storage`** | The learned normal per joint, readings history and alerts survive restarts |
| **`context.http`** | Calls the robot's read-only MCP door and the LLM |
| **`@mimik/mcp-kit`** | The robot's tools (both doors) and joint-health's own read-only tools: `get_robot_health`, `get_joint_history` |
| **`@mimik/agent-kit`** | The chat agent: answers questions by calling joint-health's MCP tools; only those two tools are allowed |
| **mimOE AI Foundation** (`/mimik-ai/openai/v1`) | The local LLM, found on this node or another node on the mesh; never named in code |
| **Discovery** (this node, then `/mimik-mesh/insight/v1/nodes`) | Finds the robot and the LLM without addresses: on the laptop both are on "this node". Pin them with `ROBOT_OBSERVE_URL` / `INFERENCE_URL` only if they run elsewhere |
| **`@mimik/edge-ms-packager` + MCM API** | Builds `joint-health-v1-<version>.tar` and installs it on mimOE (`npm run mim:deploy`) |

### How wear is detected (plain code, not the LLM)

For every joint the robot reports **actual current** (what the motor draws) and **expected current** (what a
healthy joint needs for that pose, load and motion; RTDE calls it *target current*). Their difference, the
**extra current**, stays near zero on a healthy joint whatever the arm is doing. Friction from a worn bearing or
gearbox makes it grow.

1. **Learn:** the first 15 readings per joint (about 30 s) set its normal level and spread.
2. **Watch:** extra current above normal by 0.12 A (or 5× the normal spread), or temperature up 8 °C.
3. **Alert:** above normal by 0.25 A (or 8× the spread), or temperature up 15 °C.

A level changes only after 3 readings in a row agree, and drops back after 5 calm ones. The trend (A per minute)
and temperature rise go into the message. The LLM only puts the finding into words; if no model is reachable,
the coded message is shown instead and alerts still work.

### What it remembers

joint-health keeps its memory in **mimOE storage** (key `joint-health:state`), so it survives a restart or a
redeploy. Per joint it stores:

- the **baseline**: normal extra current, its spread, normal temperature, and when it was learned;
- the last **180 readings** (about 6 minutes), each `[time, actual A, expected A, temperature °C]`. This gives
  the trend and the chart, and older readings drop off;
- the current level (*ok* / *watch* / *alert*) and a smoothed value (each reading counts half, so one noisy
  reading can't raise an alert).

It also keeps the active alert and the last 20 events. After a real repair, **Relearn** (page button, or
`POST /control {"action":"relearn"}`) clears the baseline so it learns "normal" again.

### Telemetry format

The robot's `get_joint_telemetry` tool (read-only MCP) returns JSON. Pass `{"joint": "shoulder"}` to get one
joint, or no argument to get all six:

```json
{
  "robot": "DemoBot",
  "time": 1765961234.512,
  "robot_mode": "RUNNING",          // POWER_OFF | IDLE | RUNNING
  "is_moving": true,
  "holding": null,                  // id of the held object, if any
  "payload_kg": 0,
  "joints": [
    {
      "index": 1, "name": "shoulder", "label": "Shoulder",
      "position_deg": -62.4, "velocity_deg_s": 18.3,
      "target_current_a": 2.118,    // what a healthy joint needs right now
      "actual_current_a": 2.401,    // what the motor draws
      "torque_nm": 31.6,
      "temperature_c": 38.2
    }
  ],
  "units": { "current": "A", "torque": "Nm", "temperature": "°C", "position": "deg", "velocity": "deg/s" }
}
```

The fields follow the style of real cobot controllers (Universal Robots' RTDE `target_current` /
`actual_current`), so the real arm can later provide the same tool without changing joint-health.

---

## Run it step by step

You need:
- **A laptop** with mimOE (Studio or the standalone runtime) and a chat model installed (recommended
  `qwen3-1.7b`), Node.js 18+, and both repos cloned side by side, e.g. `~/dev/mimoe-robot-demos` and
  `~/dev/cobot-sim`.
- **A phone** with a browser (Android or iPhone), on the **same Wi-Fi** as the laptop. No app needed.

### 1. Laptop: start the simulator in maintenance mode

```bash
cd ~/dev/cobot-sim
npm install                        # first time, or after pulling
npm run mim:build
npm run mim:deploy -- --redeploy   # installs the updated simulator mim on the laptop's mimOE
npm run build:viewer               # first time
npm run viewer:mimoe:maintenance   # viewer at http://localhost:8090 with the wear panel
```

Open `http://localhost:8090`. The panel on the left has a **Maintenance demo** section at the bottom. Scenario 1
keeps working exactly as before; it just doesn't show that panel.

### 2. Fill in `.env` (repo root of mimoe-robot-demos)

| Key | Value |
|-----|-------|
| `JOINT_HEALTH_API_KEY` | Any random string you choose (`openssl rand -hex 16`); the health page asks for it |
| `INFERENCE_API_KEY` | The laptop's inference API key (mimOE Studio → Model View → API); you may already have it from scenario 1 |
| `ROBOT_OBSERVE_URL`, `INFERENCE_URL` | **Leave empty.** joint-health finds the simulator and the model on the laptop by itself |

(If you set `ROBOT_OBSERVE_URL` / `INFERENCE_URL` earlier for the phone, empty them now.)

### 3. Build and deploy joint-health on the laptop

```bash
cd ~/dev/mimoe-robot-demos/scenario-2-maintenance/joint-health
npm install                        # first time, or after pulling
npm run mim:build                  # → deploy/joint-health-v1-1.0.0.tar
npm run mim:deploy                 # installs it on the laptop's mimOE (later: npm run mim:redeploy)
```

It ends with `OK: joint-health is running at http://localhost:8083/api/joint-health/v1`. Check it on the laptop:
open `http://localhost:8083/api/joint-health/v1/#key=<JOINT_HEALTH_API_KEY>`. The page should show *Learning*
and, after about 30 s, *All joints normal*.

If you installed joint-health on the phone before, you can remove it there (mimOE Studio on the phone), or just
leave it; it isn't used.

### 4. Open the page on the phone

On the laptop, get the address to open:

```bash
npm run page:url        # in scenario-2-maintenance/joint-health
```

It prints something like `http://192.168.1.5:8083/api/joint-health/v1/#key=<JOINT_HEALTH_API_KEY>`.

1. On the phone, first open `http://<laptop-ip>:8083/api/joint-health/v1/healthcheck`. It should show
   `"status":"ok"`. If it doesn't load, see [Phone can't open the page](#phone-cant-open-the-page).
2. Then open the page address with your key after `#key=`. The browser remembers the key.
3. Tap **Turn on sound & vibration** once. Keep the page open with the screen on.

The page comes from the laptop over plain HTTP, so the phone's browser won't show system notifications for it.
The page itself turns red, vibrates and beeps. For system notifications too, use the USB option in
[Phone can't open the page](#phone-cant-open-the-page).

### 5. Run the demo

1. In the viewer's **Maintenance demo** panel: joint **J2 Shoulder**, wear **80%**, ramp **2 min**, press
   **Ramp over**.
2. Keep the arm working if you like (**Run pick and place** in the viewer, or a pinch with scenario 1). The
   diagnostics keep reading through the read-only door.
3. Watch the phone: J2's extra current climbs on the chart. After about 30–60 s it turns **Watch** (amber), then
   **Alert** (red); the phone vibrates and beeps. The card names **J2 Shoulder**, the extra current, the trend and
   the temperature rise. **What this means** shows the LLM's explanation, with the model and where it ran.
4. Ask the assistant something, e.g. *"Is it safe to keep running?"* It answers from the health tools.
5. Afterwards: in the viewer press **Reset all joints**; on the phone press **Repaired: relearn this joint**.

| Step | Expect on the phone |
|------|---------------------|
| Page opens | "Learning what normal looks like", blue bar filling (skipped if the laptop already learned) |
| After ~30 s | "All joints normal", six green joints |
| Wear ramps on J2 | J2's extra current and the orange line rise; "rising … /min" |
| A bit later | **Watch: J2 Shoulder** (amber), then **Alert: J2 Shoulder** (red), vibration and sound |
| Alert shown | "What this means" from the local LLM |
| Any time | The arm still moves normally; the diagnostics never sent it a command |

---

## Build and deploy the image

The **image** is one file, `deploy/joint-health-v1-<version>.tar`, built from `scenario-2-maintenance/joint-health`.
Run everything from that folder:

| Command | Does |
|---------|------|
| `npm run mim:build` | Build + package the image → `deploy/joint-health-v1-1.0.0.tar` |
| `npm run mim:deploy` | Install it on this laptop's mimOE and start it |
| `npm run mim:redeploy` | **After any change** (code or `.env`): rebuild, remove the old mim and image, install the new one |
| `npm run page:url` | Print the address to open on the phone |
| `npm run mim:deploy -- --host <ip> --key-var <KEY>` | Install it on another mimOE device, with its MCM key stored in `.env` under `<KEY>` |

To install the `.tar` by hand, the same MCM calls apply as for gesture-control: see
[Build and deploy the mimik image](../scenario-1-hri/gesture-control/README.md#build-and-deploy-the-mimik-image)
(use the name `joint-health` and the env values from `config/mim.json`).

### Optional: run joint-health on the phone itself

The same image can run inside mimOE Studio on an Android phone, so the diagnostics happen on the phone. In our
tests this was unreliable (Android pauses Studio while the browser is in front, and the phone has to reach the
laptop's robot and model over Wi-Fi), so the laptop setup above is the one to demo. To try it anyway:

1. In `.env`: `PHONE_HOST` (the phone's IP), `MCM_API_KEY_PHONE` (the phone's MCM key from Studio → Settings),
   `ROBOT_OBSERVE_URL=http://<laptop-ip>:8083/api/cobot-sim/v1/observe/mcp`,
   `INFERENCE_URL=http://<laptop-ip>:8083/mimik-ai/openai/v1`.
2. `npm run phone:deploy` (later `npm run phone:redeploy`).
3. On the phone: set mimOE Studio's battery use to **Unrestricted**, then open
   `http://localhost:8083/api/joint-health/v1/#key=…`.

---

## Using it

### API (`http://<device>:8083/api/joint-health/v1`)

Every call except `/healthcheck` and the page needs `x-api-key: <JOINT_HEALTH_API_KEY>` (or
`Authorization: Bearer …`).

| Call | Purpose |
|------|---------|
| `GET /` | The health page |
| `GET /healthcheck` | `{"status":"ok","mim":"joint-health",…}`, also how other nodes find it |
| `GET /check` | Read the robot once, update health, return everything the page shows (the page calls it every 2 s) |
| `GET /status` | The last result, without reading the robot |
| `GET /history?joint=shoulder` | Recent readings of one joint: actual, expected, temperature |
| `POST /explain` | Put the current alert into words (LLM, or the coded message) |
| `POST /chat` `{"question": "…"}` | Ask the maintenance assistant (agent-kit + local LLM) |
| `POST /control` `{"action":"relearn","joint":"shoulder"}` | Forget a joint's normal after a repair (leave out `joint` for all) |
| `POST /control` `{"action":"acknowledge"}` | Mark the alert as seen |
| `GET /diagnostics` | Is the robot found and answering (address used, exact error)? Is a model reachable, and where? |
| `GET /sw.js` | Service worker that keeps the page opening if mimOE is briefly paused (only on `localhost` or HTTPS) |
| `POST /mcp` | MCP tools for other agents: `get_robot_health`, `get_joint_history` (read-only) |

```bash
H="x-api-key: <JOINT_HEALTH_API_KEY>"; B=http://localhost:8083/api/joint-health/v1
curl -s -H "$H" $B/diagnostics
curl -s -H "$H" $B/check
curl -s -X POST -H "$H" -H 'content-type: application/json' -d '{"question":"Why is J2 flagged?"}' $B/chat
```

### Read-only by design

- joint-health only knows the robot's **read-only door** (`…/observe/mcp`). If `ROBOT_OBSERVE_URL` points at the
  full-control door (`…/mcp`), it refuses to start reading and says so.
- It only ever calls `get_joint_telemetry` on the robot.
- The read-only door itself doesn't list or accept any tool that moves or changes the robot.
- The chat agent can only call joint-health's two read-only tools.
- The wear setting is a simulator-only control; no agent can see or change it.

---

## Configuration

`.env` (repo root; you fill it in, scripts only say *set* or *empty*): see step 2 above. `ROBOT_OBSERVE_URL` and
`INFERENCE_URL` are only needed when joint-health runs on a different device from the robot or the model.

`joint-health/config/mim.json` (no secrets), which you can tune:

| Setting | Default | Meaning |
|---------|---------|---------|
| `LEARN_SAMPLES` | `15` | Readings per joint used to learn normal (one every 2 s) |
| `WATCH_EXTRA_A` | `0.12` | Extra current (A) above normal for **Watch** |
| `ALERT_EXTRA_A` | `0.25` | Extra current (A) above normal for **Alert** |
| `ROBOT_MIM_NAME` | `cobot-sim` | Robot mim to discover when `ROBOT_OBSERVE_URL` is empty |
| `LLM_ENABLED` | `true` | `false` = never call a model; explanations use the coded message |

After changing either file, run `npm run mim:redeploy`.

---

## Develop and test without mimOE

```bash
# terminal 1: the simulator, local runtime, wear panel on
cd ~/dev/cobot-sim && npm run start:maintenance            # http://localhost:8090

# terminal 2: joint-health on the offline dev host (fake mimOE with a stand-in model)
cd ~/dev/mimoe-robot-demos/scenario-2-maintenance/joint-health && npm install && npm run build
cd ../.. && ROBOT_OBSERVE_URL=http://127.0.0.1:8090/api/cobot-sim/v1/observe/mcp LEARN_SAMPLES=5 \
  node shared/dev-host/dev-host.js --node laptop:18085:scenario-2-maintenance/joint-health
# open http://127.0.0.1:18085/api/joint-health/v1/#key=dev-hri-key
```

Tests:

```bash
cd scenario-2-maintenance/joint-health
npm test                 # end to end on the dev host with a fake robot: learn → alert, explain, chat,
                         # only the read-only door used, full-control URL refused, key required
pip install dukpy && npm run test:duktape   # runs the built bundle in Duktape, mimOE's JS engine
```

---

## Troubleshooting

**Start with the page's Connection check card** (it runs by itself when the robot is offline). It shows where
joint-health runs, the robot address it uses, whether the robot answers and why not, and where the model is. The
same from a terminal: `curl -s -H "x-api-key: <key>" http://localhost:8083/api/joint-health/v1/diagnostics`.

### Phone can't open the page

The phone has to reach the laptop on port 8083:

1. On the laptop, `npm run page:url` shows the laptop's current address. Laptop IPs change when Wi-Fi reconnects.
2. On the phone, open `http://<laptop-ip>:8083/api/joint-health/v1/healthcheck`. If it doesn't load:
   - **Same Wi-Fi?** Guest networks and some office networks block device-to-device traffic ("client isolation").
     A phone hotspot that the laptop joins works well for demos.
   - **Laptop firewall:** allow incoming connections for mimOE (macOS: System Settings → Network → Firewall →
     Options → allow mimOE; Windows: allow port 8083).
   - Check on the laptop itself that `http://<laptop-ip>:8083/api/joint-health/v1/healthcheck` loads.
3. **No network at all? Use a USB cable (Android):** turn on USB debugging on the phone, connect it, then on the
   laptop run `adb reverse tcp:8083 tcp:8083`. Close mimOE Studio on the phone first (it also uses port 8083).
   Now open `http://localhost:8083/api/joint-health/v1/#key=…` on the phone: it reaches the laptop through the
   cable, and because it's `localhost`, system notifications work too.

### Other problems

| Symptom | Cause → fix |
|---------|-------------|
| `mim:deploy`: `mimOE not reachable at http://localhost:8083` | mimOE isn't running on the laptop, or `MCM_API_KEY` isn't the laptop's MCM key |
| `mim:deploy`: `image upload failed (already uploaded?…)` | Use `npm run mim:redeploy` |
| Page: "Can't reach joint-health at …" | The laptop went to sleep, mimOE stopped, or the phone left the Wi-Fi. The page retries by itself |
| Page: "Can't reach the robot at …" / "No answer from the robot yet" | The simulator mim isn't running on the laptop: in cobot-sim, `npm run mim:deploy -- --redeploy`. If you set `ROBOT_OBSERVE_URL`, empty it and `npm run mim:redeploy` |
| Page: "…full-control MCP door…" | `ROBOT_OBSERVE_URL` must end in `/observe/mcp` (or leave it empty) |
| Page: "…has no get_joint_telemetry tool" | The laptop still runs the old simulator: in cobot-sim, `npm run mim:build && npm run mim:deploy -- --redeploy` |
| Page asks for an access key / `401` | Open it with `#key=<JOINT_HEALTH_API_KEY>`, or redeploy after changing the key |
| "What this means" says *monitoring rules (no LLM…)* | No model reachable: check a chat model is loaded in Studio on the laptop and `INFERENCE_API_KEY` is right. Alerts still work |
| No wear panel in the viewer | Start it with `npm run viewer:mimoe:maintenance` (or `start:maintenance`), or add `?maintenance=1` |
| Alerts appear too early or too late | Tune `WATCH_EXTRA_A` / `ALERT_EXTRA_A` / `LEARN_SAMPLES` in `config/mim.json`, then `mim:redeploy`. Or press **Relearn normal** |
| No vibration or sound | Tap **Turn on sound & vibration** once; check the phone isn't on silent. iPhones don't vibrate from web pages |
| Readings stop when the phone screen locks | The page drives the readings: keep it open with the screen on during the demo |

### Still to confirm on real devices

1. The phone's browser reaching the laptop on port 8083 (see *Phone can't open the page*).
2. The optional phone-hosted setup: deploying to mimOE Studio on Android worked, but it was unreliable in use.
