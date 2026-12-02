from __future__ import annotations

import csv
import threading
from pathlib import Path

from modules.atomic import atomic_text_writer
from .common import ApiError

MEANING_LANGUAGES = ("zh-tw", "zh-cn", "en-us", "ko", "jp")
MEANING_FIELDS = ("uuid", *MEANING_LANGUAGES)


def validated_meanings(value: object, limit: int = 500) -> dict[str, str]:
    if not isinstance(value, dict) or set(value) != set(MEANING_LANGUAGES):
        raise ApiError("Invalid multilingual meanings.")
    if any(not isinstance(value[key], str) or len(value[key].strip()) > limit for key in MEANING_LANGUAGES):
        raise ApiError("Invalid multilingual meaning text.")
    return {key: value[key].strip() for key in MEANING_LANGUAGES}


class MeaningsStore:
    lock = threading.RLock()

    def __init__(self, path: Path) -> None:
        self.path = path

    def load(self) -> dict[str, dict[str, str]]:
        with self.lock:
            if not self.path.exists():
                return {}
            with self.path.open(encoding="utf-8", newline="") as file:
                reader = csv.DictReader(file)
                if tuple(reader.fieldnames or ()) != MEANING_FIELDS:
                    raise ApiError("The multilingual meanings CSV has invalid columns.", 500)
                result = {}
                for row in reader:
                    item_id = row.get("uuid", "")
                    if not item_id or item_id in result or None in row or any(row.get(key) is None for key in MEANING_LANGUAGES):
                        raise ApiError("The multilingual meanings CSV has invalid or duplicate IDs.", 500)
                    result[item_id] = {key: row[key] for key in MEANING_LANGUAGES}
                return result

    def save(self, meanings: dict[str, dict[str, str]]) -> None:
        with self.lock, atomic_text_writer(self.path, newline="") as file:
            writer = csv.DictWriter(file, fieldnames=MEANING_FIELDS)
            writer.writeheader()
            writer.writerows({"uuid": item_id, **value} for item_id, value in meanings.items())

    @staticmethod
    def attach(items: list[dict[str, str]], meanings: dict[str, dict[str, str]]) -> list[dict]:
        return [{**item, "meanings": meanings.get(item["id"], {})} for item in items]
