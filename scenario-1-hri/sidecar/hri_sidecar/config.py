"""Loads config.yaml and the repo's .env (for HRI_API_KEY) without ever printing secrets."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

import yaml

SIDECAR_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SIDECAR_DIR.parent.parent


def load_config(path: Optional[str]) -> dict:
    cfg_path = Path(path) if path else SIDECAR_DIR / "config.yaml"
    with open(cfg_path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def load_api_key() -> Optional[str]:
    """Reads HRI_API_KEY from the environment or the repo's .env. The value is
    returned to the HTTP client only — it is never logged or displayed."""
    try:
        from dotenv import load_dotenv

        load_dotenv(REPO_ROOT / ".env", override=False)
    except ImportError:
        pass
    key = os.environ.get("HRI_API_KEY") or None
    if not key:
        print("[config] HRI_API_KEY is not set in .env — requests will be rejected if the mim requires a key")
    return key
