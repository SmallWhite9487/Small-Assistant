from __future__ import annotations

import re
from pathlib import Path

from modules.data_paths import ARTICLES_DIR, GRAMMAR_FILE, NOTES_DIR, USER_DATA_DIR, WORDS_FILE

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT
WEB_WORDS = WORDS_FILE
WEB_NOTES = NOTES_DIR
WEB_GRAMMAR = GRAMMAR_FILE
WEB_ARTICLES = ARTICLES_DIR
USER_WEIGHTS = ROOT / "user_weights"
USER_DATA = USER_DATA_DIR
DEVICE_CODE = re.compile(r"[A-Z0-9]{6}")
PROFILE_NAME = re.compile(r"[A-Za-z0-9]{1,15}")


class ApiError(Exception):
    """An error that should be shown to the browser as JSON."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def _text(data: dict, key: str, limit: int = 2000) -> str:
    value = data.get(key, "")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ApiError(f"{key} must be text.")
    return value.strip()[:limit]


def _flag(data: dict, key: str, default: bool) -> str:
    value = data.get(key, default)
    if isinstance(value, str):
        value = value.strip().casefold() in {"1", "true", "yes", "on"}
    return "True" if bool(value) else "False"


def jlpt_level(data: dict) -> str:
    value = data.get("jlpt_level", "")
    if not isinstance(value, str) or value.strip().upper() not in {"", "N5", "N4", "N3", "N2", "N1"}:
        raise ApiError("JLPT level must be N5, N4, N3, N2, N1, or empty.")
    return value.strip().upper() or "N5"
