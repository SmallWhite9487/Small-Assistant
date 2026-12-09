import json
import logging
import os
import re
import time
from urllib.request import Request, urlopen

from .prompts import load_prompt
from .word_types import PARTS_OF_SPEECH, validated_part_of_speech

log = logging.getLogger("small_assistant")


class AIServiceError(Exception):
    """The AI provider rejected or could not serve the request."""

    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


RELATED_WORD_FIELDS = ("word", "reading", "meaning", "part_of_speech", "jlpt_level", "reason")
RELATED_WORD_SCHEMA = {
    "type": "array",
    "maxItems": 5,
    "items": {
        "type": "object",
        "properties": {
            **{key: {"type": "string"} for key in RELATED_WORD_FIELDS},
            "part_of_speech": {"type": "string", "enum": list(PARTS_OF_SPEECH)},
        },
        "required": list(RELATED_WORD_FIELDS),
        "additionalProperties": False,
    },
}

MEANING_KEYS = ("zh-tw", "zh-cn", "en-us", "ko", "jp")
MEANINGS_SCHEMA = {
    "type": "object",
    "properties": {key: {"type": "string"} for key in MEANING_KEYS},
    "required": list(MEANING_KEYS),
    "additionalProperties": False,
}


def _meanings(value: object, limit: int = 500) -> dict[str, str]:
    keys = MEANING_KEYS
    if not isinstance(value, dict) or set(value) != set(keys) or any(
        not isinstance(value[key], str) or len(value[key].strip()) > limit for key in keys
    ):
        raise ValueError("The AI returned invalid multilingual meanings.")
    return {key: value[key].strip() for key in keys}


def _related_words(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list) or len(value) > 5:
        raise ValueError("The AI returned an invalid related-word list.")
    limits = {"word": 200, "reading": 200, "meaning": 500, "part_of_speech": 40,
              "jlpt_level": 2, "reason": 500}
    result = []
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("The AI returned an invalid related word.")
        if any(not isinstance(item.get(key), str) or len(item[key].strip()) > limit
               for key, limit in limits.items()):
            raise ValueError("The AI returned invalid related-word text.")
        word = {key: item[key].strip() for key in RELATED_WORD_FIELDS}
        if any(not word[key] for key in ("word", "reading", "meaning", "part_of_speech", "reason")):
            raise ValueError("The AI returned an incomplete related word.")
        if word["jlpt_level"] not in {"", "N5", "N4", "N3", "N2", "N1"}:
            raise ValueError("The AI returned an invalid JLPT level for a related word.")
        word["part_of_speech"] = validated_part_of_speech(word["part_of_speech"])
        result.append(word)
    return result


