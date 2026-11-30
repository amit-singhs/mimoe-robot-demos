"""Downloads the open-source perception models on first run (into ./models)."""

from __future__ import annotations

import shutil
import ssl
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

HAND_MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
)
VOSK_BASE_URL = "https://alphacephei.com/vosk/models/"


def _ssl_context() -> ssl.SSLContext:
    """Use certifi's CA bundle: the python.org macOS installer ships Python
    without root certificates, so the default context can't verify HTTPS."""
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


def _download(url: str, dest: Path) -> None:
    print(f"[models] downloading {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        _fetch(url, tmp)
    except (urllib.error.URLError, OSError) as e:
        tmp.unlink(missing_ok=True)
        raise SystemExit(
            f"[models] download failed: {e}\n"
            f"[models] check the internet connection, or download it manually:\n"
            f"           {url}\n"
            f"         and put it at {dest} (unzip .zip files in {MODELS_DIR})"
        ) from None
    tmp.replace(dest)


def _fetch(url: str, tmp: Path) -> None:
    with urllib.request.urlopen(url, context=_ssl_context(), timeout=60) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total:
                sys.stdout.write(f"\r[models] {done * 100 // total}%")
                sys.stdout.flush()
    print()


def hand_landmarker() -> Path:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    path = MODELS_DIR / "hand_landmarker.task"
    if not path.exists():
        _download(HAND_MODEL_URL, path)
    return path


def vosk_model(name: str) -> Path:
    """`name` is a Vosk model id (e.g. vosk-model-small-en-us-0.15) or a local folder."""
    local = Path(name).expanduser()
    if local.is_dir():
        return local
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    target = MODELS_DIR / name
    if target.is_dir():
        return target
    zip_path = MODELS_DIR / f"{name}.zip"
    _download(VOSK_BASE_URL + f"{name}.zip", zip_path)
    with zipfile.ZipFile(zip_path) as z:
        z.extractall(MODELS_DIR)
    zip_path.unlink()
    if not target.is_dir():
        # some archives nest differently; find the folder containing 'am' or 'conf'
        for d in MODELS_DIR.iterdir():
            if d.is_dir() and d.name.startswith(name.split("-0.")[0]) and (d / "conf").exists():
                shutil.move(str(d), str(target))
                break
    return target
