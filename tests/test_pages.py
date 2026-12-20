"""测试静态站实际生成物与 /TasteScope/ 子目录，无真实网络依赖。"""

import json
import socket
import sys
from contextlib import ExitStack, contextmanager
from http.client import HTTPResponse
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlparse

import pytest
import yaml
from playwright.sync_api import expect
from tools import build_pages
from tools.build_pages import ASSETS, build


def is_cover_request(request):
    return request.resource_type == "image" and urlparse(request.url).hostname in {
        "lain.bgm.tv",
        "lain.bangumi.lol",
        "shared.fastly.steamstatic.com",
        "shared.akamai.steamstatic.com",
        "shared.cloudflare.steamstatic.com",
        "cdn.akamai.steamstatic.com",
        "cdn.cloudflare.steamstatic.com",
    }


@pytest.fixture
def static_page(browser, pages_site, request):
    context = browser.new_context(accept_downloads=True)
    page = context.new_page()
    errors = []
    failures = []
    calls = []
    page.set_default_timeout(5400)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "requestfailed",
        lambda r: (
            failures.append((urlparse(r.url).path, r.failure))
            if r.url.startswith(pages_site)
            else None
        ),
    )

    def route(r):
        url = r.request.url
        parsed = urlparse(url)
        if url.startswith(pages_site) and r.request.method == "GET":
            return r.continue_()
        if is_cover_request(r.request):
            return r.abort()
        if parsed.netloc != "api.bgm.tv" or r.request.method != "GET":
            errors.append("unexpected request " + url)
            return r.abort()
        calls.append(parsed)
        assert "cookie" not in r.request.headers
        assert "referer" not in r.request.headers
        headers = {"Access-Control-Allow-Origin": "*", "Content-Type": "application/json"}

        def send(data, status=200):
            r.fulfill(headers=headers, body=json.dumps(data), status=status)

        if parsed.path.endswith("/collections"):
            offset = int(parse_qs(parsed.query)["offset"][0])
            if "/retry/" in url and offset == 50 and sum(c == parsed for c in calls) == 1:
                return send({}, 502)
            total = 4 if "/tags/" in url else 1000
            return send(
                {
                    "total": total,
                    "data": [
                        {
                            "subject_id": i,
                            "rate": 9,
                            "type": 2,
                            "subject": {
                                "name": "动画 " + str(i),
                                "score": 7,
                                "tags": [{"name": "科幻"}],
                                "date": "2021-01-01",
                            },
                        }
                        for i in range(offset + 1, min(total, offset + 50) + 1)
                    ],
                }
            )
        if "/subjects/" in url:
            return send({"tags": [{"name": "音乐"}], "rating": {"score": 7.2}})
        if parsed.path.endswith("/missing"):
            return send({}, 404)
        return send({"id": 234, "username": parsed.path.split("/")[-1], "nickname": "测试作者"})

    context.route("**/*", route)
    try:
        page.goto(pages_site)
        expect(page.locator("#mode"), f"静态页启动失败 {failures} {errors}").to_contain_text(
            "GitHub Pages"
        )
        yield page, calls
    except Exception:
        folder = Path(__file__).parent / "e2e" / "screenshots"
        folder.mkdir(exist_ok=True)
        page.screenshot(path=folder / (request.node.name + ".png"), timeout=3000)
        raise
    finally:
        context.close()
    assert not errors


def test_pages_safety(tmp_path):
    files = build(tmp_path)
    assert set(files) == set(ASSETS) | {".nojekyll"}
    for blob in files.values():
        assert not any(
            word in blob
            for word in [
                b"/api/health",
                b"/api/v3",
                b"/api/auth",
                b"STEAM_API_KEY",
                b"REDIS_URL",
                b"STEAM_KEY_OWNER_ID",
                b"STEAM_GUEST_OWNER_ID",
                b"STEAM_GUEST_API_KEY",
                b"TOKEN_KEY",
            ]
        )
    assert b"connect-src 'self' https://api.bgm.tv" in files["index.html"]
    assert b'src="./js/main.js"' in files["index.html"]
    (tmp_path / ".env").write_text("test", encoding="utf8")
    with pytest.raises(ValueError):
        build(tmp_path)
    workflow = yaml.load(
        (Path(__file__).parents[1] / ".github/workflows/pages.yml").read_text(encoding="utf8"),
        Loader=yaml.BaseLoader,
    )
    assert list(workflow["on"]) == ["workflow_dispatch"]
    assert workflow["jobs"]["build"]["steps"][-1]["with"]["path"] == "dist/pages"


