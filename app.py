"""Flask front end for Small-Assistant.

Run with ``python app.py`` or ``flask --app app run --debug``.
"""

from __future__ import annotations

import hashlib
import gzip
import hmac
import ipaddress
import logging
import os
import re
import secrets
import sys
import threading
import time
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv
from flask import Flask, abort, current_app, g, jsonify, redirect, render_template, request, session, url_for
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from modules.ai_service import AIService, AIServiceError
from modules.data_paths import migrate_data
from modules.random_number import collect_sources, float_from_sources, integer_from_sources, validate_bounds
from modules.storage import VocabularyDataError
from web_routes.catalog import bp as catalog_bp
from web_routes.common import body
from web_routes.study import bp as study_bp
from web_routes.tools import bp as tools_bp
from web_routes.tools import locale_revision
from web_routes.reading import bp as reading_bp
from web_routes.listening import bp as listening_bp
from web_routes.visitors import bp as visitors_bp
from web_services.common import ApiError
from web_services.grammar import GrammarService
from web_services.notes import NoteService
from web_services.reading import ReadingService
from web_services.listening import ListeningService
from web_services.study import UserDataService
from web_services.vocabulary import WordService
from web_services.visitors import VisitorService

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
HASH_PATTERN = re.compile(r"[0-9a-f]{64}")
MAX_FAILURES = 5
LOCKOUT_SECONDS = 300
failed_logins: dict[str, list[float]] = {}


PAGES = {
    "/": ("home", "Your words"),
    "/review": ("review", "Review"),
    "/revision": ("revision", "Revision"),
    "/counter-quiz": ("counter_quiz", "Mini tests"),
    "/stats": ("stats", "Statistics"),
    "/notes": ("notes", "Notes"),
    "/composition": ("composition", "Composition"),
    "/reading": ("reading", "Reading"),
    "/listening": ("listening", "Listening"),
    "/conjugation": ("conjugation", "Conjugation"),
    "/conjugation-overview": ("conjugation_overview", "Conjugation overview"),
    "/grammar": ("grammar", "Grammar"),
    "/grammar/review": ("grammar_review", "Grammar review"),
}


class CloudflareRealIP:
    """Use Cloudflare's CF-Connecting-IP when the request really came through
    a local cloudflared tunnel.

    cloudflared connects from the same machine, so the socket peer is loopback.
    Cloudflare overwrites the header on the public side, so visitors cannot
    spoof it; the loopback check stops other remote peers from doing so.
    """

    HEADERS = ("HTTP_CF_CONNECTING_IP", "HTTP_TRUE_CLIENT_IP")

    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        try:
            peer = ipaddress.ip_address(environ.get("REMOTE_ADDR", ""))
        except ValueError:
            peer = None
        if peer is not None and peer.is_loopback:
            for key in self.HEADERS:
                try:
                    real = ipaddress.ip_address(environ.get(key, "").strip())
                except ValueError:
                    continue
                environ["werkzeug.proxy_fix.orig"] = {"REMOTE_ADDR": environ["REMOTE_ADDR"]}
                environ["REMOTE_ADDR"] = str(real)
                break
        return self.wsgi_app(environ, start_response)


class RequestLogCoalescer:
    def __init__(self, logger: logging.Logger, idle_seconds: float = 0.75) -> None:
        self.logger = logger
        self.idle_seconds = idle_seconds
        self.lock = threading.Lock()
        self.message = ""
        self.count = 0
        self.timer: threading.Timer | None = None

    def record(self, message: str) -> None:
        with self.lock:
            if self.message and self.message != message:
                self._flush_locked()
            self.message = message
            self.count += 1
            if self.timer:
                self.timer.cancel()
            self.timer = threading.Timer(self.idle_seconds, self.flush)
            self.timer.daemon = True
            self.timer.start()

    def flush(self) -> None:
        with self.lock:
            self._flush_locked()

    def _flush_locked(self) -> None:
        if not self.message:
            return
        suffix = f" x{self.count}" if self.count > 1 else ""
        self.logger.info("%s%s", self.message, suffix)
        self.message = ""
        self.count = 0
        self.timer = None


