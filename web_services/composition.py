from functools import lru_cache
import re
import unicodedata

from modules.conjugation import conjugate, tokenize
from .common import ApiError


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).casefold()
    return "".join(chr(ord(char) - 0x60) if "ァ" <= char <= "ヶ" else char for char in text)


@lru_cache(maxsize=1024)
def _potential_form(word: str) -> str:
    result = conjugate(word)
    if result is None or _normalize(result[0]) != _normalize(word):
        return ""
    return _normalize(result[1].get("可能形", ""))


def _grammar_used(pattern: str, tokens: list) -> bool:
    parts = [part.strip() for part in re.split(r"[〜~]", _normalize(pattern)) if part.strip()]
    if not parts:
        return False
    sentences = [[]]
    for token in tokens:
        if any(char in token.surface for char in "。！？!?\n"):
            sentences.append([])
        else:
            sentences[-1].append(token)
    for sentence in sentences:
        for field in ("surface", "base_form"):
            pieces = [_normalize(getattr(token, field) if getattr(token, field) != "*" else token.surface) for token in sentence]
            stream = "".join(pieces)
            boundaries = {0}
            position = 0
            for piece in pieces:
                position += len(piece)
                boundaries.add(position)
            position = 0
            for index, part in enumerate(parts):
                position = stream.find(part, position)
                while position != -1 and (position not in boundaries or position + len(part) not in boundaries):
                    position = stream.find(part, position + 1)
                if position == -1:
                    break
                position += len(part) + (1 if index < len(parts) - 1 else 0)
            else:
                return True
    return False


def used_words(data: dict) -> dict:
    text = data.get("text")
    words = data.get("words")
    grammar_points = data.get("grammar_points", [])
    if not isinstance(text, str) or len(text) > 20_000:
        raise ApiError("The composition must be at most 20,000 characters for word detection.")
    if not isinstance(words, list) or len(words) > 50:
        raise ApiError("The drawn words are invalid.")
    if (
        not isinstance(grammar_points, list) or len(grammar_points) > 20
        or not all(isinstance(pattern, str) and pattern.strip() and len(pattern) <= 200 for pattern in grammar_points)
    ):
        raise ApiError("The drawn grammar points are invalid.")
    for item in words:
        if not isinstance(item, dict):
            raise ApiError("The drawn words are invalid.")
        for field in ("word", "reading", "part_of_speech"):
            value = item.get(field, "")
            if not isinstance(value, str) or len(value) > 200 or (field == "word" and not value.strip()):
                raise ApiError("The drawn words are invalid.")

    text = _normalize(text)
    if not text or (not words and not grammar_points):
        result = {"matches": []}
        if "grammar_points" in data:
            result["grammar_matches"] = []
        return result
    tokens = tokenize(text.replace("\n", "。"))
    bases = _normalize("".join(
        token.base_form if token.base_form != "*" else token.surface
        for token in tokens
    ))
    matches = []
    for index, item in enumerate(words):
        candidates = {_normalize(item["word"].strip()), _normalize(item.get("reading", "").strip())}
        tags = re.split(r"[\s,;/|]+", item.get("part_of_speech", "").lower())
        if any(tag in {"v", "verb", "v1", "vi", "vt", "vs"} or tag.startswith("v5") for tag in tags):
            candidates.update(_potential_form(candidate) for candidate in tuple(candidates) if candidate)
        if any(candidate and (candidate in text or candidate in bases) for candidate in candidates):
            matches.append(index)
    result = {"matches": matches}
    if "grammar_points" in data:
        result["grammar_matches"] = [
            index for index, pattern in enumerate(grammar_points) if _grammar_used(pattern, tokens)
        ]
    return result
