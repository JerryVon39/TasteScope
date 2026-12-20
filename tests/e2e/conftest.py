"""浏览器 → 实际 Flask 路由。仅替换上游客户端，所有报告使用临时目录。"""

import threading

import pytest
from datiaocha import create_app
from datiaocha.clients.bangumi import BangumiClient
from datiaocha.clients.steam import SteamClient
from datiaocha.errors import AppError
from datiaocha.settings import Settings
from werkzeug.serving import make_server


@pytest.fixture
def site(tmp_path, monkeypatch, request):
    def offline(*args, **kwargs):
        raise AssertionError("不允许真实外部请求")

    monkeypatch.setattr("requests.Session.request", offline)
    calls = []
    wait = threading.Event()

    def profile(self, q):
        return {"id": "100", "name": "测试作者", "username": q, "source": self.host}

    def collections(self, q, offset):
        calls.append((q, offset))
        if q == "slow":
            wait.wait(4)
        if q == "retry" and offset == 50 and calls.count(("retry", 50)) == 1:
            raise AppError("请重试", 502)
        if q == "throttle":
            raise AppError("请求频繁", 429, retry_after=12)
        if q == "fail":
            raise AppError("读取失败", 502)
        if q == "dup" and offset:
            offset = 0
        n = 1000 if q == "large" else 60
        if q == "short":
            n = 4
        if q == "changed" and offset:
            n = 55
        return {
            "total": n,
            "items": [
                {
                    "id": str(i),
                    "title": f"作品 {i}",
                    "rate": 9 if i % 2 else 0,
                    "score": 7.3,
                    "year": "2020",
                    "type": 2 if i % 2 else 1,
                    "tags": ["动画"],
                }
                for i in range(offset, min(offset + 50, n))
            ],
        }

    def subject(self, path):
        calls.append(path)
        if path == "subjects/1":
            raise AppError("条目不可见", 404)
        return {"tags": [{"name": "音乐"}]}

    monkeypatch.setattr(BangumiClient, "get", subject)
    monkeypatch.setattr(BangumiClient, "profile", profile)
    monkeypatch.setattr(BangumiClient, "collections", collections)
    monkeypatch.setattr(
        SteamClient, "get_player_summaries", lambda *_: {"personaname": "星野<em>test</em>"}
    )
    monkeypatch.setattr(
        SteamClient,
        "get_owned_games",
        lambda *_: [
            {"appid": i + 1, "name": f"Game {i}", "playtime_forever": t}
            for i, t in enumerate([600, 300, 100, 0])
        ],
    )
    monkeypatch.setattr(
        SteamClient,
        "get_recently_played",
        lambda *_: [{"appid": i + 1, "playtime_2weeks": 10} for i in range(12)],
    )
    monkeypatch.setattr(SteamClient, "get_game_genres", lambda *_: ["解谜", "冒险"])
    app = create_app(
        Settings(
            api_key="test-only",
            output_dir=tmp_path,
            autosave_reports=request.node.name == "test_autosave",
        ),
        local=request.node.name != "test_web",
    )
    httpd = make_server("127.0.0.1", 0, app, threaded=True)
    thread = threading.Thread(
        target=httpd.serve_forever, daemon=True, kwargs={"poll_interval": 0.04}
    )
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_port}", calls, wait
    wait.set()
    httpd.shutdown()
    thread.join(3)
    httpd.server_close()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    if report.when == "call":
        item.ui_failed = report.failed


@pytest.fixture
def page(site, browser, request):
    from contextlib import suppress
    from pathlib import Path

    with browser.new_context(
        viewport={"width": 1280, "height": 900}, accept_downloads=True
    ) as context:
        # External artwork must not change timing or add a network dependency to local UI tests.
        context.route("https://**/*", lambda r: r.abort())
        p = context.new_page()
        errors = []
        failures = []
        downloads = []
        p.on("pageerror", lambda e: errors.append(str(e)))
        p.on(
            "requestfailed",
            lambda r: (
                failures.append((r.url.split("?")[0], r.failure))
                if r.url.startswith(site[0])
                else None
            ),
        )
        p.on("download", lambda d: downloads.append(d.suggested_filename))
        p.set_default_timeout(8000)
        ready = False
        try:
            p.goto(site[0])
            p.wait_for_selector("#mode:not(:empty)")
            ready = True
            yield p
        finally:
            if not ready or getattr(request.node, "ui_failed", False) or errors:
                with suppress(Exception):
                    folder = Path(__file__).parent / "screenshots"
                    folder.mkdir(exist_ok=True)
                    image = folder / (request.node.name + ".png")
                    p.screenshot(path=str(image), timeout=3000)
                    flags = p.evaluate("""()=>({
                        startup: document.querySelector('#mode')?.textContent,
                        size: document.querySelector('#shareSize')?.value,
                        waiting: document.querySelector('#shareDownload')?.disabled,
                        previewReady: !document.querySelector('#download')?.disabled,
                        viewport:[innerWidth,innerHeight]
                    })""")
                    print(
                        "UI state",
                        flags,
                        "downloads",
                        downloads,
                        "requests",
                        failures,
                        "errors",
                        errors,
                        "screenshot",
                        image,
                    )
        assert not errors
