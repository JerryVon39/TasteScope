"""Steam Web API 和按需加载的商店元数据。"""

from __future__ import annotations

import threading
import time

import requests

from .http import (
    DEFAULT_ATTEMPTS,
    build_session,
    request_with_retry,
    retry_after,
    retry_timeout,
)

BASE_STEAM_API = "https://api.steampowered.com"
BASE_STORE_API = "https://store.steampowered.com/api"

#: 商店类型缓存的 TTL（秒）。类型数据几乎不变，跨查询复用可显著提速：
#: 首次查询最多 30 次商店 API（每次 0.3s 限速），后续查询直接命中缓存。
GENRE_CACHE_TTL = 7 * 24 * 3600
GENRE_CACHE_MAX = 2000
GENRE_FAILURE_TTL = 20

_GENRE_CACHE: dict[int, tuple[float, list[str], str | None, str | None]] = {}
_GENRE_CACHE_LOCK = threading.Lock()

__all__ = [
    "BASE_STEAM_API",
    "BASE_STORE_API",
    "SteamClient",
    "SteamError",
    "clear_genre_cache",
]


def clear_genre_cache() -> None:
    """清空进程级类型缓存（主要供测试使用）。"""
    with _GENRE_CACHE_LOCK:
        _GENRE_CACHE.clear()


def _genre_cache_get(appid: int) -> tuple[list[str], str | None, str | None] | None:
    """读取缓存；过期或不存在时返回 None。"""
    with _GENRE_CACHE_LOCK:
        item = _GENRE_CACHE.get(appid)
        if item is None:
            return None
        cached_at, genres, app_type, cover = item
        if time.time() - cached_at >= (
            GENRE_CACHE_TTL if genres or app_type or cover else GENRE_FAILURE_TTL
        ):
            _GENRE_CACHE.pop(appid, None)
            return None
        return list(genres), app_type, cover


def _genre_cache_set(
    appid: int, genres: list[str], app_type: str | None = None, cover: str | None = None
) -> None:
    """写入缓存；达到容量时逐出最早写入的条目。"""
    with _GENRE_CACHE_LOCK:
        if len(_GENRE_CACHE) >= GENRE_CACHE_MAX and appid not in _GENRE_CACHE:
            _GENRE_CACHE.pop(next(iter(_GENRE_CACHE)))
        _GENRE_CACHE[appid] = (time.time(), list(genres), app_type, cover)


class SteamError(RuntimeError):
    """Steam 数据获取错误，message 为中文提示。

    继承 ``RuntimeError`` 以兼容旧版调用方对 ``RuntimeError`` 的捕获。
    """


class SteamNotFound(SteamError):
    """账号不存在。"""


class SteamLimit(SteamError):
    """Steam 暂停接收请求。"""

    def __init__(self, message, retry_after=60):
        super().__init__(message)
        self.retry_after = retry_after


