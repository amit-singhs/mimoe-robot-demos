"""Turns any device with a web browser into a camera + microphone.

Open https://<this-machine>:8765 on a phone (or tablet, or another laptop),
tap Start, and its camera frames (JPEG) and microphone audio (16 kHz PCM16)
stream here over one WebSocket. Detection still runs on this machine.

Wire format, one binary WebSocket message each:
  0x01 + JPEG bytes      a video frame
  0x02 + PCM16LE bytes   an audio chunk at 16 kHz mono
"""

from __future__ import annotations

import asyncio
import queue
import ssl
import threading
import time
from pathlib import Path
from typing import Optional

import numpy as np

PAGE = Path(__file__).with_name("capture.html")

_shared: Optional["BrowserBridge"] = None


def shared_bridge(cfg: dict) -> "BrowserBridge":
    """Video and audio sources share one bridge (one page, one socket)."""
    global _shared
    if _shared is None:
        _shared = BrowserBridge(cfg.get("host", "0.0.0.0"), int(cfg.get("port", 8765)), cfg.get("cert"), cfg.get("key"))
    return _shared


class BrowserBridge:
    def __init__(self, host: str, port: int, cert: Optional[str] = None, key: Optional[str] = None):
        self.host, self.port, self.cert, self.key = host, port, cert, key
        self._started = False
        self._frame = None
        self._frame_seq = 0
        self._read_seq = 0
        self._lock = threading.Lock()
        self._audio: "queue.Queue[bytes]" = queue.Queue(maxsize=200)
        self.clients = 0

    def start(self) -> None:
        if self._started:
            return
        self._started = True
        ready = threading.Event()
        threading.Thread(target=self._run, args=(ready,), name="browser-bridge", daemon=True).start()
        ready.wait(5)

    def stop(self) -> None:
        pass  # daemon thread ends with the process

    def latest_frame(self):
        with self._lock:
            if self._frame_seq == self._read_seq:
                return None
            self._read_seq = self._frame_seq
            return self._frame

    def read_audio(self, timeout: float) -> Optional[bytes]:
        try:
            return self._audio.get(timeout=timeout)
        except queue.Empty:
            return None

    # ── server ──────────────────────────────────────────────────────────────
    def _run(self, ready: threading.Event) -> None:
        from aiohttp import WSMsgType, web

        async def index(_request):
            return web.Response(text=PAGE.read_text(encoding="utf-8"), content_type="text/html")

        async def ws_handler(request):
            import cv2

            ws = web.WebSocketResponse(max_msg_size=8 * 1024 * 1024)
            await ws.prepare(request)
            self.clients += 1
            try:
                async for msg in ws:
                    if msg.type != WSMsgType.BINARY or not msg.data:
                        continue
                    kind, payload = msg.data[0], msg.data[1:]
                    if kind == 1:
                        img = cv2.imdecode(np.frombuffer(payload, np.uint8), cv2.IMREAD_COLOR)
                        if img is not None:
                            with self._lock:
                                self._frame = (img, time.time())
                                self._frame_seq += 1
                    elif kind == 2:
                        try:
                            self._audio.put_nowait(bytes(payload))
                        except queue.Full:
                            pass
            finally:
                self.clients -= 1
            return ws

        app = web.Application()
        app.router.add_get("/", index)
        app.router.add_get("/ws", ws_handler)

        ssl_ctx = None
        if self.cert and self.key:
            ssl_ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
            ssl_ctx.load_cert_chain(self.cert, self.key)

        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        runner = web.AppRunner(app)
        loop.run_until_complete(runner.setup())
        loop.run_until_complete(web.TCPSite(runner, self.host, self.port, ssl_context=ssl_ctx).start())
        scheme = "https" if ssl_ctx else "http"
        print(f"[browser] open {scheme}://<this-machine-ip>:{self.port} on the capture device")
        if not ssl_ctx:
            print("[browser] note: phones only allow camera/mic over HTTPS (or on localhost) — see README")
        ready.set()
        loop.run_forever()
