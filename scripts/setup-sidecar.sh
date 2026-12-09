#!/usr/bin/env bash
# Creates the sidecar's Python virtualenv and installs dependencies.
# Models (MediaPipe hand landmarker, Vosk) download on first run.
#
# Installs prebuilt wheels only (except `srt`, a tiny pure-Python Vosk
# dependency published as source), so it never tries to compile OpenCV etc.
# Re-running is safe: it rebuilds the virtualenv from scratch.
set -euo pipefail
cd "$(dirname "$0")/../scenario-1-hri/sidecar"
PY="${PYTHON:-python3}"
"$PY" -c 'import sys; assert sys.version_info[:2] >= (3,10), f"Python 3.10+ needed, found {sys.version.split()[0]}"'
echo "Using $("$PY" --version) at $(command -v "$PY")"

"$PY" -m venv --clear .venv
.venv/bin/python -m pip install -q --upgrade pip
.venv/bin/python -m pip install --only-binary=:all: --no-binary=srt -r requirements.txt \
  || { echo; echo "Install failed. If a package has no prebuilt wheel for this Mac/Python, try another Python:"; \
       echo "  PYTHON=python3.12 ./scripts/setup-sidecar.sh"; exit 1; }

# Import AND load MediaPipe's native library: pip can't tell when a wheel's library needs a newer OS
# than its label says, and the failure would otherwise only show up when the app starts.
.venv/bin/python - <<'PY' || exit 1
import platform, sys
import mediapipe, cv2, vosk
try:
    from mediapipe.tasks.python.core import mediapipe_c_bindings as cb
    cb.load_raw_library()
except ImportError:
    pass  # older MediaPipe without the C bindings module: nothing extra to load
except OSError as e:
    print(f"\nERROR: MediaPipe {mediapipe.__version__} installed but its native library won't load on this machine:\n  {e}")
    if platform.system() == "Darwin":
        print(f"This Mac runs macOS {platform.mac_ver()[0]}; MediaPipe needs macOS 14 or newer.")
    sys.exit(1)
print(f"OK: mediapipe {mediapipe.__version__}, opencv {cv2.__version__}, vosk")
PY
# macOS/Windows wheels bundle PortAudio; Linux (e.g. Raspberry Pi) needs the system library for the mic.
.venv/bin/python -c "import sounddevice" 2>/dev/null && echo "OK: microphone support (sounddevice)" \
  || echo "NOTE: microphone support needs PortAudio here:  sudo apt install libportaudio2   (or use --audio browser / none)"
echo "Sidecar ready. Run:  cd scenario-1-hri/sidecar && .venv/bin/python -m hri_sidecar --dry-run"
