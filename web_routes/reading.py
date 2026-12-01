from flask import Blueprint, g, jsonify

from .common import body, service


bp = Blueprint("reading", __name__)
reading = service("reading")


@bp.post("/api/reading/preview")
def api_reading_preview():
    return jsonify(reading.preview(g.device_code, body()))


@bp.post("/api/reading/draw")
def api_reading_draw():
    return jsonify(reading=reading.draw(g.device_code, body())), 201


@bp.get("/api/reading")
def api_reading_list():
    return jsonify(items=reading.list(g.device_code))


@bp.get("/api/reading/<record_id>")
def api_reading_get(record_id: str):
    return jsonify(reading=reading.get(g.device_code, record_id))


@bp.post("/api/reading/<record_id>/article")
def api_reading_article(record_id: str):
    return jsonify(reading=reading.generate(g.device_code, record_id, "article"))


@bp.post("/api/reading/<record_id>/questions")
def api_reading_questions(record_id: str):
    return jsonify(reading=reading.generate(g.device_code, record_id, "questions"))


@bp.put("/api/reading/<record_id>/progress")
def api_reading_progress(record_id: str):
    return jsonify(reading=reading.progress(g.device_code, record_id, body().get("answers")))


@bp.post("/api/reading/<record_id>/submit")
def api_reading_submit(record_id: str):
    return jsonify(reading=reading.progress(g.device_code, record_id, body().get("answers"), submit=True))


@bp.post("/api/reading/<record_id>/retake")
def api_reading_retake(record_id: str):
    return jsonify(reading=reading.retake(g.device_code, record_id))


@bp.delete("/api/reading/<record_id>")
def api_reading_delete(record_id: str):
    reading.delete(g.device_code, record_id)
    return jsonify(ok=True)
