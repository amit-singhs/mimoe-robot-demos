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

.venv/bin/python -c "import mediapipe, cv2, vosk; print(f'OK: mediapipe {mediapipe.__version__}, opencv {cv2.__version__}, vosk')"
# macOS/Windows wheels bundle PortAudio; Linux (e.g. Raspberry Pi) needs the system library for the mic.
.venv/bin/python -c "import sounddevice" 2>/dev/null && echo "OK: microphone support (sounddevice)" \
  || echo "NOTE: microphone support needs PortAudio here:  sudo apt install libportaudio2   (or use --audio browser / none)"
echo "Sidecar ready. Run:  cd scenario-1-hri/sidecar && .venv/bin/python -m hri_sidecar --dry-run"
