"""End-to-end: capture client → gesture-control mim → task-skills, on the offline dev host.

A small stand-in for the task-skills mim answers POST /api/task-skills/v1/gesture/pick-place
like the real one: it takes a while, returns {ok, summary, steps}, and answers 409
"busy" to a call that overlaps a running one.

Requires Node 18+ and the gesture-control mim built (`npm run build` in
scenario-1-hri/gesture-control). Skipped automatically otherwise.
"""

import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import requests

from hri_sidecar.client import IntentEvent, MimClient

REPO = Path(__file__).resolve().parents[3]
MIM = REPO / "scenario-1-hri" / "gesture-control"
pytestmark = pytest.mark.skipif(
    not shutil.which("node") or not (MIM / "build/index.js").exists(),
    reason="node or the gesture-control build is not available",
)

ROBOT_SECONDS = 1.5
STEPS = ["open gripper to 72 mm", "move above the green cube (cube-1)", "lower to the green cube (cube-1)",
         "close gripper", "lift the green cube (cube-1)", "carry the green cube (cube-1) to at a new spot 14 cm away",
         "lower to place", "open gripper", "retreat up"]


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class FakeTaskSkills(BaseHTTPRequestHandler):
    running = threading.Lock()
    calls = 0

    def log_message(self, *a):
        pass

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.endswith("/healthcheck"):
            self._send(200, {"status": "ok", "service": "task-skills"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        self.rfile.read(int(self.headers.get("content-length") or 0))
        if not self.path.endswith("/gesture/pick-place"):
            return self._send(404, {"error": "not found"})
        if not FakeTaskSkills.running.acquire(blocking=False):
            return self._send(409, {"ok": False, "busy": True, "summary": "Busy: gesture_pick_place is in progress.", "steps": []})
        try:
            FakeTaskSkills.calls += 1
            time.sleep(ROBOT_SECONDS)
            self._send(200, {"ok": True, "summary": "Done: the green cube (cube-1) is now at a new spot 14 cm away.", "steps": STEPS})
        finally:
            FakeTaskSkills.running.release()


@pytest.fixture
def stack():
    ts_port, mim_port = free_port(), free_port()
    FakeTaskSkills.calls = 0
    srv = ThreadingHTTPServer(("127.0.0.1", ts_port), FakeTaskSkills)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    # no TASK_SKILLS_URL: the mim must find task-skills through mesh discovery
    proc = subprocess.Popen(
        ["node", str(REPO / "shared/dev-host/dev-host.js"), "--node", f"a:{mim_port}:{MIM}", "--peer", f"http://127.0.0.1:{ts_port}"],
        env={k: v for k, v in os.environ.items() if k != "TASK_SKILLS_URL"}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{mim_port}/api/gesture-control/v1"
    for _ in range(50):
        try:
            urllib.request.urlopen(base + "/healthcheck", timeout=0.2)
            break
        except OSError:
            time.sleep(0.1)
    yield base
    proc.terminate()
    srv.shutdown()


def wait_until(pred, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.05)
    return False


def test_pinch_runs_one_command_and_reports_the_robot_result(stack):
    c = MimClient(stack, "dev-hri-key", fallback_ms=0, poll_ms=100)
    c.start()
    assert c.send(IntentEvent("gesture", "pinch", 0.9, True, "pytest"))
    assert c.status["phase"] == "sent"
    assert wait_until(lambda: c.status.get("phase") == "complete")
    result = c.status["result"]
    assert result["ok"] is True and result["steps"] == STEPS
    assert c.status["robot"]["where"] == "mesh peer"
    assert c.status["label"] == "Action completed"  # the screen says only this; the full body stays in the API
    assert c.last_decision["result"]["summary"].startswith("Done")
    c.stop()


def test_new_commands_are_ignored_until_the_robot_finishes(stack):
    c = MimClient(stack, "dev-hri-key", fallback_ms=0, poll_ms=100)
    c.start()
    assert c.send(IntentEvent("gesture", "pinch", 0.9, True, "pytest"))
    time.sleep(0.3)
    # same device: refused locally and shown on screen
    assert c.send(IntentEvent("voice", "utterance", 0.9, True, "pytest", text="grip")) is False
    assert c.last_decision["busy"] is True
    # another device: refused by the mim
    r = requests.post(stack + "/events", headers={"x-api-key": "dev-hri-key"},
                      json={"modality": "voice", "text": "grip", "keyword_match": True}, timeout=5)
    assert r.status_code == 409 and r.json()["busy"] is True
    assert wait_until(lambda: c.status.get("phase") == "complete")
    assert FakeTaskSkills.calls == 1
    # after completion the next command is accepted again
    assert c.send(IntentEvent("voice", "utterance", 0.9, True, "pytest", text="grip"))
    assert wait_until(lambda: FakeTaskSkills.calls == 2 and c.status.get("phase") == "complete")
    c.stop()


def test_speech_without_grip_is_not_a_command(stack):
    r = requests.post(stack + "/events", headers={"x-api-key": "dev-hri-key"},
                      json={"modality": "voice", "text": "what is for lunch", "keyword_match": False}, timeout=5)
    assert r.status_code == 200 and r.json()["accepted"] is False
    assert FakeTaskSkills.calls == 0


def test_other_agents_can_trigger_it_over_mcp(stack):
    h = {"x-api-key": "dev-hri-key"}
    tools = requests.post(stack + "/mcp", headers=h, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, timeout=5).json()
    assert {t["name"] for t in tools["result"]["tools"]} == {"trigger_pick_place", "get_gesture_status"}
    r = requests.post(stack + "/mcp", headers=h, timeout=10,
                      json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "trigger_pick_place", "arguments": {}}}).json()
    body = json.loads(r["result"]["content"][0]["text"])
    assert body["accepted"] is True and body["result"]["ok"] is True


def test_browser_page_and_healthcheck_are_served(stack):
    assert "pinch or say" in requests.get(stack + "/", timeout=5).text
    hc = requests.get(stack + "/healthcheck", timeout=5).json()
    assert hc["mim"] == "gesture-control" and hc["status"] == "ok"


# ── diagnostics: `--check` and the reason shown when the mim can't be reached ──

def test_check_all_good(stack, capsys):
    from hri_sidecar.check import run_check

    assert run_check(stack, "dev-hri-key") == 0
    out = capsys.readouterr().out
    assert "task-skills answers .. yes" in out and "All good" in out


def test_check_nothing_listening(capsys):
    from hri_sidecar.check import run_check

    assert run_check(f"http://127.0.0.1:{free_port()}/api/gesture-control/v1", None) == 1
    assert "Nothing is listening" in capsys.readouterr().out


def test_check_wrong_key(stack, capsys):
    from hri_sidecar.check import run_check

    assert run_check(stack, "not-the-key") == 1
    assert "Unauthorized" in capsys.readouterr().out


def test_check_task_skills_unreachable(capsys):
    from hri_sidecar.check import run_check

    mim_port, dead = free_port(), free_port()
    env = dict(os.environ, TASK_SKILLS_URL=f"http://127.0.0.1:{dead}/api/task-skills/v1")
    proc = subprocess.Popen(["node", str(REPO / "shared/dev-host/dev-host.js"), "--node", f"a:{mim_port}:{MIM}"],
                            env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{mim_port}/api/gesture-control/v1"
    try:
        assert wait_until(lambda: requests.get(base + "/healthcheck", timeout=0.3).ok if _up(base) else False)
        assert run_check(base, "dev-hri-key") == 1
        out = capsys.readouterr().out
        assert "task-skills answers .. NO" in out and "TASK_SKILLS_URL from .env" in out
    finally:
        proc.terminate()


def _up(base):
    try:
        requests.get(base + "/healthcheck", timeout=0.3)
        return True
    except requests.RequestException:
        return False


def test_offline_reasons_shown(stack):
    root = stack.split("/api/")[0]
    missing = MimClient(root + "/api/not-deployed/v1", "dev-hri-key", fallback_ms=0, poll_ms=100)
    nobody = MimClient(f"http://127.0.0.1:{free_port()}/api/gesture-control/v1", None, fallback_ms=0, poll_ms=100)
    wrongkey = MimClient(stack, "not-the-key", fallback_ms=0, poll_ms=100)
    for c in (missing, nobody, wrongkey):
        c.start()
    try:
        assert wait_until(lambda: missing.offline_reason and nobody.offline_reason and wrongkey.offline_reason)
        assert "isn't running there" in missing.status["label"]
        assert "Nothing is listening" in nobody.status["label"]
        assert "Unauthorized" in wrongkey.status["label"]
        assert not (missing.connected or nobody.connected or wrongkey.connected)
    finally:
        for c in (missing, nobody, wrongkey):
            c.stop()


def test_localhost_url_follows_mimoe_port(monkeypatch):
    from hri_sidecar.config import resolve_mim_url

    monkeypatch.setenv("MIMOE_PORT", "8084")
    assert resolve_mim_url("http://localhost:8083/api/gesture-control/v1") == "http://localhost:8084/api/gesture-control/v1"
    assert resolve_mim_url("http://192.168.1.9:8083/api/gesture-control/v1") == "http://192.168.1.9:8083/api/gesture-control/v1"


def test_busy_409_from_mim_is_shown(stack):
    # another device starts a command; this client sends before its poller has seen it
    other = threading.Thread(target=lambda: requests.post(
        stack + "/trigger", json={}, headers={"x-api-key": "dev-hri-key"}, timeout=30), daemon=True)
    other.start()
    assert wait_until(lambda: requests.get(stack + "/status", headers={"x-api-key": "dev-hri-key"}).json().get("busy"))
    c = MimClient(stack, "dev-hri-key", fallback_ms=0, poll_ms=10_000)  # no poll yet: doesn't know it's busy
    assert c.send(IntentEvent("gesture", "pinch", 1.0, True, "test")) is True
    assert wait_until(lambda: c.last_decision and c.last_decision.get("accepted") is False)
    assert c.last_decision["busy"] is True and "previous command" in c.last_decision["reason"]
    other.join(10)
