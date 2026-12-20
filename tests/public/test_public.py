import json
import secrets
import tomllib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
import responses
import yaml
from datiaocha import __version__
from datiaocha.clients.steam import SteamClient
from datiaocha.errors import AppError
from datiaocha.web.identity import NS, OP, REQUIRED
from datiaocha.web.production import create_public_app
from redis import RedisError

BASE = "https://app.test"
ID = "76561198000000001"
COOKIE = "__Host-dtc"
QUERY = "/api/v3/steam/summary"
LOGIN = "/api/auth/login"
GUEST = "/api/v3/steam/guest-summary"
GUEST_GENRES = "/api/v3/steam/guest-genres"
OWNER = "76561198000000002"


def post(c, path, payload=None, **headers):
    return c.post(path, base_url=BASE, json=payload or {}, headers={"Origin": BASE, **headers})


@pytest.fixture
def guest_site(config, store):
    config["STEAM_KEY_OWNER_ID"] = OWNER
    return create_public_app(config, store=store)


def mock_guest(mock, *, visibility=3, owned=None, identifier=ID):
    api = "https://api.steampowered.com/"
    mock.get(
        api + "ISteamUser/ResolveVanityURL/v1/", json={"response": {"success": 1, "steamid": ID}}
    )
    mock.get(
        api + "ISteamUser/GetPlayerSummaries/v2/",
        json={
            "response": {
                "players": [
                    {
                        "steamid": identifier,
                        "personaname": "Visible",
                        "communityvisibilitystate": visibility,
                        "timecreated": 123,
                        "loccountrycode": "ZZ",
                    }
                ]
            }
        },
    )
    games = {"game_count": 1, "games": [{"appid": 730, "name": "Test", "playtime_forever": 100}]}
    mock.get(
        api + "IPlayerService/GetOwnedGames/v1/",
        json={"response": games if owned is None else owned},
    )
    mock.get(
        api + "IPlayerService/GetRecentlyPlayedGames/v1/",
        json={
            "response": {
                "games": [{"appid": 730, "playtime_2weeks": 10}, {"appid": 999, "name": "Hidden"}]
            }
        },
    )


@pytest.mark.parametrize(
    "q",
    [
        ID,
        "Example",
        "steamcommunity.com/id/Example/",
        "https://steamcommunity.com/profiles/" + ID + "/?l=english",
    ],
)
def test_guest_public_and_ticket_isolation(guest_site, q, store, monkeypatch):
    c = guest_site.test_client()
    assert c.get("/api/health", base_url=BASE).json["steamGuest"]
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock)
        response = post(c, GUEST, {"q": q})
        assert response.status_code == 200
        assert all("Cookie" not in call.request.headers for call in mock.calls)
        assert len(mock.calls) == (4 if "Example" in q else 3)
    report = response.json
    assert report["guest"] and report["name"] == "Visible"
    assert report["id"] == ID and report["games"][0]["minutes"] == 100
    assert len(report["recent"]) == 1 and "Hidden" not in response.text
    assert "country" not in report and "created" not in report
    assert "test-only" not in response.text and OWNER not in response.text
    assert "no-store" in response.headers["Cache-Control"] and "Set-Cookie" not in response.headers
    data = {"id": 730, "ticket": report["ticket"]}
    monkeypatch.setattr(
        SteamClient,
        "get_store_metadata",
        lambda *_: {"genres": ["RPG"], "appType": "game", "cover": None},
    )
    assert post(c, GUEST_GENRES, data).json["genres"] == ["RPG"]
    assert post(c, GUEST_GENRES, {**data, "id": 999}).status_code == 403
    other = c.post(
        GUEST_GENRES,
        json=data,
        base_url=BASE,
        headers={"Origin": BASE},
        environ_base={"REMOTE_ADDR": "192.0.2.1"},
    )
    assert other.status_code == 403
    assert post(c, QUERY, {"q": ID}).status_code == 401
    signed_in(c)
    assert post(c, "/api/v3/steam/genres", data).status_code == 403
    keys = store.keys(guest_site.extensions["shared"].prefix + "*")
    assert not any(ID in key or "Example" in key or "127.0.0.1" in key for key in keys)


