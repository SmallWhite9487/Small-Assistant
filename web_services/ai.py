from __future__ import annotations

from modules.ai_service import AIService
from .common import ApiError


class AIChecker:
    """Thin wrapper that turns module errors into ApiError messages."""

    COMPOSITION_LANGUAGES = {
        "en": "English",
        "zh-TW": "Traditional Chinese (繁體中文)",
        "zh-CN": "Simplified Chinese (简体中文)",
        "ko": "Korean (한국어)",
        "ja": "Japanese (日本語)",
        "dev": "English",
    }

    @classmethod
    def language_name(cls, code: object) -> str:
        if not isinstance(code, str) or code not in cls.COMPOSITION_LANGUAGES:
            return "English"
        return cls.COMPOSITION_LANGUAGES[code]

    @staticmethod
    def provider(data: dict) -> str:
        provider = data.get("provider", "local")
        if not isinstance(provider, str) or provider not in {"local", "online"}:
            raise ApiError("Unknown AI service.")
        return provider

    @classmethod
    def note_writing(cls, data: dict) -> dict[str, str]:
        title, filename, content, instruction = (data.get(key, "") for key in ("title", "filename", "content", "instruction"))
        for value, name, limit in (
            (title, "title", 120), (filename, "filename", 255),
            (content, "content", 500_000), (instruction, "instruction", 4000),
        ):
            if not isinstance(value, str) or len(value) > limit:
                raise ApiError(f"Invalid note {name}.")
        if not instruction.strip():
            raise ApiError("Enter an instruction for the AI.")
        provider = cls.provider(data)
        try:
            return AIService.write_note(title, filename, content, instruction.strip(), provider)
        except ValueError as error:
            raise ApiError(str(error), 502) from error
        except OSError as error:
            raise ApiError(f"The AI service could not be reached: {error}", 502) from error

    @classmethod
    def composition(cls, data: dict) -> dict[str, str]:
        words = data.get("words")
        grammar_points = data.get("grammar_points", [])
        text = data.get("text")
        if not isinstance(words, list) or not words or not all(isinstance(w, str) for w in words):
            raise ApiError("Draw some words before submitting.")
        if (
            not isinstance(grammar_points, list)
            or len(grammar_points) > 5
            or not all(
                isinstance(item, dict)
                and isinstance(item.get("pattern"), str)
                and item["pattern"].strip()
                and all(
                    isinstance(item.get(field, ""), str)
                    for field in ("connection", "meaning")
                )
                for item in grammar_points
            )
        ):
            raise ApiError("The drawn grammar points are invalid.")
        expected_grammar_count = {5: 3, 10: 5}.get(len(words))
        if grammar_points and (
            expected_grammar_count is None
            or len(grammar_points) != expected_grammar_count
        ):
            raise ApiError("The number of drawn grammar points does not match the word count.")
        if not isinstance(text, str) or not text.strip():
            raise ApiError("Write something first.")
        provider = cls.provider(data)
        language_code = data.get("language")
        if not isinstance(language_code, str):
            raise ApiError("Unsupported feedback language.")
        language = cls.COMPOSITION_LANGUAGES.get(language_code)
        if language is None:
            raise ApiError("Unsupported feedback language.")
        try:
            return AIService.composition_feedback(
                [w.strip() for w in words],
                text.strip(),
                provider,
                language,
                grammar_points=grammar_points,
            )
        except ValueError as error:
            raise ApiError(str(error)) from error
        except OSError as error:
            raise ApiError(f"The AI service could not be reached: {error}", 502) from error