def test_windows_preview_launcher_keeps_fixed_port(monkeypatch, capsys):
    launcher = (Path(__file__).parents[1] / "start-pages.bat").read_text(encoding="utf8")
    command = next(line.split() for line in launcher.splitlines() if "build_pages.py" in line)
    monkeypatch.setattr(sys, "argv", command[2:])
    files = {}
    monkeypatch.setattr(build_pages, "build", lambda _dest: files)
    ports = []

    def busy(_files, port):
        ports.append(port)
        raise OSError("address already in use")

    monkeypatch.setattr(build_pages, "preview_server", busy)
    with pytest.raises(SystemExit, match="1"):
        build_pages.main()
    assert ports == [3457]
    assert "127.0.0.1:3457" in capsys.readouterr().err


def test_preview_accepts_burst_of_modules_before_first_handler():
    # Model two tabs connecting while the server thread is waiting to be scheduled.
    files = build_pages.site_files()
    modules = [name for name in files if name.endswith(".js")][:12]
    with build_pages.preview_server(files) as server, ExitStack() as clients:
        waiting = []
        for name in modules:
            conn = clients.enter_context(socket.create_connection(server.server_address, timeout=3))
            conn.sendall(f"GET {build_pages.PREFIX}{name} HTTP/1.0\r\n\r\n".encode())
            waiting.append((name, conn))
        server.timeout = 3
        for _ in waiting:
            server.handle_request()
        for name, conn in waiting:
            with HTTPResponse(conn) as response:
                response.begin()
                assert response.status == 200
                assert response.read() == files[name]


@pytest.mark.e2e
def test_static_history_survives_preview_restart(browser):
    files = build_pages.site_files()

    @contextmanager
    def preview(port=0):
        with build_pages.preview_server(files, port) as server:
            thread = Thread(
                target=server.serve_forever, daemon=True, kwargs={"poll_interval": 0.05}
            )
            thread.start()
            try:
                yield server.server_port
            finally:
                server.shutdown()
                thread.join(3)

    archive = {
        "format": "tastescope-history",
        "version": 1,
        "snapshots": [
            {
                "id": "10000000-0000-0000-0000-000000000000",
                "version": 1,
                "platform": "bangumi",
                "account": "123",
                "name": "重启后的历史",
                "recordedAt": "2026-05-01T03:00:00Z",
                "partial": False,
                "scope": 2,
                "items": [],
            }
        ],
    }
    with browser.new_context() as context:
        context.route("https://**/*", lambda route: route.abort())
        page = context.new_page()
        with preview() as port:
            origin = f"http://127.0.0.1:{port}{build_pages.PREFIX}"
            page.goto(origin)
            page.click("#openHistory")
            page.check("#historyEnabled")
            page.set_input_files(
                "#historyFile",
                {
                    "name": "history.json",
                    "mimeType": "application/json",
                    "buffer": json.dumps(archive).encode(),
                },
            )
            expect(page.locator("#historyStatus")).to_contain_text("已导入 1 份")
        with preview(port):
            page.goto(origin)
            page.click("#openHistory")
            expect(page.locator("#historyEnabled")).to_be_checked()
            expect(page.locator("#historyDetail")).to_contain_text("重启后的历史")


@pytest.mark.e2e
def test_pages_bangumi(static_page):
    p, calls = static_page
    expect(p.locator("#bangumi")).to_have_attribute("aria-current", "page")
    p.fill("#q", "https://bgm.tv/user/demo/")
    p.press("#q", "Enter")
    expect(p.locator(".badge")).to_have_text("调查报告")
    assert len(calls) == 21
    assert [parse_qs(c.query)["offset"][0] for c in calls[1:]] == [
        str(i) for i in range(0, 1000, 50)
    ]
    expect(p.locator(".metrics")).to_contain_text("9.00")
    expect(p.locator(".metrics")).to_contain_text("2.00")
    p.click("#next")
    p.click("#steam")
    p.go_back()
    expect(p.locator(".pager")).to_contain_text("2 /")
    assert len(calls) == 21
    p.click("#export")
    expect(p.locator("#save")).to_be_hidden()
    p.select_option("#scope", "all")
    expect(p.frame_locator("iframe").locator("main")).to_contain_text("共 1000 项")


