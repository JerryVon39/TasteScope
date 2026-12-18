"""Steam OpenID 2.0。只认固定提供方，签名交由 Steam 直接验证。"""

import re
import secrets
import time
from datetime import datetime
from urllib.parse import urlencode

import requests
from flask import Blueprint, current_app, redirect, request, session

from ..errors import AppError

auth = Blueprint("steam_auth", __name__, url_prefix="/api/auth")
NS = "http://specs.openid.net/auth/2.0"
OP = "https://steamcommunity.com/openid/login"
SELECT = NS + "/identifier_select"
REQUIRED = {"op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"}
SESSION_TTL = 3600


def shared():
    return current_app.extensions["shared"]


def key(kind, value):
    store = shared()
    return store.prefix + kind + ":" + store.digest(value)


def session_id():
    uid = session.get("uid")
    sid = session.get("sid")
    if not uid or not sid:
        return None
    if not shared().call("exists", key("session", sid)):
        session.clear()
        return None
    return uid


def require_user():
    uid = session_id()
    if not uid:
        raise AppError("请先通过 Steam 登录，再生成本人的报告。", 401)
    return uid


def callback(state):
    return current_app.config["SITE_URL"] + "/api/auth/callback?state=" + state


@auth.post("/login")
def login():
    if not current_app.extensions["settings"].has_api_key:
        raise AppError("Steam 功能暂未开放。", 503)
    if session.get("state"):
        shared().call("delete", key("state", session["state"]))
    state = secrets.token_urlsafe(32)
    shared().call("set", key("state", state), "1", ex=600)
    session["state"] = state
    params = {
        "ns": NS,
        "mode": "checkid_setup",
        "return_to": callback(state),
        "realm": current_app.config["SITE_URL"] + "/",
        "identity": SELECT,
        "claimed_id": SELECT,
    }
    return {"ok": True, "url": OP + "?" + urlencode({"openid." + k: v for k, v in params.items()})}


def verified_by_steam(params):
    form = {**params, "openid.mode": "check_authentication"}
    try:
        with requests.Session() as client:
            client.trust_env = False
            resp = client.post(OP, data=form, timeout=(4, 8), allow_redirects=False)
            if resp.status_code != 200:
                return False
            lines = resp.text.splitlines()
            return [v for v in lines if v.startswith("is_valid:")] == ["is_valid:true"]
    except requests.RequestException:
        return False


def assertion(params, state):
    def field(name):
        return params.get("openid." + name, "")

    if (
        field("mode") != "id_res"
        or field("ns") != NS
        or field("op_endpoint") != OP
        or field("return_to") != callback(state)
        or field("identity") != field("claimed_id")
        or not field("sig")
        or not field("assoc_handle")
        or not REQUIRED.issubset(field("signed").split(","))
    ):
        return None
    match = re.fullmatch(r"https://steamcommunity\.com/openid/id/([0-9]{17})", field("claimed_id"))
    nonce = field("response_nonce")
    if not match or not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z[!-~]{1,235}", nonce
    ):
        return None
    try:
        issued = datetime.fromisoformat(nonce[:20]).timestamp()
    except (ValueError, OSError, OverflowError):
        return None
    if abs(time.time() - issued) > 300 or not verified_by_steam(params):
        return None
    if not shared().call("set", key("nonce", nonce), "1", ex=660, nx=True):
        return None
    return match[1]


@auth.get("/callback")
def complete():
    state = session.get("state", "")
    failed = "/?login=failed#steam"
    if (
        not state
        or request.args.get("state") != state
        or any(len(v) != 1 for _, v in request.args.lists())
    ):
        return redirect(failed, 303)
    session.pop("state", None)
    if not shared().call("delete", key("state", state)):
        return redirect(failed, 303)
    params = {k: v for k, v in request.args.items() if k.startswith("openid.")}
    if params.get("openid.mode") == "cancel":
        return redirect("/?login=cancel#steam", 303)
    uid = assertion(params, state)
    if not uid:
        return redirect(failed, 303)
    revoke()
    sid = secrets.token_urlsafe(32)
    shared().call("set", key("session", sid), "1", ex=SESSION_TTL)
    session.update(uid=uid, sid=sid)
    session.permanent = True
    return redirect("/?login=ok#steam", 303)


def revoke():
    if session.get("state"):
        shared().call("delete", key("state", session["state"]))
    if session.get("sid"):
        shared().call("delete", key("session", session["sid"]))
    session.clear()


@auth.post("/logout")
def logout():
    revoke()
    return {"ok": True}