@pytest.mark.parametrize(
    "params,status",
    [
        ({"visibility": 1}, 403),
        ({"visibility": 2}, 403),
        ({"identifier": OWNER}, 403),
        ({"owned": {}}, 403),
        ({"owned": {"game_count": 5, "games": []}}, 502),
    ],
)
def test_guest_private_or_invalid_library(guest_site, params, status):
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock, **params)
        r = post(guest_site.test_client(), GUEST, {"q": ID})
        assert r.status_code == status
        assert "games" not in r.json and "ticket" not in r.json and "Visible" not in r.text
        assert not any("RecentlyPlayed" in call.request.url for call in mock.calls)


@pytest.mark.parametrize(
    "update", [{"STEAM_GUEST_ENABLED": "0"}, {"STEAM_GUEST_API_KEY": "incomplete"}]
)
def test_guest_pause_and_missing_reader_do_not_fall_back(config, store, update):
    config.update(STEAM_KEY_OWNER_ID=OWNER, **update)
    client = create_public_app(config, store=store).test_client()
    assert post(client, "/api/steam-probe").json["guest"] is False
    assert post(client, GUEST, {"q": ID}).status_code == 503
    assert post(client, GUEST_GENRES, {}).status_code == 503
    assert post(client, LOGIN).status_code == 200


def test_opt_in_tool_identity_is_pinned_and_never_falls_back(config, store):
    config.update(STEAM_KEY_OWNER_ID=OWNER, STEAM_TOOL_ACCOUNT_ID=ID)
    c = create_public_app(config, store=store).test_client()
    assert post(c, GUEST, {"q": ID}).status_code == 503
    config.update(STEAM_GUEST_API_KEY="tool-key", STEAM_GUEST_OWNER_ID=ID)
    c = create_public_app(config, store=store).test_client()
    assert post(c, GUEST, {"q": ID}).status_code == 403
    with responses.RequestsMock() as mock:
        mock.get("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/", status=403)
        assert post(c, GUEST, {"q": OWNER}).status_code == 502
        assert len(mock.calls) == 1 and "key=tool-key" in mock.calls[0].request.url


def test_guest_config_and_input_validation(public, guest_site):
    assert post(public.test_client(), GUEST, {"q": ID}).status_code == 503
    c = guest_site.test_client()
    assert post(c, GUEST, {"q": "https://example.org/id/A"}).status_code == 400
    assert post(c, GUEST, {"q": [ID, OWNER]}).status_code == 400
    assert post(c, GUEST, {"q": ID, "extra": 1}).status_code == 400
    assert post(c, GUEST, {"q": ID}, Origin="https://other.test").status_code == 403
    assert post(c, GUEST, {"q": ID}, Authorization="invalid").status_code == 400


def test_guest_alternate_reader_and_missing_playtime(config, store):
    config.update(
        STEAM_GUEST_API_KEY="secondary-test-only",
        STEAM_GUEST_OWNER_ID=ID,
        STEAM_KEY_OWNER_ID=OWNER,
    )
    app = create_public_app(config, store=store)
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock, owned={"game_count": 1, "games": [{"appid": 730}]})
        r = post(app.test_client(), GUEST, {"q": ID})
        assert r.status_code == 200 and r.json["games"][0]["minutes"] is None
        assert r.json["ticket"] is None and r.json["warnings"]
        assert all("secondary-test-only" in call.request.url for call in mock.calls)


@pytest.mark.parametrize("target", [OWNER, ID])
def test_guest_does_not_read_friend_list_or_exclude_key_owner(guest_site, target):
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock, identifier=target)
        response = post(guest_site.test_client(), GUEST, {"q": target})
        assert response.status_code == 200 and response.json["id"] == target
        assert response.json["games"][0]["id"] == 730
        assert len(mock.calls) == 3
        assert all("GetFriendList" not in call.request.url for call in mock.calls)


def test_guest_owner_still_requires_public_profile(guest_site):
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock, identifier=OWNER, visibility=2)
        response = post(guest_site.test_client(), GUEST, {"q": OWNER})
        assert response.status_code == 403 and "games" not in response.json
        assert len(mock.calls) == 1


def test_two_devices_sharing_source_keep_guest_and_probe_limits_separate(guest_site, monkeypatch):
    the_clients = [guest_site.test_client(), guest_site.test_client()]
    monkeypatch.setattr(
        SteamClient,
        "get_player_summaries",
        lambda _, uid: {"steamid": uid, "communityvisibilitystate": 3, "personaname": "demo"},
    )
    monkeypatch.setattr(SteamClient, "get_owned_games", lambda *_: [])
    monkeypatch.setattr(SteamClient, "get_recently_played", lambda *_: [])
    for i in range(5):
        response = post(the_clients[i % 2], GUEST, {"q": str(int(ID) + i)})
        assert response.status_code == (200 if i < 4 else 429)
    for i in range(10):
        assert post(the_clients[i % 2], "/api/steam-probe").status_code == 200
    assert post(the_clients[0], "/api/steam-probe").status_code == 429
    assert post(the_clients[0], LOGIN).status_code == 200


