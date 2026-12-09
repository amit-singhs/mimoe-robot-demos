"""Talks to the scenario 1 mim on mimOE. Never blocks the camera loop.

Works with either mim, chosen by `mim.url` in config.yaml:
  gesture-control  one pick-and-place command per pinch / "grip", run by the
                   task-skills mim (default)
  hri-intent       the on-device LLM agent version

- `send(event)` posts the input on a worker thread and waits for the mim's
  reply, which for gesture-control arrives when the robot has finished.
- One command at a time: while a command is running, new detections are not
  sent at all and the overlay says they were ignored. The mim enforces the same
  rule for every client, so other devices can't interrupt a running command.
- With `fallback_ms` > 0 (hri-intent only), a pinch or "grip" falls back to a
  rule if the agent hasn't decided in time.
- A poller fetches /status a few times a second for the overlay.

`DryRunClient` has the same interface and needs no mim, for trying the
detectors on their own.
"""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from typing import Optional

import requests


@dataclass
class IntentEvent:
    modality: str            # gesture | voice
    label: str               # pinch | utterance
    confidence: float
    keyword_match: bool
    source_device: str
    text: str = ""
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    ts: float = field(default_factory=lambda: time.time() * 1000)


class MimClient:
    def __init__(self, base_url: str, api_key: Optional[str], fallback_ms: int = 1500, poll_ms: int = 250):
        self.base = base_url.rstrip("/")
        # The mim is on this machine or the local network: never route it through a system/VPN proxy.
        self._http = requests.Session()
        self._http.trust_env = False
        self.offline_reason: Optional[str] = None
        self._headers = {"content-type": "application/json"}
        if api_key:
            self._headers["x-api-key"] = api_key
        self.fallback_s = fallback_ms / 1000
        self.poll_s = poll_ms / 1000
        self.status: dict = {"phase": "connecting", "label": "Connecting to mimOE…"}
        self.last_decision: Optional[dict] = None
        self.connected = False
        self._version = None
        self._running = False
        self._in_flight = False
        self._lock = threading.Lock()

    @property
    def busy(self) -> bool:
        return self._in_flight or self.status.get("phase") == "sent"

    # ── events ──────────────────────────────────────────────────────────────
    def send(self, event: IntentEvent) -> bool:
        """Returns False (and records why) if a command is already running."""
        with self._lock:
            if self.busy:
                self.last_decision = {"event": event, "accepted": False, "busy": True, "at": time.time(),
                                      "reason": "Ignored: the robot is still running the previous command."}
                return False
            self._in_flight = True
        now_ms = time.time() * 1000
        self.status = dict(self.status, phase="sent", label="Sending the command to the robot…",
                           since=now_ms, now=now_ms, accepting_commands=False, local=True)
        threading.Thread(target=self._send, args=(event,), daemon=True).start()
        return True

    def _send(self, event: IntentEvent) -> None:
        watchdog = None
        if event.keyword_match and self.fallback_s > 0:
            watchdog = threading.Timer(self.fallback_s, self._fallback, args=(event.id,))
            watchdog.daemon = True
            watchdog.start()
        try:
            # gesture-control replies when the robot has finished (about 10 s)
            r = self._http.post(f"{self.base}/events", json=asdict(event), headers=self._headers, timeout=(5, 150))
            body = _parse(r) if r.status_code not in (401, 404) else None
            if isinstance(body, dict):  # 200, or 409 "busy" etc. with the mim's JSON body
                self.last_decision = {"event": event, "at": time.time(), **body}
                if body.get("status"):
                    self.status = body["status"]
                    self._version = body["status"].get("version")
            else:
                reason = explain_response(r, self.base)
                self.last_decision = {"event": event, "accepted": False, "at": time.time(), "reason": reason}
                self.status = {"phase": "error", "label": reason}
        except requests.RequestException as e:
            reason = explain_exception(e, self.base)
            self.last_decision = {"event": event, "accepted": False, "at": time.time(), "reason": reason}
            self.status = {"phase": "error", "label": reason}
        finally:
            self._in_flight = False
            if watchdog:
                watchdog.cancel()

    def _fallback(self, event_id: str) -> None:
        try:
            self._http.post(f"{self.base}/fallback", json={"event_id": event_id}, headers=self._headers, timeout=10)
        except requests.RequestException:
            pass

    # ── status polling ──────────────────────────────────────────────────────
    def start(self) -> None:
        self._running = True
        threading.Thread(target=self._poll, name="status-poll", daemon=True).start()

    def _poll(self) -> None:
        while self._running:
            try:
                params = {"since": self._version} if self._version is not None else None
                r = self._http.get(f"{self.base}/status", params=params, headers=self._headers, timeout=5)
                body = self._json(r)
                if body is None:
                    self._set_offline(explain_response(r, self.base))
                else:
                    self._set_online()
                # versions only increase, so a poll can't put an older state on screen
                if body and not body.get("unchanged"):
                    self.status = body
                    self._version = body.get("version")
                elif body and body.get("now") and not self.status.get("local"):
                    self.status = dict(self.status, now=body["now"])  # keeps the running timer moving
            except requests.RequestException as e:
                self._set_offline(explain_exception(e, self.base))
            time.sleep(self.poll_s)

    def _set_offline(self, reason: str) -> None:
        self.connected = False
        self.status = {"phase": "offline", "label": reason}
        if reason != self.offline_reason:
            print(f"[mim] offline: {reason}")
            self.offline_reason = reason

    def _set_online(self) -> None:
        if self.offline_reason:
            print(f"[mim] connected to {self.base}")
            self.offline_reason = None
        self.connected = True

    def stop(self) -> None:
        self._running = False

    def _json(self, r: requests.Response) -> Optional[dict]:
        """For /status polls: only a 2xx JSON reply is the mim's status."""
        if not 200 <= r.status_code < 300:  # 401, 404 (mim not deployed), 5xx
            return None
        body = _parse(r)
        return body if isinstance(body, dict) else None


