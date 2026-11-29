from __future__ import annotations

import json
import math
import re
import threading
from datetime import date
from pathlib import Path

from modules.notes import NoteStore
from .common import ApiError, WEB_NOTES, _text


def _validate_drawing(content: str) -> None:
    def finite_number(value: object) -> bool:
        return type(value) is int or (type(value) is float and math.isfinite(value))

    try:
        drawing = json.loads(content)
    except (ValueError, RecursionError) as error:
        raise ApiError("Invalid drawing data.") from error
    if not isinstance(drawing, dict) or type(drawing.get("version")) is not int or drawing["version"] not in (1, 2):
        raise ApiError("Invalid drawing data.")
    if drawing["version"] == 1:
        board_width, board_height = 800, 480
    else:
        board_width, board_height = drawing.get("width"), drawing.get("height")
        if any(type(size) is not int or not 64 <= size <= 4096 for size in (board_width, board_height)):
            raise ApiError("Invalid drawing data.")
    strokes = drawing.get("strokes")
    if not isinstance(strokes, list) or len(strokes) > 5000:
        raise ApiError("Invalid drawing data.")
    count = 0
    for stroke in strokes:
        if not isinstance(stroke, dict):
            raise ApiError("Invalid drawing data.")
        color, width, erase, points = (stroke.get(key) for key in ("color", "width", "erase", "points"))
        if (not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)
                or not finite_number(width) or not 1 <= width <= 30
                or type(erase) is not bool or not isinstance(points, list) or not points):
            raise ApiError("Invalid drawing data.")
        count += len(points)
        if count > 100000:
            raise ApiError("Drawing data is too large.")
        for point in points:
            if (not isinstance(point, list) or len(point) != 2
                    or any(not finite_number(value) for value in point)
                    or not 0 <= point[0] <= board_width or not 0 <= point[1] <= board_height):
                raise ApiError("Invalid drawing data.")


class NoteService:
    def __init__(self, directory: Path | None = None) -> None:
        self.store = NoteStore(directory or WEB_NOTES)
        self.lock = threading.Lock()

    @staticmethod
    def safe_name(name: object) -> str:
        raw = str(name or "")
        candidate = Path(raw).name
        if not raw or candidate != raw or Path(candidate).suffix not in {".md", ".txt", ".drawing"} or candidate.startswith("."):
            raise ApiError("Unknown note.")
        return candidate

    def list(self) -> list[dict[str, str]]:
        with self.lock:
            return self.store.list_notes(include_drawings=True)

    def read(self, name: str) -> dict[str, str]:
        safe = self.safe_name(name)
        with self.lock:
            try:
                content = self.store.read(safe)
            except OSError as error:
                raise ApiError("That note could not be opened.", 404) from error
        item = next((note for note in self.store.list_notes(include_drawings=True) if note["name"] == safe), None)
        return {"name": safe, "title": item["title"] if item else safe, "date": item["date"] if item else "",
                "kind": "drawing" if Path(safe).suffix == ".drawing" else "text", "content": content}

    def save(self, data: dict) -> dict[str, str]:
        title = _text(data, "title", 120)
        content = data.get("content", "")
        if not isinstance(content, str):
            raise ApiError("Note content must be text.")
        if not title:
            raise ApiError("Please enter a title for the note.")
        old_name = data.get("old_name") or None
        if old_name is not None:
            old_name = self.safe_name(old_name)
        kind = data.get("kind", "drawing" if old_name and Path(old_name).suffix == ".drawing" else "text")
        if kind not in ("text", "drawing"):
            raise ApiError("Unknown note type.")
        if old_name and (Path(old_name).suffix == ".drawing") != (kind == "drawing"):
            raise ApiError("An existing note cannot change type.")
        if kind == "drawing":
            _validate_drawing(content)
        with self.lock:
            try:
                name = self.store.save(title, content, old_name, kind)
            except ValueError as error:
                raise ApiError(str(error)) from error
            except OSError as error:
                raise ApiError("The note could not be saved.", 500) from error
        match = next((note for note in self.store.list_notes(include_drawings=True) if note["name"] == name), None)
        return {
            "name": name,
            "title": match["title"] if match else title,
            "date": match["date"] if match else date.today().isoformat(),
            "kind": kind,
        }

    def delete(self, name: str) -> None:
        safe = self.safe_name(name)
        with self.lock:
            self.store.delete(safe)