@pytest.mark.e2e
@pytest.mark.parametrize("probe", [None, 200, 429, 502])
def test_pages_retry(static_page, probe):
    p, calls = static_page
    p.fill("#q", "retry")
    p.press("#q", "Enter")
    expect(p.locator("#retry")).to_be_visible()
    expect(p.locator(".badge")).to_have_text("部分数据")
    if probe:
        p.route(
            "**/users/hoshinagi",
            lambda r: r.fulfill(
                status=probe,
                json={"id": 42},
                headers={
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Expose-Headers": "Retry-After",
                    "Retry-After": "1",
                },
            ),
        )
        p.click("#bangumiProbe")
        if probe == 429:
            expect(p.locator("#retry")).to_be_disabled()
            expect(p.locator("#bangumiRouteStatus")).to_contain_text("频繁")
        expect(p.locator("#bangumiProbe")).to_be_enabled()
        expect(p.locator("#retry")).to_be_visible()
    p.click("#retry")
    expect(p.locator(".badge")).to_have_text("调查报告")
    assert len(calls) == 22 and calls[2] == calls[3]


@pytest.mark.e2e
def test_switch_while_probing_keeps_collection_retry(static_page):
    p, calls = static_page
    p.fill("#q", "retry")
    p.press("#q", "Enter")
    expect(p.locator("#retry")).to_be_visible()
    pending = []
    p.route("**/users/hoshinagi", lambda route: pending.append(route))
    with p.expect_request("**/users/hoshinagi"):
        p.click("#bangumiProbe")
    expect(p.locator("#bangumiProbe")).to_be_disabled()
    p.click("#steam")
    pending[0].fulfill(status=502, json={}, headers={"Access-Control-Allow-Origin": "*"})
    p.click("#bangumi")
    expect(p.locator("#bangumiProbe")).to_be_enabled()
    expect(p.locator("#bangumiRouteStatus")).not_to_contain_text("正在检测")
    p.click("#retry")
    expect(p.locator(".badge")).to_have_text("调查报告")
    assert len(calls) == 22 and calls[2] == calls[3]


@pytest.mark.e2e
def test_pages_optional_tags(static_page):
    p, calls = static_page
    p.fill("#q", "tags")
    p.press("#q", "Enter")
    p.click("#extend")
    expect(p.locator("#message")).to_contain_text("已补全 4")
    expect(p.locator(".panels")).to_contain_text("音乐")
    assert len(calls) == 6


@pytest.mark.e2e
def test_import_offline_private(static_page):
    p, calls = static_page
    p.click("#steam")
    expect(p.locator("#lookup")).to_be_hidden()
    expect(p.locator("#steamAccess")).to_be_hidden()
    expect(p.locator("#chooseFile")).to_be_visible()
    p.context.set_offline(True)
    req = []
    p.on("request", lambda request: req.append(request.url))
    raw = json.dumps(
        {
            "response": {
                "games": [{"appid": 1, "name": "<em>恶意标题</em>", "playtime_forever": 180}]
            },
            "avatar": "https://example.org/hidden",
            "key": "private",
            "ticket": "private",
        }
    )
    p.set_input_files(
        "#steamFile", {"name": "test.json", "mimeType": "application/json", "buffer": raw.encode()}
    )
    expect(p.locator(".metrics")).to_contain_text("3 小时")
    expect(p.locator(".panels em")).to_have_count(0)
    expect(p.locator("#extend")).to_have_count(0)
    p.click("#export")
    expect(p.locator("#save")).to_be_hidden()
    expect(p.frame_locator("iframe").locator("main")).to_contain_text("<em>恶意标题</em>")
    with p.expect_download() as dl:
        p.click("#download")
    html = dl.value.path().read_text(encoding="utf8")
    assert "&lt;em&gt;" in html and "private" not in html and "<em>" not in html
    with p.expect_download() as dl:
        p.click("#poster")
    assert dl.value.path().read_bytes().startswith(bytes([137, 80, 78, 71]))
    assert calls == [] and req == []


