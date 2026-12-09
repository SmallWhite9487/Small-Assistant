from __future__ import annotations

import csv
import uuid
from datetime import date
from pathlib import Path

from modules.atomic import atomic_text_writer
from modules.data_paths import I18N_MEANINGS_FILE
from .common import ApiError, WEB_GRAMMAR, _flag, _text, jlpt_level
from .meanings import MEANING_LANGUAGES, MeaningsStore, validated_meanings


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

    def __init__(self, path: Path | None = None, meanings_path: Path | None = None) -> None:
        self.path = path or WEB_GRAMMAR
        self.meaning_store = MeaningsStore(meanings_path or (self.path.with_name("i18n_meanings.csv") if path else I18N_MEANINGS_FILE))
        self.lock = self.meaning_store.lock

    def _load(self) -> list[dict[str, str]]:
        if not self.path.exists():
            return []
        with self.path.open(newline="", encoding="utf-8") as file:
            return [
                {field: (row.get(field) or "") for field in GRAMMAR_FIELDS}
                | {"check_ai": "False" if row.get("check_ai") == "False" else "True",
                   "jlpt_level": str(row.get("jlpt_level", "")).strip().upper() or "N5"}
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

    def all(self) -> list[dict]:
        with self.lock:
            return self.meaning_store.attach(self._load(), self.meaning_store.load())

    def create(self, data: dict) -> dict:
        entry = {
            "id": str(uuid.uuid4()),
            **self._fields(data),
            "jlpt_level": jlpt_level(data),
            "check_ai": _flag(data, "check_ai", True),
            "added_on": date.today().isoformat(),
        }
        with self.lock:
            items = self._load()
            meanings = self.meaning_store.load()
            items.append(entry)
            self._save(items)
            meanings[entry["id"]] = dict.fromkeys(MEANING_LANGUAGES, "")
            self.meaning_store.save(meanings)
            return self.meaning_store.attach([entry], meanings)[0]

    def update(self, item_id: str, data: dict) -> dict:
        values = self._fields(data)
        level = jlpt_level(data) if "jlpt_level" in data else None
        with self.lock:
            items = self._load()
            entry = next((item for item in items if item["id"] == item_id), None)
            if entry is None:
                raise ApiError("That grammar point no longer exists.", 404)
            meanings = self.meaning_store.load()
            if any(entry[key] != values[key] for key in ("pattern", "connection", "meaning")):
                meanings[item_id] = dict.fromkeys(MEANING_LANGUAGES, "")
                self.meaning_store.save(meanings)
            entry.update(values, check_ai=_flag(data, "check_ai", entry["check_ai"] == "True"))
            if level is not None:
                entry["jlpt_level"] = level
            self._save(items)
            return self.meaning_store.attach([entry], meanings)[0]

    def delete(self, item_id: str) -> None:
        with self.lock:
            items = self._load()
            remaining = [item for item in items if item["id"] != item_id]
            if len(remaining) == len(items):
                raise ApiError("That grammar point no longer exists.", 404)
            meanings = self.meaning_store.load()
            self._save(remaining)
            if item_id in meanings:
                del meanings[item_id]
                self.meaning_store.save(meanings)

    def set_check(self, item_id: str, enabled: bool) -> dict[str, str]:
        with self.lock:
            items = self._load()
            entry = next((item for item in items if item["id"] == item_id), None)
            if entry is None:
                raise ApiError("That grammar point no longer exists.", 404)
            entry["check_ai"] = "True" if enabled else "False"
            self._save(items)
            return dict(entry)

    def apply_corrections(self, changes: object) -> list[dict]:
        """Apply AI corrections in one atomic save and clear their AI flags."""
        if not isinstance(changes, list) or not changes:
            raise ApiError("No corrections were supplied.")
        prepared: dict[str, dict[str, str]] = {}
        translated: dict[str, dict[str, str]] = {}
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
            if "meanings" in change:
                translated[item_id] = validated_meanings(change["meanings"], 1000)
        with self.lock:
            items = self._load()
            if not prepared.keys() <= {item["id"] for item in items}:
                raise ApiError("One of the grammar points no longer exists.", 409)
            meanings = self.meaning_store.load()
            for entry in items:
                change = prepared.get(entry["id"])
                if change and any(entry[key] != change[key] for key in ("pattern", "connection", "meaning")):
                    meanings[entry["id"]] = dict.fromkeys(MEANING_LANGUAGES, "")
            self.meaning_store.save(meanings)
            for entry in items:
                if entry["id"] in prepared:
                    entry.update(prepared[entry["id"]], check_ai="False")
            self._save(items)
            meanings.update(translated)
            self.meaning_store.save(meanings)
            return self.meaning_store.attach(items, meanings)

    def save_ai_levels(self, suggestions: list[dict], snapshot: list[dict]) -> list[dict]:
        proposed = {item["id"]: jlpt_level(item) for item in suggestions}
        suggested = {item["id"]: item for item in suggestions}
        translated = {item["id"]: validated_meanings(item["meanings"], 1000) for item in suggestions}
        originals = {item["id"]: item for item in snapshot}
        with self.lock:
            items = self._load()
            meanings = self.meaning_store.load()
            for entry in items:
                original = originals.get(entry["id"])
                if entry["id"] not in proposed or not original:
                    continue
                if all(entry[key] == original[key] for key in ("pattern", "connection", "meaning", "example", "category", "jlpt_level")):
                    suggestion = suggested[entry["id"]]
                    if all(entry[key] == suggestion[key] for key in ("pattern", "connection", "meaning")):
                        meanings[entry["id"]] = translated[entry["id"]]
                    if proposed[entry["id"]]:
                        entry["jlpt_level"] = proposed[entry["id"]]
            self._save(items)
            self.meaning_store.save(meanings)
            return self.meaning_store.attach([entry for entry in items if entry["id"] in proposed], meanings)

    def clear_flags(self, ids: set[str]) -> None:
        with self.lock:
            items = self._load()
            for entry in items:
                if entry["id"] in ids:
                    entry["check_ai"] = "False"
            self._save(items)
