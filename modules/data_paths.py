import json
import os
import re
import shutil
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "Data"
WORDS_FILE = DATA_DIR / "words.csv"
I18N_MEANINGS_FILE = DATA_DIR / "i18n_meanings.csv"
GRAMMAR_FILE = DATA_DIR / "grammar.csv"
NOTES_DIR = DATA_DIR / "Notes"
ARTICLES_DIR = DATA_DIR / "Articles"
USER_DATA_DIR = DATA_DIR / "user_data"
PROMPTS_DIR = DATA_DIR / "Prompt"


def _read_json(path: Path) -> dict:
    try:
        with path.open(encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, ValueError) as error:
        raise RuntimeError(f"Cannot read reading data for migration: {path}") from error
    if not isinstance(data, dict):
        raise RuntimeError(f"Invalid reading data for migration: {path}")
    return data


def _new_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    file = path.open("x", encoding="utf-8")
    try:
        with file:
            json.dump(data, file, ensure_ascii=False, indent=2)
            file.flush()
            os.fsync(file.fileno())
    except (OSError, ValueError, TypeError):
        path.unlink(missing_ok=True)
        raise


def _migrate_shared_articles(data: Path) -> None:
    articles = data / "Articles"
    if not articles.exists():
        return
    pending = []
    shared = {}
    for profile_dir in articles.iterdir():
        if not profile_dir.is_dir():
            continue
        if profile_dir.is_symlink() or not re.fullmatch(r"[A-Za-z0-9]{1,15}", profile_dir.name):
            raise RuntimeError(f"Invalid reading profile directory: {profile_dir}")
        for source in profile_dir.iterdir():
            if source.is_symlink() or not source.is_file() or source.suffix != ".json":
                raise RuntimeError(f"Invalid reading exercise for migration: {source}")
            try:
                valid_id = str(uuid.UUID(source.stem)) == source.stem
            except ValueError:
                valid_id = False
            record = _read_json(source)
            if not valid_id or record.get("id") != source.stem or record.get("version") != 1:
                raise RuntimeError(f"Invalid reading exercise for migration: {source}")
            exercise = {key: value for key, value in record.items()
                        if key not in ("progress", "finished", "last_score")}
            progress = {key: record.get(key, default) for key, default in
                        (("progress", []), ("finished", False), ("last_score", None))}
            target = articles / source.name
            progress_path = (data / "user_data" / "reading" / profile_dir.name / source.name
                             if record.get("status") == "ready" else None)
            comparable = {key: value for key, value in exercise.items() if key != "updated_at"}
            if source.name in shared and shared[source.name] != comparable:
                raise RuntimeError(f"Conflicting shared reading exercises: {source.name}")
            shared[source.name] = comparable
            if target.is_symlink() or (progress_path is not None and progress_path.is_symlink()):
                raise RuntimeError(f"Cannot migrate reading data through a symbolic link: {source}")
            if target.exists():
                existing = _read_json(target)
                if {key: value for key, value in existing.items() if key != "updated_at"} != comparable:
                    raise RuntimeError(f"Conflicting shared reading exercise: {target}")
            if progress_path is not None and progress_path.exists() and _read_json(progress_path) != progress:
                raise RuntimeError(f"Conflicting reading progress: {progress_path}")
            pending.append((source, target, exercise, progress_path, progress))
    for source, target, exercise, progress_path, progress in pending:
        if not target.exists():
            _new_json(target, exercise)
        if progress_path is not None and not progress_path.exists():
            _new_json(progress_path, progress)
        source.unlink()
    for profile_dir in articles.iterdir():
        if profile_dir.is_dir():
            profile_dir.rmdir()


def migrate_data(root: Path = ROOT) -> None:
    data = root / "Data"
    files = []
    directories = []
    for source, target in (
        (root / "words.csv", data / "words.csv"),
        (root / "grammar.csv", data / "grammar.csv"),
        (data / "word_meanings.csv", data / "i18n_meanings.csv"),
        (root / "Notes", data / "Notes"),
        (root / "user_data", data / "user_data"),
        (root / "user_data" / "reading", data / "Articles"),
    ):
        if source.is_symlink():
            raise RuntimeError(f"Cannot migrate a symbolic link: {source}")
        if not source.exists():
            continue
        if source.is_file():
            files.append((source, target))
        elif source.is_dir():
            directories.append((source, target))
            for path in source.rglob("*"):
                if source == root / "user_data" and path.relative_to(source).parts[0] == "reading":
                    continue
                destination = target / path.relative_to(source)
                if path.is_symlink():
                    raise RuntimeError(f"Cannot migrate a symbolic link: {path}")
                if path.is_file():
                    files.append((path, destination))
                elif path.is_dir():
                    directories.append((path, destination))
                else:
                    raise RuntimeError(f"Cannot migrate this data entry: {path}")
        else:
            raise RuntimeError(f"Cannot migrate this data entry: {source}")

    for _, target in directories:
        if target.is_symlink() or (target.exists() and not target.is_dir()):
            raise RuntimeError(f"Data migration conflict: {target} is not a directory.")
    for _, target in files:
        if target.exists() or target.is_symlink():
            raise RuntimeError(f"Data migration conflict: {target} already exists. Preserve both files and resolve the conflict before starting.")

    for _, target in directories:
        target.mkdir(parents=True, exist_ok=True)
    for source, target in files:
        target.parent.mkdir(parents=True, exist_ok=True)
        with source.open("rb") as old:
            new = target.open("xb")
            try:
                with new:
                    shutil.copyfileobj(old, new)
                    new.flush()
                    os.fsync(new.fileno())
                shutil.copystat(source, target)
            except OSError:
                target.unlink(missing_ok=True)
                raise
        source.unlink()
    for source, _ in sorted(directories, key=lambda pair: len(pair[0].parts), reverse=True):
        source.rmdir()
    (data / "Notes").mkdir(parents=True, exist_ok=True)
    (data / "Articles").mkdir(parents=True, exist_ok=True)
    _migrate_shared_articles(data)
