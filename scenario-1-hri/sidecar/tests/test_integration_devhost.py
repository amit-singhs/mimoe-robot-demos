"""End-to-end: sidecar client → hri-intent mim → robot-arm mim, on the offline dev host.

Requires Node 18+ and both mims built (`npm run build` in scenario-1-hri/mim
and robot-arm-mock). Skipped automatically if the builds are missing.
"""

import json
import os
import shutil
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest

from hri_sidecar.client import IntentEvent, MimClient

REPO = Path(__file__).resolve().parents[3]
HRI = REPO / "scenario-1-hri" / "mim"
ROBOT = REPO / "robot-arm-mock"
pytestmark = pytest.mark.skipif(
    not shutil.which("node") or not (HRI / "build/index.js").exists() or not (ROBOT / "build/index.js").exists(),
    reason="node or mim builds not available",
)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture
def host(request):
    delay = getattr(request, "param", 0)
    a, b = free_port(), free_port()
    env = dict(os.environ, MOCK_LLM_DELAY_MS=str(delay))
    proc = subprocess.Popen(
        ["node", str(REPO / "shared/dev-host/dev-host.js"), "--node", f"a:{a}:{HRI}", "--node", f"b:{b}:{ROBOT}"],
        env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{a}/api/hri-intent/v1/healthcheck", timeout=0.2)
            break
        except OSError:
            time.sleep(0.1)
    yield a, b
    proc.terminate()


def robot_log(port):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/robot-arm/v1/state", headers={"x-api-key": "dev-robot-key"})
    return [x["command"] for x in reversed(json.load(urllib.request.urlopen(req))["log"])]


def wait_phase(client, phases, timeout=12):
    end = time.time() + timeout
    while time.time() < end:
        if client.status.get("phase") in phases:
            return client.status
        time.sleep(0.05)
    raise AssertionError(f"never reached {phases}, last: {client.status}")


def test_pinch_full_cycle(host):
    a, b = host
    c = MimClient(f"http://127.0.0.1:{a}/api/hri-intent/v1", "dev-hri-key", fallback_ms=1500, poll_ms=100)
    c.start()
    c.send(IntentEvent("gesture", "pinch", 0.93, True, "pytest"))
    s = wait_phase(c, {"holding"})
    assert s["decided_by"] == "on-device agent"
    assert s["robot"] == "mesh peer"
    wait_phase(c, {"complete"})
    assert robot_log(b) == ["close_gripper", "lift", "set_down", "open_gripper"]
    c.stop()


def test_chatter_moves_nothing(host):
    a, b = host
    c = MimClient(f"http://127.0.0.1:{a}/api/hri-intent/v1", "dev-hri-key", poll_ms=100)
    c.start()
    c.send(IntentEvent("voice", "utterance", 0.8, False, "pytest", text="what is for lunch"))
    time.sleep(1.0)
    assert c.last_decision["agent"]["tool"] == "no_action"
    assert robot_log(b) == []
    c.stop()


@pytest.mark.parametrize("host", [3000], indirect=True)
def test_watchdog_fallback_when_agent_is_slow(host):
    a, b = host
    c = MimClient(f"http://127.0.0.1:{a}/api/hri-intent/v1", "dev-hri-key", fallback_ms=800, poll_ms=100)
    c.start()
    t0 = time.time()
    c.send(IntentEvent("voice", "utterance", 0.9, True, "pytest", text="grip"))
    s = wait_phase(c, {"holding"}, timeout=3)
    assert time.time() - t0 < 2.5
    assert s["decided_by"].startswith("rule fallback")
    c.stop()


def test_wrong_key_is_rejected(host):
    a, _ = host
    c = MimClient(f"http://127.0.0.1:{a}/api/hri-intent/v1", "wrong", poll_ms=100)
    c.start()
    time.sleep(0.5)
    assert "Unauthorized" in c.status["label"]
    c.stop()
