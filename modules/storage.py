import csv
from pathlib import Path

from modules.data_paths import WORDS_FILE

DATA_FILE = WORDS_FILE
CSV_FIELDS = (
    "id",
    "word",
    "reading",
    "meaning",
    "part_of_speech",
    "jlpt_level",
    "notes",
    "check_ai",
    "added_on",
)


class VocabularyDataError(csv.Error):
    """The vocabulary file cannot safely be read or modified."""


class VocabularyStore:
    def __init__(self, path: Path = DATA_FILE):
        self.path = path

    def load(self) -> list[dict[str, str]]:
        if not self.path.exists():
            return []

        with self.path.open("r", newline="", encoding="utf-8") as file:
            rows = csv.DictReader(file)
            if not rows.fieldnames or not {"id", "word"}.issubset(rows.fieldnames):
                raise VocabularyDataError("The vocabulary CSV must contain 'id' and 'word' columns.")
            words = []
            seen = set()
            for row in rows:
                if not (row.get("word") or "").strip():
                    continue
                word_id = (row.get("id") or "").strip()
                if not word_id or word_id in seen:
                    raise VocabularyDataError("The vocabulary CSV contains a missing or duplicate word ID.")
                seen.add(word_id)
                word = {field: row.get(field, "") or "" for field in CSV_FIELDS}
                word["id"] = word_id
                word["check_ai"] = (
                    "False"
                    if word["check_ai"].strip().casefold() in {"false", "0", "no"}
                    else "True"
                )
                words.append(word)
            return words

    def save(self, words: list[dict[str, str]]) -> None:
        with self.path.open("w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, fieldnames=CSV_FIELDS)
            writer.writeheader()
            writer.writerows(words)
