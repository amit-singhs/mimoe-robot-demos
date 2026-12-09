"""Pinch detection with MediaPipe Hand Landmarker (21 landmarks per hand).

pinch ratio = distance(thumb tip, index tip) / palm size (wrist → middle-finger base)

Dividing by palm size makes it work whether the hand is near or far from the
camera. A pinch counts only after the ratio stays below `pinch_on` for
`min_frames` frames, and it must open past `pinch_off` before another one
counts (hysteresis), so jitter around the threshold never double-fires.

`PinchTracker` is pure logic (no MediaPipe) so it can be unit-tested.
To add more gestures later, add another tracker next to this one.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

WRIST, THUMB_TIP, INDEX_TIP, MIDDLE_MCP = 0, 4, 8, 9

# Thumb/index chains + palm outline, for drawing
HAND_EDGES = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8),
              (5, 9), (9, 10), (10, 11), (11, 12), (9, 13), (13, 14), (14, 15), (15, 16),
              (13, 17), (17, 18), (18, 19), (19, 20), (0, 17)]


def pinch_ratio(points: Sequence[Tuple[float, float]]) -> float:
    """points: 21 (x, y) in pixels."""
    palm = math.dist(points[WRIST], points[MIDDLE_MCP])
    if palm < 1e-6:
        return float("inf")
    return math.dist(points[THUMB_TIP], points[INDEX_TIP]) / palm


@dataclass
class HandState:
    pinched: bool = False
    below_count: int = 0
    last_fired: float = float("-inf")
    ratio: float = float("inf")


@dataclass
class PinchTracker:
    pinch_on: float = 0.22
    pinch_off: float = 0.38
    min_frames: int = 3
    cooldown_s: float = 1.5
    hands: Dict[str, HandState] = field(default_factory=dict)

    def update(self, hand_id: str, ratio: float, now: Optional[float] = None) -> Optional[float]:
        """Feed one frame for one hand. Returns a confidence (0–1) on the frame a
        new pinch is confirmed, else None."""
        now = time.time() if now is None else now
        h = self.hands.setdefault(hand_id, HandState())
        h.ratio = ratio

        if h.pinched:
            if ratio > self.pinch_off:
                h.pinched = False
                h.below_count = 0
            return None

        h.below_count = h.below_count + 1 if ratio < self.pinch_on else 0
        if h.below_count >= self.min_frames:
            h.pinched = True
            if now - h.last_fired >= self.cooldown_s:
                h.last_fired = now
                # tighter pinch → higher confidence, floor at 0.6
                return round(min(1.0, 0.6 + 0.4 * (1 - ratio / self.pinch_on)), 3)
        return None

    def forget_missing(self, present: Sequence[str]) -> None:
        for k in list(self.hands):
            if k not in present:
                self.hands[k].pinched = False
                self.hands[k].below_count = 0


@dataclass
class HandObservation:
    hand_id: str             # "Left" / "Right" as seen by the camera
    points: List[Tuple[float, float]]
    ratio: float
    pinched: bool


def _native_lib_help(err: OSError, mp) -> str:
    """Turns MediaPipe's native-library load failure into an actionable message."""
    import platform
    ver = getattr(mp, "__version__", "?")
    msg = [f"MediaPipe {ver} could not load its native library on this machine:", f"  {err}", ""]
    if "newer than running OS" in str(err) or "Symbol not found" in str(err):
        mac = platform.mac_ver()[0] or "this OS"
        msg += [
            f"This MediaPipe build needs a newer macOS than {mac}. Re-run setup so requirements.txt",
            "installs a compatible version (MediaPipe needs macOS 14 or newer on a Mac):",
            "  ./scripts/setup-sidecar.sh",
        ]
    else:
        msg += ["Re-run ./scripts/setup-sidecar.sh; see the README troubleshooting table."]
    return "\n".join(msg)


class PinchDetector:
    """MediaPipe wrapper. Call `process(frame_bgr, ts)` once per frame."""

    def __init__(self, model_path: Path, cfg: dict):
        import mediapipe as mp
        from mediapipe.tasks import python as mp_tasks
        from mediapipe.tasks.python import vision

        self._mp = mp
        options = vision.HandLandmarkerOptions(
            base_options=mp_tasks.BaseOptions(model_asset_path=str(model_path)),
            running_mode=vision.RunningMode.VIDEO,
            num_hands=int(cfg.get("num_hands", 2)),
            min_hand_detection_confidence=0.5,
            min_hand_presence_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        try:
            self._landmarker = vision.HandLandmarker.create_from_options(options)
        except OSError as e:
            raise SystemExit(_native_lib_help(e, mp)) from None
        self.tracker = PinchTracker(
            pinch_on=float(cfg.get("pinch_on", 0.22)),
            pinch_off=float(cfg.get("pinch_off", 0.38)),
            min_frames=int(cfg.get("min_frames", 3)),
            cooldown_s=float(cfg.get("cooldown_s", 1.5)),
        )
        self._last_ts_ms = -1

    def process(self, frame_bgr, ts: float):
        """Returns (observations, fired) where fired is [(hand_id, confidence)]."""
        import cv2

        h, w = frame_bgr.shape[:2]
        rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
        ts_ms = max(int(ts * 1000), self._last_ts_ms + 1)  # must strictly increase
        self._last_ts_ms = ts_ms
        result = self._landmarker.detect_for_video(image, ts_ms)

        observations: List[HandObservation] = []
        fired: List[Tuple[str, float]] = []
        seen = []
        for i, lms in enumerate(result.hand_landmarks or []):
            label = result.handedness[i][0].category_name if result.handedness else f"hand{i}"
            hand_id = label if label not in seen else f"{label}{i}"
            seen.append(hand_id)
            pts = [(lm.x * w, lm.y * h) for lm in lms]
            ratio = pinch_ratio(pts)
            conf = self.tracker.update(hand_id, ratio, ts)
            if conf is not None:
                fired.append((hand_id, conf))
            observations.append(HandObservation(hand_id, pts, ratio, self.tracker.hands[hand_id].pinched))
        self.tracker.forget_missing(seen)
        return observations, fired

    def close(self) -> None:
        self._landmarker.close()
