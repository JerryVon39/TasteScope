"""只读业务 API。签名限制商店补充查询的范围和有效期。"""

import time
from contextlib import ExitStack, nullcontext

from flask import Blueprint, Response, current_app, request, session
from itsdangerous import BadSignature, URLSafeTimedSerializer

from ..clients.bangumi import COLLECTION_LIMIT, BangumiClient, subject
from ..clients.steam import SteamClient
from ..errors import AppError
from ..services.steam_service import PRIVATE_LIBRARY, guest_id, summary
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


def steam(*, reader_key=None, deadline=None):
    cfg = settings()
    if not cfg.has_api_key:
        if current_app.extensions.get("shared"):
            raise AppError("Steam 功能暂未开放。", 503)
        raise AppError("尚未配置 Steam 密钥。请在 .env 中填写 STEAM_API_KEY 并重启。", 503)
    client = SteamClient(
        reader_key or cfg.api_key,
        proxies=cfg.proxies,
        timeout=min(10, cfg.timeout),
        attempts=1 if reader_key else 2,
        before_request=current_app.extensions["steam_budget"],
        deadline=deadline or time.monotonic() + 55,
    )

    if current_app.extensions.get("shared"):
        client.session.trust_env = False
    if reader_key:
        shared = current_app.extensions["shared"]

        def guest_call():
            shared.limit("guest-web", 45000, 86400)
            shared.steam_call()

        client.before_request = guest_call
    return client


def signer(guest_source=None):
    salt = "steam-games"
    if guest_source:
        salt = "steam-guest-games:" + guest_source
    elif current_app.extensions.get("shared"):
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
    return signed_result(result)


def signed_result(result, guest_source=None):
    games = sorted(result["games"] or [], key=lambda item: -(item["minutes"] or 0))
    top = [item["id"] for item in games if item["minutes"]][:30]
    return {"ok": True, **result, "ticket": signer(guest_source).dumps(top) if top else None}


def guest_access():
    shared = current_app.extensions.get("shared")
    if not shared or not current_app.extensions.get("guest_readers") or not settings().has_api_key:
        raise AppError("公开库查询尚未配置，请使用 Steam 登录或导入 JSON。", 503)
    if request.query_string or "Authorization" in request.headers:
        raise AppError("请单独提交公开查询。")
    return shared, shared.source()


@bp.post("/steam/guest-summary")
def guest_profile():
    shared, source = guest_access()
    shared.limit("guest-ip:" + source, 4)
    shared.limit("guest-day:" + source, 40, 86400)
    shared.limit("guest-global", 60)
    if set(body()) != {"q"}:
        raise AppError("每次只能查询一个账号。")
    q = query()
    deadline = time.monotonic() + 55
    with ExitStack() as stack:
        uid = None
        for owner, key in current_app.extensions["guest_readers"]:
            client = steam(reader_key=key, deadline=deadline)
            stack.enter_context(client.session)
            if uid is None:
                uid = guest_id(client, q)
                target = shared.digest(uid)
                shared.limit("guest-repeat:" + target, 1, 10)
                shared.limit("guest-target:" + target, 4)
                stack.enter_context(shared.exclusive("guest-summary:" + target, 65))
            if owner != uid and not client.is_friend(owner, uid):
                return signed_result(summary(client, uid, guest=True), source)
    raise AppError(PRIVATE_LIBRARY, 403)


@bp.post("/steam/genres")
@bp.post("/steam/guest-genres", defaults={"guest": True})
def genres(guest=False):
    source = None
    if guest:
        shared, source = guest_access()
        shared.limit("guest-store:" + source, 36)
    else:
        account()
    data = body()
    try:
        allowed = signer(source).loads(str(data.get("ticket", "")), max_age=900 if guest else 1800)
    except BadSignature:
        raise AppError("分析凭证无效或过期，请重新查询。", 403) from None
    appid = data.get("id")
    if type(appid) is not int or appid not in allowed:
        raise AppError("游戏不在本次分析范围内。", 403)
    if guest:
        shared.limit("guest-store-global", 75)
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