def _parse(r: requests.Response):
    try:
        return r.json()
    except ValueError:
        return None


def explain_exception(e: Exception, base: str) -> str:
    """One line saying why the mim can't be reached, and what to do."""
    from urllib.parse import urlparse

    u = urlparse(base)
    where = f"{u.hostname}:{u.port or 80}"
    if isinstance(e, requests.ConnectTimeout) or isinstance(e, requests.ReadTimeout):
        return f"No reply from {where} within 5 s (wrong IP, firewall, or mimOE busy)"
    if isinstance(e, requests.ConnectionError):
        return (f"Nothing is listening on {where}: start mimOE there, or fix the port "
                f"(MIMOE_PORT in .env / mim.url in config.yaml / --mim-url)")
    return f"{type(e).__name__} talking to {where}: {e}"


def explain_response(r: requests.Response, base: str) -> str:
    """One line for a reply that wasn't the mim's JSON."""
    name = base.rstrip("/").split("/api/")[-1].split("/")[0] if "/api/" in base else "the mim"
    if r.status_code == 401:
        return "Unauthorized: HRI_API_KEY in .env doesn't match the key the mim was deployed with (redeploy after changing it)"
    if r.status_code == 404:
        return f"mimOE is up but the {name} mim isn't running there: npm run mim:deploy (in its folder)"
    snippet = " ".join((r.text or "").split())[:80]
    return f"Unexpected reply HTTP {r.status_code} from {r.url}: {snippet or '(empty)'}"


class DryRunClient:
    """Detectors only: shows detections, sends nothing. No mimOE, .env or robot needed."""

    def __init__(self):
        self.status = {"phase": "dry-run", "label": "Dry run - pinch, or say \"grip\""}
        self.last_decision = None
        self.connected = False
        self.counts = {"pinch": 0, "grip": 0, "phrase": 0}

    busy = False

    def send(self, event: IntentEvent) -> bool:
        self.last_decision = {"event": event, "accepted": True, "dry_run": True}
        if event.modality == "gesture":
            self.counts["pinch"] += 1
            what = f"PINCH detected ({event.confidence:.2f})"
        elif event.keyword_match:
            self.counts["grip"] += 1
            what = f'GRIP heard: "{event.text}"'
        else:
            self.counts["phrase"] += 1
            what = f'Phrase heard: "{event.text}" (would go to the agent)'
        c = self.counts
        self.status = {
            "phase": "complete" if event.keyword_match else "deciding",
            "label": what,
            "counts": f"pinches {c['pinch']} | grips {c['grip']} | other phrases {c['phrase']}",
        }
        return True

    def start(self) -> None: ...
    def stop(self) -> None: ...
