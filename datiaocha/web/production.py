"""公网专用启动配置。只接受显式的生产设置，不使用本地代理或文件。"""

import os
import re
from datetime import timedelta
from urllib.parse import urlsplit

from flask import request

from .. import __version__
from ..errors import AppError
from ..services.steam_service import valid_steam_id
from ..settings import Settings
from . import _base_app
from .identity import SESSION_TTL, auth
from .shared import Shared, connect


def origin(value):
    url = urlsplit(value)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.netloc != url.netloc.lower()
        or not re.fullmatch(r"[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?", url.netloc)
        or url.path not in ("", "/")
        or url.query
        or url.fragment
    ):
        raise RuntimeError("DATIAOCHA_SITE_URL 必须是唯一的 HTTPS 站点来源")
    return "https://" + url.netloc


def create_public_app(env=None, *, store=None):
    env = os.environ if env is None else env
    if env.get("DATIAOCHA_MODE") != "production":
        raise RuntimeError("公网入口需要 DATIAOCHA_MODE=production")
    site = origin(env.get("DATIAOCHA_SITE_URL", ""))
    secret = env.get("DATIAOCHA_SECRET_KEY", "")
    if len(secret) < 32 or len(set(secret)) < 12 or secret == env.get("STEAM_API_KEY"):
        raise RuntimeError("请独立生成高强度 DATIAOCHA_SECRET_KEY")
    redis = store if store is not None else connect(env.get("REDIS_URL", ""))
    namespace = env.get("DATIAOCHA_NAMESPACE", "production")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", namespace):
        raise RuntimeError("共享配额命名空间无效")
    repo = env.get("DATIAOCHA_REPOSITORY", "https://github.com/JerryVon39/TasteScope").rstrip("/")
    if repo and not re.fullmatch(r"https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repo):
        raise RuntimeError("仓库地址格式无效")
    developer = env.get("BANGUMI_DEVELOPER", "")
    if not re.fullmatch("[a-zA-Z0-9_-]{1,64}", developer):
        raise RuntimeError("请填写 BANGUMI_DEVELOPER")
    settings = Settings(
        api_key=env.get("STEAM_API_KEY", "").strip(),
        bangumi_agent=f"{developer}/TasteScope/{__version__} ({repo or site})",
    )
    countries = env.get("DATIAOCHA_DATA_REGIONS", "").strip()
    if not countries:
        raise RuntimeError("请配置 DATIAOCHA_DATA_REGIONS 说明数据处理地区")
    app = _base_app(settings, local=False, public=True)
    # 保留原有的访客功能启用条件，选用密钥时不依赖查询目标。
    guest_key = env.get("STEAM_GUEST_API_KEY", "").strip()
    dedicated = bool(guest_key or env.get("STEAM_GUEST_OWNER_ID"))
    owner = env.get("STEAM_GUEST_OWNER_ID" if dedicated else "STEAM_KEY_OWNER_ID")
    tool_id = env.get("STEAM_TOOL_ACCOUNT_ID")
    if (
        env.get("STEAM_GUEST_ENABLED") != "0"
        and valid_steam_id(owner)
        and (not tool_id or owner == tool_id)
    ):
        app.extensions["guest_key"] = guest_key if dedicated else settings.api_key
        app.extensions["steam_tool_id"] = tool_id
    app.config.update(
        SECRET_KEY=secret,
        SITE_URL=site,
        TRUSTED_HOSTS=[urlsplit(site).hostname],
        SESSION_COOKIE_NAME="__Host-dtc",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SECURE=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_PATH="/",
        SESSION_REFRESH_EACH_REQUEST=False,
        PERMANENT_SESSION_LIFETIME=timedelta(seconds=SESSION_TTL),
        MAX_CONTENT_LENGTH=8192,
        REPOSITORY=repo,
        DATA_REGIONS=countries,
    )
    shared = Shared(redis, secret, namespace, env.get("VERCEL") == "1")
    app.extensions.update(shared=shared, steam_budget=shared.steam_call)
    app.register_blueprint(auth)

    @app.before_request
    def limits():
        if request.host != urlsplit(site).netloc:
            raise AppError("请通过正式站点访问。", 403)
        if request.path == "/api/auth/callback" and len(request.query_string) > 8192:
            raise AppError("验证信息过长。", 400)
        if request.method == "POST" or request.blueprint == "steam_auth":
            source = shared.source()
            if request.endpoint == "steam_probe":
                shared.limit("probe:" + source, 10)
                shared.limit("probe-total", 240)
                return
            shared.limit("ip:" + source, 120)
            if request.blueprint == "steam_auth":
                shared.limit("login:" + source, 12)
            if request.endpoint == "api.profile":
                shared.limit("summary:" + source, 10)
            if request.endpoint == "api.bangumi":
                shared.limit("bangumi", 600)

    return app
