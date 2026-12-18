"""Steam 类型进程级缓存测试：跨 client 复用与 TTL 过期。"""

from __future__ import annotations

import re

import responses
from datiaocha.clients import steam as steam_module
from datiaocha.clients.steam import SteamClient, clear_genre_cache

APP_DETAILS_URL = re.compile(r"https://store\.steampowered\.com/api/appdetails.*")
APP_DETAILS_JSON = {
    "730": {
        "success": True,
        "data": {"genres": [{"description": "动作"}, {"description": "射击"}]},
    }
}


def _client() -> SteamClient:
    return SteamClient("test-key", attempts=1)


@responses.activate
def test_genre_cache_shared_across_clients(monkeypatch):
    """第二次查询（新 client）应命中进程缓存，不再请求商店 API。"""
    monkeypatch.setattr(steam_module.time, "sleep", lambda _seconds: None)
    responses.add(responses.GET, APP_DETAILS_URL, json=APP_DETAILS_JSON)

    first = _client()
    assert first.get_game_genres(730) == ["动作", "射击"]
    assert len(responses.calls) == 1

    second = _client()
    assert second.get_game_genres(730) == ["动作", "射击"]
    assert len(responses.calls) == 1, "新 client 应复用进程缓存"


@responses.activate
def test_genre_cache_expires(monkeypatch):
    """TTL 过期后应重新请求。"""
    monkeypatch.setattr(steam_module.time, "sleep", lambda _seconds: None)
    responses.add(responses.GET, APP_DETAILS_URL, json=APP_DETAILS_JSON)

    client = _client()
    assert client.get_game_genres(730) == ["动作", "射击"]
    assert len(responses.calls) == 1

    monkeypatch.setattr(steam_module, "GENRE_CACHE_TTL", 0)
    assert client.get_game_genres(730) == ["动作", "射击"]
    assert len(responses.calls) == 2, "TTL 过期后应重新请求"


@responses.activate
def test_genre_cache_caches_failures(monkeypatch):
    """商店接口失败时缓存空列表，避免反复重试拖慢查询。"""
    monkeypatch.setattr(steam_module.time, "sleep", lambda _seconds: None)
    responses.add(responses.GET, APP_DETAILS_URL, status=500)

    client = _client()
    assert client.get_game_genres(999) == []
    assert client.get_game_genres(999) == []
    assert len(responses.calls) == 1

    clear_genre_cache()


@responses.activate
def test_failure_expires_quickly(monkeypatch):
    clock = [100]
    monkeypatch.setattr(steam_module.time, "time", lambda: clock[0])
    monkeypatch.setattr(steam_module.time, "sleep", lambda _: None)
    responses.add(responses.GET, APP_DETAILS_URL, status=500)
    responses.add(responses.GET, APP_DETAILS_URL, json=APP_DETAILS_JSON)
    client = _client()
    assert client.get_game_genres(730) == []
    clock[0] += 21
    assert client.get_game_genres(730) == ["动作", "射击"]
