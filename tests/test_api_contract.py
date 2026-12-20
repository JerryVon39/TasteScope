"""真实 Flask 路由，模拟第三方网络。"""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pytest
import requests
import responses
from datiaocha import create_app
from datiaocha.errors import AppError
from datiaocha.reports.storage import save_report
from datiaocha.services.steam_service import parse_query
from datiaocha.settings import Settings, load_settings
from datiaocha.web import Budget

KEY = "SENSITIVE-test-placeholder"
URL = "/api/v3/steam/summary"
UID = "76561198000000001"
PLAYER = re.compile("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/.*")
GAMES = re.compile("https://api.steampowered.com/IPlayerService/GetOwnedGames/.*")
RECENT = re.compile("https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/.*")
STORE = re.compile("https://store.steampowered.com/api/appdetails.*")


@pytest.fixture
def client(tmp_path):
    return create_app(Settings(api_key=KEY, output_dir=tmp_path), local=True).test_client()


def test_load_settings(monkeypatch, tmp_path):
    monkeypatch.setenv("DATIAOCHA_HOST", "0.0.0.0")
    monkeypatch.delenv("BANGUMI_MIRROR", raising=False)
    cfg = load_settings(tmp_path / "missing")
    assert cfg.host == "127.0.0.1" and not cfg.bangumi_mirror
    monkeypatch.setenv("BANGUMI_MIRROR", "1")
    assert load_settings(tmp_path / "missing").bangumi_mirror


@pytest.mark.parametrize(
    "q",
    [
        "",
        "bad!",
        "https://example.org/id/test",
        "https://steamcommunity.com/profiles/1",
        "x" * 260,
        123,
        None,
        [],
    ],
)
def test_invalid_input(client, q):
    assert client.post(URL, json={"q": q}).status_code == 400


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        (UID, UID),
        ("https://steamcommunity.com/id/hello/?tag=1", "hello"),
        ("steamcommunity.com/profiles/" + UID, UID),
    ],
)
def test_parse(q, expected):
    assert parse_query(q) == expected


@pytest.mark.parametrize("failure", [403, 429, 500, "html", "timeout", "connection"])
@responses.activate
def test_key_never_returned(client, caplog, failure, monkeypatch):
    monkeypatch.setattr("datiaocha.clients.http.time.sleep", lambda _: None)
    if isinstance(failure, int):
        responses.add(responses.GET, PLAYER, status=failure, body=KEY)
    else:
        responses.add(
            responses.GET,
            PLAYER,
            body={
                "html": KEY,
                "timeout": requests.Timeout(KEY),
                "connection": requests.ConnectionError(KEY),
            }[failure],
        )
    resp = client.post(URL, json={"q": UID})
    assert resp.status_code == (429 if failure == 429 else 502)
    assert KEY not in (resp.text + caplog.text)
    assert "api.steampowered.com" not in resp.text


def upstream(games, recent):
    responses.add(
        responses.GET, PLAYER, json={"response": {"players": [{"personaname": "Tester"}]}}
    )
    responses.add(responses.GET, GAMES, json={"response": games})
    responses.add(responses.GET, RECENT, json={"response": recent})


@responses.activate
def test_summary_and_genres(client, monkeypatch):
    games = [
        {"appid": i, "name": str(i), "playtime_forever": i, "playtime_2weeks": 1} for i in range(32)
    ]
    upstream({"games": games}, {"games": games, "total_count": 32})
    data = client.post(URL, json={"q": UID}).json
    assert data["id"] == UID and len(data["recent"]) == 32
    assert len(responses.calls) == 3 and "count=" not in responses.calls[2].request.url
    assert "report_html" not in data and KEY not in str(data)
    for i in [0, 1, 100]:
        assert (
            client.post(
                "/api/v3/steam/genres", json={"ticket": data["ticket"], "id": i}
            ).status_code
            == 403
        )
    assert client.post("/api/v3/steam/genres", json={"ticket": "x", "id": 31}).status_code == 403
    monkeypatch.setattr("datiaocha.clients.steam.time.sleep", lambda _: None)
    responses.add(
        responses.GET,
        STORE,
        json={"31": {"success": True, "data": {"genres": [{"description": "动作"}]}}},
    )
    assert client.post("/api/v3/steam/genres", json={"ticket": data["ticket"], "id": 31}).json[
        "genres"
    ] == ["动作"]


@responses.activate
def test_overfull_library_is_partial_without_store_ticket(client):
    upstream(
        {"game_count": 0, "games": [{"appid": 1, "playtime_forever": 60}]},
        {"total_count": 0},
    )
    data = client.post(URL, json={"q": UID}).json
    assert data["games"] is None and data["recent"] == []
    assert data["warnings"] and data["ticket"] is None


@responses.activate
def test_invisible_vs_empty(client):
    upstream({}, {"total_count": 0})
    data = client.post(URL, json={"q": UID}).json
    assert data["games"] is None and data["recent"] == [] and data["warnings"]
    assert data["ticket"] is None


@responses.activate
def test_partial(client):
    upstream({"game_count": 0}, {"total_count": 12, "games": []})
    data = client.post(URL, json={"q": UID}).json
    assert data["games"] == [] and data["recent"] is None and data["warnings"]


def test_budget(monkeypatch):
    now = [0]
    monkeypatch.setattr("datiaocha.web.time.monotonic", lambda: now[0])
    budget = Budget(2, 10)
    budget()
    budget()
    with pytest.raises(AppError) as failure:
        budget()
    assert failure.value.status == 429
    now[0] = 11
    budget()


