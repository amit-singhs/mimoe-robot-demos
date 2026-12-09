"""Scenario 1 perception sidecar: pinch or say "grip".

    python -m hri_sidecar                       # laptop camera + mic, mimOE on this machine
    python -m hri_sidecar --dry-run             # detectors only, no mimOE
    python -m hri_sidecar --video browser --audio browser   # a phone as camera + mic
    python -m hri_sidecar --video rtsp://pi.local:8554/cam  # a Raspberry Pi / IP camera
    python -m hri_sidecar --headless            # no window (e.g. on a Pi)

The capture app only perceives. Every decision is made by the scenario 1 mim on mimOE
(gesture-control by default, set in config.yaml).
"""

from __future__ import annotations

import argparse
import signal
import sys
import time

from . import models
from .client import DryRunClient, IntentEvent, MimClient
from .config import load_api_key, load_config, resolve_mim_url
from .sources.audio import list_input_devices, make_audio_source
from .sources.browser_bridge import shared_bridge
from .sources.video import make_video_source
from .ui.overlay import UiState, draw_hands, draw_overlay

WINDOW = "mimOE - pinch or say grip"


def parse_args(argv=None):
    p = argparse.ArgumentParser(prog="hri_sidecar", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--config", help="path to config.yaml (default: sidecar/config.yaml)")
    p.add_argument("--video", help="camera index, stream URL, file, 'browser' or 'none'")
    p.add_argument("--audio", help="'mic', 'browser' or 'none'")
    p.add_argument("--mic-device", help="input device index or name (see --list-audio)")
    p.add_argument("--mim-url", help="mim base URL (gesture-control or hri-intent)")
    p.add_argument("--device-id", help="name for this capture device")
    p.add_argument("--dry-run", action="store_true", help="detect and display only; don't contact mimOE")
    p.add_argument("--headless", action="store_true", help="no window; print events to the console")
    p.add_argument("--list-audio", action="store_true", help="list microphones and exit")
    p.add_argument("--check", action="store_true", help="test the link to the mim and to task-skills, then exit")
    return p.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    if args.list_audio:
        print(list_input_devices())
        return 0

    cfg = load_config(args.config)
    mim_url = args.mim_url or resolve_mim_url(cfg.get("mim", {}).get("url", "http://localhost:8083/api/gesture-control/v1"))
    if args.check:
        from .check import run_check

        return run_check(mim_url, load_api_key())
    vcfg, acfg = cfg.get("video", {}), cfg.get("audio", {})
    if args.mic_device is not None:
        acfg["device"] = args.mic_device
    device_id = args.device_id or cfg.get("device_id", "capture-device")
    headless = args.headless or not cfg.get("ui", {}).get("window", True)
    bridge = lambda: shared_bridge(cfg.get("browser", {}))  # noqa: E731

    video = make_video_source(args.video or vcfg.get("source", "0"), vcfg, bridge)
    audio = make_audio_source(args.audio or acfg.get("source", "mic"), acfg, bridge)
    if not video and not audio:
        print("Nothing to do: both video and audio are 'none'.")
        return 1

    if args.dry_run:
        client = DryRunClient()
    else:
        mcfg = cfg.get("mim", {})
        client = MimClient(mim_url, load_api_key(),
                           int(mcfg.get("fallback_ms", 1500)), int(mcfg.get("status_poll_ms", 250)))
    client.start()

    ui = UiState(video_name=video.name if video else "off", audio_name=audio.name if audio else "off")

    # ── voice ───────────────────────────────────────────────────────────────
    listener = None
    if audio:
        from .detectors.speech import VoskListener

        def on_voice(hit):
            with ui.lock:
                ui.voice_at, ui.voice_text, ui.voice_keyword = time.time(), hit.text, hit.keyword_match
            print(f"[voice] {'KEYWORD' if hit.keyword_match else 'phrase '} \"{hit.text}\" ({hit.confidence:.2f})")
            if not client.send(IntentEvent("voice", "utterance", hit.confidence, hit.keyword_match, device_id, text=hit.text)):
                print("[voice] ignored: the robot is still running the previous command")

        def on_partial(text):
            with ui.lock:
                ui.partial = text

        listener = VoskListener(models.vosk_model(cfg.get("speech", {}).get("model", "vosk-model-small-en-us-0.15")),
                                audio, cfg.get("speech", {}), on_voice, on_partial)
        listener.start()

    # ── gesture ─────────────────────────────────────────────────────────────
    detector = None
    if video:
        import cv2

        from .detectors.pinch import PinchDetector

        detector = PinchDetector(models.hand_landmarker(), cfg.get("gesture", {}))
        video.start()

    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    print(f"[sidecar] video: {ui.video_name} | audio: {ui.audio_name} | "
          f"{'dry run' if args.dry_run else 'mimOE: ' + client.base}  (Ctrl+C or q to quit)")

    last_phase = None
    try:
        while not stop["now"]:
            # print status changes in every mode (window, headless, voice-only)
            phase = client.status.get("phase")
            if phase != last_phase:
                print(f"[mimOE] {client.status.get('label', phase)}"
                      + (f"  (decided by {client.status['decided_by']})" if client.status.get("decided_by") else ""))
                last_phase = phase

            if not video:
                time.sleep(0.1)
                continue

            frame = video.read()
            if frame is None:
                time.sleep(0.005)
                continue
            img, ts = frame
            if vcfg.get("mirror", True):
                img = cv2.flip(img, 1)

            observations, fired = detector.process(img, ts)
            for hand_id, conf in fired:
                with ui.lock:
                    ui.gesture_at, ui.gesture_text = time.time(), f"PINCH ({hand_id} hand, {conf:.2f})"
                print(f"[gesture] PINCH {hand_id} ({conf:.2f})")
                if not client.send(IntentEvent("gesture", "pinch", conf, True, device_id)):
                    print("[gesture] ignored: the robot is still running the previous command")

            if not headless:
                draw_hands(img, observations)
                draw_overlay(img, ui, client.status, None if args.dry_run else client.connected, client.last_decision)
                cv2.imshow(WINDOW, img)
                if cv2.waitKey(1) & 0xFF in (ord("q"), 27):
                    break
    finally:
        client.stop()
        if listener:
            listener.stop()
        if video:
            video.stop()
            detector.close()
            if not headless:
                cv2.destroyAllWindows()
    return 0


if __name__ == "__main__":
    sys.exit(main())