class SteamClient:
    """Steam 数据获取客户端。"""

    def __init__(
        self,
        api_key: str,
        proxies: dict[str, str] | None = None,
        timeout: int = 30,
        attempts: int = DEFAULT_ATTEMPTS,
        before_request=None,
        deadline=None,
    ) -> None:
        """初始化客户端。

        api_key : Steam Web API Key
        proxies : 代理配置，如 ``{"http": "http://127.0.0.1:7890", "https": "..."}``
        timeout : 请求超时（秒），默认 30；连接阶段最多等 10 秒以便快速重试
        attempts : 单个请求的总尝试次数（含首次），默认 3；仅对网络层错误重试
        """
        self.api_key = api_key
        self.before_request = before_request
        self.deadline = deadline
        self.timeout = timeout
        self.attempts = max(1, int(attempts))
        self.request_timeout = retry_timeout(timeout)
        self.session = build_session(timeout=timeout)
        # requests 合并环境代理时会覆盖 Session.proxies，显式配置需按请求传入。
        self.proxies = proxies

    def _attempts_hint(self) -> str:
        """重试次数提示；只尝试一次时返回空串，保持错误信息简洁。"""
        if self.attempts <= 1:
            return ""
        return f"（已尝试 {self.attempts} 次）"

    # ── 基础请求 ──────────────────────────────────────────────

    def _get(self, url: str, params: dict, *, root: str = "response") -> dict:
        """发送 GET 请求并处理错误。

        国内网络直连 Steam 时常出现连接重置（WinError 10054）/ 超时，
        这里对这类**瞬时网络错误**按指数退避重试；HTTP 错误不重试。
        """
        params["key"] = self.api_key
        try:
            resp = request_with_retry(
                self.session,
                "GET",
                url,
                params=params,
                proxies=self.proxies.copy() if self.proxies else None,
                timeout=self.request_timeout,
                attempts=self.attempts,
                before_request=self.before_request,
                deadline=self.deadline,
                allow_redirects=False,
            )
            if resp.status_code == 429:
                raise SteamLimit("Steam 请求过于频繁，请稍后再试。", retry_after(resp))
            if resp.status_code == 403:
                raise SteamError("Steam 拒绝访问，请检查 API Key 及访问权限。")
            if resp.status_code != 200:
                raise SteamError("Steam API 请求失败，请稍后重试。")
            data = resp.json()
            if not isinstance(data, dict) or not isinstance(data.get(root), dict):
                raise SteamError("Steam 返回了无效数据。")
            return data
        except requests.Timeout:
            if self.deadline is not None and time.monotonic() + 1 >= self.deadline:
                raise SteamError("Steam 查询超时，请稍后重试。") from None
            raise SteamError(
                f"请求超时{self._attempts_hint()}，请检查网络或 STEAM_PROXY。"
            ) from None
        except requests.ConnectionError:
            raise SteamError(
                f"无法连接 Steam API{self._attempts_hint()}，请检查网络或 STEAM_PROXY。"
            ) from None
        except (requests.RequestException, ValueError):
            raise SteamError("Steam API 请求失败，请稍后重试。") from None

    def resolve_vanity_url(self, vanity_name: str) -> str | None:
        """通过自定义 URL 名称解析 64 位 Steam ID。"""
        data = self._get(
            f"{BASE_STEAM_API}/ISteamUser/ResolveVanityURL/v1/",
            {"vanityurl": vanity_name},
        )
        result = data.get("response", {})
        if result.get("success") == 1:
            uid = str(result.get("steamid", ""))
            if len(uid) != 17 or not uid.isascii() or not uid.isdecimal():
                raise SteamError("Steam 返回的账号编号无效。")
            return uid
        return None

    def is_friend(self, owner: str, target: str) -> bool:
        data = self._get(
            f"{BASE_STEAM_API}/ISteamUser/GetFriendList/v1/",
            {"steamid": owner, "relationship": "friend"},
            root="friendslist",
        )
        friends = data["friendslist"].get("friends")
        if not isinstance(friends, list) or any(
            not isinstance(f, dict)
            or not isinstance(f.get("steamid"), str)
            or len(f["steamid"]) != 17
            or not f["steamid"].isascii()
            or not f["steamid"].isdecimal()
            for f in friends
        ):
            raise SteamError("暂时无法验证公开可见性。")
        return any(f["steamid"] == target for f in friends)

    def get_player_summaries(self, steam_id: str) -> dict:
        """获取玩家基本信息（昵称、头像、注册时间等）。"""
        data = self._get(
            f"{BASE_STEAM_API}/ISteamUser/GetPlayerSummaries/v2/",
            {"steamids": steam_id},
        )
        players = data.get("response", {}).get("players", [])
        if players == []:
            raise SteamNotFound("未找到 Steam 玩家，请检查个人主页。")
        if not isinstance(players, list) or not isinstance(players[0], dict):
            raise SteamError("Steam 用户资料格式异常。")
        return players[0]

    @staticmethod
    def _games(result):
        items = result.get("games")
        counts = [result[key] for key in ("game_count", "total_count") if key in result]
        if items is None and not counts:
            return None
        if items is None and counts and all(type(n) is int and n == 0 for n in counts):
            return []
        if not isinstance(items, list) or any(
            type(n) is not int or n != len(items) for n in counts
        ):
            raise SteamError("Steam 返回的游戏列表不完整。")
        return items

    def get_owned_games(self, steam_id: str) -> list[dict] | None:
        """获取用户拥有的所有游戏及游玩时长。"""
        data = self._get(
            f"{BASE_STEAM_API}/IPlayerService/GetOwnedGames/v1/",
            {
                "steamid": steam_id,
                "include_appinfo": True,
                "include_played_free_games": True,
            },
        )
        return self._games(data["response"])

    def get_recently_played(self, steam_id: str, count: int = 0) -> list[dict] | None:
        """获取用户近期游玩的游戏（最近两周）。"""
        data = self._get(
            f"{BASE_STEAM_API}/IPlayerService/GetRecentlyPlayedGames/v1/",
            {"steamid": steam_id, **({"count": count} if count else {})},
        )
        return self._games(data["response"])

    # ── 游戏详情 & 类型 ───────────────────────────────────────

    def get_store_metadata(self, appid: int) -> dict:
        genres = self.get_game_genres(appid)
        cached = _genre_cache_get(appid)
        return {
            "genres": genres,
            "appType": cached[1] if cached else None,
            "cover": cached[2] if cached else None,
        }

    def get_game_genres(self, appid: int) -> list[str]:
        """获取某个游戏的类型标签（进程级 TTL 缓存，跨查询复用）。"""
        cached = _genre_cache_get(appid)
        if cached is not None:
            return cached[0]

        try:
            resp = self.session.get(
                f"{BASE_STORE_API}/appdetails",
                params={"appids": appid, "l": "zh-cn"},
                proxies=self.proxies.copy() if self.proxies else None,
                timeout=(3, 4),
                allow_redirects=False,
            )
            if resp.status_code == 429:
                raise SteamLimit("商店正在限流，请稍后重试。", retry_after(resp))
            resp.raise_for_status()
            data = resp.json()

            app_data = data.get(str(appid), {})
            if not app_data.get("success"):
                _genre_cache_set(appid, [])
                return []

            details = app_data.get("data", {})
            genres = list(
                dict.fromkeys(
                    g["description"]
                    for g in details.get("genres", [])
                    if isinstance(g, dict)
                    and isinstance(g.get("description"), str)
                    and g["description"].strip()
                )
            )
            app_type = details.get("type")
            cover = details.get("header_image")
            _genre_cache_set(
                appid,
                genres,
                app_type if isinstance(app_type, str) else None,
                cover if isinstance(cover, str) else None,
            )
            # 礼貌限速 —— 避免触发商店 API 频率限制（仅真实请求时等待，缓存命中不等待）
            time.sleep(0.3)
            return genres
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
            _genre_cache_set(appid, [])
            return []