def access_hash() -> str:
    """SHA-256 hex digest of the access key, read from WEB_ACCESS_KEY_SHA256 in .env."""
    return os.getenv("WEB_ACCESS_KEY_SHA256", "").strip().lower()


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def locked_out(client: str) -> int:
    """Seconds left on a lockout for this client, or 0."""
    now = time.time()
    recent = [t for t in failed_logins.get(client, []) if now - t < LOCKOUT_SECONDS]
    failed_logins[client] = recent
    if len(recent) >= MAX_FAILURES:
        return int(LOCKOUT_SECONDS - (now - recent[0])) + 1
    return 0


def csrf_token() -> str:
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return session["csrf"]


def require_access():
    if request.endpoint == "visitors.api_health":
        return None
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("Origin")
        if origin and urlsplit(origin).netloc != request.host:
            abort(403)
    if not HASH_PATTERN.fullmatch(access_hash()):
        if request.path.startswith("/api/"):
            return jsonify(error="Access key is not configured."), 503
        return (
            "Access key is not configured. Run `python3 app.py --set-key` "
            "and restart the server.",
            503,
        )
    public_login_locale = (request.endpoint == "tools.api_locale"
                           and request.method in {"GET", "HEAD"}
                           and request.args.get("page") == "login")
    if request.endpoint in {"login", "static", "visitors.api_presence"} or public_login_locale:
        return None
    if session.get("authenticated"):
        profile_bootstrap = {
            "study.api_profiles", "study.api_profile_create", "study.api_profile_select",
            "tools.api_locale", "tools.api_update_log",
        }
        if (
            request.path.startswith("/api/")
            and request.endpoint not in profile_bootstrap
            and not current_app.extensions["small_assistant"]["user_data"].profile_for_device(g.device_code)
        ):
            return jsonify(error="Choose or create a learning profile first."), 403
        return None
    if request.path.startswith("/api/"):
        return jsonify(error="Please sign in first."), 401
    return redirect(url_for("login", next=request.full_path.rstrip("?")))


def login():
    error = ""
    error_key = ""
    wait_minutes = 0
    next_url = request.values.get("next", "/")
    if not next_url.startswith("/") or next_url.startswith("//") or "\\" in next_url:
        next_url = "/"
    if request.method == "POST":
        client = request.remote_addr or "unknown"
        wait = locked_out(client)
        token_ok = hmac.compare_digest(request.form.get("csrf", ""), session.get("csrf", ""))
        if wait:
            wait_minutes = wait // 60 + 1
            error = f"Too many attempts. Try again in {wait_minutes} minute(s)."
            error_key = "locked"
        elif not token_ok:
            error = "The page expired. Please try again."
            error_key = "expired"
        elif hmac.compare_digest(hash_key(request.form.get("key", "")), access_hash()):
            failed_logins.pop(client, None)
            session.clear()
            session.permanent = True
            session["authenticated"] = True
            session["show_info_after_login"] = True
            return redirect(next_url)
        else:
            failed_logins.setdefault(client, []).append(time.time())
            current_app.logger.warning("Failed sign-in from %s", client)
            error = "Incorrect access key."
            error_key = "incorrect"
    return render_template("login.html", error=error, error_key=error_key,
                           wait_minutes=wait_minutes, next_url=next_url), (401 if error else 200)


def logout():
    if hmac.compare_digest(request.form.get("csrf", ""), session.get("csrf", "")):
        session.clear()
    return redirect(url_for("login"))


def page(route: str, template: str):
    def view():
        name, title = PAGES[route]
        return render_template(f"{template}.html", page=name, page_title=title)

    view.__name__ = f"page_{PAGES[route][0]}"
    return view


def handle_api_error(error: ApiError):
    cause = error.__cause__
    current_app.logger.log(
        logging.ERROR if error.status >= 500 else logging.WARNING,
        "%s %s -> %s: %s%s",
        request.method,
        request.path,
        error.status,
        error.message,
        f" (caused by {cause!r})" if cause else "",
        exc_info=(type(cause), cause, cause.__traceback__) if cause and error.status >= 500 else None,
    )
    return jsonify(error=error.message), error.status


def handle_vocabulary_data_error(error: VocabularyDataError):
    return handle_api_error(ApiError(str(error), 500))


def handle_ai_error(error: AIServiceError):
    current_app.logger.error("%s %s -> %s: %s (caused by %r)", request.method, request.path, error.status, error.message, error.__cause__)
    return jsonify(error=error.message), error.status


