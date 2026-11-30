"""Video sources. Detection code only ever sees `FrameSource` — never a device.

Supported specs (config `video.source` or --video):
  "0", "1", …          local camera index (laptop, USB webcam, Pi camera via V4L2)
  rtsp://… / http://…  network stream (IP camera, phone camera app, Pi streamer)
  path/to/file.mp4     a recorded clip (handy for rehearsals and tests)
  browser              any device with a browser (phone, tablet, another laptop)
  none                 voice only
"""

from __future__ import annotations

import threading
import time
from abc import ABC, abstractmethod
from typing import Optional, Tuple

import numpy as np

Frame = Tuple[np.ndarray, float]  # (BGR image, capture time in seconds)


class FrameSource(ABC):
    name: str = "unknown"

    @abstractmethod
    def start(self) -> None: ...

    @abstractmethod
    def read(self) -> Optional[Frame]:
        """Newest frame, or None if nothing new has arrived."""

    @abstractmethod
    def stop(self) -> None: ...


class OpenCVSource(FrameSource):
    """Local cameras, network streams and files, all via OpenCV.

    A reader thread always keeps only the newest frame, so a slow network
    stream never builds up lag.
    """

    def __init__(self, spec: str, width: int = 1280, height: int = 720):
        self.spec = spec
        self.width, self.height = width, height
        self.name = f"camera {spec}" if spec.isdigit() else spec
        self._cap = None
        self._latest: Optional[Frame] = None
        self._seq = 0
        self._read_seq = 0
        self._lock = threading.Lock()
        self._running = False
        self._is_file = not spec.isdigit() and "://" not in spec

    def start(self) -> None:
        import cv2

        target = int(self.spec) if self.spec.isdigit() else self.spec
        self._cap = cv2.VideoCapture(target)
        if self.spec.isdigit():
            self._cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
            self._cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
        if not self._cap.isOpened():
            raise RuntimeError(
                f"Could not open video source '{self.spec}'. On macOS, allow camera access for your "
                "terminal/IDE in System Settings → Privacy & Security → Camera."
            )
        self._running = True
        threading.Thread(target=self._loop, name="video-reader", daemon=True).start()

    def _loop(self) -> None:
        fps = self._cap.get(5) or 30  # CAP_PROP_FPS
        while self._running:
            ok, frame = self._cap.read()
            if not ok:
                if self._is_file:  # loop recorded clips
                    self._cap.set(1, 0)  # CAP_PROP_POS_FRAMES
                    continue
                time.sleep(0.05)
                continue
            with self._lock:
                self._latest = (frame, time.time())
                self._seq += 1
            if self._is_file:
                time.sleep(1.0 / fps)

    def read(self) -> Optional[Frame]:
        with self._lock:
            if self._seq == self._read_seq:
                return None
            self._read_seq = self._seq
            return self._latest

    def stop(self) -> None:
        self._running = False
        if self._cap is not None:
            self._cap.release()


class BrowserFrameSource(FrameSource):
    """Frames pushed by a browser page through the BrowserBridge."""

    def __init__(self, bridge):
        self.bridge = bridge
        self.name = "browser camera"

    def start(self) -> None:
        self.bridge.start()

    def read(self) -> Optional[Frame]:
        return self.bridge.latest_frame()

    def stop(self) -> None:
        self.bridge.stop()


def make_video_source(spec: str, cfg: dict, bridge_factory) -> Optional[FrameSource]:
    spec = str(spec).strip()
    if spec.lower() == "none":
        return None
    if spec.lower() == "browser":
        return BrowserFrameSource(bridge_factory())
    return OpenCVSource(spec, int(cfg.get("width", 1280)), int(cfg.get("height", 720)))
