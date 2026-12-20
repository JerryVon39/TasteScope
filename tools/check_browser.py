"""Cross-engine local UI check. Uses an isolated loopback Flask server, never production."""

import argparse
import json
import logging
import sys
import tempfile
import threading
from mimetypes import guess_type
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from werkzeug.serving import make_server

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from datiaocha import create_app  # noqa: E402
from datiaocha.settings import Settings  # noqa: E402
from tools.build_pages import site_files  # noqa: E402

OUT = ROOT / ".local" / "preview"


def check_pages(browser, name):
    """Render the hosted layout with a local build and all network traffic intercepted."""
    site = "https://jerryvon39.github.io/TasteScope/"
    files = site_files("https://tastescope-steam.test.workers.dev")
    with browser.new_context(reduced_motion="reduce", service_workers="block") as context:
        calls, errors = [], []

        def serve(route):
            url = route.request.url
            if not url.startswith(site):
                if route.request.resource_type in ("xhr", "fetch"):
                    calls.append(urlsplit(url).path)
                return route.abort()
            key = urlsplit(url).path.removeprefix("/TasteScope/") or "index.html"
            if key not in files:
                return route.abort()
            mime = "text/javascript" if key.endswith(".js") else guess_type(key)[0]
            return route.fulfill(body=files[key], content_type=mime)

        context.route("**/*", serve)
        page = context.new_page()
        page.set_default_timeout(15000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        for platform in ("bangumi", "steam"):
            page.goto(site + "#" + platform)
            expect(page.locator("body")).to_have_attribute("data-platform", platform)
            expect(page.locator("#mode")).to_contain_text("Cloudflare")
            page.evaluate("document.fonts.ready.then(()=>true)")
            for width in (320, 390, 768, 1366):
                page.set_viewport_size({"width": width, "height": 900})
                page.evaluate("window.scrollTo(0,0)")
                if platform == "steam":
                    for button in ("#identityAction", "#chooseFile", "#steamProbe", "#submit"):
                        expect(page.locator(button)).to_be_visible()
                page.locator("#hero").screenshot(path=OUT / f"{name}-{width}-{platform}-hero.png")
                for selector in ("html", ".nav", "#hero", "#lookup"):
                    assert page.locator(selector).evaluate(
                        "el => el.scrollWidth <= el.clientWidth+1"
                    ), (platform, width, selector)
        assert not calls, calls
        assert not errors, errors
        print(name, "Pages responsive layout OK", flush=True)


def check(browser, name, origin, width, dark):
    with browser.new_context(
        viewport={"width": width, "height": 900},
        color_scheme="dark" if dark else "light",
        reduced_motion="reduce",
        has_touch=width <= 430,
        accept_downloads=True,
    ) as context:
        page = context.new_page()
        page.set_default_timeout(15000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        context.route("https://**/*", lambda r: r.abort())

        def shot(stage):
            for sel in ("html", "dialog[open]"):
                for box in page.locator(sel).all():
                    assert box.evaluate("el => el.scrollWidth <= el.clientWidth+1"), (
                        name,
                        width,
                        stage,
                        sel,
                    )
            page.screenshot(path=OUT / f"{name}-{width}-{stage}.png")

        try:
            page.goto(origin + "#steam", wait_until="domcontentloaded")
            expect(page.locator("#mode")).to_contain_text("本地模式", timeout=15000)
            page.evaluate("document.fonts.ready.then(()=>true)")
            page.wait_for_load_state("load")
            shot("steam")
            page.click("#steamProbe")
            expect(page.locator("#probeResult")).to_contain_text("连接检测通过", timeout=16000)
            page.click("#probeDetails summary")
            assert "HTTP 200" in page.inner_text("#probePreview")
            shot("probe")
            page.click("#closeProbe")
            page.click("#openDuo")
            raw = {
                "format": "tastescope-steam",
                "version": 1,
                "libraryScope": "all",
                "name": "旅人 B",
                "games": [
                    {"id": x, "title": "Test " + str(x), "minutes": n * 94, "appType": "game"}
                    for n, x in enumerate([3932890, 1973530, 271590, 105600])
                ],
                "recent": [],
            }
            page.set_input_files(
                "#duoInput",
                {
                    "name": "case.json",
                    "mimeType": "application/json",
                    "buffer": json.dumps(raw).encode(),
                },
            )
            expect(page.locator("#duoResult")).to_be_visible()
            expect(page.locator("#duoDraw")).to_be_enabled()
            shot("duo")
            page.click("#duoClose")
            page.click("#bangumi")
            expect(page.locator("#posterMode")).to_be_attached()
            page.evaluate("window.scrollTo(0,0)")
            page.evaluate(
                "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))"
            )
            shot("bangumi")
            page.click("#openDiscover")
            page.check("#discoverSide0")
            page.check("#discoverSide1")
            expect(page.locator("#discoverCross article").first).to_be_visible()
            shot("tastes")
            page.click("#discoverClose")
            page.click("#sharePoster")
            page.check("#shareGrid")
            page.select_option("#shareTheme", "sky")
            page.select_option("#shareBackdrop", "coast")
            expect(page.locator("#shareDownload")).to_be_enabled()
            assert not page.inner_text("#shareStatus"), page.inner_text("#shareStatus")
            if width <= 720:
                page.click("#shareJump")
            shot("poster")
            with page.expect_download() as dl:
                page.click("#shareDownload")
            png = dl.value.path().read_bytes()
            assert png[:4] == b"\x89PNG" and int.from_bytes(png[16:20], "big") == 1080
            page.click("#shareDialog .close")
            page.click("#export")
            page.check("#anonymous")
            expect(page.frame_locator("iframe").locator("h1")).to_have_text("匿名报告")
            with page.expect_download() as html:
                page.click("#download")
            assert "匿名报告" in html.value.path().read_text(encoding="utf-8")
            assert not errors, errors
            print(name, width, "OK", len(png), "bytes", flush=True)
        except Exception:
            page.screenshot(path=OUT / f"{name}-{width}-error.png")
            print("Script errors", errors, flush=True)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("browsers", nargs="+", choices=["chromium", "webkit", "firefox"])
    args = parser.parse_args()
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    OUT.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as temp:
        app = create_app(Settings(api_key="test-only", output_dir=Path(temp)), local=True)
        with make_server("127.0.0.1", 0, app, threaded=True) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with sync_playwright() as pw:
                    for name in args.browsers:
                        with getattr(pw, name).launch(timeout=25000) as browser:
                            print(name, browser.version, flush=True)
                            check_pages(browser, name)
                            for width in (390, 1366):
                                check(
                                    browser,
                                    name,
                                    f"http://127.0.0.1:{server.server_port}/",
                                    width,
                                    width < 720,
                                )
            finally:
                server.shutdown()
                thread.join(4)


if __name__ == "__main__":
    main()
