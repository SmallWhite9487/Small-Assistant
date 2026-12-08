import hashlib
import re
from pathlib import Path

from flask import Blueprint, current_app as app, jsonify, render_template, request
from markdown_it import MarkdownIt

from modules.data_paths import DATA_DIR
from web_services.ai import AIChecker
from web_services.common import ApiError
from web_services.composition import used_words
from web_services.conjugation import ConjugationService
from .common import body, notes, words


LOCALES_DIR = Path(__file__).resolve().parent.parent / "locales"
UPDATE_LOG = DATA_DIR / "Update_Log.md"
UPDATE_MARKDOWN = MarkdownIt("commonmark", {"html": False})
LANGUAGES = {"en", "zh-TW", "zh-CN", "ko", "ja", "ja-Hani", "dev"}
UPDATE_LANGUAGE_LINE = re.compile(
    r"^(?P<prefix> {0,3}(?:>[ \t]? {0,3})*)"
    r"\[(?P<language>zh-TW|zh-CN|ja-Hani|en|ja|ko)\](?=[ \t]|\r?$)[ \t]?"
)
bp = Blueprint("tools", __name__)

SHARED_LOCALE_GROUPS = {
    "visitors", "morse", "site_info", "meta", "app", "aria", "nav", "language", "theme",
    "common", "dialog", "profile", "error", "word", "filter", "listening",
}
PAGE_LOCALE_GROUPS = {
    "login": {"login", "visitors", "error"},
    "shared": set(),
    "home": {"home", "check", "related", "review"},
    "grammar": {"home", "grammar", "check", "related"},
    "grammar_review": {"home", "grammar", "review", "rating"},
    "review": {"home", "review", "rating"},
    "revision": {"revision", "review", "rating", "reading", "stats"},
    "counter_quiz": {"counter_quiz", "mini_tests", "verb_quiz", "revision"},
    "composition": {"home", "ai", "composition", "grammar", "reading"},
    "reading": {"reading", "grammar"},
    "listening": {"listening", "reading", "grammar"},
    "notes": {"notes", "note_ai", "drawing", "reading"},
    "conjugation": {"conjugation", "overview", "review"},
    "conjugation_overview": {"home", "conjugation", "overview", "review", "reading"},
    "stats": {"stats", "rating"},
    "easter_egg_kuchinashi": set(),
}


def locale_revision() -> str:
    digest = hashlib.sha256()
    digest.update(repr((sorted(SHARED_LOCALE_GROUPS), [
        (page, sorted(groups)) for page, groups in sorted(PAGE_LOCALE_GROUPS.items())
    ], "home.translation_missing")).encode("utf-8"))
    for path in sorted(LOCALES_DIR.glob("*.json")):
        digest.update(path.name.encode("utf-8"))
        digest.update(path.read_bytes())
    return digest.hexdigest()[:20]


@bp.get("/easter-eggs/kuchinashi")
def kuchinashi():
    return render_template(
        "easter_egg/easter_egg_kuchinashi.html",
        page="easter_egg_kuchinashi",
        page_title="クチナシの木が朽ちる前に",
    )


@bp.get("/api/update-log")
def api_update_log():
    language = request.args.get("language")
    if language is not None and language not in LANGUAGES:
        raise ApiError("Unsupported language.", 400)
    try:
        markdown = UPDATE_LOG.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        raise ApiError("Could not load the update log.", 500) from error
    if language is not None:
        markdown = _filter_update_languages(markdown, "en" if language == "dev" else language)
    return jsonify(html=UPDATE_MARKDOWN.render(markdown))


def _filter_update_languages(markdown: str, language: str) -> str:
    protected = set()
    for token in UPDATE_MARKDOWN.parse(markdown):
        if token.type in {"fence", "code_block"} and token.map is not None:
            protected.update(range(*token.map))
    lines = []
    for index, line in enumerate(markdown.splitlines(keepends=True)):
        match = UPDATE_LANGUAGE_LINE.match(line) if index not in protected else None
        if match is None:
            lines.append(line)
        elif match.group("language") == language:
            lines.append(match.group("prefix") + line[match.end():])
    return "".join(lines)


def _locale_translations(data: object, dev: bool, prefix: str = "") -> dict[str, object]:
    if not isinstance(data, dict) or not data:
        raise ApiError("Language resources are invalid.", 500)
    result: dict[str, object] = {}
    for key, value in data.items():
        if not isinstance(key, str) or not key or "." in key or not isinstance(value, (str, dict)):
            raise ApiError("Language resources are invalid.", 500)
        path = f"{prefix}.{key}" if prefix else key
        result[key] = (_locale_translations(value, dev, path) if isinstance(value, dict)
                       else path if dev else value)
    return result


@bp.get("/api/locales/<language>")
def api_locale(language: str):
    if language not in LANGUAGES:
        raise ApiError("Unsupported language.", 404)
    resource = "en" if language == "dev" else language
    try:
        with (LOCALES_DIR / f"{resource}.json").open(encoding="utf-8") as file:
            data = app.json.loads(file.read())
    except (OSError, ValueError) as error:
        raise ApiError(f"Could not load language resources: {error}", 500) from error
    translations = _locale_translations(data, language == "dev")
    page = request.args.get("page")
    if page is not None:
        if page not in PAGE_LOCALE_GROUPS:
            raise ApiError("Unknown language resource page.", 400)
        if page == "login":
            translations = {key: value for key, value in translations.items()
                            if key in PAGE_LOCALE_GROUPS[page]}
        else:
            groups = SHARED_LOCALE_GROUPS | PAGE_LOCALE_GROUPS[page]
            home = translations.get("home")
            if not isinstance(home, dict) or not isinstance(home.get("translation_missing"), str):
                raise ApiError("Language resources are invalid.", 500)
            shared_home = home["translation_missing"]
            translations = {key: value for key, value in translations.items() if key in groups}
            if "home" not in translations:
                translations["home"] = {"translation_missing": shared_home}
    return jsonify(translations=translations)


@bp.post("/api/ai/composition")
def api_ai_composition():
    return jsonify(AIChecker.composition(body()))


@bp.post("/api/composition/used-words")
def api_composition_used_words():
    return jsonify(used_words(body()))

@bp.post("/api/ai/note")
def api_ai_note():
    return jsonify(AIChecker.note_writing(body()))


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


@bp.get("/api/conjugation/quiz")
def api_conjugation_quiz():
    return jsonify(ConjugationService.quiz_items(words.all()))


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
