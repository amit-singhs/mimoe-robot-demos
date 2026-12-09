"""On-screen overlay: what was detected, and what mimOE did about it."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import List, Optional

import cv2

from ..detectors.pinch import HAND_EDGES, INDEX_TIP, THUMB_TIP, WRIST

# BGR
GREEN, AMBER, BLUE, RED, GREY, WHITE = (90, 200, 80), (40, 170, 240), (230, 150, 60), (70, 70, 230), (150, 150, 150), (245, 245, 245)
PHASE_COLOURS = {
    "idle": GREY, "deciding": AMBER, "sent": BLUE, "holding": BLUE, "placing": BLUE,
    "complete": GREEN, "error": RED, "offline": RED, "connecting": GREY, "dry-run": GREY,
}
GESTURE_FLASH_S, VOICE_FLASH_S, IGNORED_FLASH_S = 1.5, 2.5, 2.5


@dataclass
class UiState:
    video_name: str = "none"
    audio_name: str = "none"
    gesture_at: float = 0.0
    gesture_text: str = ""
    voice_at: float = 0.0
    voice_text: str = ""
    voice_keyword: bool = False
    partial: str = ""
    lock: threading.Lock = field(default_factory=threading.Lock)


def ascii_text(s: str) -> str:
    return (s or "").replace("·", "-").replace("…", "...").replace("—", "-").encode("ascii", "replace").decode()


def _panel(img, x, y, w, h, alpha=0.55):
    roi = img[y:y + h, x:x + w]
    if roi.size:
        img[y:y + h, x:x + w] = cv2.addWeighted(roi, 1 - alpha, roi * 0, alpha, 0)


def _elapsed_s(status: dict) -> float:
    since = status.get("since") or 0
    if status.get("local"):
        return max(0.0, time.time() - since / 1000)
    return max(0.0, ((status.get("now") or since) - since) / 1000)


def _text(img, s, org, scale=0.6, colour=WHITE, thick=1):
    cv2.putText(img, ascii_text(s), org, cv2.FONT_HERSHEY_SIMPLEX, scale, colour, thick, cv2.LINE_AA)


def draw_hands(img, observations: List) -> None:
    for ob in observations:
        pts = [(int(x), int(y)) for x, y in ob.points]
        for a, b in HAND_EDGES:
            cv2.line(img, pts[a], pts[b], (200, 200, 200), 1, cv2.LINE_AA)
        colour = GREEN if ob.pinched else AMBER
        cv2.line(img, pts[THUMB_TIP], pts[INDEX_TIP], colour, 3, cv2.LINE_AA)
        for i in (THUMB_TIP, INDEX_TIP):
            cv2.circle(img, pts[i], 8, colour, -1, cv2.LINE_AA)
        wx, wy = pts[WRIST]
        _text(img, f"{ob.hand_id} {ob.ratio:.2f}" + ("  PINCH" if ob.pinched else ""), (wx - 40, wy + 28), 0.55, colour, 2)


def draw_overlay(img, ui: UiState, status: dict, connected: bool, last_decision: Optional[dict]) -> None:
    h, w = img.shape[:2]
    now = time.time()
    with ui.lock:
        g_on = now - ui.gesture_at < GESTURE_FLASH_S
        v_on = now - ui.voice_at < VOICE_FLASH_S
        g_text, v_text, v_kw, partial = ui.gesture_text, ui.voice_text, ui.voice_keyword, ui.partial

    # top-left: detections
    _panel(img, 10, 10, min(560, w - 20), 112)
    _text(img, "GESTURE", (22, 38), 0.55, GREY)
    _text(img, g_text if g_on else f"watching ({ui.video_name})", (120, 38), 0.65, GREEN if g_on else WHITE, 2 if g_on else 1)
    _text(img, "VOICE", (22, 70), 0.55, GREY)
    _text(img, f'heard "{v_text}"' if v_on else f"listening ({ui.audio_name})", (120, 70), 0.65,
          (GREEN if v_kw else AMBER) if v_on else WHITE, 2 if v_on else 1)
    if partial:
        _text(img, f"... {partial[-48:]}", (120, 100), 0.5, GREY)

    # bottom: what mimOE did
    phase = status.get("phase", "?")
    colour = PHASE_COLOURS.get(phase, WHITE)
    _panel(img, 0, h - 96, w, 96, 0.65)
    cv2.rectangle(img, (0, h - 96), (8, h), colour, -1)
    label = status.get("label", phase)
    if phase == "holding" and status.get("next_at") and status.get("now"):
        remaining = max(0.0, (status["next_at"] - status["now"]) / 1000)
        label = f"{label}  ({remaining:.1f} s)"
    if phase == "sent":
        label = f"Sent to the robot - waiting for it to finish ({_elapsed_s(status):.0f} s)"
    elif phase == "complete" and status.get("result"):
        label = "Action completed"
    detail = []
    if phase in ("offline", "error") and ": " in label and len(label) > 60:
        # long reasons: headline in the big line, what to do in the small line
        label, hint = label.split(": ", 1)
        detail.append(hint[:150])
    _text(img, label, (24, h - 56), 0.95, colour, 2)

    if phase == "sent":
        detail.append("New commands are ignored until it finishes.")
    if status.get("counts"):
        detail.append(status["counts"])
    if status.get("decided_by"):
        detail.append(f"decided by: {status['decided_by']}")
    if last_decision and isinstance(last_decision.get("agent"), dict) and last_decision["agent"].get("ms"):
        detail.append(f"agent {last_decision['agent']['ms']} ms")
    if last_decision and last_decision.get("accepted") is False and now - last_decision.get("at", now) < IGNORED_FLASH_S:
        reason = last_decision.get("reason", "")
        if last_decision.get("busy"):
            _panel(img, 10, 130, min(640, w - 20), 40, 0.75)
            _text(img, "IGNORED: the robot is still running the previous command", (22, 157), 0.6, AMBER, 2)
        else:
            detail.append(f"ignored: {reason}")
    robot = status.get("robot")
    if isinstance(robot, dict):
        detail.append(f"robot: task-skills ({robot.get('where', '?')})")
    elif robot:
        detail.append(f"robot: {robot}")
    _text(img, "   ".join(detail) or "mimOE", (24, h - 22), 0.55, WHITE)
    if connected is None:
        _text(img, "dry run", (w - 120, h - 22), 0.55, GREY)
    else:
        _text(img, "mimOE " + ("connected" if connected else "offline"), (w - 190, h - 22), 0.55, GREEN if connected else RED)