def test_guest_limits_shared_across_instances(config, store, guest_site):
    c = guest_site.test_client()
    second = create_public_app(config, store=store).test_client()
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        mock_guest(mock, owned={"game_count": 0})
        assert post(c, GUEST, {"q": ID}).json["games"] == []
        again = post(second, GUEST, {"q": "Example"})
        assert again.status_code == 429 and 0 < int(again.headers["Retry-After"]) <= 10
        assert len(mock.calls) == 4
        for _ in range(2):
            assert post(c, GUEST, {"q": ID}).status_code == 429
        blocked = post(second, GUEST, {"q": OWNER})
        assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) > 10
        prefix = guest_site.extensions["shared"].prefix + "quota:"
        assert store.zcard(prefix + "steam-web") == store.zcard(prefix + "guest-web") == 4
    signed_in(c)
    assert c.get("/api/health", base_url=BASE).json["logged_in"]


def assertion(url):
    return_url = parse_qs(urlsplit(url).query)["openid.return_to"][0]
    nonce = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") + secrets.token_hex(8)
    user = "https://steamcommunity.com/openid/id/" + ID
    args = {
        "ns": NS,
        "op_endpoint": OP,
        "return_to": return_url,
        "mode": "id_res",
        "sig": "sample",
        "identity": user,
        "claimed_id": user,
        "response_nonce": nonce,
        "assoc_handle": "a",
        "signed": ",".join(sorted(REQUIRED)),
    }
    return return_url, {"openid." + k: v for k, v in args.items()}


def callback(c, url, fields):
    return c.get(url + "&" + urlencode(fields), base_url=BASE)


def signed_in(c):
    start = post(c, LOGIN)
    assert start.status_code == 200
    url, fields = assertion(start.json["url"])
    with responses.RequestsMock() as mock:
        mock.post(OP, body="ns:" + NS + "\nis_valid:true\n")
        result = callback(c, url, fields)
        assert "check_authentication" in mock.calls[0].request.body
        assert result.status_code == 303 and result.location == "/?login=ok#steam"
    return c.get_cookie(COOKIE, domain="app.test")


@pytest.mark.parametrize(
    "field,value",
    [
        ("DATIAOCHA_MODE", "local"),
        ("DATIAOCHA_SITE_URL", "http://example.org"),
        ("DATIAOCHA_SITE_URL", "https://app.test/other"),
        ("DATIAOCHA_SECRET_KEY", "weak"),
        ("DATIAOCHA_REPOSITORY", "https://example.org/a/b"),
        ("DATIAOCHA_DATA_REGIONS", ""),
        ("BANGUMI_DEVELOPER", ""),
    ],
)
def test_production_config(config, store, field, value):
    with pytest.raises(RuntimeError):
        create_public_app({**config, field: value}, store=store)


@pytest.mark.parametrize(
    "url",
    [
        "",
        "redis://localhost",
        "rediss://localhost",
        "rediss://user:pw@redis.test?ssl_cert_reqs=none",
    ],
)
def test_tls_required(config, url):
    with pytest.raises(RuntimeError):
        create_public_app({**config, "REDIS_URL": url})


def test_live_routes(public):
    c = public.test_client()
    r = c.get("/api/health", base_url=BASE)
    assert not r.json["local"] and r.json["public"] and not r.json["logged_in"]
    assert "test-only" not in r.text and "no-store" in r.headers["Cache-Control"]
    assert post(c, "/api/v3/local/save").status_code == 404
    assert c.post(QUERY, base_url=BASE, json={}).status_code == 403
    assert post(c, QUERY, Origin="https://other.test").status_code == 403
    assert post(c, QUERY).status_code == 401
    assert post(c, "/api/v3/steam/genres").status_code == 401
    assert c.get("/api/health", base_url="https://other.test").status_code in {400, 403}
    assert c.get("/output/a.html", base_url=BASE).status_code == 404