def handle_http_error(error: HTTPException):
    if (error.code or 500) >= 500 or error.code in {400, 403, 405, 413}:
        current_app.logger.warning("%s %s -> %s %s", request.method, request.path, error.code, error.description)
    if request.path.startswith("/api/"):
        return jsonify(error=error.description), error.code or 500
    return render_template("404.html", page="", page_title="Not found"), error.code or 404


def handle_unexpected(error: Exception):
    current_app.logger.exception("Unhandled error on %s", request.path)
    if request.path.startswith("/api/"):
        return jsonify(error="Something went wrong on the server."), 500
    return render_template("404.html", page="", page_title="Not found"), 500


def access_log(response):
    if request.endpoint != "static":
        current_app.extensions["request_log"].record(
            "%s %s %s -> %s"
            % (request.remote_addr or "unknown", request.method, request.path, response.status_code)
        )
    return response


def identify_device():
    if request.endpoint in {"static", "visitors.api_health"}:
        return
    code = request.cookies.get("sa_device", "")
    g.new_device = not UserDataService.valid_code(code)
    g.device_code = current_app.extensions["small_assistant"]["user_data"].new_code() if g.new_device else code


def track_visit():
    if request.endpoint in {"static", "visitors.api_health"}:
        return
    try:
        visitors = current_app.extensions["small_assistant"]["visitors"]
        visitors.record(g.device_code, request.remote_addr)
        g.visitor_online = visitors.summary()["online"]
    except ApiError as error:
        g.visitor_error = error
        current_app.logger.error("Visitor tracking failed: %s", error.message, exc_info=True)


def security_headers(response):
    if getattr(g, "new_device", False) and request.endpoint != "static":
        response.set_cookie(
            "sa_device",
            g.device_code,
            max_age=60 * 60 * 24 * 365 * 5,
            httponly=True,
            samesite="Lax",
            secure=current_app.config["SESSION_COOKIE_SECURE"],
        )
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    if request.endpoint != "static":
        response.headers.setdefault("Cache-Control", "no-store")
        if not hasattr(g, "visitor_error") and hasattr(g, "visitor_online"):
            response.headers["X-SA-Online"] = str(
                current_app.extensions["small_assistant"]["visitors"].summary()["online"]
            )
    return response


def optimize_resources(response):
    if request.endpoint == "static" and response.status_code in {200, 304}:
        response.cache_control.public = True
        response.cache_control.max_age = 300
        response.cache_control.no_cache = None
    elif (
        request.endpoint in {"catalog.api_words", "catalog.api_grammar", "tools.api_locale"}
        and request.method in {"GET", "HEAD"}
        and response.status_code == 200
    ):
        body = response.get_data()
        response.set_etag(hashlib.sha256(body).hexdigest(), weak=True)
        response.cache_control.private = True
        response.cache_control.no_cache = True
        response.cache_control.must_revalidate = True
        response.vary.add("Cookie")
        response.vary.add("Accept-Encoding")
        if len(body) >= 1024 and request.accept_encodings.best_match(["gzip", "identity"]) == "gzip":
            compressed = gzip.compress(body, compresslevel=6, mtime=0)
            if len(compressed) < len(body):
                response.set_data(compressed)
                response.headers["Content-Encoding"] = "gzip"
        response.make_conditional(request)
    return response


def set_access_key() -> None:
    """Prompt for an access key and store only its SHA-256 hash in .env."""
    import getpass

    key = getpass.getpass("New access key: ")
    if len(key) < 8:
        sys.exit("Use at least 8 characters.")
    if key != getpass.getpass("Repeat access key: "):
        sys.exit("The keys did not match.")
    line = f"WEB_ACCESS_KEY_SHA256={hash_key(key)}"
    env_path = ROOT / ".env"
    lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
    lines = [item for item in lines if not item.startswith("WEB_ACCESS_KEY_SHA256=")]
    env_path.write_text("\n".join([*lines, line]) + "\n", encoding="utf-8")
    print(f"Saved the SHA-256 hash to {env_path}. Restart the server to apply it.")


