from pathlib import Path

from flask import Blueprint, current_app as app, jsonify, request

from web_services.ai import AIChecker
from web_services.common import ApiError
from web_services.composition import used_words
from web_services.conjugation import ConjugationService
from web_services.translation import MachineTranslationService
from .common import body, notes, words


LOCALES_DIR = Path(__file__).resolve().parent.parent / "locales"
bp = Blueprint("tools", __name__)


@bp.get("/api/locales/<language>")
def api_locale(language: str):
    if language == "dev":
        with (LOCALES_DIR / "en.json").open(encoding="utf-8") as file:
            return jsonify(translations={key: key for key in app.json.loads(file.read())})
    if language not in {"en", "zh-TW", "zh-CN", "ko", "ja"}:
        raise ApiError("Unsupported language.", 404)
    try:
        with (LOCALES_DIR / f"{language}.json").open(encoding="utf-8") as file:
            data = app.json.loads(file.read())
    except (OSError, ValueError) as error:
        raise ApiError(f"Could not load language resources: {error}", 500) from error
    if not isinstance(data, dict) or not all(isinstance(key, str) and isinstance(value, str) for key, value in data.items()):
        raise ApiError("Language resources are invalid.", 500)
    return jsonify(translations=data)


@bp.post("/api/ai/composition")
def api_ai_composition():
    return jsonify(AIChecker.composition(body()))


@bp.post("/api/composition/used-words")
def api_composition_used_words():
    return jsonify(used_words(body()))

@bp.post("/api/ai/note")
def api_ai_note():
    return jsonify(AIChecker.note_writing(body()))


@bp.post("/api/translate/meaning")
def api_translate_meaning():
    data = body()
    return jsonify(translation=MachineTranslationService.meaning(data.get("meaning"), data.get("language")))


@bp.get("/api/conjugation")
def api_conjugation():
    text = request.args.get("text", "")
    if not isinstance(text, str):
        raise ApiError("Text must be a string.")
    if len(text) > 100:
        raise ApiError("That input is too long.")
    mode = 1 if request.args.get("mode") in {"1", "adjective", "noun"} else 0
    return jsonify(ConjugationService.payload(text, mode))


@bp.get("/api/conjugation/overview")
def api_conjugation_overview():
    mode = request.args.get("mode", "verb")
    query = request.args.get("query", "")
    page = request.args.get("page", "1")
    if mode not in {"verb", "adjective"}:
        raise ApiError("Unknown word type.")
    if len(query) > 200:
        raise ApiError("That search is too long.")
    if not page.isascii() or not page.isdigit() or len(page) > 6 or int(page) < 1:
        raise ApiError("Invalid page number.")
    return jsonify(ConjugationService.overview(words.all(), mode, query, int(page)))


@bp.get("/api/notes")
def api_notes():
    return jsonify(notes=notes.list())


@bp.get("/api/notes/<path:name>")
def api_note_read(name: str):
    return jsonify(note=notes.read(name))


@bp.post("/api/notes")
def api_note_save():
    return jsonify(note=notes.save(body()))


@bp.delete("/api/notes/<path:name>")
def api_note_delete(name: str):
    notes.delete(name)
    return jsonify(ok=True)
