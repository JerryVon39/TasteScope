"""用 Chromium 和临时 HTTPS 站点走完整浏览器流程，拦截所有真实平台请求。"""

import secrets
import socket
import threading
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
from datiaocha.clients.bangumi import BangumiClient
from datiaocha.clients.steam import SteamClient
from datiaocha.web.identity import NS, OP, REQUIRED
from datiaocha.web.production import create_public_app
from playwright.sync_api import expect
from werkzeug.serving import make_server

pytestmark = pytest.mark.e2e


@pytest.fixture
def online(config, store, monkeypatch, browser, request):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    base = f"https://127.0.0.1:{port}"
    config["DATIAOCHA_SITE_URL"] = base
    if getattr(request, "param", True):
        config["STEAM_KEY_OWNER_ID"] = "76561198000000002"
    app = create_public_app(config, store=store)
    monkeypatch.setattr(
        "datiaocha.web.identity.verified_by_steam", lambda p: p.get("openid.sig") == "fake"
    )
    monkeypatch.setattr(
        SteamClient,
        "get_player_summaries",
        lambda self, uid: {
            "personaname": "Public tester",
            "steamid": uid,
            "communityvisibilitystate": 3,
        },
    )
    monkeypatch.setattr(SteamClient, "is_friend", lambda *_: False)
    monkeypatch.setattr(
        SteamClient,
        "get_owned_games",
        lambda *_: [{"appid": 730, "name": "Demo", "playtime_forever": 90}],
    )
    monkeypatch.setattr(SteamClient, "get_recently_played", lambda *_: [])
    monkeypatch.setattr(SteamClient, "get_game_genres", lambda *_: ["动作"])
    monkeypatch.setattr(
        BangumiClient,
        "profile",
        lambda self, q: {"username": q, "id": "2", "name": "Test", "source": "demo"},
    )
    monkeypatch.setattr(BangumiClient, "collections", lambda *_: {"items": [], "total": 0})

    def deny(*args, **kwargs):
        raise AssertionError("意外出站请求")

    monkeypatch.setattr("requests.Session.request", deny)
    httpd = make_server("127.0.0.1", port, app, threaded=True, ssl_context="adhoc")
    thread = threading.Thread(
        target=httpd.serve_forever, daemon=True, kwargs={"poll_interval": 0.05}
    )
    thread.start()
    try:
        context = browser.new_context(ignore_https_errors=True)
        page = context.new_page()
        errors = []
        page.set_default_timeout(6000)
        page.on("pageerror", lambda e: errors.append(str(e)))

        def handle(route):
            url = route.request.url
            if url.startswith(base + "/"):
                return route.continue_()
            if not url.startswith(OP + "?"):
                return route.abort()
            ret = parse_qs(urlsplit(url).query)["openid.return_to"][0]
            uid = "https://steamcommunity.com/openid/id/76561198000000001"
            fields = {
                "mode": "id_res",
                "ns": NS,
                "op_endpoint": OP,
                "return_to": ret,
                "claimed_id": uid,
                "identity": uid,
                "response_nonce": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
                + secrets.token_hex(5),
                "sig": "fake",
                "assoc_handle": "handle",
                "signed": ",".join(sorted(REQUIRED)),
            }
            dest = ret + "&" + urlencode({"openid." + k: v for k, v in fields.items()})
            route.fulfill(status=302, headers={"Location": dest}, body="")

        context.route("**/*", handle)
        page.goto(base)
        expect(page.locator("#identityAction")).to_be_visible()
        yield page
        context.close()
        assert not errors
    finally:
        httpd.shutdown()
        thread.join(3)
        httpd.server_close()


@pytest.mark.parametrize("online", [False], indirect=True)
def test_public_steam(online):
    p = online
    expect(p.locator("#q")).to_be_hidden()
    expect(p.locator("#chooseFile")).to_be_visible()
    p.click("#identityAction")
    expect(p.locator("#identityAction")).to_contain_text("生成我的报告")
    p.click("#identityAction")
    expect(p.locator(".identity h2")).to_contain_text("Public tester")
    p.click("#extend")
    expect(p.locator(".panels")).to_contain_text("动作")
    p.click("#export")
    expect(p.locator("#save")).to_be_hidden()
    p.check("#anonymous")
    expect(p.frame_locator("iframe").locator("h1")).to_have_text("匿名报告")
    with p.expect_download() as dl:
        p.click("#download")
    assert "Public tester" not in dl.value.path().read_text(encoding="utf8")
    p.keyboard.press("Escape")
    p.click("#logout")
    expect(p.locator("#identityAction")).to_contain_text("通过 Steam 登录")
    expect(p.locator(".identity")).not_to_contain_text("Public tester")
    p.reload()
    expect(p.locator("#logout")).to_be_hidden()


def test_guest_rate_limit_keeps_login_and_json_available(online):
    p = online
    expect(p.locator("#q")).to_be_visible()
    expect(p.locator("#identityAction")).to_be_visible()
    expect(p.locator("#chooseFile")).to_be_visible()
    p.fill("#q", "76561198000000003")
    p.click("#submit")
    expect(p.locator(".identity")).to_contain_text("公开查询")
    p.click("#extend")
    expect(p.locator(".panels")).to_contain_text("动作")
    p.click("#submit")
    expect(p.locator("#retry")).to_contain_text("等待")
    expect(p.locator("#submit")).to_be_disabled()
    expect(p.locator("#identityAction")).to_be_enabled()
    p.set_input_files(
        "#steamFile",
        {
            "name": "offline.json",
            "mimeType": "application/json",
            "buffer": b'{"response":{"game_count":0}}',
        },
    )
    expect(p.locator(".identity")).to_contain_text("JSON 导入")
    expect(p.locator("#submit")).to_be_disabled()
    p.click("#identityAction")
    expect(p.locator("#identityAction")).to_contain_text("生成我的报告")
    p.click("#identityAction")
    expect(p.locator(".identity h2")).to_contain_text("Public tester")
    expect(p.locator(".detail")).not_to_contain_text("公开查询")


def test_public_bangumi_and_policy(online):
    p = online
    p.set_viewport_size({"width": 360, "height": 830})
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
    p.locator(".policyLink").first.click()
    expect(p.locator("#regions")).to_contain_text("测试环境")
    p.keyboard.press("Escape")
    expect(p.locator("#feedback")).to_have_attribute(
        "href", "https://github.com/example/datiaocha/issues"
    )
    p.click("#bangumi")
    p.fill("#q", "guest")
    p.press("#q", "Enter")
    expect(p.locator(".badge")).to_have_text("调查报告")
    expect(p.locator(".identity")).to_contain_text("guest")
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