def test_two_workers_login_and_logout(public, config, store, monkeypatch):
    c = public.test_client()
    cookie = signed_in(c)
    assert cookie.secure and cookie.http_only and cookie.same_site == "Lax" and cookie.path == "/"
    second = create_public_app(config, store=store).test_client()
    second.set_cookie(COOKIE, cookie.value, domain="app.test")
    assert second.get("/api/health", base_url=BASE).json["logged_in"]
    assert post(c, QUERY, {"q": "someone-else"}).status_code == 403
    seen = []
    monkeypatch.setattr(
        SteamClient,
        "get_player_summaries",
        lambda self, q: seen.append(q) or {"personaname": "Test"},
    )
    monkeypatch.setattr(
        SteamClient, "get_owned_games", lambda *_: [{"appid": 730, "playtime_forever": 45}]
    )
    monkeypatch.setattr(SteamClient, "get_recently_played", lambda *_: [])
    monkeypatch.setattr(SteamClient, "get_game_genres", lambda self, g: seen.append(g) or ["冒险"])
    res = post(c, QUERY)
    assert seen == [ID]
    body = {"ticket": res.json["ticket"], "id": 730}
    assert post(second, "/api/v3/steam/genres", body).json["genres"] == ["冒险"]
    assert post(c, "/api/v3/steam/genres", body).status_code == 200
    assert seen == [ID, 730]
    other = public.test_client()
    signed_in(other)
    assert post(other, "/api/v3/steam/genres", body).status_code == 403
    assert post(c, "/api/auth/logout").json["ok"]
    assert post(second, QUERY).status_code == 401
    assert ID not in str(store.keys(public.extensions["shared"].prefix + "*"))


@pytest.mark.parametrize(
    "bad",
    [
        "op_endpoint",
        "identity",
        "claimed_id",
        "return_to",
        "signed",
        "assoc_handle",
        "mode",
        "sig",
        "ns",
        "response_nonce",
        "old",
        "state",
        "duplicate",
        "rejected",
        "timeout",
    ],
)
@responses.activate
def test_auth_rejects_unverified(public, bad):
    c = public.test_client()
    url, fields = assertion(post(c, LOGIN).json["url"])
    if bad == "old":
        fields["openid.response_nonce"] = (datetime.now(UTC) - timedelta(minutes=20)).strftime(
            "%Y-%m-%dT%H:%M:%SZabc"
        )
    elif bad == "state":
        url += "x"
    elif bad == "duplicate":
        url += "&openid.sig=duplicate"
    elif bad == "rejected":
        responses.post(OP, body="is_valid:false\n")
    elif bad == "timeout":
        import requests

        responses.post(OP, body=requests.Timeout())
    else:
        fields["openid." + bad] = ""
    assert callback(c, url, fields).location == "/?login=failed#steam"
    assert post(c, QUERY).status_code == 401


def test_one_time_state_and_nonce(public):
    c = public.test_client()
    url, fields = assertion(post(c, LOGIN).json["url"])
    initial = c.get_cookie(COOKIE, domain="app.test").value
    with responses.RequestsMock() as mock:
        mock.post(OP, body="is_valid:true\n")
        assert callback(c, url, fields).location == "/?login=ok#steam"
        c.set_cookie(COOKIE, initial, domain="app.test")
        assert callback(c, url, fields).location == "/?login=failed#steam"
        url2, next_fields = assertion(post(c, LOGIN).json["url"])
        next_fields["openid.response_nonce"] = fields["openid.response_nonce"]
        assert callback(c, url2, next_fields).location == "/?login=failed#steam"
        assert len(mock.calls) == 2


def test_redis_error_closed(public, monkeypatch):
    def fail(*a, **k):
        raise RedisError("private connection")

    monkeypatch.setattr(public.extensions["shared"].client, "eval", fail)
    res = post(public.test_client(), LOGIN)
    assert res.status_code == 503 and "private connection" not in res.text


def test_shared_limits(config, store):
    config["VERCEL"] = "1"
    a, b = [create_public_app(config, store=store).test_client() for _ in range(2)]
    assert post(a, LOGIN).status_code == 403
    for i in range(12):
        res = post(a if i % 2 else b, LOGIN, **{"X-Vercel-Forwarded-For": "192.0.2.1"})
        assert res.status_code == 200
    assert (
        post(
            b, LOGIN, **{"X-Vercel-Forwarded-For": "192.0.2.1", "X-Forwarded-For": "192.0.2.2"}
        ).status_code
        == 429
    )
    assert post(b, LOGIN, **{"X-Vercel-Forwarded-For": "192.0.2.2"}).status_code == 200


