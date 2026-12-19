"""测试静态站实际生成物与 /TasteScope/ 子目录，无真实网络依赖。"""

import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
import yaml
from playwright.sync_api import expect
from tools.build_pages import ASSETS, build


@pytest.fixture
def static_page(browser, pages_site):
    context = browser.new_context(accept_downloads=True)
    page = context.new_page()
    errors = []
    calls = []
    page.set_default_timeout(5400)
    page.on("pageerror", lambda e: errors.append(str(e)))

    def route(r):
        url = r.request.url
        parsed = urlparse(url)
        if url.startswith(pages_site) and r.request.method == "GET":
            return r.continue_()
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
    page.goto(pages_site)
    expect(page.locator("#mode")).to_contain_text("GitHub Pages")
    yield page, calls
    context.close()
    assert not errors


def test_pages_safety(tmp_path):
    files = build(tmp_path)
    assert set(files) == set(ASSETS) | {".nojekyll"}
    for blob in files.values():
        assert not any(
            word in blob
            for word in [b"/api/health", b"/api/v3", b"/api/auth", b"STEAM_API_KEY", b"REDIS_URL"]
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
def test_pages_retry(static_page):
    p, calls = static_page
    p.fill("#q", "retry")
    p.press("#q", "Enter")
    expect(p.locator("#retry")).to_be_visible()
    expect(p.locator(".badge")).to_have_text("部分数据")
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
def test_steam_worker_redirect_and_logout(browser, pages_site):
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
        if parsed.path == "/exchange":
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
                result = {}
        route.fulfill(json={"ok": True, **result}, headers=headers)

    context.route("**/*", handle)
    page.goto(pages_site + "#steam")
    expect(page.locator("#identityAction")).to_contain_text("通过 Steam 登录")
    page.click("#identityAction")
    expect(page.locator("#identityAction")).to_contain_text("生成我的报告")
    assert page.url == pages_site + "#steam"
    assert not page.evaluate("JSON.stringify(sessionStorage).includes('temporary-test')")
    page.click("#identityAction")
    expect(page.locator(".identity")).to_contain_text("Worker Test")
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("解谜")
    page.click("#logout")
    expect(page.locator("#identityAction")).to_contain_text("通过 Steam 登录")
    expect(page.locator(".identity")).not_to_contain_text("Worker Test")
    assert calls == ["/start", "/exchange", "/summary", "/genres", "/logout"]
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