@pytest.mark.e2e
def test_imported_steam_explicit_export_covers(static_page):
    p, _ = static_page
    p.click("#steam")
    covers = []

    def track_cover(route):
        covers.append(route.request.url)
        route.abort()

    p.route("https://shared.fastly.steamstatic.com/**/80/header.jpg", track_cover)
    raw = {"response": {"games": [{"appid": 80, "name": "A", "playtime_forever": 42}]}}
    p.set_input_files(
        "#steamFile",
        {"name": "test.json", "mimeType": "application/json", "buffer": json.dumps(raw).encode()},
    )
    expect(p.locator("#message")).to_contain_text("未上传")
    expect(p.locator("#steamChartCovers")).not_to_be_checked()
    p.click("#export")
    expect(p.locator("#download")).to_be_enabled()
    assert not covers
    p.check("#exportCovers")
    expect(p.locator("#download")).to_be_enabled()
    assert covers == [
        "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/80/header.jpg"
    ]
    p.keyboard.press("Escape")
    expect(p.locator("#steamChartCovers")).not_to_be_checked()


@pytest.mark.e2e
def test_drop_and_example(static_page):
    p, calls = static_page
    p.set_viewport_size({"width": 360, "height": 800})
    p.click("#steam")
    p.click("#howFile")
    with p.expect_download() as dl:
        p.click("#exampleJson")
    payload = dl.value.path().read_text(encoding="utf8")
    assert json.loads(payload)["demo"] is True
    p.keyboard.press("Escape")
    p.locator("#dropZone").evaluate(
        """(el,text)=>{const dt=new DataTransfer();dt.items.add(new File([text],'drop.json',{type:'application/json'}));el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))}""",
        payload,
    )
    expect(p.locator("#message")).to_contain_text("未上传")
    expect(p.locator(".identity")).to_contain_text("示例游戏库")
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
    p.set_input_files(
        "#steamFile", {"name": "bad.json", "mimeType": "application/json", "buffer": b"{"}
    )
    expect(p.locator("#message")).to_contain_text("无法解析 JSON")
    expect(p.locator(".identity")).to_contain_text("示例游戏库")
    assert calls == []