def ping_random():
    data = body()
    minimum = data.get("minimum", 0)
    maximum = data.get("maximum", 1)
    number_type = data.get("number_type", "int")
    try:
        validate_bounds(minimum, maximum, number_type)
    except ValueError as error:
        raise ApiError(str(error)) from error
    sources, warnings = collect_sources(request.remote_addr)
    for warning in warnings:
        current_app.logger.warning("Random number source: %s", warning)
    generate = integer_from_sources if number_type == "int" else float_from_sources
    return jsonify(
        value=generate(sources, minimum, maximum),
        sources=list(sources),
        warnings=warnings,
    )


def ping():
    if request.args.get("probe") == "1":
        return jsonify(ip=request.remote_addr, pong=True)
    return render_template(
        "ping.html", page="", page_title="Connection test", user_ip=request.remote_addr
    )


def create_app(config: dict | None = None, service_overrides: dict | None = None) -> Flask:
    application = Flask(__name__)
    proxy_hops = max(0, int(os.getenv("WEB_PROXY_HOPS", "0") or 0))
    if proxy_hops:
        application.wsgi_app = ProxyFix(application.wsgi_app, x_for=proxy_hops, x_proto=proxy_hops, x_host=proxy_hops)
    if os.getenv("WEB_TRUST_CLOUDFLARE", "1") != "0":
        application.wsgi_app = CloudflareRealIP(application.wsgi_app)

    application.logger.setLevel(logging.INFO)
    if not logging.getLogger().handlers and not application.logger.handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("small_assistant").setLevel(logging.INFO)
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    application.json.ensure_ascii = False
    application.json.sort_keys = False
    application.config.update(
        MAX_CONTENT_LENGTH=2 * 1024 * 1024,
        SECRET_KEY=os.getenv("WEB_SECRET_KEY") or secrets.token_hex(32),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.getenv("WEB_COOKIE_SECURE", "") == "1",
        PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
    )
    if config is not None:
        application.config.update(config)
    migrate_data()
    services = {
        "words": WordService(), "grammar": GrammarService(),
        "notes": NoteService(), "user_data": UserDataService(),
        "visitors": VisitorService(),
    }
    if service_overrides:
        services.update(service_overrides)
    if "reading" not in services:
        services["reading"] = ReadingService(services["user_data"], services["words"], services["grammar"])
    if "listening" not in services:
        services["listening"] = ListeningService(services["user_data"], services["words"], services["grammar"])
    application.extensions["small_assistant"] = services
    application.extensions["request_log"] = RequestLogCoalescer(application.logger)
    application.jinja_env.globals["csrf_token"] = csrf_token
    application.jinja_env.globals["locale_revision"] = locale_revision
    application.before_request(identify_device)
    application.before_request(track_visit)
    application.before_request(require_access)
    application.after_request(access_log)
    application.after_request(security_headers)
    application.after_request(optimize_resources)
    for exception, handler in (
        (ApiError, handle_api_error), (VocabularyDataError, handle_vocabulary_data_error),
        (AIServiceError, handle_ai_error),
        (HTTPException, handle_http_error), (Exception, handle_unexpected),
    ):
        application.register_error_handler(exception, handler)
    application.add_url_rule("/login", view_func=login, methods=["GET", "POST"])
    application.add_url_rule("/logout", view_func=logout, methods=["POST"])
    application.add_url_rule("/api/ping/random", view_func=ping_random, methods=["POST"])
    application.add_url_rule("/ping", view_func=ping, methods=["GET"])
    for route, (name, _title) in PAGES.items():
        application.add_url_rule(route, endpoint=f"page_{name}", view_func=page(route, name))
    for blueprint in (catalog_bp, study_bp, tools_bp, reading_bp, listening_bp, visitors_bp):
        application.register_blueprint(blueprint)
    return application


app = create_app()
words = app.extensions["small_assistant"]["words"]
grammar = app.extensions["small_assistant"]["grammar"]
notes = app.extensions["small_assistant"]["notes"]
user_data = app.extensions["small_assistant"]["user_data"]
request_log = app.extensions["request_log"]


if __name__ == "__main__":
    if "--set-key" in sys.argv:
        set_access_key()
        sys.exit(0)
    if not HASH_PATTERN.fullmatch(access_hash()):
        print("Warning: WEB_ACCESS_KEY_SHA256 is not set; run `python3 app.py --set-key`.")
    app.run(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "5003")),
        debug=os.getenv("FLASK_DEBUG", "") == "1",
    )
