"""Audio sources. Speech code only ever sees 16 kHz mono 16-bit PCM chunks.

Supported specs (config `audio.source` or --audio):
  mic       local microphone (laptop, USB mic, Pi mic HAT) via PortAudio
  browser   microphone of any device with a browser, via the BrowserBridge
  none      gesture only
"""

from __future__ import annotations

import queue
from abc import ABC, abstractmethod
from typing import Optional

SAMPLE_RATE = 16000


class AudioSource(ABC):
    name: str = "unknown"

    @abstractmethod
    def start(self) -> None: ...

    @abstractmethod
    def read(self, timeout: float = 0.5) -> Optional[bytes]:
        """Next PCM16 chunk, or None on timeout."""

    @abstractmethod
    def stop(self) -> None: ...


class MicSource(AudioSource):
    def __init__(self, device=None, block_ms: int = 100):
        self.device = device
        self.blocksize = int(SAMPLE_RATE * block_ms / 1000)
        self.name = f"mic {device}" if device is not None else "default mic"
        self._q: "queue.Queue[bytes]" = queue.Queue(maxsize=100)
        self._stream = None

    def start(self) -> None:
        import sounddevice as sd

        def callback(indata, frames, time_info, status):  # noqa: ARG001
            try:
                self._q.put_nowait(bytes(indata))
            except queue.Full:
                pass  # drop rather than lag behind

        self._stream = sd.RawInputStream(
            samplerate=SAMPLE_RATE, blocksize=self.blocksize, dtype="int16",
            channels=1, device=self.device, callback=callback,
        )
        self._stream.start()

    def read(self, timeout: float = 0.5) -> Optional[bytes]:
        try:
            return self._q.get(timeout=timeout)
        except queue.Empty:
            return None

    def stop(self) -> None:
        if self._stream is not None:
            self._stream.stop()
            self._stream.close()


class BrowserAudioSource(AudioSource):
    def __init__(self, bridge):
        self.bridge = bridge
        self.name = "browser mic"

    def start(self) -> None:
        self.bridge.start()

    def read(self, timeout: float = 0.5) -> Optional[bytes]:
        return self.bridge.read_audio(timeout)

    def stop(self) -> None:
        self.bridge.stop()


def make_audio_source(spec: str, cfg: dict, bridge_factory) -> Optional[AudioSource]:
    spec = str(spec).strip().lower()
    if spec == "none":
        return None
    if spec == "browser":
        return BrowserAudioSource(bridge_factory())
    if spec == "mic":
        dev = cfg.get("device")
        if isinstance(dev, str) and dev.isdigit():
            dev = int(dev)
        return MicSource(device=dev)
    raise ValueError(f"Unknown audio source '{spec}' (use mic, browser or none)")


def list_input_devices() -> str:
    import sounddevice as sd

    lines = []
    for i, d in enumerate(sd.query_devices()):
        if d.get("max_input_channels", 0) > 0:
            lines.append(f"  [{i}] {d['name']}")
    return "\n".join(lines) or "  (no input devices found)"