class AIService:
    """AI provider access and feature-specific response handling."""

    WORD_CHECK_BATCH_SIZE = 50

    @classmethod
    def write_note(
        cls, title: str, filename: str, content: str, instruction: str, provider: str
    ) -> dict[str, str]:
        prompt = json.dumps(
            {"title": title, "filename": filename, "content": content, "instruction": instruction},
            ensure_ascii=False,
        )
        system_instruction = load_prompt("note_writing")
        schema = {
            "type": "object",
            "properties": {"mode": {"type": "string", "enum": ["append", "rewrite"]}, "text": {"type": "string"}},
            "required": ["mode", "text"],
            "additionalProperties": False,
        }
        response = cls.generate_response(prompt, system_instruction, provider, json_mode=True, json_format=schema)
        try:
            result = json.loads(response)
        except (ValueError, TypeError) as error:
            raise ValueError("The AI returned an invalid note response. Please try again.") from error
        if not isinstance(result, dict) or result.get("mode") not in ("append", "rewrite"):
            raise ValueError("The AI returned an invalid note response. Please try again.")
        text = result.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("The AI returned an empty response. Please try again.")
        if len(text) > 500_000:
            raise ValueError("The AI response is too long to use.")
        return {"mode": result["mode"], "text": text.strip()}

    @staticmethod
    def generate_response(
        prompt: str,
        system_instruction: str,
        provider: str,
        json_mode: bool = False,
        json_format: dict[str, object] | None = None,
    ) -> str:
        if provider == "local":
            ollama_base_url = os.getenv(
                "OLLAMA_BASE_URL", "http://localhost:11434"
            ).strip().rstrip("/")
            ollama_model = os.getenv("OLLAMA_MODEL", "gemma4:12b").strip()
            try:
                with urlopen(f"{ollama_base_url}/api/tags", timeout=3) as response:
                    installed_models = json.load(response).get("models", [])
                matching_model = next(
                    (
                        model.get("name") or model.get("model")
                        for model in installed_models
                        if (model.get("name") or model.get("model", "")).casefold()
                        == ollama_model.casefold()
                    ),
                    None,
                )
            except (OSError, ValueError, TypeError):
                matching_model = None

            if not matching_model:
                raise ValueError(
                    f"Ollama model {ollama_model!r} was not found at "
                    f"{ollama_base_url}. Start Ollama or set OLLAMA_MODEL in .env."
                )

            payload = {
                "model": matching_model,
                "stream": False,
                "messages": [
                    {"role": "system", "content": system_instruction},
                    {"role": "user", "content": prompt},
                ],
                "options": {"temperature": 0.2},
            }
            if json_mode:
                payload["format"] = json_format or {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "word": {"type": "string"},
                            "reading": {"type": "string"},
                            "meaning": {"type": "string"},
                            "part_of_speech": {"type": "string", "enum": ["", *PARTS_OF_SPEECH]},
                            "reason": {"type": "string"},
                        },
                        "required": [
                            "id",
                            "word",
                            "reading",
                            "meaning",
                            "part_of_speech",
                            "reason",
                        ],
                        "additionalProperties": False,
                    },
                }
            request = Request(
                f"{ollama_base_url}/api/chat",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(request, timeout=180) as response:
                result = json.load(response)
            feedback = result.get("message", {}).get("content", "").strip()
            if not feedback:
                raise ValueError("The local AI returned an empty response. Please try again.")
            return feedback
        if provider != "online":
            raise ValueError(f"Unknown AI service: {provider}")

        try:
            from google import genai
            from google.genai import errors as genai_errors
            from google.genai import types
        except ImportError as error:
            raise AIServiceError(
                "Online AI needs google-genai. Install the AI requirements.", 503
            ) from error

        api_key = os.getenv("GEMINI_API_KEY", "").strip() or os.getenv(
            "OPENAI_API_KEY", ""
        ).strip()
        if not api_key:
            raise ValueError(
                "Add your API key to GEMINI_API_KEY in .env to use the Online API."
            )

        base_url = os.getenv("GEMINI_BASE_URL", "").strip()
        model = os.getenv("GEMINI_MODEL", "").strip() or os.getenv(
            "OPENAI_MODEL", "gemini-3.8-flash"
        ).strip()
        if not model:
            raise ValueError("Set a model name in the GEMINI_MODEL setting in .env.")

        if base_url:
            client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(base_url=base_url),
            )
        else:
            client = genai.Client(api_key=api_key)
        config = {
            "system_instruction": system_instruction,
            "temperature": 0.2,
        }
        if json_mode:
            config["response_mime_type"] = "application/json"
        fallbacks = os.getenv("GEMINI_FALLBACK_MODELS", "gemini-3.8-flash,gemini-3.5-flash-lite")
        models = [model]
        for name in fallbacks.split(","):
            name = name.strip()
            if name and name not in models:
                models.append(name)
        response = None
        last_error: genai_errors.APIError | None = None
        busy = False
        for index, name in enumerate(models):
            for attempt in range(2):
                try:
                    response = client.models.generate_content(
                        model=name,
                        contents=prompt,
                        config=config,
                    )
                    break
                except genai_errors.APIError as error:
                    last_error = error
                    code = getattr(error, "code", None)
                    busy = busy or code in {429, 500, 502, 503, 504}
                    log.warning(
                        "AI request failed (model %s, HTTP %s, attempt %d/2): %s",
                        name, code, attempt + 1, error,
                    )
                    if code in {401, 403}:
                        raise AIServiceError(
                            "The AI service rejected the API key. Check GEMINI_API_KEY in .env.",
                            502,
                        ) from error
                    if code in {429, 500, 502, 503, 504} and attempt == 0 and index == len(models) - 1:
                        time.sleep(2)
                        continue
                    break
            if response is not None:
                if index:
                    log.warning("AI fell back from %s to %s", model, name)
                break
        if response is None:
            code = getattr(last_error, "code", None)
            message = (
                "The AI service is busy right now. Please try again in a moment."
                if busy
                else f"The AI service returned an error (HTTP {code}). Check GEMINI_MODEL and GEMINI_FALLBACK_MODELS in .env."
            )
            raise AIServiceError(message, 503 if busy else 502) from last_error
        if not response.text:
            raise ValueError("The AI returned an empty response. Please try again.")
        return response.text.strip()

    @classmethod
    def composition_feedback(
        cls,
        words: list[str],
        text: str,
        provider: str,
        language: str = "English",
        grammar_points: list[dict[str, str]] | None = None,
        level: str = "N5",
        level_range: list[str] | None = None,
        title: str = "",
    ) -> dict:
        schema: dict[str, object] = {
            "type": "object",
            "properties": {
                "corrected": {"type": "string"},
                "evaluation": {"type": "string"},
                "corrections": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "original": {"type": "string"},
                            "revised": {"type": "string"},
                            "explanation": {"type": "string"},
                        },
                        "required": ["original", "revised", "explanation"],
                        "additionalProperties": False,
                    },
                },
                "unused_words": {"type": "array", "items": {"type": "string"}},
                "unused_grammar": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["corrected", "evaluation", "corrections", "unused_words", "unused_grammar"],
            "additionalProperties": False,
        }
        prompt = json.dumps(
            {
                "evaluation_language": language,
                "jlpt_level": level,
                "jlpt_level_range": level_range,
                "title": title,
                "required_words": words,
                "required_grammar_points": grammar_points or [],
                "composition": text,
            },
            ensure_ascii=False,
        )
        system_instruction = load_prompt("composition_feedback", language=language)
        response = cls.generate_response(
            prompt, system_instruction, provider, json_mode=True, json_format=schema
        )
        try:
            result = json.loads(response)
        except json.JSONDecodeError as error:
            raise ValueError("The AI returned invalid data. Please try again.") from error
        if (
            not isinstance(result, dict)
            or not isinstance(result.get("corrected"), str) or not result["corrected"].strip()
            or not isinstance(result.get("evaluation"), str) or not result["evaluation"].strip()
            or not isinstance(result.get("corrections"), list)
            or not all(
                isinstance(item, dict)
                and all(isinstance(item.get(key), str) and item[key].strip()
                        for key in ("original", "revised", "explanation"))
                for item in result["corrections"]
            )
            or any(
                not isinstance(result.get(key), list)
                or not all(isinstance(item, str) and item.strip() for item in result[key])
                for key in ("unused_words", "unused_grammar")
            )
        ):
            raise ValueError("The AI returned an incomplete result. Please try again.")
        if (
            any(item not in words for item in result["unused_words"])
            or any(item not in {point["pattern"] for point in grammar_points or []}
                   for item in result["unused_grammar"])
        ):
            raise ValueError("The AI returned unknown challenge items. Please try again.")
        marked = re.findall(r"\{<([\s\S]*?)>\}\[<([\s\S]*?)>\]", result["corrected"])
        if marked and len(marked) != len(result["corrections"]):
            raise ValueError("The AI returned mismatched correction markers. Please try again.")
        return {key: result[key] for key in ("corrected", "evaluation", "corrections", "unused_words", "unused_grammar")}

    @classmethod
    def word_suggestions(
        cls, words: list[dict[str, str]], provider: str, language: str = "English"
    ) -> list[dict[str, object]]:
        original_by_id = {word["id"]: word for word in words}
        prompt = json.dumps(
            [
                {
                    "id": word["id"],
                    "word": word["word"],
                    "reading": word["reading"],
                    "meaning": word["meaning"],
                    "part_of_speech": word.get("part_of_speech", ""),
                    "jlpt_level": word.get("jlpt_level", ""),
                }
                for word in words
            ],
            ensure_ascii=False,
        )
        system_instruction = load_prompt(
            "word_check", language=language,
            meanings_instruction=load_prompt("meanings"),
            related_words_instruction=load_prompt(
                "related_words", part_of_speech_instruction=load_prompt(
                    "part_of_speech", allowed_parts_of_speech=", ".join(PARTS_OF_SPEECH)
                )
            ),
        )
        schema: dict[str, object] = {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "word": {"type": "string"},
                    "reading": {"type": "string"},
                    "meaning": {"type": "string"},
                    "part_of_speech": {"type": "string", "enum": ["", *PARTS_OF_SPEECH]},
                    "jlpt_level": {"type": "string", "enum": ["", "N5", "N4", "N3", "N2", "N1"]},
                    "reason": {"type": "string"},
                    "related_words": RELATED_WORD_SCHEMA,
                    "meanings": MEANINGS_SCHEMA,
                },
                "required": [
                    "id",
                    "word",
                    "reading",
                    "meaning",
                    "part_of_speech",
                    "jlpt_level",
                    "reason",
                    "related_words",
                    "meanings",
                ],
                "additionalProperties": False,
            },
        }
        response = cls.generate_response(
            prompt,
            system_instruction,
            provider,
            json_mode=True,
            json_format=schema,
        )
        try:
            suggestions = json.loads(response)
        except json.JSONDecodeError as error:
            raise ValueError("The AI returned invalid word-check data. Please try again.") from error
        if isinstance(suggestions, dict) and len(words) == 1:
            suggestions = [suggestions]
        if not isinstance(suggestions, list):
            raise ValueError("The AI returned an invalid word-check list. Please try again.")

        parsed_by_id: dict[str, dict[str, object]] = {}
        for suggestion in suggestions:
            if not isinstance(suggestion, dict):
                raise ValueError("The AI returned an invalid word-check item.")
            word_id = suggestion.get("id")
            if word_id not in original_by_id or word_id in parsed_by_id:
                raise ValueError("The AI returned mismatched word-check results.")
            original = original_by_id[word_id]
            parsed_by_id[word_id] = {
                key: suggestion.get(key, original.get(key, ""))
                for key in ("word", "reading", "meaning", "part_of_speech", "jlpt_level")
            } | {"id": word_id, "reason": suggestion.get("reason", "")}
            if any(not isinstance(value, str) for value in parsed_by_id[word_id].values()):
                raise ValueError("The AI returned invalid text in a word-check result.")
            parsed_by_id[word_id]["part_of_speech"] = validated_part_of_speech(
                parsed_by_id[word_id]["part_of_speech"]
            )
            if not parsed_by_id[word_id]["jlpt_level"]:
                parsed_by_id[word_id]["jlpt_level"] = original.get("jlpt_level", "")
            if parsed_by_id[word_id]["jlpt_level"] not in {"", "N5", "N4", "N3", "N2", "N1"}:
                raise ValueError("The AI returned an invalid JLPT level.")
            parsed_by_id[word_id]["related_words"] = _related_words(suggestion.get("related_words"))
            parsed_by_id[word_id]["meanings"] = _meanings(suggestion.get("meanings"))

        if parsed_by_id.keys() != original_by_id.keys():
            raise ValueError("The AI did not return a result for every selected word.")
        return [parsed_by_id[word["id"]] for word in words]

    @classmethod
    def grammar_suggestions(
        cls, items: list[dict[str, str]], provider: str, language: str = "English"
    ) -> list[dict[str, object]]:
        keys = ("pattern", "connection", "meaning", "example", "category", "jlpt_level")
        original_by_id = {item["id"]: item for item in items}
        prompt = json.dumps(
            [{"id": item["id"], **{key: item.get(key, "") for key in keys}} for item in items],
            ensure_ascii=False,
        )
        system_instruction = load_prompt(
            "grammar_check", language=language,
            meanings_instruction=load_prompt("meanings"),
            related_words_instruction=load_prompt(
                "related_words", part_of_speech_instruction=load_prompt(
                    "part_of_speech", allowed_parts_of_speech=", ".join(PARTS_OF_SPEECH)
                )
            ),
        )
        string = {"type": "string"}
        schema: dict[str, object] = {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {**{key: string for key in ("id", *keys, "reason")},
                               "related_words": RELATED_WORD_SCHEMA, "meanings": MEANINGS_SCHEMA},
                "required": ["id", *keys, "reason", "related_words", "meanings"],
                "additionalProperties": False,
            },
        }
        response = cls.generate_response(
            prompt, system_instruction, provider, json_mode=True, json_format=schema
        )
        try:
            suggestions = json.loads(response)
        except json.JSONDecodeError as error:
            raise ValueError("The AI returned invalid grammar-check data. Please try again.") from error
        if isinstance(suggestions, dict) and len(items) == 1:
            suggestions = [suggestions]
        if not isinstance(suggestions, list):
            raise ValueError("The AI returned an invalid grammar-check list. Please try again.")
        parsed: dict[str, dict[str, object]] = {}
        for suggestion in suggestions:
            if not isinstance(suggestion, dict):
                raise ValueError("The AI returned an invalid grammar-check item.")
            item_id = suggestion.get("id")
            if item_id not in original_by_id or item_id in parsed:
                raise ValueError("The AI returned mismatched grammar-check results.")
            original = original_by_id[item_id]
            result = {key: suggestion.get(key, original.get(key, "")) for key in keys}
            result |= {"id": item_id, "reason": suggestion.get("reason", "")}
            if any(not isinstance(value, str) for value in result.values()):
                raise ValueError("The AI returned invalid text in a grammar-check result.")
            if not result["jlpt_level"]:
                result["jlpt_level"] = original.get("jlpt_level", "")
            if result["jlpt_level"] not in {"", "N5", "N4", "N3", "N2", "N1"}:
                raise ValueError("The AI returned an invalid JLPT level.")
            result["related_words"] = _related_words(suggestion.get("related_words"))
            result["meanings"] = _meanings(suggestion.get("meanings"), 1000)
            parsed[item_id] = result
        if parsed.keys() != original_by_id.keys():
            raise ValueError("The AI did not return a result for every selected item.")
        return [parsed[item["id"]] for item in items]

    @classmethod
    def word_suggestions_batched(
        cls, words: list[dict[str, str]], provider: str
    ) -> list[dict[str, object]]:
        suggestions: list[dict[str, object]] = []
        for start in range(0, len(words), cls.WORD_CHECK_BATCH_SIZE):
            suggestions.extend(
                cls.word_suggestions(
                    words[start : start + cls.WORD_CHECK_BATCH_SIZE], provider
                )
            )
        return suggestions