@pytest.mark.e2e
@pytest.mark.parametrize("logout_status", [200, 502])
def test_steam_worker_redirect_and_logout(browser, pages_site, logout_status):
    import base64
    import hashlib

    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(6000)
    calls = []
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    worker = json.loads((Path(__file__).resolve().parents[1] / "pages/config.json").read_text())[
        "worker"
    ]
    from mimetypes import guess_type

    from tools.build_pages import site_files

    pages_site = "https://jerryvon39.github.io/TasteScope/"
    files = site_files()
    origin = pages_site.split("/TasteScope")[0]
    challenge = ""

    def handle(route):
        nonlocal challenge
        req = route.request
        if req.url.startswith(pages_site):
            name = urlparse(req.url).path.removeprefix("/TasteScope/") or "index.html"
            kind = "text/javascript" if name.endswith(".js") else guess_type(name)[0]
            return route.fulfill(body=files[name], content_type=kind + "; charset=utf-8")
        if is_cover_request(req):
            return route.abort()
        assert req.url.startswith(worker + "/")
        parsed = urlparse(req.url)
        headers = {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
        }
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        calls.append(parsed.path)
        if parsed.path == "/start":
            challenge = parse_qs(parsed.query)["challenge"][0]
            return route.fulfill(
                content_type="text/html",
                body=f"<script>location.replace('{pages_site}#steam-code=test-code')</script>",
            )
        assert req.method == "POST"
        assert "cookie" not in req.headers
        if parsed.path == "/guest-summary":
            assert "authorization" not in req.headers
            assert req.post_data_json == {"q": "guest"}
            result = {
                "id": "76561198000000003",
                "name": "Guest Test",
                "guest": True,
                "games": [{"id": 5, "title": "Public game", "minutes": 180}],
                "recent": [],
                "ticket": "guest-ticket",
                "warnings": [],
            }
        elif parsed.path == "/guest-genres":
            assert "authorization" not in req.headers
            assert req.post_data_json == {"id": 5, "ticket": "guest-ticket"}
            result = {"genres": ["公开分类"], "appType": "game"}
        elif parsed.path == "/exchange":
            assert "authorization" not in req.headers
            body = req.post_data_json
            assert body["code"] == "test-code"
            assert (
                base64.urlsafe_b64encode(hashlib.sha256(body["verifier"].encode()).digest())
                .decode()
                .rstrip("=")
                == challenge
            )
            result = {"token": "temporary-test"}
        else:
            assert req.headers["authorization"] == "Bearer temporary-test"
            if parsed.path == "/summary":
                assert req.post_data_json == {}
                result = {
                    "id": "76561198000000001",
                    "name": "Worker Test",
                    "games": [{"id": 1, "title": "Example", "minutes": 120}],
                    "recent": [],
                    "warnings": [],
                    "ticket": "test-ticket",
                }
            elif parsed.path == "/genres":
                assert req.post_data_json == {"ticket": "test-ticket", "id": 1}
                result = {"genres": ["解谜"]}
            else:
                assert parsed.path == "/logout"
                if logout_status != 200:
                    return route.fulfill(status=logout_status, json={"ok": False}, headers=headers)
                result = {}
        route.fulfill(json={"ok": True, **result}, headers=headers)

    context.route("**/*", handle)
    page.goto(pages_site + "#steam")
    expect(page.locator("#identityAction")).to_contain_text("通过 Steam 登录")
    page.set_viewport_size({"width": 360, "height": 800})
    expect(page.locator("#lookup")).to_be_visible()
    expect(page.locator("#chooseFile")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.fill("#q", "guest")
    page.click("#submit")
    expect(page.locator(".identity")).to_contain_text("Guest Test")
    expect(page.locator(".detail")).to_contain_text("访客查询")
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("公开分类")
    page.click("#identityAction")
    expect(page.locator("#identityAction")).to_contain_text("生成我的报告")
    assert page.url == pages_site + "#steam"
    assert not page.evaluate("JSON.stringify(sessionStorage).includes('temporary-test')")
    page.fill("#q", "guest")
    page.click("#submit")
    expect(page.locator(".identity")).to_contain_text("Guest Test")
    expect(page.locator("#identityAction")).to_contain_text("生成我的报告")
    page.click("#identityAction")
    expect(page.locator(".identity")).to_contain_text("Worker Test")
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("解谜")
    page.click("#logout")
    expect(page.locator("#identityAction")).to_contain_text("通过 Steam 登录")
    expect(page.locator("#logout")).to_be_hidden()
    if logout_status != 200:
        expect(page.locator("#message")).to_contain_text("未能确认服务端撤销")
    expect(page.locator(".identity")).not_to_contain_text("Worker Test")
    assert calls == [
        "/guest-summary",
        "/guest-genres",
        "/start",
        "/exchange",
        "/guest-summary",
        "/summary",
        "/genres",
        "/logout",
    ]
    if logout_status != 200:
        page.click("#identityAction")
        expect(page.locator("#identityAction")).to_contain_text("生成我的报告")
        assert calls[-2:] == ["/start", "/exchange"]
    assert not errors
    context.close()


def test_rejects_untrusted_worker_origin():
    from tools.build_pages import site_files

    for url in [
        "http://tastescope-steam.fake.workers.dev",
        "https://other.test",
        "https://tastescope-steam.test.workers.dev/extra",
    ]:
        with pytest.raises(ValueError):
            site_files(url)


@pytest.mark.e2e
def test_share_cover_retry_and_downloaded_pixels(browser):
    import base64

    base = "https://jerryvon39.github.io/TasteScope/"
    relay = "https://tastescope-steam.jerryvon39.workers.dev"
    files = build_pages.site_files(relay)
    calls = []
    with browser.new_context(accept_downloads=True) as context:
        p = context.new_page()
        p.set_default_timeout(12000)
        marker = p.evaluate("""() => {
          const c = document.createElement('canvas')
          c.width = c.height = 8
          const ctx = c.getContext('2d')
          ctx.fillStyle = '#11ee22'
          ctx.fillRect(0, 0, 8, 8)
          return c.toDataURL().split(',')[1]
        }""")

        def route(r):
            req = r.request
            if req.url.startswith(base):
                name = urlparse(req.url).path.removeprefix("/TasteScope/") or "index.html"
                mime = (
                    "text/javascript"
                    if name.endswith(".js")
                    else "text/css"
                    if name.endswith(".css")
                    else "text/html"
                )
                return r.fulfill(body=files[name], content_type=mime + "; charset=utf-8")
            if not req.url.startswith(relay + "/bangumi/cover/"):
                return r.abort()
            calls.append(req.url)
            assert not {"cookie", "authorization", "referer"}.intersection(req.headers)
            return r.fulfill(
                headers={"Access-Control-Allow-Origin": "https://jerryvon39.github.io"},
                status=502 if len(calls) == 1 else 200,
                content_type="image/png",
                body=base64.b64decode(marker),
            )

        context.route("**/*", route)
        p.goto(base + "#bangumi")
        p.click("#sharePoster")
        assert not calls
        p.check("#shareArt")
        expect(p.locator("#shareStatus")).to_contain_text("部分图片不可用")
        p.uncheck("#shareArt")
        p.check("#shareArt")
        expect(p.locator("#shareDownload")).to_be_enabled()
        expect(p.locator("#shareStatus")).to_be_empty()
        assert len(calls) == 2 and calls[0] == calls[1]
        with p.expect_download() as dl:
            p.click("#shareDownload")
        png = base64.b64encode(dl.value.path().read_bytes()).decode()
        rgba = p.evaluate(
            """async encoded => {
          const img = new Image()
          img.src = 'data:image/png;base64,' + encoded
          await img.decode()
          const ctx = document.createElement('canvas').getContext('2d')
          ctx.drawImage(img, 600, 450, 1, 1, 0, 0, 1, 1)
          return [...ctx.getImageData(0, 0, 1, 1).data]
        }""",
            png,
        )
        assert rgba == [17, 238, 34, 255]


@pytest.mark.e2e
@pytest.mark.parametrize("direct_failure", ["timeout", "service-unavailable"])
def test_bangumi_connection_modes(browser, direct_failure):
    from tools.build_pages import site_files

    base = "https://jerryvon39.github.io/TasteScope/"
    origin = "https://jerryvon39.github.io"
    relay = "https://tastescope-steam.jerryvon39.workers.dev"
    assets = site_files(relay)
    calls = []

    with browser.new_context() as context:
        page = context.new_page()

        def respond(route):
            url = urlparse(route.request.url)
            if route.request.url.startswith(base):
                name = url.path.removeprefix("/TasteScope/") or "index.html"
                mime = (
                    "text/javascript"
                    if name.endswith(".js")
                    else "text/css"
                    if name.endswith(".css")
                    else "text/html"
                )
                return route.fulfill(body=assets[name], content_type=mime + "; charset=utf-8")
            if is_cover_request(route.request):
                return route.abort()
            direct = url.hostname == "api.bgm.tv"
            assert direct or route.request.url.startswith(relay + "/bangumi/")
            assert route.request.method == "GET"
            calls.append((direct, url.path))
            headers = {
                "Access-Control-Allow-Origin": origin,
                "Access-Control-Expose-Headers": "Retry-After",
            }
            if direct and url.path.endswith("/rate"):
                return route.fulfill(status=429, headers={**headers, "Retry-After": "60"})
            if direct and url.path.endswith("/denied"):
                return route.fulfill(status=403, headers=headers)
            if direct and url.path.endswith("/sample"):
                if direct_failure == "timeout":
                    return route.abort("timedout")
                return route.fulfill(status=503, headers=headers)
            data = (
                {"data": [], "total": 0}
                if url.path.endswith("/collections")
                else {"id": 42, "nickname": "Bangumi test", "username": "sample"}
            )
            return route.fulfill(json=data, headers=headers)

        def query(name):
            page.fill("#q", name)
            page.press("#q", "Enter")

        context.route("**/*", respond)
        page.goto(base + "#bangumi")
        query("denied")
        expect(page.locator("#message")).to_contain_text("拒绝")
        assert calls == [(True, "/v0/users/denied")]
        query("rate")
        expect(page.locator("#retry")).to_contain_text("等待")
        assert calls[-1] == (True, "/v0/users/rate") and len(calls) == 2

        page.reload()
        query("sample")
        expect(page.locator(".identity")).to_contain_text("Bangumi test")
        expect(page.locator("#bangumiRouteStatus")).to_contain_text("Cloudflare 转发")
        expect(page.locator("#submit")).to_be_enabled()
        assert calls[2:] == [
            (True, "/v0/users/sample"),
            (False, "/bangumi/users/sample"),
            (False, "/bangumi/users/sample/collections"),
        ]

        page.select_option("#bangumiRoute", "direct")
        page.click("#bangumiProbe")
        expect(page.locator("#message")).to_contain_text("连接正常 · 官方直连")
        assert calls[-1] == (True, "/v0/users/hoshinagi")
        page.select_option("#bangumiRoute", "relay")
        page.click("#bangumiProbe")
        expect(page.locator("#message")).to_contain_text("连接正常 · Cloudflare 转发")
        assert calls[-1] == (False, "/bangumi/users/hoshinagi")


@pytest.mark.e2e
@pytest.mark.parametrize(
    ("fragment", "notice"),
    [
        ("?auth_error=cookie#steam-failed", "登录 Cookie"),
        ("?auth_error=provider-403#steam-failed", "HTTP 403"),
        ("?auth_error=signature#steam-failed", "未确认"),
        ("?auth_error=untrusted#steam-failed", "Steam 验证失败"),
        ("#steam-code=lost", "同一个标签页"),
        ("#steam-cancel", "已取消登录"),
    ],
)
def test_login_messages(browser, fragment, notice):
    from tools.build_pages import site_files

    files = site_files()
    base = "https://jerryvon39.github.io/TasteScope/"
    with browser.new_context() as context:
        page = context.new_page()

        def handle(route):
            if is_cover_request(route.request):
                return route.abort()
            path = urlparse(route.request.url).path.removeprefix("/TasteScope/") or "index.html"
            mime = (
                "text/javascript"
                if path.endswith(".js")
                else "text/css"
                if path.endswith(".css")
                else "text/html"
            )
            route.fulfill(body=files[path], content_type=mime + "; charset=utf-8")

        context.route(base + "**", handle)
        page.goto(base + fragment)
        expect(page.locator("#message")).to_contain_text(notice)
        assert "untrusted" not in page.locator("#message").inner_text()
        assert page.url == base + "#steam"
        expect(page.locator("#logout")).to_be_hidden()


def test_alternate_only_with_approved_https_origin():
    main = "https://tastescope-steam.test.workers.dev"
    for candidate in [
        "http://api.example.org",
        "https://api.example.org:8000",
        "https://other.test",
        "https://api.example.org/extra",
    ]:
        with pytest.raises(ValueError):
            build_pages.site_files(main, alternate=candidate, approved_host="api.example.org")
    site = build_pages.site_files(
        main, alternate="https://api.example.org", approved_host="api.example.org"
    )
    assert b"https://api.example.org" in site["index.html"]
    assert b"https://api.example.org" in site["js/runtime.js"]


@pytest.mark.e2e
def test_steam_connection_probe_and_safe_preview(browser):
    from mimetypes import guess_type

    site = "https://jerryvon39.github.io/TasteScope/"
    relay = "https://tastescope-steam.test.workers.dev"
    files = build_pages.site_files(
        relay, alternate="https://api.example.org", approved_host="api.example.org"
    )
    calls = []
    stage = "success"
    with browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as ctx:
        p = ctx.new_page()
        p.set_default_timeout(7000)
        errors = []
        p.on("pageerror", lambda e: errors.append(str(e)))

        def serve(r):
            url = urlparse(r.request.url)
            if r.request.url.startswith(site):
                name = url.path.removeprefix("/TasteScope/") or "index.html"
                mime = "text/javascript" if name.endswith(".js") else guess_type(name)[0]
                return r.fulfill(body=files[name], content_type=mime)
            if not r.request.url.startswith(relay):
                return r.abort()
            calls.append(url.path)
            assert not {"authorization", "cookie", "referer"}.intersection(r.request.headers)
            headers = {
                "Access-Control-Allow-Origin": "https://jerryvon39.github.io",
                "Access-Control-Expose-Headers": "Retry-After",
            }
            if url.path == "/health":
                if stage == "offline":
                    return r.abort()
                return r.fulfill(json={"ok": True, "configured": True}, headers=headers)
            if url.path == "/probe":
                assert r.request.post_data == "{}"
                if stage == "probe-limited":
                    return r.fulfill(status=429, headers={**headers, "Retry-After": "60"})
                if stage == "invalid":
                    return r.fulfill(
                        body="<html>SECRET</html>", content_type="text/html", headers=headers
                    )
                return r.fulfill(
                    json={"ok": True, "probe": True, "configured": True, "guest": True},
                    headers=headers,
                )
            assert url.path == "/guest-summary"
            if stage == "limited":
                return r.fulfill(
                    status=429, body="SECRET", headers={**headers, "Retry-After": "60"}
                )
            return r.fulfill(
                json={
                    "ok": True,
                    "id": "76561198000000001",
                    "name": "Sample Private",
                    "games": [],
                    "recent": [],
                    "warnings": [],
                },
                headers=headers,
            )

        ctx.route("**/*", serve)
        p.goto(site + "#steam")
        expect(p.locator("#steamProbe")).to_be_visible()
        assert calls == []
        stage = "probe-limited"
        p.select_option("#steamRoute", "auto")
        p.fill("#q", "private-account")
        p.click("#submit")
        expect(p.locator("#message")).to_contain_text("连接检测过于频繁")
        expect(p.locator("#steamProbe")).to_be_disabled()
        expect(p.locator("#submit")).to_be_disabled()
        expect(p.locator("#retry")).to_be_disabled()
        assert calls == ["/health", "/probe"]
        p.select_option("#steamRoute", "primary")
        expect(p.locator("#submit")).to_be_enabled()
        expect(p.locator("#retry")).to_be_enabled()
        stage = "success"
        p.click("#retry")
        expect(p.locator("#message")).to_have_text("游戏库查询成功。")
        assert calls == ["/health", "/probe", "/guest-summary"]
        expect(p.locator("#steamProbe")).to_be_disabled()
        p.reload()
        calls.clear()
        p.fill("#q", "private-account")
        p.click("#submit")
        expect(p.locator("#message")).to_have_text("游戏库查询成功。")
        p.fill("#keyword", "my-filter")
        stage = "limited"
        p.fill("#q", "other-account")
        p.click("#submit")
        expect(p.locator("#message")).to_contain_text("上次的结果（Sample Private）")
        expect(p.locator("#retry")).to_be_disabled()
        for scenario, expected in [
            ("offline", "GET 未通过"),
            ("invalid", "POST 未通过"),
            ("success", "连接检测通过"),
        ]:
            stage = scenario
            p.click("#steamProbe")
            expect(p.locator("#probeResult")).to_contain_text(expected)
            expect(p.locator("#submit")).to_be_disabled()
            expect(p.locator("#keyword")).to_have_value("my-filter")
            expect(p.locator("#q")).to_have_value("other-account")
        assert calls == ["/guest-summary"] * 2 + [
            "/health",
            "/health",
            "/probe",
            "/health",
            "/probe",
        ]
        p.click("#probeDetails summary")
        p.click("#copyProbe")
        expect(p.locator("#copyNotice")).to_contain_text("已复制")
        output = p.evaluate("navigator.clipboard.readText()")
        assert "HTTP 429" in output and "HTTP 200" in output
        assert not any(
            s in output
            for s in [
                "other-account",
                "private-account",
                "Sample Private",
                "76561198000000001",
                "SECRET",
                "http:",
                "https:",
                "my-filter",
            ]
        )
        p.click("#bangumi")
        expect(p.locator("#connectionPanel")).to_be_hidden()
        assert not errors
