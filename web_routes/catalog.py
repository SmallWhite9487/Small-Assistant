from datetime import date
from collections import Counter
import unicodedata

from flask import Blueprint, jsonify, request

from modules.ai_service import AIService
from web_services.ai import AIChecker
from web_services.common import ApiError
from .common import body, grammar, words


bp = Blueprint("catalog", __name__)

MEANING_KEYS = {
    "en": "en-us", "dev": "en-us", "zh-TW": "zh-tw", "zh-CN": "zh-cn",
    "ko": "ko", "ja": "jp", "ja-Hani": "jp",
}


def _duplicate_key(item):
    return tuple(unicodedata.normalize("NFKC", item.get(field, "")).strip().lower()
                 for field in ("word", "reading"))


@bp.get("/api/words")
def api_words():
    items = words.all()
    today = request.args.get("today", date.today().isoformat())
    try:
        date.fromisoformat(today)
    except ValueError as error:
        raise ApiError("Invalid date.") from error
    stats = {
        "total": len(items),
        "added_today": sum(1 for item in items if item["added_on"] == today),
        "flagged": sum(1 for item in items if item["check_ai"] == "True"),
    }
    view = request.args.get("view")
    if view not in {None, "ids", "spellings", "page"}:
        raise ApiError("Invalid word view.")
    if view == "ids":
        selected = request.args.get("filter", "all")
        if selected not in {"all", "flagged"}:
            raise ApiError("Invalid word filter.")
        return jsonify(words=[{"id": item["id"]} for item in items
                              if selected == "all" or item["check_ai"] == "True"])
    if view == "spellings":
        return jsonify(words=[{"word": item["word"], "reading": item["reading"]} for item in items])
    if view == "page":
        page = request.args.get("page", "1")
        language = request.args.get("language", "en")
        selected = request.args.get("filter", "all")
        query = request.args.get("query", "").strip().lower()
        tags = request.args.getlist("pos")
        if (not page.isascii() or not page.isdigit() or len(page) > 6 or int(page) < 1
                or language not in MEANING_KEYS or selected not in {"all", "flagged", "duplicates"}
                or len(query) > 500 or len(tags) > 100):
            raise ApiError("Invalid word page request.")
        tags = {tag.strip().lower() for tag in tags}
        duplicates = Counter(_duplicate_key(item) for item in items)
        options = sorted({item.get("part_of_speech", "").strip().lower() for item in items} - {""})

        def matches(item):
            if selected == "flagged" and item["check_ai"] != "True":
                return False
            if selected == "duplicates" and duplicates[_duplicate_key(item)] < 2:
                return False
            if tags and item.get("part_of_speech", "").strip().lower() not in tags:
                return False
            translated = item.get("meanings", {}).get(MEANING_KEYS[language], "")
            if not translated and language in {"en", "dev"}:
                translated = item.get("meaning", "")
            searchable = " ".join(item.get(field, "") for field in ("word", "reading", "meaning"))
            searchable += " " + translated + " " + " ".join(
                item.get(field, "") for field in ("part_of_speech", "jlpt_level", "added_on"))
            return not query or query in searchable.lower()

        filtered = [item for item in items if matches(item)]
        pages = max(1, (len(filtered) + 49) // 50)
        current = min(int(page), pages)
        result = [{**item, "duplicate_count": duplicates[_duplicate_key(item)]}
                  for item in filtered[(current - 1) * 50:current * 50]]
        return jsonify(words=result, stats=stats, filtered_total=len(filtered), page=current,
                       pages=pages, pos_options=options,
                       duplicate_total=sum(count for count in duplicates.values() if count > 1))
    return jsonify(
        words=items,
        stats=stats,
    )


@bp.post("/api/words")
def api_word_create():
    return jsonify(word=words.create(body())), 201


@bp.post("/api/words/related")
def api_words_related():
    added, skipped = words.create_related(body().get("words"))
    return jsonify(words=added, skipped=skipped)


@bp.put("/api/words/<word_id>")
def api_word_update(word_id: str):
    return jsonify(word=words.update(word_id, body()))


@bp.delete("/api/words/<word_id>")
def api_word_delete(word_id: str):
    words.delete(word_id)
    return jsonify(ok=True)


@bp.patch("/api/words/<word_id>/check")
def api_word_check(word_id: str):
    data = body()
    if not isinstance(data.get("check_ai"), bool):
        raise ApiError("check_ai must be true or false.")
    return jsonify(word=words.set_check(word_id, data["check_ai"]))


@bp.post("/api/words/apply")
def api_words_apply():
    changes = body().get("changes")
    return jsonify(words=words.apply_corrections(changes))


@bp.get("/api/grammar")
def api_grammar():
    items = grammar.all()
    today = date.today().isoformat()
    return jsonify(
        items=items,
        stats={
            "total": len(items),
            "added_today": sum(1 for item in items if item["added_on"] == today),
            "flagged": sum(1 for item in items if item["check_ai"] == "True"),
        },
    )


@bp.post("/api/grammar")
def api_grammar_create():
    return jsonify(item=grammar.create(body())), 201


@bp.put("/api/grammar/<item_id>")
def api_grammar_update(item_id: str):
    return jsonify(item=grammar.update(item_id, body()))


@bp.delete("/api/grammar/<item_id>")
def api_grammar_delete(item_id: str):
    grammar.delete(item_id)
    return jsonify(ok=True)


@bp.patch("/api/grammar/<item_id>/check")
def api_grammar_check_flag(item_id: str):
    data = body()
    if not isinstance(data.get("check_ai"), bool):
        raise ApiError("check_ai must be true or false.")
    return jsonify(item=grammar.set_check(item_id, data["check_ai"]))


@bp.post("/api/grammar/apply")
def api_grammar_apply():
    return jsonify(items=grammar.apply_corrections(body().get("changes")))


@bp.post("/api/ai/grammar-check")
def api_ai_grammar_check():
    data = body()
    provider = AIChecker.provider(data)
    ids = data.get("ids")
    if ids is None:
        queued = [item for item in grammar.all() if item["check_ai"] == "True"]
    else:
        if (
            not isinstance(ids, list)
            or not 1 <= len(ids) <= 20
            or not all(isinstance(item_id, str) for item_id in ids)
            or len(set(ids)) != len(ids)
        ):
            raise ApiError("ids must contain between 1 and 20 unique IDs.")
        queued = [item for item in grammar.all() if item["id"] in set(ids)]
        if len(queued) != len(ids):
            raise ApiError("One of the requested grammar points no longer exists.", 409)
    if not queued:
        raise ApiError("No grammar points are marked for checking.")
    queued = queued[:20]
    try:
        suggestions = AIService.grammar_suggestions(
            queued, provider, AIChecker.language_name(data.get("language"))
        )
    except ValueError as error:
        raise ApiError(str(error)) from error
    except OSError as error:
        raise ApiError(f"The AI service could not be reached: {error}", 502) from error
    updated = grammar.save_ai_levels(suggestions, queued)
    return jsonify(suggestions=suggestions, checked=len(suggestions), items=updated)


@bp.post("/api/ai/check")
def api_ai_check():
    data = body()
    provider = AIChecker.provider(data)
    word_ids = data.get("word_ids")
    if word_ids is None:
        queued = words.flagged()
    else:
        if (
            not isinstance(word_ids, list)
            or not word_ids
            or len(word_ids) > AIService.WORD_CHECK_BATCH_SIZE
            or not all(isinstance(word_id, str) for word_id in word_ids)
            or len(set(word_ids)) != len(word_ids)
        ):
            raise ApiError("word_ids must contain between 1 and 50 unique word IDs.")
        requested = set(word_ids)
        queued = [word for word in words.all() if word["id"] in requested]
        if len(queued) != len(requested):
            raise ApiError("One of the requested words no longer exists.", 409)
    if not queued:
        raise ApiError("No words are marked for checking.")
    snapshot = [
        {
            "id": item["id"],
            "word": item["word"],
            "reading": item["reading"],
            "meaning": item["meaning"],
            "part_of_speech": item["part_of_speech"],
            "jlpt_level": item["jlpt_level"],
        }
        for item in queued
    ]
    try:
        suggestions = AIService.word_suggestions(
            snapshot, provider, AIChecker.language_name(data.get("language"))
        )
    except ValueError as error:
        raise ApiError(str(error)) from error
    except OSError as error:
        raise ApiError(f"The AI service could not be reached: {error}", 502) from error

    known = {item["id"] for item in words.all()}
    suggestions = [item for item in suggestions if item["id"] in known]
    updated = words.finish_ai_check(suggestions, snapshot)
    return jsonify(suggestions=suggestions, checked=len(suggestions), words=updated,
                   originals=queued)
