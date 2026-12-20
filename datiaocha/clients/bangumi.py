"""Bangumi v0 只读客户端，默认官方数据源，按页取收藏。"""

import re

import requests

from ..errors import AppError
from ..settings import DEFAULT_BANGUMI_AGENT
from .http import build_session, retry_after
from .validation import integer, invalid, mapping, score, text

PAGE_SIZE = 50
COLLECTION_LIMIT = 50_000
COVER_LIMIT = 1024 * 1024
COVER_KEY = re.compile(r"[a-f0-9]{2}/[a-f0-9]{2}/[1-9][0-9]{0,9}(?:_[A-Za-z0-9]{1,32})?\.jpg")


def user_id(value):
    if "/" in value:
        value = re.split(r"[?#]", value, maxsplit=1)[0]
    match = re.fullmatch(
        r"(?:(?:https?://)?(?:bgm\.tv|bangumi\.tv|bangumi\.lol|chii\.in)/user/)?([a-zA-Z0-9_-]{1,64})/?",
        value,
    )
    if not match:
        raise AppError("请输入 Bangumi 用户名、数字 ID 或个人主页链接。")
    return match[1]


class BangumiClient:
    def __init__(self, mirror=False, agent=DEFAULT_BANGUMI_AGENT, *, proxy=""):
        self.host = "api.bangumi.lol" if mirror else "api.bgm.tv"
        self.session = build_session(headers={"User-Agent": agent, "Accept": "application/json"})
        self.proxies = {"https": proxy} if proxy else None

    def get(self, path, **params):
        try:
            res = self.session.get(
                f"https://{self.host}/v0/{path}",
                params=params,
                timeout=(5, 12),
                proxies=self.proxies,
                allow_redirects=False,
            )
            if res.status_code == 404:
                raise AppError("未找到用户或条目，请检查输入。", 404)
            if res.status_code == 429:
                raise AppError("Bangumi 正在限流，请稍后继续。", 429, retry_after=retry_after(res))
            if res.status_code != 200:
                raise AppError("Bangumi 暂时无法访问，请检查网络和数据源。", 502)
            data = res.json()
            if not isinstance(data, dict):
                raise ValueError
            return data
        except (requests.RequestException, ValueError):
            raise AppError("无法读取 Bangumi 数据，请检查网络或稍后继续。", 502) from None

    def cover(self, key):
        if not COVER_KEY.fullmatch(key):
            raise AppError("封面编号无效")
        try:
            with self.session.get(
                "https://lain.bgm.tv/pic/cover/c/" + key,
                headers={"Accept": "image/jpeg,image/png,image/webp"},
                proxies=self.proxies,
                stream=True,
                timeout=(3, 5),
                allow_redirects=False,
            ) as res:
                if res.status_code == 429:
                    raise AppError("封面请求过于频繁", 429, retry_after=retry_after(res))
                mime = res.headers.get("Content-Type", "").split(";")[0].strip().lower()
                if res.status_code != 200 or mime not in {"image/jpeg", "image/png", "image/webp"}:
                    raise AppError("封面不可用", 404 if res.status_code == 404 else 502)
                content = bytearray()
                for chunk in res.iter_content(65536):
                    if len(content) + len(chunk) > COVER_LIMIT:
                        raise AppError("封面过大", 502)
                    content.extend(chunk)
                if not content:
                    raise AppError("封面不可用", 502)
                return bytes(content), mime
        except requests.RequestException:
            raise AppError("封面不可用", 502) from None

    def profile(self, q):
        user = self.get("users/" + user_id(q))
        if not user.get("id"):
            raise AppError("用户资料不完整，请稍后重试。", 502)
        return {
            "id": str(integer(user["id"], 1)),
            "name": text(user.get("nickname"), q),
            "username": text(user.get("username"), str(user["id"])),
            "source": self.host,
            "avatar": text(mapping(user.get("avatar")).get("medium"), None),
            "sign": text(user.get("sign")),
        }

    def collections(self, q, offset):
        result = self.get(
            f"users/{user_id(q)}/collections", subject_type=2, limit=PAGE_SIZE, offset=offset
        )
        if (
            not isinstance(result.get("data"), list)
            or len(result["data"]) > PAGE_SIZE
            or type(result.get("total")) is not int
            or result["total"] < 0
        ):
            raise AppError("收藏列表不完整，请稍后再试。", 502)
        items = []
        for row in result["data"][: COLLECTION_LIMIT - offset]:
            if not isinstance(row, dict) or row.get("type") not in (1, 2, 3, 4, 5):
                raise AppError("收藏条目格式错误，请稍后再试。", 502)
            sub = mapping(row.get("subject"))
            sid = row.get("subject_id") or sub.get("id")
            if not sid:
                raise AppError("条目缺少编号，无法完成统计。", 502)
            updated_at = row.get("updated_at")
            images = mapping(sub.get("images"))
            poster = images.get("large") or images.get("common")
            items.append(
                {
                    "id": str(integer(sid, 1)),
                    "type": integer(row["type"], 1, 5),
                    "rate": integer(row.get("rate", 0), 0, 10),
                    "comment": text(row.get("comment")),
                    "cover": text(images.get("small"), None),
                    **({"poster": poster} if isinstance(poster, str) else {}),
                    **({"collectionUpdatedAt": updated_at} if isinstance(updated_at, str) else {}),
                    **subject(sub),
                }
            )
        return {"total": result["total"], "items": items}


def subject(sub):
    tags = sub.get("tags", [])
    if not isinstance(tags, list):
        raise invalid()
    names = [text(mapping(t).get("name")).strip() for t in tags]
    popularity = sub.get("collection_total")
    return {
        "title": text(sub.get("name_cn")) or text(sub.get("name"), "条目信息不可用"),
        "year": text(sub.get("date"))[:4],
        "score": score(sub.get("score") or mapping(sub.get("rating")).get("score")),
        "tags": list(dict.fromkeys(n for n in names if n)),
        **(
            {"collectionTotal": popularity}
            if type(popularity) is int and 0 < popularity <= 2**53 - 1
            else {}
        ),
    }
