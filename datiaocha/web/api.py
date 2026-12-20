"""只读业务 API。签名限制商店补充查询的范围和有效期。"""

import time
from contextlib import nullcontext

from flask import Blueprint, Response, current_app, request, session
from itsdangerous import BadSignature, URLSafeTimedSerializer

from ..clients.bangumi import COLLECTION_LIMIT, BangumiClient, subject
from ..clients.steam import SteamClient
from ..errors import AppError
from ..services.steam_service import summary
from .identity import require_user

bp = Blueprint("api", __name__, url_prefix="/api/v3")


def body():
    data = request.get_json()
    if not isinstance(data, dict):
        raise AppError("请求格式错误")
    return data


def query():
    value = body().get("q")
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 256:
        raise AppError("请输入账号或主页链接。")
    return value.strip()


def settings():
    return current_app.extensions["settings"]


def account():
    if not current_app.extensions.get("shared"):
        return ""
    return require_user()


def steam():
    cfg = settings()
    if not cfg.has_api_key:
        if current_app.extensions.get("shared"):
            raise AppError("Steam 功能暂未开放。", 503)
        raise AppError("尚未配置 Steam 密钥。请在 .env 中填写 STEAM_API_KEY 并重启。", 503)
    client = SteamClient(
        cfg.api_key,
        proxies=cfg.proxies,
        timeout=min(10, cfg.timeout),
        attempts=2,
        before_request=current_app.extensions["steam_budget"],
        deadline=time.monotonic() + 55,
    )

    if current_app.extensions.get("shared"):
        client.session.trust_env = False
    return client


def signer():
    salt = "steam-games"
    if current_app.extensions.get("shared"):
        salt += ":" + session["sid"]
    return URLSafeTimedSerializer(current_app.secret_key, salt=salt)


@bp.post("/steam/summary")
def profile():
    uid = account()
    if uid and body().get("q") not in (None, "", uid):
        raise AppError("仅可查询本人 Steam 资料。", 403)
    q = uid or query()
    shared = current_app.extensions.get("shared")
    if shared:
        shared.limit("account:" + shared.digest(uid), 6)
    lock = shared.exclusive("summary:" + shared.digest(uid), 65) if shared else nullcontext()
    client = steam()
    with client.session, lock:
        result = summary(client, q)
    games = sorted(result["games"] or [], key=lambda item: -(item["minutes"] or 0))
    top = [item["id"] for item in games if item["minutes"]][:30]
    return {"ok": True, **result, "ticket": signer().dumps(top) if top else None}


@bp.post("/steam/genres")
def genres():
    account()
    data = body()
    try:
        allowed = signer().loads(str(data.get("ticket", "")), max_age=1800)
    except BadSignature:
        raise AppError("分析凭证无效或过期，请重新查询。", 403) from None
    appid = data.get("id")
    if type(appid) is not int or appid not in allowed:
        raise AppError("游戏不在本次分析范围内。", 403)
    client = steam()
    with client.session:
        shared = current_app.extensions.get("shared")
        metadata = (
            shared.store_metadata(appid, client.get_store_metadata)
            if shared
            else client.get_store_metadata(appid)
        )
        return {"ok": True, **metadata}


@bp.post("/bangumi/<action>")
def bangumi(action):
    if action not in {"profile", "collections", "subject", "cover"}:
        raise AppError("资源不存在", 404)
    q = query()
    config = settings()
    hosted = current_app.extensions.get("shared")
    client = BangumiClient(
        config.bangumi_mirror, config.bangumi_agent, proxy="" if hosted else config.bangumi_proxy
    )
    if hosted:
        client.session.trust_env = False
    with client.session:
        if action == "cover":
            content, mime = client.cover(q)
            return Response(content, mimetype=mime)
        if action == "profile":
            data = client.profile(q)
        elif action == "subject":
            if not q.isascii() or not q.isdigit() or len(q) > 10:
                raise AppError("条目编号错误")
            data = subject(client.get("subjects/" + q))
        else:
            offset = body().get("offset", 0)
            if type(offset) is not int or not 0 <= offset < COLLECTION_LIMIT:
                raise AppError("分页位置超出范围")
            data = client.collections(q, offset)
    return {"ok": True, **data}