def test_concurrent_limit(public):
    shared = public.extensions["shared"]

    def reserve(_):
        try:
            shared.limit("test", 8)
            return True
        except AppError as e:
            assert e.status == 429
            return False

    with ThreadPoolExecutor(8) as pool:
        assert sum(pool.map(reserve, range(20))) == 8
    with shared.exclusive("query", 15), pytest.raises(AppError):
        with shared.exclusive("query", 15):
            pass
    with shared.exclusive("query", 15):
        pass


def test_oversized_response(public):
    @public.get("/api/big")
    def big():
        return {"d": "x" * 4300000}

    res = public.test_client().get("/api/big", base_url=BASE)
    assert res.status_code == 413 and not res.json["ok"]


def test_assets_and_config(public):
    repo = Path(__file__).resolve().parents[2]
    meta = tomllib.loads((repo / "pyproject.toml").read_text(encoding="utf-8"))
    assert meta["project"]["version"] == __version__
    assert meta["project"]["dependencies"] == (repo / "requirements.txt").read_text().splitlines()
    assert meta["tool"]["vercel"]["entrypoint"] == "app:app"
    config = json.loads((repo / "vercel.json").read_text())
    assert config["framework"] == "flask"
    with public.test_client().get("/", base_url=BASE, buffered=True) as res:
        for item in config["headers"][0]["headers"]:
            assert res.headers[item["key"]] == item["value"]
    for file in (repo / "public").rglob("*"):
        if file.is_file():
            assert file.suffix in {".html", ".js", ".css", ".webp"}
    ci = yaml.safe_load((repo / ".github/workflows/ci.yml").read_text(encoding="utf8"))
    assert ci["permissions"] == {"contents": "read"} and ci["jobs"]["verify"]["steps"]


def test_public_without_steam_can_serve_bangumi(config, store, monkeypatch):
    from datiaocha.clients.bangumi import BangumiClient

    config.pop("STEAM_API_KEY")
    monkeypatch.setenv("STEAM_API_KEY", "unexpected-local-key")
    monkeypatch.setenv("DATIAOCHA_AUTOSAVE", "1")
    app = create_public_app(config, store=store)
    c = app.test_client()
    health = c.get("/api/health", base_url=BASE).json
    assert not health["steam"] and not health["autosave"] and not health["mirror"]
    assert post(c, LOGIN).status_code == 503
    monkeypatch.setattr(BangumiClient, "profile", lambda self, q: {"name": q})
    assert post(c, "/api/v3/bangumi/profile", {"q": "demo"}).json["name"] == "demo"


def test_expired_session_and_cancel(public, store):
    c = public.test_client()
    url, _ = assertion(post(c, LOGIN).json["url"])
    assert callback(c, url, {"openid.mode": "cancel"}).location == "/?login=cancel#steam"
    signed_in(c)
    keys = store.keys(public.extensions["shared"].prefix + "session:*")
    assert len(keys) == 1 and 0 < store.ttl(keys[0]) <= 3600
    store.delete(keys[0])
    assert post(c, QUERY).status_code == 401
    assert not c.get("/api/health", base_url=BASE).json["logged_in"]


def test_failed_login_does_not_follow_redirect(public):
    c = public.test_client()
    url, args = assertion(post(c, LOGIN).json["url"])
    with responses.RequestsMock() as mock:
        mock.post(OP, status=302, headers={"Location": "https://other.test/"})
        assert callback(c, url, args).location == "/?login=failed#steam"
        assert len(mock.calls) == 1


def test_request_budget_spans_workers_and_retries(config, store, public, monkeypatch):
    import requests

    c = public.test_client()
    signed_in(c)
    monkeypatch.setattr("datiaocha.clients.http.time.sleep", lambda _: None)
    with responses.RequestsMock() as mock:
        import re

        mock.get(re.compile("https://api.steampowered.com/.*"), body=requests.Timeout())
        assert post(c, QUERY).status_code == 502
        assert len(mock.calls) == 2
    other = create_public_app(config, store=store).extensions["shared"]
    assert store.zcard(other.prefix + "quota:steam-web") == 2
    with pytest.raises(AppError) as err:
        other.limit("steam-web", 2, 86400)
    assert err.value.status == 429 and err.value.retry_after > 86000


def test_unconfigured_factory_is_loopback_only():
    from datiaocha import create_app
    from datiaocha.settings import Settings

    c = create_app(Settings()).test_client()
    assert c.get("/api/health", environ_base={"REMOTE_ADDR": "192.0.2.1"}).status_code == 403
