from __future__ import annotations

import csv
import threading
import uuid
from datetime import date
from pathlib import Path

from modules.atomic import atomic_text_writer
from .common import ApiError, WEB_GRAMMAR, _flag, _text, jlpt_level


GRAMMAR_FIELDS = [
    "id",
    "pattern",
    "connection",
    "meaning",
    "example",
    "category",
    "jlpt_level",
    "notes",
    "check_ai",
    "added_on",
]


GRAMMAR_LIMITS = {
    "pattern": 200,
    "connection": 300,
    "meaning": 1000,
    "example": 1000,
    "category": 40,
    "notes": 4000,
}


class GrammarService:
    """Serialised access to grammar.csv (grammar points and particles)."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or WEB_GRAMMAR
        self.lock = threading.RLock()

    def _load(self) -> list[dict[str, str]]:
        if not self.path.exists():
            return []
        with self.path.open(newline="", encoding="utf-8") as file:
            return [
                {field: (row.get(field) or "") for field in GRAMMAR_FIELDS}
                | {"check_ai": "False" if row.get("check_ai") == "False" else "True"}
                for row in csv.DictReader(file)
                if row.get("id")
            ]

    def _save(self, items: list[dict[str, str]]) -> None:
        with atomic_text_writer(self.path, newline="") as file:
            writer = csv.DictWriter(file, fieldnames=GRAMMAR_FIELDS)
            writer.writeheader()
            writer.writerows({field: row.get(field, "") for field in GRAMMAR_FIELDS} for row in items)

    @staticmethod
    def _fields(data: dict) -> dict[str, str]:
        values = {key: _text(data, key, limit) for key, limit in GRAMMAR_LIMITS.items()}
        if not values["pattern"]:
            raise ApiError("Enter a grammar point or particle.")
        return values

    def all(self) -> list[dict[str, str]]:
        with self.lock:
            return self._load()

    def create(self, data: dict) -> dict[str, str]:
        entry = {
            "id": str(uuid.uuid4()),
            **self._fields(data),
            "jlpt_level": jlpt_level(data),
            "check_ai": _flag(data, "check_ai", True),
            "added_on": date.today().isoformat(),
        }
        with self.lock:
            items = self._load()
            items.append(entry)
            self._save(items)
        return entry

    def update(self, item_id: str, data: dict) -> dict[str, str]:
        values = self._fields(data)
        with self.lock:
            items = self._load()
            entry = next((item for item in items if item["id"] == item_id), None)
            if entry is None:
                raise ApiError("That grammar point no longer exists.", 404)
            entry.update(values, check_ai=_flag(data, "check_ai", entry["check_ai"] == "True"))
            if "jlpt_level" in data:
                entry["jlpt_level"] = jlpt_level(data)
            self._save(items)
            return dict(entry)

    def delete(self, item_id: str) -> None:
        with self.lock:
            items = self._load()
            remaining = [item for item in items if item["id"] != item_id]
            if len(remaining) == len(items):
                raise ApiError("That grammar point no longer exists.", 404)
            self._save(remaining)

    def set_check(self, item_id: str, enabled: bool) -> dict[str, str]:
        with self.lock:
            items = self._load()
            entry = next((item for item in items if item["id"] == item_id), None)
            if entry is None:
                raise ApiError("That grammar point no longer exists.", 404)
            entry["check_ai"] = "True" if enabled else "False"
            self._save(items)
            return dict(entry)

    def apply_corrections(self, changes: object) -> list[dict[str, str]]:
        """Apply AI corrections in one atomic save and clear their AI flags."""
        if not isinstance(changes, list) or not changes:
            raise ApiError("No corrections were supplied.")
        prepared: dict[str, dict[str, str]] = {}
        for change in changes:
            if not isinstance(change, dict):
                raise ApiError("A correction was malformed.")
            item_id = _text(change, "id", 100)
            values = self._fields(change)
            if "jlpt_level" in change:
                values["jlpt_level"] = jlpt_level(change)
            if item_id in prepared:
                raise ApiError("The same grammar point was corrected twice.")
            prepared[item_id] = values
        with self.lock:
            items = self._load()
            if not prepared.keys() <= {item["id"] for item in items}:
                raise ApiError("One of the grammar points no longer exists.", 409)
            for entry in items:
                if entry["id"] in prepared:
                    entry.update(prepared[entry["id"]], check_ai="False")
            self._save(items)
            return items

    def save_ai_levels(self, suggestions: list[dict], snapshot: list[dict]) -> list[dict[str, str]]:
        proposed = {item["id"]: jlpt_level(item) for item in suggestions}
        originals = {item["id"]: item for item in snapshot}
        with self.lock:
            items = self._load()
            for entry in items:
                original = originals.get(entry["id"])
                if entry["id"] not in proposed or not original:
                    continue
                if proposed[entry["id"]] and all(entry[key] == original[key] for key in ("pattern", "connection", "meaning", "example", "category", "jlpt_level")):
                    entry["jlpt_level"] = proposed[entry["id"]]
            self._save(items)
            return [entry for entry in items if entry["id"] in proposed]

    def clear_flags(self, ids: set[str]) -> None:
        with self.lock:
            items = self._load()
            for entry in items:
                if entry["id"] in ids:
                    entry["check_ai"] = "False"
            self._save(items)
