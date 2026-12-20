"""应用工厂。默认不开启本机写盘能力。"""

import secrets
import time
from collections import deque
from math import ceil
from threading import BoundedSemaphore, Lock

from flask import Flask, request, send_from_directory

from ..errors import AppError, register_error_handlers
from ..reports.document import save_document
from ..settings import BASE_DIR, Settings, load_settings
from .api import bp

WEB = BASE_DIR / "public"


class Budget:
    """单机滑动窗口，按真实出站次数计数。"""

    def __init__(self, maximum, seconds):
        self.maximum, self.seconds = maximum, seconds
        self.calls = deque()
        self.lock = Lock()

    def __call__(self):
        with self.lock:
            now = time.monotonic()
            while self.calls and self.calls[0] <= now - self.seconds:
                self.calls.popleft()
            if len(self.calls) >= self.maximum:
                raise AppError(
                    "已达到请求上限，请稍后再试。",
                    429,
                    retry_after=max(1, ceil(self.calls[0] + self.seconds - now)),
                )
            self.calls.append(now)


def create_app(settings: Settings | None = None, *, local=False):
    """无参数时只接受公网配置。显式传入本机设置的入口限制为回环地址。"""
    if settings is None and not local:
        from .production import create_public_app

        return create_public_app()
    return _base_app(settings or load_settings(), local=local, public=False)


def _base_app(settings: Settings, *, local: bool, public: bool):
    from .. import __version__

    if local and public:
        raise RuntimeError("公网环境禁止本机写盘")
    app = Flask(__name__, static_folder=None)
    app.config.update(MAX_CONTENT_LENGTH=12 * 1024 * 1024, SECRET_KEY=secrets.token_bytes(32))
    app.extensions.update(settings=settings, steam_budget=Budget(90000, 86400))
    app.json.ensure_ascii = False
    register_error_handlers(app)
    app.register_blueprint(bp)
    budget = Budget(180, 60)
    local_steam = Budget(6, 60)
    local_probes = Budget(10, 60)
    writes = Budget(15, 60)
    concurrent = BoundedSemaphore(8)

    @app.before_request
    def restrict():
        if not public and (
            request.remote_addr not in {"127.0.0.1", "::1"}
            or request.host.split(":")[0] not in {"127.0.0.1", "localhost"}
        ):
            raise AppError("仅限本机访问", 403)
        if request.method == "POST":
            expected = app.config["SITE_URL"] if public else request.host_url.rstrip("/")
            if (
                request.headers.get("Origin", None if public else expected) != expected
                or request.headers.get("Sec-Fetch-Site") == "cross-site"
            ):
                raise AppError("不允许跨站请求", 403)
            if not request.is_json:
                raise AppError("请求应为 JSON")
            if request.endpoint != "local_save":
                request.max_content_length = 8192
            if not public:
                if request.endpoint == "steam_probe":
                    local_probes()
                else:
                    budget()
                if request.endpoint == "api.profile":
                    local_steam()
            if not concurrent.acquire(blocking=False):
                raise AppError("当前查询过多，请稍后再试。", 429)
            request.environ["dtc.active"] = True

    @app.teardown_request
    def release_slot(_exc):
        if request.environ.pop("dtc.active", False):
            concurrent.release()

    @app.after_request
    def headers(response):
        response.headers.update(
            {
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer",
                "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
                "Content-Security-Policy": "default-src 'self'; img-src 'self' data: https://lain.bgm.tv https://lain.bangumi.lol https://avatars.steamstatic.com https://avatars.fastly.steamstatic.com https://avatars.akamai.steamstatic.com https://shared.fastly.steamstatic.com https://shared.akamai.steamstatic.com https://shared.cloudflare.steamstatic.com https://cdn.akamai.steamstatic.com https://cdn.cloudflare.steamstatic.com; style-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
            }
        )
        if public and not response.is_streamed and (response.content_length or 0) > 4_200_000:
            response.set_data('{"ok":false,"error":"当前报告过大，请在本地版查询。"}')
            response.content_type = "application/json"
            response.status_code = 413
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/health")
    def health():
        extra = {}
        if public:
            from .identity import session_id

            extra = {
                "logged_in": bool(session_id()),
                "steamGuest": bool(app.extensions.get("guest_key")) and settings.has_api_key,
                "repository": app.config["REPOSITORY"],
                "regions": app.config["DATA_REGIONS"],
            }
        return {
            "public": public,
            **extra,
            "ok": True,
            "version": __version__,
            "local": local,
            "autosave": local and settings.autosave_reports,
            "steam": settings.has_api_key,
            "mirror": settings.bangumi_mirror,
        }

    @app.post("/api/steam-probe")
    def steam_probe():
        if (
            request.query_string
            or request.headers.get("Authorization")
            or request.cookies
            or request.get_json() != {}
        ):
            raise AppError("检测只接受无凭证的空对象。")
        return {
            "ok": True,
            "probe": True,
            "configured": settings.has_api_key,
            "guest": settings.has_api_key and (not public or bool(app.extensions.get("guest_key"))),
        }

    @app.get("/")
    def home():
        return send_from_directory(WEB, "index.html")

    @app.get("/css/<name>.css")
    def css(name):
        return send_from_directory(WEB / "css", name + ".css")

    @app.get("/js/<name>.js")
    def js(name):
        return send_from_directory(WEB / "js", name + ".js")

    @app.get("/art/<name>.webp")
    def artwork(name):
        if name not in {"sky-island", "last-train"}:
            raise AppError("资源不存在", 404)
        return send_from_directory(WEB / "art", name + ".webp", mimetype="image/webp")

    @app.get("/favicon.ico")
    def icon():
        return "", 204

    if local:

        @app.post("/api/v3/local/save")
        def local_save():
            writes()
            data = request.get_json()
            if not isinstance(data, dict):
                raise AppError("请求格式错误")
            try:
                return {"ok": True, **save_document(data, settings.output_dir)}
            except OSError:
                raise AppError("无法写入报告，请检查输出目录权限及剩余空间。", 500) from None

    return app
