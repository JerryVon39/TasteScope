"""Steam 请求与重试。"""

from __future__ import annotations

import pytest
import requests
import responses
from datiaocha.clients.http import MAX_CONNECT_TIMEOUT, retry_timeout
from datiaocha.clients.steam import (
    BASE_STEAM_API,
    BASE_STORE_API,
    SteamClient,
    SteamError,
)
from tests.helpers import load_fixture

STEAM_ID = "76561198000000001"

VANITY_URL = f"{BASE_STEAM_API}/ISteamUser/ResolveVanityURL/v1/"
PLAYER_URL = f"{BASE_STEAM_API}/ISteamUser/GetPlayerSummaries/v2/"
OWNED_URL = f"{BASE_STEAM_API}/IPlayerService/GetOwnedGames/v1/"
RECENT_URL = f"{BASE_STEAM_API}/IPlayerService/GetRecentlyPlayedGames/v1/"
STORE_URL = f"{BASE_STORE_API}/appdetails"


# ============================================================
# SteamClient
# ============================================================


@pytest.fixture
def steam_client():
    # 单次尝试：单项错误映射/缓存类用例保持原断言，重试行为见下方专门用例
    return SteamClient("TEST_KEY", proxies=None, timeout=5, attempts=1)


def test_resolve_vanity_url_success(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(
            responses.GET,
            VANITY_URL,
            json={"response": {"success": 1, "steamid": STEAM_ID}},
        )
        assert steam_client.resolve_vanity_url("sampleuser") == STEAM_ID
        request = rs.calls[0].request
        assert "key=TEST_KEY" in request.url
        assert "vanityurl=sampleuser" in request.url


def test_resolve_vanity_url_not_found_returns_none(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(
            responses.GET,
            VANITY_URL,
            json={"response": {"success": 42, "message": "No match"}},
        )
        assert steam_client.resolve_vanity_url("nobody") is None


def test_get_player_summaries_returns_first_player(steam_client):
    player = load_fixture("steam_data.json")["profile"]
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, PLAYER_URL, json={"response": {"players": [player]}})
        assert steam_client.get_player_summaries(STEAM_ID)["personaname"] == "星野ひなた"
        assert STEAM_ID in rs.calls[0].request.url


def test_get_player_summaries_empty_raises_steam_error(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, PLAYER_URL, json={"response": {"players": []}})
        with pytest.raises(SteamError, match="未找到"):
            steam_client.get_player_summaries(STEAM_ID)


def test_get_owned_games_and_recently_played(steam_client):
    games = load_fixture("steam_data.json")["all_games"]
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, OWNED_URL, json={"response": {"games": games}})
        assert steam_client.get_owned_games(STEAM_ID) == games
        assert "include_appinfo=True" in rs.calls[0].request.url

    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, RECENT_URL, json={"response": {"games": games[:2]}})
        assert len(steam_client.get_recently_played(STEAM_ID, count=3)) == 2
        assert "count=3" in rs.calls[0].request.url


def test_http_error_becomes_chinese_steam_error(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, VANITY_URL, status=500)
        with pytest.raises(SteamError, match="API 请求失败"):
            steam_client.resolve_vanity_url("x")


@pytest.mark.parametrize("field", ["game_count", "total_count"])
@pytest.mark.parametrize("count", [0, 2, -1, True, 1.5, "1", None])
def test_count_must_match_steam_list(field, count):
    with pytest.raises(SteamError):
        SteamClient._games({field: count, "games": [{"appid": 1}]})


def test_steam_count_empty_private_and_conflicting():
    assert SteamClient._games({"total_count": 0}) == []
    assert SteamClient._games({}) is None
    with pytest.raises(SteamError):
        SteamClient._games({"game_count": 0, "total_count": 1})


def test_steam_proxy_overrides_environment_for_api_and_store(monkeypatch, tmp_path):
    from datiaocha.settings import load_settings

    explicit = "http://127.0.0.1:11001"
    monkeypatch.setenv("STEAM_PROXY", explicit)
    monkeypatch.setenv("https_proxy", "http://127.0.0.1:11002")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:11002")
    monkeypatch.setenv("NO_PROXY", "example.test")
    monkeypatch.setenv("no_proxy", "example.test")
    client = SteamClient("test", proxies=load_settings(tmp_path / ".env").proxies)
    seen = []

    def send(request, **kwargs):
        seen.append(kwargs["proxies"]["https"])
        result = requests.Response()
        result.status_code = 200
        result._content = b'{"response":{"games":[]}}'
        return result

    monkeypatch.setattr(client.session, "send", send)
    with client.session:
        client.get_owned_games(STEAM_ID)
        client.get_store_metadata(9999876)
    assert seen == [explicit, explicit]


