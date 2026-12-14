from flask import Blueprint, g, jsonify
from .common import visitors


bp = Blueprint("visitors", __name__)


@bp.post("/api/visitors/presence")
def api_presence():
    error = getattr(g, "visitor_error", None)
    if error is not None:
        raise error
    return jsonify(visitors.summary())

@bp.get("/api/health")
def api_health():
    response = jsonify(status="ok")
    response.headers["Access-Control-Allow-Origin"] = "*"
    return response