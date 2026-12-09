from __future__ import annotations

import csv
import unicodedata
import uuid
from datetime import date
from pathlib import Path

from modules.atomic import atomic_text_writer
from modules.storage import CSV_FIELDS, VocabularyStore
from modules.data_paths import I18N_MEANINGS_FILE
from modules.word_types import validated_part_of_speech
from .common import ApiError, WEB_WORDS, _flag, _text, jlpt_level
from .meanings import MEANING_LANGUAGES, MeaningsStore, validated_meanings


def _part_of_speech(data: dict) -> str:
    value = data.get("part_of_speech", "")
    try:
        return validated_part_of_speech("" if value is None else value)
    except ValueError as error:
        raise ApiError(str(error)) from error


def _atomic_write(path: Path, words: list[dict[str, str]]) -> None:
    """Write the CSV through a temp file so a crash cannot truncate it."""
    with atomic_text_writer(path, newline="") as file:
        writer = csv.DictWriter(file, fieldnames=CSV_FIELDS)
        writer.writeheader()
        writer.writerows({field: row.get(field, "") for field in CSV_FIELDS} for row in words)


def _duplicate_word(left: dict[str, str], right: dict[str, str]) -> bool:
    def normalized(value: str) -> str:
        return unicodedata.normalize("NFKC", value).strip().lower()

    left_reading, right_reading = normalized(left["reading"]), normalized(right["reading"])
    return normalized(left["word"]) == normalized(right["word"]) and (
        not left_reading or not right_reading or left_reading == right_reading
    )