def test_timeout_becomes_actionable_steam_error(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, VANITY_URL, body=requests.exceptions.Timeout("slow"))
        with pytest.raises(SteamError) as excinfo:
            steam_client.resolve_vanity_url("x")
        message = str(excinfo.value)
        assert "请求超时" in message
        assert "STEAM_PROXY" in message  # 错误信息必须给出可操作提示


def test_connection_error_becomes_actionable_steam_error(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, VANITY_URL, body=requests.exceptions.ConnectionError("down"))
        with pytest.raises(SteamError) as excinfo:
            steam_client.resolve_vanity_url("x")
        assert "无法连接 Steam API" in str(excinfo.value)


def test_json_decode_error_becomes_steam_error(steam_client):
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, VANITY_URL, body="<html>oops</html>", status=200)
        with pytest.raises(SteamError):
            steam_client.resolve_vanity_url("x")


# ── 瞬时网络错误重试（国内直连 Steam 偶发 10054 / 连接超时）──────────


def _player_response() -> dict:
    return {"response": {"players": [load_fixture("steam_data.json")["profile"]]}}


def _capture_sleeps(monkeypatch) -> list[float]:
    sleeps: list[float] = []
    monkeypatch.setattr("datiaocha.clients.http.time.sleep", lambda seconds: sleeps.append(seconds))
    return sleeps


def test_retry_timeout_caps_connect_timeout():
    assert retry_timeout(30) == (MAX_CONNECT_TIMEOUT, 30.0)
    assert retry_timeout(5) == (5.0, 5.0)


def test_retry_recovers_from_transient_network_errors(monkeypatch):
    """连续两次瞬时错误后第三次成功：查询不应失败，且按指数退避等待。"""
    sleeps = _capture_sleeps(monkeypatch)
    client = SteamClient("TEST_KEY", timeout=5, attempts=3)
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, PLAYER_URL, body=requests.exceptions.ConnectionError("10054"))
        rs.add(responses.GET, PLAYER_URL, body=requests.exceptions.Timeout("slow"))
        rs.add(responses.GET, PLAYER_URL, json=_player_response())
        player = client.get_player_summaries(STEAM_ID)

    assert player["personaname"] == load_fixture("steam_data.json")["profile"]["personaname"]
    assert sleeps == [0.6, 1.2]


def test_retry_exhausted_reports_attempt_count(monkeypatch):
    _capture_sleeps(monkeypatch)
    client = SteamClient("TEST_KEY", timeout=5, attempts=3)
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        for _ in range(3):
            rs.add(
                responses.GET,
                PLAYER_URL,
                body=requests.exceptions.ConnectionError("reset"),
            )
        with pytest.raises(SteamError) as excinfo:
            client.get_player_summaries(STEAM_ID)

    message = str(excinfo.value)
    assert "无法连接 Steam API" in message
    assert "已尝试 3 次" in message
    assert "STEAM_PROXY" in message


def test_http_error_is_not_retried():
    """HTTP 500 属于服务端应答，不是瞬时网络错误，必须只请求一次。"""
    client = SteamClient("TEST_KEY", timeout=5, attempts=3)
    with responses.RequestsMock(assert_all_requests_are_fired=True) as rs:
        rs.add(responses.GET, VANITY_URL, status=500)
        with pytest.raises(SteamError, match="API 请求失败"):
            client.resolve_vanity_url("x")
        assert len(rs.calls) == 1


def test_deadline_limits_retries(monkeypatch):
    from unittest.mock import Mock

    from datiaocha.clients.http import request_with_retry

    mock = Mock()
    mock.request.side_effect = requests.ConnectionError("interrupted")
    monkeypatch.setattr("datiaocha.clients.http.time.monotonic", lambda: 10.0)
    with pytest.raises(requests.Timeout):
        request_with_retry(mock, "GET", PLAYER_URL, timeout=(10, 10), deadline=10.5)
    mock.request.assert_called_once_with("GET", PLAYER_URL, timeout=(0.25, 0.25))
    mock.reset_mock()
    with pytest.raises(requests.Timeout):
        request_with_retry(mock, "GET", PLAYER_URL, timeout=(10, 10), deadline=9.0)
    mock.request.assert_not_called()
