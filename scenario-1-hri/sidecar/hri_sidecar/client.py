"""Talks to the hri-intent mim. Never blocks the camera loop.

- `send(event)` posts the intent on a worker thread. If the event alone
  would justify acting (a pinch, the word "grip") and the on-device agent
  hasn't answered within `fallback_ms`, it asks the mim to apply the rule.
- A poller fetches /status a few times a second for the overlay. Those polls
  also move the mim's pick sequence forward (mimOE has no timers).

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

    # ── events ──────────────────────────────────────────────────────────────
    def send(self, event: IntentEvent) -> None:
        threading.Thread(target=self._send, args=(event,), daemon=True).start()

    def _send(self, event: IntentEvent) -> None:
        watchdog = None
        if event.keyword_match:
            watchdog = threading.Timer(self.fallback_s, self._fallback, args=(event.id,))
            watchdog.daemon = True
            watchdog.start()
        try:
            r = requests.post(f"{self.base}/events", json=asdict(event), headers=self._headers, timeout=30)
            body = self._json(r)
            if body is not None:
                self.last_decision = {"event": event, **body}
                if body.get("status"):
                    self.status = body["status"]
        except requests.RequestException as e:
            self.last_decision = {"event": event, "accepted": False, "reason": f"mim unreachable: {e.__class__.__name__}"}
        finally:
            if watchdog:
                watchdog.cancel()

    def _fallback(self, event_id: str) -> None:
        try:
            requests.post(f"{self.base}/fallback", json={"event_id": event_id}, headers=self._headers, timeout=10)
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
                r = requests.get(f"{self.base}/status", params=params, headers=self._headers, timeout=5)
                body = self._json(r)
                self.connected = body is not None
                if body and not body.get("unchanged"):
                    self.status = body
                    self._version = body.get("version")
            except requests.RequestException:
                self.connected = False
                self.status = {"phase": "offline", "label": "mimOE not reachable"}
            time.sleep(self.poll_s)

    def stop(self) -> None:
        self._running = False

    def _json(self, r: requests.Response) -> Optional[dict]:
        if r.status_code == 401:
            self.status = {"phase": "error", "label": "Unauthorized: check HRI_API_KEY in .env"}
            return None
        try:
            return r.json()
        except ValueError:
            return None


class DryRunClient:
    """Detectors only: shows detections, sends nothing. No mimOE, .env or robot needed."""

    def __init__(self):
        self.status = {"phase": "dry-run", "label": "Dry run - pinch, or say \"grip\""}
        self.last_decision = None
        self.connected = False
        self.counts = {"pinch": 0, "grip": 0, "phrase": 0}

    def send(self, event: IntentEvent) -> None:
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

    def start(self) -> None: ...
    def stop(self) -> None: ...