class WordService:
    """Serialised access to words.csv with validation for the web routes."""

    def __init__(self, path: Path | None = None, meanings_path: Path | None = None) -> None:
        self.path = path or WEB_WORDS
        self.meanings_path = meanings_path or (self.path.with_name("i18n_meanings.csv") if path else I18N_MEANINGS_FILE)
        self.meaning_store = MeaningsStore(self.meanings_path)
        self.store = VocabularyStore(self.path)
        self.lock = self.meaning_store.lock

    def _meanings(self) -> dict[str, dict[str, str]]:
        return self.meaning_store.load()

    def _save_meanings(self, meanings: dict[str, dict[str, str]]) -> None:
        self.meaning_store.save(meanings)

    @staticmethod
    def _with_meanings(words: list[dict[str, str]], meanings: dict[str, dict[str, str]]) -> list[dict]:
        normalized = [
            {**word, "jlpt_level": str(word.get("jlpt_level", "")).strip().upper() or "N5"}
            if str(word.get("jlpt_level", "")).strip().upper() in {"", "N5", "N4", "N3", "N2", "N1"}
            else word
            for word in words
        ]
        return MeaningsStore.attach(normalized, meanings)

    def all(self) -> list[dict]:
        with self.lock:
            return self._with_meanings(self.store.load(), self._meanings())

    def save(self, words: list[dict[str, str]]) -> None:
        with self.lock:
            _atomic_write(self.path, words)

    @staticmethod
    def _new_entry(data: dict) -> dict[str, str]:
        word = _text(data, "word", 200)
        meaning = _text(data, "meaning", 500)
        if not word:
            raise ApiError("Enter a Japanese word.")
        entry = {
            "id": str(uuid.uuid4()),
            "word": word,
            "reading": _text(data, "reading", 200),
            "meaning": meaning,
            "part_of_speech": _part_of_speech(data),
            "jlpt_level": jlpt_level(data),
            "notes": _text(data, "notes", 4000),
            "check_ai": _flag(data, "check_ai", True),
            "added_on": date.today().isoformat(),
        }
        return entry

    def create(self, data: dict) -> dict:
        entry = self._new_entry(data)
        with self.lock:
            words = self.store.load()
            meanings = self._meanings()
            words.append(entry)
            _atomic_write(self.path, words)
            meanings[entry["id"]] = dict.fromkeys(MEANING_LANGUAGES, "")
            self._save_meanings(meanings)
        return {**entry, "meanings": meanings[entry["id"]]}

    def create_related(self, items: object) -> tuple[list[dict], int]:
        if not isinstance(items, list) or not 1 <= len(items) <= 250:
            raise ApiError("Provide between 1 and 250 related words.")
        if any(not isinstance(item, dict) for item in items):
            raise ApiError("A related word was malformed.")
        entries = [self._new_entry(item) for item in items]
        with self.lock:
            words = self.store.load()
            meanings = self._meanings()
            added = []
            skipped = 0
            for entry in entries:
                if any(_duplicate_word(entry, existing) for existing in words):
                    skipped += 1
                else:
                    words.append(entry)
                    added.append(entry)
            if added:
                _atomic_write(self.path, words)
                for entry in added:
                    meanings[entry["id"]] = dict.fromkeys(MEANING_LANGUAGES, "")
                self._save_meanings(meanings)
                added = self._with_meanings(added, meanings)
            return added, skipped

    def update(self, word_id: str, data: dict) -> dict:
        word = _text(data, "word", 200)
        meaning = _text(data, "meaning", 500)
        if not word:
            raise ApiError("Enter a Japanese word.")
        with self.lock:
            words = self.store.load()
            entry = next((item for item in words if item["id"] == word_id), None)
            if entry is None:
                raise ApiError("That word no longer exists.", 404)
            previous = dict(entry)
            entry.update(
                word=word,
                reading=_text(data, "reading", 200),
                meaning=meaning,
                part_of_speech=(
                    _part_of_speech(data)
                    if "part_of_speech" in data
                    else entry["part_of_speech"]
                ),
                jlpt_level=jlpt_level(data) if "jlpt_level" in data else entry["jlpt_level"],
                notes=_text(data, "notes", 4000) if "notes" in data else entry["notes"],
                check_ai=_flag(data, "check_ai", entry["check_ai"] == "True"),
            )
            meanings = self._meanings()
            if any(entry[key] != previous[key] for key in ("word", "reading", "meaning", "part_of_speech")):
                meanings[entry["id"]] = dict.fromkeys(MEANING_LANGUAGES, "")
                self._save_meanings(meanings)
            _atomic_write(self.path, words)
            return self._with_meanings([entry], meanings)[0]

    def delete(self, word_id: str) -> None:
        with self.lock:
            words = self.store.load()
            meanings = self._meanings()
            remaining = [item for item in words if item["id"] != word_id]
            if len(remaining) == len(words):
                raise ApiError("That word no longer exists.", 404)
            _atomic_write(self.path, remaining)
            if word_id in meanings:
                del meanings[word_id]
                self._save_meanings(meanings)

    def set_check(self, word_id: str, enabled: bool) -> dict[str, str]:
        with self.lock:
            words = self.store.load()
            entry = next((item for item in words if item["id"] == word_id), None)
            if entry is None:
                raise ApiError("That word no longer exists.", 404)
            entry["check_ai"] = "True" if enabled else "False"
            _atomic_write(self.path, words)
            return dict(entry)

    def flagged(self) -> list[dict[str, str]]:
        return [item for item in self.all() if item["check_ai"] == "True"]

    def clear_flags(self, ids: set[str]) -> None:
        with self.lock:
            words = self.store.load()
            for entry in words:
                if entry["id"] in ids:
                    entry["check_ai"] = "False"
            _atomic_write(self.path, words)

    def finish_ai_check(self, suggestions: list[dict], snapshot: list[dict]) -> list[dict]:
        proposed = {item["id"]: jlpt_level(item) for item in suggestions}
        suggested = {item["id"]: item for item in suggestions}
        originals = {item["id"]: item for item in snapshot}
        with self.lock:
            words = self.store.load()
            meanings = self._meanings()
            for entry in words:
                original = originals.get(entry["id"])
                if entry["id"] not in proposed or not original:
                    continue
                if all(entry[key] == original[key] for key in ("word", "reading", "meaning", "part_of_speech", "jlpt_level")):
                    suggestion = suggested[entry["id"]]
                    if all(entry[key] == suggestion[key] for key in ("word", "reading", "meaning", "part_of_speech")):
                        meanings[entry["id"]] = validated_meanings(suggestion["meanings"])
                    if proposed[entry["id"]]:
                        entry["jlpt_level"] = proposed[entry["id"]]
                    entry["check_ai"] = "False"
            _atomic_write(self.path, words)
            self._save_meanings(meanings)
            return self._with_meanings([entry for entry in words if entry["id"] in proposed], meanings)

    def apply_corrections(self, changes: list) -> list[dict]:
        """Apply AI corrections in one atomic save, or change nothing."""
        if not isinstance(changes, list) or not changes:
            raise ApiError("No corrections were supplied.")
        prepared: dict[str, dict[str, str]] = {}
        translated: dict[str, dict[str, str]] = {}
        for change in changes:
            if not isinstance(change, dict):
                raise ApiError("A correction was malformed.")
            word_id = _text(change, "id", 100)
            word = _text(change, "word", 200)
            meaning = _text(change, "meaning", 500)
            if not word:
                raise ApiError("A correction was missing its word.")
            if word_id in prepared:
                raise ApiError("The same word was corrected twice.")
            prepared[word_id] = {
                "word": word,
                "reading": _text(change, "reading", 200),
                "meaning": meaning,
            }
            if "part_of_speech" in change:
                prepared[word_id]["part_of_speech"] = _part_of_speech(change)
            if "jlpt_level" in change:
                prepared[word_id]["jlpt_level"] = jlpt_level(change)
            if "meanings" in change:
                translated[word_id] = validated_meanings(change["meanings"])
        with self.lock:
            words = self.store.load()
            known = {item["id"] for item in words}
            if not prepared.keys() <= known:
                raise ApiError("One of the words no longer exists.", 409)
            meanings = self._meanings()
            for word_id in prepared:
                meanings[word_id] = dict.fromkeys(MEANING_LANGUAGES, "")
            self._save_meanings(meanings)
            applied = []
            for entry in words:
                change = prepared.get(entry["id"])
                if change is None:
                    continue
                entry.update(change)
                if entry["id"] in translated:
                    meanings[entry["id"]] = translated[entry["id"]]
                applied.append(entry)
            _atomic_write(self.path, words)
            self._save_meanings(meanings)
            return self._with_meanings(applied, meanings)
