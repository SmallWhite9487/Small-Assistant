from datetime import date

from flask import Blueprint, jsonify

from modules.ai_service import AIService
from web_services.ai import AIChecker
from web_services.common import ApiError
from .common import body, grammar, words


bp = Blueprint("catalog", __name__)


@bp.get("/api/words")
def api_words():
    items = words.all()
    today = date.today().isoformat()
    return jsonify(
        words=items,
        stats={
            "total": len(items),
            "added_today": sum(1 for item in items if item["added_on"] == today),
            "flagged": sum(1 for item in items if item["check_ai"] == "True"),
        },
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
    return jsonify(suggestions=suggestions, checked=len(suggestions), words=updated)