def test_local_and_online(tmp_path, client):
    path = "/api/v3/local/save"
    report = {
        "name": "<script>sample</script>",
        "source": "data",
        "caption": "a",
        "sections": [{"title": "<x>", "note": "ok", "rows": [["<img>", "v", "d"]]}],
    }
    body = {"platform": "steam", "id": "123", "report": report}
    assert (
        create_app(Settings(output_dir=tmp_path)).test_client().post(path, json=body).status_code
        == 404
    )
    assert client.post(path, json=body, headers={"Origin": "https://other.test"}).status_code == 403
    assert client.post(path, json=body, headers={"Host": "other.test"}).status_code == 403
    assert (
        client.post(path, json=body, environ_base={"REMOTE_ADDR": "192.168.1.2"}).status_code == 403
    )
    assert client.post(path, json={"html": "sample"}).status_code == 400
    res = client.post(path, json=body)
    assert res.status_code == 200 and "path" not in res.json and "url" not in res.json
    filename = res.json["relative_path"]
    html = (tmp_path / filename).read_text(encoding="utf8")
    assert "<script>" not in html and "&lt;img&gt;" in html and "default-src 'none'" in html
    for prefix in ["/output/", "/api/reports/"]:
        assert client.get(prefix + filename).status_code == 404


def test_missing_key_and_limits(tmp_path):
    c = create_app(Settings(output_dir=tmp_path)).test_client()
    assert c.post(URL, json={"q": UID}).status_code == 503
    assert c.post(URL, json={"q": "a" * 9000}).status_code == 413
    assert c.post(URL, json=["x"]).status_code == 400
    assert c.get("/api/health").json["version"] == "5.0.0"
    assert c.get("/api/health").json["local"] is False


def test_atomic(tmp_path):
    def save(i):
        return save_report(str(i), "steam", "same", "id", tmp_path, datetime(2026, 1, 1))

    with ThreadPoolExecutor(8) as pool:
        files = list(pool.map(save, range(24)))
    assert len({f["filename"] for f in files}) == 24
    assert all((tmp_path / f["relative_path"]).read_text() == str(i) for i, f in enumerate(files))


@responses.activate
def test_private_hours_not_unplayed(client):
    upstream(
        {"games": [{"appid": 1}, {"appid": 2, "playtime_forever": 0}]}, {"games": [{"appid": 1}]}
    )
    data = client.post(URL, json={"q": UID}).json
    assert data["games"][0]["minutes"] is None
    assert data["games"][1]["minutes"] == 0
    assert data["recent"][0]["recent"] is None
    assert data["warnings"] and not data["ticket"]


@responses.activate
@pytest.mark.parametrize("players", [[None], {"x": 1}, [{"personaname": ["bad"]}]])
def test_bad_steam_profile(client, players):
    responses.add(responses.GET, PLAYER, json={"response": {"players": players}})
    assert client.post(URL, json={"q": UID}).status_code == 502


@responses.activate
def test_missing_steam_player(client):
    responses.add(responses.GET, PLAYER, json={"response": {"players": []}})
    assert client.post(URL, json={"q": UID}).status_code == 404


@responses.activate
def test_invalid_timestamp_and_repeated_games(client):
    responses.add(
        responses.GET,
        PLAYER,
        json={"response": {"players": [{"timecreated": "invalid", "personaname": "Alice"}]}},
    )
    responses.add(responses.GET, GAMES, json={"response": {"games": [{"appid": 1}, {"appid": 1}]}})
    responses.add(responses.GET, RECENT, json={"response": {"total_count": 0}})
    result = client.post(URL, json={"q": UID}).json
    assert result["created"] is None and result["games"] is None and result["warnings"]


def test_limit_wait_time_separate_from_write_limit(client):
    for _ in range(15):
        assert client.post("/api/v3/local/save", json={}).status_code == 400
    res = client.post("/api/v3/local/save", json={})
    assert res.status_code == 429 and 0 < int(res.headers["Retry-After"]) <= 60
    assert client.get("/api/health").status_code == 200


def test_connection_probe_quota_is_isolated(client):
    url = "/api/steam-probe"
    assert client.post(url, json={"q": "anyone"}).status_code == 400
    for _ in range(9):
        assert client.post(url, json={}).json == {
            "ok": True,
            "configured": True,
            "guest": True,
            "probe": True,
        }
    assert client.post(url, json={}).status_code == 429
    assert client.post(URL, json={}).status_code == 400
    assert client.get("/art/last-train.webp", buffered=True).mimetype == "image/webp"


@responses.activate
def test_loopback_steam_summary_limit(client):
    upstream({"game_count": 0}, {"total_count": 0})
    for _ in range(6):
        assert client.post(URL, json={"q": UID}).status_code == 200
    blocked = client.post(URL, json={"q": UID})
    assert blocked.status_code == 429 and 0 < int(blocked.headers["Retry-After"]) <= 60
    assert len(responses.calls) == 18
    assert client.get("/api/health").status_code == 200


def test_bad_export_input(client, tmp_path):
    doc = {
        "name": "sample",
        "caption": "c",
        "source": "offline",
        "sections": [{"title": "test", "note": "", "rows": [["1", "2", "3"]]}],
    }
    for identifier in (["test"], {}, "X" * 128):
        assert (
            client.post(
                "/api/v3/local/save", json={"platform": "steam", "report": doc, "id": identifier}
            ).status_code
            == 400
        )
    doc["sections"][0]["bars"] = [1000]
    assert (
        client.post("/api/v3/local/save", json={"platform": "steam", "report": doc}).status_code
        == 400
    )
    assert not list(tmp_path.iterdir())


def test_failed_write_leaves_no_empty_html(tmp_path):
    with pytest.raises(UnicodeError):
        save_report(chr(0xD800), "steam", "test", "1", tmp_path)
    assert not list(tmp_path.rglob("*.html"))
