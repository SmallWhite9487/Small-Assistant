from flask import current_app, request
from werkzeug.local import LocalProxy

from web_services.common import ApiError


def service(name):
    return LocalProxy(lambda: current_app.extensions["small_assistant"][name])


words = service("words")
grammar = service("grammar")
notes = service("notes")
user_data = service("user_data")
visitors = service("visitors")


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON object.")
    return data


def known_item_ids():
    return {item["id"] for item in words.all()} | {item["id"] for item in grammar.all()}
