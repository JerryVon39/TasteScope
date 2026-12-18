"""将 Steam 响应规整成分钟、字符串 ID 和显式缺失状态。"""

import re
from urllib.parse import urlsplit

from ..clients.steam import SteamError, SteamLimit
from ..clients.validation import integer, mapping, text
from ..errors import AppError


def parse_query(q):
    if "://" in q or q.startswith(("steamcommunity.com/", "www.steamcommunity.com/")):
        try:
            link = urlsplit(q if "://" in q else "https://" + q)
        except ValueError:
            raise AppError("Steam 链接格式错误") from None
        match = re.fullmatch(r"/(id|profiles)/([^/]+)/?", link.path)
        if (
            link.scheme not in {"https", "http"}
            or link.netloc.lower() not in {"steamcommunity.com", "www.steamcommunity.com"}
            or not match
        ):
            raise AppError("请输入 Steam 个人主页链接。")
        q = match[2]
        if match[1] == "profiles" and not re.fullmatch("[0-9]{17}", q):
            raise AppError("SteamID64 应为 17 位数字。")
    if not re.fullmatch("[a-zA-Z0-9_-]{1,64}", q):
        raise AppError("请输入 SteamID64、自定义名称或主页链接。")
    return q


def games_view(games):
    if games is None:
        return None
    seen = set()
    items = []
    for raw in games:
        g = mapping(raw)
        appid = integer(g.get("appid"))
        if appid in seen:
            raise SteamError("Steam 返回重复游戏。")
        seen.add(appid)
        items.append(
            {
                "id": appid,
                "title": text(g.get("name"), str(appid)),
                "minutes": duration(g.get("playtime_forever")),
                "recent": duration(g.get("playtime_2weeks")),
            }
        )
    return items


def duration(raw):
    return integer(raw) if raw is not None else None


def summary(client, q):
    q = parse_query(q)
    uid = q if re.fullmatch("[0-9]{17}", q) else client.resolve_vanity_url(q)
    if not uid:
        raise AppError("找不到该 Steam 用户，请检查个人主页。", 404)
    profile = client.get_player_summaries(uid)
    created = profile.get("timecreated")
    result = {
        "id": str(uid),
        "name": text(profile.get("personaname"), "Steam 玩家"),
        "avatar": text(profile.get("avatarfull"), None),
        "created": created if type(created) is int and 0 < created < 253402300800 else None,
        "country": text(profile.get("loccountrycode"), None),
        "warnings": [],
    }
    for field, label, fn in [
        ("games", "游戏库", client.get_owned_games),
        ("recent", "近期记录", client.get_recently_played),
    ]:
        try:
            result[field] = games_view(fn(uid))
            if result[field] is None:
                result["warnings"].append(label + "不可用，请检查游戏详情的隐私设置。")
            else:
                key = "minutes" if field == "games" else "recent"
                missing = sum(g[key] is None for g in result[field])
                if missing:
                    result["warnings"].append(
                        f"{label}中有 {missing} 款游戏未提供时长，统计仅包含可见时长。"
                    )
        except SteamLimit:
            result["warnings"].append("Steam 正在限流，部分统计不可用。")
            result.setdefault("games", None)
            result["recent"] = None
            break
        except (SteamError, AppError, ValueError, TypeError, KeyError) as exc:
            if isinstance(exc, AppError) and exc.status != 502:
                raise
            result[field] = None
            result["warnings"].append(label + "加载失败，请稍后重试。")
    return result
