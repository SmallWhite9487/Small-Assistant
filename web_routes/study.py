from flask import Blueprint, g, jsonify

from web_services.common import ApiError
from .common import body, grammar, known_item_ids, user_data, words


bp = Blueprint("study", __name__)


@bp.get("/api/profiles")
def api_profiles():
    return jsonify(profile=user_data.profile_for_device(g.device_code), profiles=user_data.profiles())


@bp.post("/api/profiles")
def api_profile_create():
    profile = user_data.create_profile(body().get("name"), g.device_code)
    return jsonify(profile=profile), 201


@bp.post("/api/profiles/select")
def api_profile_select():
    profile = user_data.select_profile(body().get("name"), g.device_code)
    return jsonify(profile=profile)


@bp.get("/api/weights")
def api_weights():
    ids = {word["id"] for word in words.all()}
    return jsonify(weights=user_data.weights(g.device_code, ids), device=g.device_code)


@bp.put("/api/weights/<word_id>")
def api_weight_set(word_id: str):
    if word_id not in known_item_ids():
        raise ApiError("Unknown word.", 404)
    value = user_data.set_weight(g.device_code, word_id, body().get("weight"))
    return jsonify(id=word_id, weight=value)


@bp.delete("/api/weights")
def api_weights_reset():
    user_data.reset(g.device_code)
    return jsonify(ok=True)


@bp.get("/api/study/stats")
def api_study_stats():
    items = words.all()
    return jsonify(user_data.statistics(g.device_code, {item["id"] for item in items}))


@bp.post("/api/study/<word_id>/grade")
def api_study_grade(word_id: str):
    if word_id not in known_item_ids():
        raise ApiError("Unknown word.", 404)
    data = body()
    progress = user_data.grade(
        g.device_code,
        word_id,
        data.get("rating"),
        data.get("correct"),
        data.get("duration"),
    )
    return jsonify(progress=progress)
