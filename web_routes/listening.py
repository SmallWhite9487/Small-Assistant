from flask import Blueprint, g, jsonify, make_response, request

from web_services.common import ApiError
from .common import body, service

bp = Blueprint("listening", __name__)
listening = service("listening")


@bp.post("/api/listening/preview")
def preview():
    return jsonify(listening.preview(g.device_code, body()))


@bp.post("/api/listening/draw")
def draw():
    return jsonify(listening=listening.draw(g.device_code, body())), 201


@bp.get("/api/listening")
def list_exercises():
    return jsonify(items=listening.list(g.device_code))


@bp.get("/api/listening/<record_id>")
def get_exercise(record_id: str):
    return jsonify(listening=listening.get(g.device_code, record_id))


@bp.post("/api/listening/<record_id>/generate/<stage>")
def generate(record_id: str, stage: str):
    return jsonify(listening=listening.generate(g.device_code, record_id, stage))


@bp.get("/api/listening/<record_id>/audio")
def audio(record_id: str):
    if request.method != "GET":
        raise ApiError("Method not allowed.", 405)
    response = make_response(listening.audio_once(g.device_code, record_id))
    response.mimetype = "audio/mpeg"
    response.headers["Cache-Control"] = "no-store"
    return response


@bp.get("/api/listening/<record_id>/hint")
def hint(record_id: str):
    return jsonify(lines=listening.hint(g.device_code, record_id))


@bp.post("/api/listening/<record_id>/submit")
def submit(record_id: str):
    return jsonify(listening=listening.progress(g.device_code, record_id, body().get("answers"), submit=True))


@bp.post("/api/listening/<record_id>/retake")
def retake(record_id: str):
    return jsonify(listening=listening.retake(g.device_code, record_id))


@bp.delete("/api/listening/<record_id>")
def delete(record_id: str):
    listening.delete(g.device_code, record_id)
    return jsonify(ok=True)
