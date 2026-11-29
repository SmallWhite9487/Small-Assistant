import re
from datetime import date
from pathlib import Path

from modules.atomic import atomic_text_writer

NOTES_DIR = Path(__file__).resolve().parent.parent / "Notes"
_DATE_SUFFIX = re.compile(r"^(?P<title>.*)_(?P<date>\d{4}-\d{2}-\d{2})$")


class NoteStore:
    """Stores text notes as Markdown and drawing notes separately."""

    def __init__(self, directory: Path = NOTES_DIR) -> None:
        self.directory = directory

    @staticmethod
    def _safe_title(title: str) -> str:
        cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", title.strip()).strip(". ")
        return cleaned[:100]

    def list_notes(self, include_drawings: bool = False) -> list[dict[str, str]]:
        """Return notes in last-modified order, with stable filename ties."""
        if not self.directory.is_dir():
            return []
        notes = []
        for path in self.directory.iterdir():
            extensions = {".md", ".txt", ".drawing"} if include_drawings else {".md", ".txt"}
            if not path.is_file() or path.suffix not in extensions:
                continue
            match = _DATE_SUFFIX.match(path.stem)
            title, day = (match["title"], match["date"]) if match else (path.stem, "")
            notes.append((path.stat().st_mtime_ns, {"name": path.name, "title": title, "date": day,
                          "kind": "drawing" if path.suffix == ".drawing" else "text"}))
        notes.sort(key=lambda item: (-item[0], item[1]["name"]))
        return [note for _, note in notes]

    def read(self, name: str) -> str:
        return (self.directory / name).read_text(encoding="utf-8")

    def save(self, title: str, content: str, old_name: str | None = None, kind: str = "text") -> str:
        """Save a note and return its file name.

        A renamed note moves to a new file; an existing note keeps its date.
        """
        safe = self._safe_title(title)
        if not safe:
            raise ValueError("Please enter a title for the note.")
        day = date.today().isoformat()
        if old_name:
            match = _DATE_SUFFIX.match(Path(old_name).stem)
            if match:
                day = match["date"]
        if kind not in {"text", "drawing"}:
            raise ValueError("Unknown note type.")
        if old_name and (Path(old_name).suffix == ".drawing") != (kind == "drawing"):
            raise ValueError("An existing note cannot change type.")
        name = f"{safe}_{day}.{'drawing' if kind == 'drawing' else 'md'}"
        conflicts = (name,) if kind == "drawing" else (name, f"{safe}_{day}.txt")
        if any(candidate != old_name and (self.directory / candidate).exists() for candidate in conflicts):
            raise ValueError("A note with this title and date already exists.")
        with atomic_text_writer(self.directory / name) as file:
            file.write(content)
        if old_name and old_name != name:
            (self.directory / old_name).unlink(missing_ok=True)
        return name

    def delete(self, name: str) -> None:
        (self.directory / name).unlink(missing_ok=True)
