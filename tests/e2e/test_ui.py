import json

import pytest
from datiaocha.clients.steam import SteamClient
from playwright.sync_api import expect

pytestmark = pytest.mark.e2e
UID = "76561198000000001"


def search(page, query=UID):
    if query != UID:
        page.click("#bangumi")
    page.fill("#q", query)
    page.press("#q", "Enter")


def preview(page):
    page.click("#export")
    frame = page.frame_locator("iframe")
    expect(frame.locator("h1")).to_be_visible()
    return frame


def test_steam(page, tmp_path):
    search(page)
    expect(page.locator(".identity h2")).to_contain_text("<em>test</em>")
    assert not page.locator(".identity em").count()
    expect(page.locator(".metrics")).to_contain_text("2 小时")
    expect(page.locator(".panels")).to_contain_text("60%")
    assert not list(tmp_path.iterdir())
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("解谜")
    f = preview(page)
    expect(f.locator("main")).to_contain_text("解谜")
    page.click("#save")
    expect(page.locator("#saved")).to_contain_text("steam/")
    html = next((tmp_path / "steam").glob("*.html")).read_text(encoding="utf8")
    assert "60%" in html and "&lt;em&gt;" in html and "解谜" in html


def test_steam_metadata_retry_skips_already_enriched_apps(page, monkeypatch):
    calls = []

    def metadata(_client, app_id):
        calls.append(app_id)
        if app_id == 3 and calls.count(app_id) == 1:
            return {"genres": [], "appType": None, "cover": None}
        return {"genres": [], "appType": "game", "cover": None}

    monkeypatch.setattr(SteamClient, "get_store_metadata", metadata)
    search(page)
    page.click("#extend")
    expect(page.locator("#message")).to_contain_text("有 1 款应用缺少分类与标签")
    assert calls == [1, 2, 3]
    page.click("#extend")
    expect(page.locator("#message")).to_have_text("应用分类与标签补全完成。")
    expect(page.locator("#extend")).to_have_count(0)
    assert calls == [1, 2, 3, 3]


def test_same_account_refresh_keeps_classification_and_current_playtime(page, monkeypatch):
    def library(self, uid):
        return [{"appid": 1, "name": "Example", "playtime_forever": minutes}]

    minutes = 120
    monkeypatch.setattr(SteamClient, "get_owned_games", library)
    monkeypatch.setattr(
        SteamClient,
        "get_store_metadata",
        lambda *_: {"appType": "game", "genres": ["RPG"], "cover": None},
    )
    search(page)
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("RPG")
    page.select_option("#steamScope", "games")
    for index in range(2):
        if index:
            minutes = 180
            search(page)
            expect(page.locator(".metrics")).to_contain_text("3 小时")
        expect(page.locator("#steamScope")).to_have_value("games")
        expect(page.locator(".panels")).to_contain_text("RPG")
        expect(page.locator("#extend")).to_have_count(0)
        page.click("#openHistory")
        page.check("#historyEnabled")
        page.click("#historySave")
        expect(page.locator("#historyStatus")).to_contain_text("已保存")
        if index:
            page.select_option("#historyView", "compare")
            expect(page.locator("#historyDetail")).to_contain_text("净变化 0")
            expect(page.locator("#historyDetail")).to_contain_text("1 小时 0 分钟")
        page.keyboard.press("Escape")
    page.fill("#q", "76561198000000002")
    page.press("#q", "Enter")
    expect(page.locator("#steamScope")).to_have_value("all")
    expect(page.locator("#extend")).to_be_visible()
    expect(page.locator(".panels")).not_to_contain_text("RPG")


def test_store_metadata_survives_missing_library_then_expires(page, monkeypatch):
    games = [{"appid": 1, "name": "Example", "playtime_forever": 120}]
    libraries = iter([games, None, games, games])
    monkeypatch.setattr(SteamClient, "get_owned_games", lambda *_: next(libraries))
    monkeypatch.setattr(
        SteamClient,
        "get_store_metadata",
        lambda *_: {"appType": "game", "genres": ["RPG"], "cover": None},
    )
    search(page)
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("RPG")
    page.select_option("#steamScope", "games")
    search(page)
    expect(page.locator(".badge")).to_have_text("部分数据")
    expect(page.locator(".steam-scope")).to_contain_text("游戏库不可用")
    expect(page.locator(".steam-scope")).to_contain_text("近两周纳入 1 / 12 条")
    expect(page.locator(".panels")).not_to_contain_text("RPG")
    search(page)
    expect(page.locator(".panels")).to_contain_text("RPG")
    page.evaluate("() => { const later = Date.now() + 8 * 86400000; Date.now = () => later }")
    search(page)
    expect(page.locator("#extend")).to_be_visible()
    expect(page.locator(".panels")).not_to_contain_text("RPG")


def test_unclassified_hidden_by_scope_prevents_false_delta(page, monkeypatch):
    monkeypatch.setattr(
        SteamClient,
        "get_store_metadata",
        lambda *_: {"appType": "game", "genres": ["RPG"], "cover": None},
    )
    for index in range(2):
        search(page)
        expect(page.locator("#extend")).to_be_visible()
        if index:
            page.click("#extend")
            expect(page.locator(".panels")).to_contain_text("RPG")
            with page.expect_download() as download:
                page.click("#transfer")
            payload = json.loads(download.value.path().read_bytes())
            assert payload["incompleteClassification"] is True
            assert len(payload["games"]) == 3
        else:
            page.select_option("#steamScope", "games")
        page.click("#openHistory")
        page.check("#historyEnabled")
        page.click("#historySave")
        expect(page.locator("#historyStatus")).to_contain_text("已保存")
        if not index:
            expect(page.locator("#historyDetail")).to_contain_text("累计 不可用")
            expect(page.locator("#historyDetail")).to_contain_text("近两周 不可用")
        else:
            for mode in ("compare", "year"):
                page.select_option("#historyView", mode)
                expect(page.locator("#historyDetail")).to_contain_text("0 → 3")
                expect(page.locator("#historyDetail")).to_contain_text("暂不计算净变化")
                expect(page.locator("#historyDetail")).not_to_contain_text("净变化 +3")
        page.keyboard.press("Escape")


def test_bangumi(page, site):
    search(page, "large")
    expect(page.locator(".badge")).to_have_text("调查报告")
    assert site[1] == [("large", i) for i in range(0, 1000, 50)]
    expect(page.locator(".metrics")).to_contain_text("9.00")
    expect(page.locator(".metrics")).to_contain_text("1.70")
    page.select_option("#analysis", "1")
    expect(page.locator(".metrics")).to_contain_text("当前范围没有评分")
    page.select_option("#filter", "2")
    page.click("#next")
    expect(page.locator(".pager span")).to_contain_text("2 / 42")
    page.fill("#keyword", "作品 999")
    expect(page.locator("#list a")).to_have_count(1)
    frame = preview(page)
    page.select_option("#scope", "filtered")
    filtered = frame.get_by_role("heading", name="按列表筛选导出的动画收藏").locator("..")
    expect(filtered).to_contain_text("共 1 项")
    expect(filtered.get_by_text("看过", exact=True)).to_have_count(1)
    page.select_option("#scope", "all")
    all_items = frame.get_by_role("heading", name="全部动画收藏").locator("..")
    expect(all_items).to_contain_text("共 1000 项")
    expect(all_items).to_contain_text("评分分析范围 · 想看")
    assert {"看过", "想看"} <= set(all_items.locator("div > span").all_text_contents())


def test_retry(page, site):
    search(page, "retry")
    expect(page.locator("#retry")).to_be_visible()
    expect(page.locator(".badge")).to_have_text("部分数据")
    page.click("#retry")
    expect(page.locator(".badge")).to_have_text("调查报告")
    assert site[1] == [("retry", 0), ("retry", 50), ("retry", 50)]


def test_cancel(page, site):
    search(page, "slow")
    expect(page.locator("#message")).to_contain_text("正在读取")
    page.click("#cancel")
    search(page, "fresh")
    expect(page.locator(".badge")).to_have_text("调查报告")
    site[2].set()
    page.wait_for_timeout(200)
    expect(page.locator(".identity")).to_contain_text("fresh")


def test_duplicate(page):
    search(page, "dup")
    expect(page.locator("#message")).to_contain_text("分页数据不完整")
    expect(page.locator(".badge")).to_have_text("部分数据")


def test_anonymous_and_downloads(page, tmp_path):
    search(page)
    expect(page.locator(".badge")).to_have_text("调查报告")
    frame = preview(page)
    page.check("#anonymous")
    expect(frame.locator("h1")).to_have_text("匿名报告")
    with page.expect_download() as dl:
        page.click("#download")
    file = tmp_path / "offline.html"
    dl.value.save_as(file)
    assert UID not in dl.value.suggested_filename and "星野" not in file.read_text(encoding="utf8")
    with page.expect_download() as dl:
        page.click("#poster")
    assert dl.value.path().read_bytes()[:4] == bytes([137, 80, 78, 71])
    page.context.set_offline(True)
    page.goto(file.as_uri())
    expect(page.locator("h1")).to_have_text("匿名报告")
    assert len(page.pdf(format="A4")) > 5000


@pytest.mark.parametrize("change", ["anonymous", "scope", "close"])
def test_png_download_invalidates_old_preview(page, change):
    search(page)
    frame = preview(page)
    expect(frame.locator("h1")).to_contain_text("星野")
    page.evaluate(
        """() => {
          const toBlob = HTMLCanvasElement.prototype.toBlob;
          const click = HTMLAnchorElement.prototype.click;
          window.testDownloadNames = [];
          HTMLAnchorElement.prototype.click = function () {
            if (this.download) window.testDownloadNames.push(this.download);
            click.call(this);
          };
          HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            window.finishOldPoster = () => new Promise((resolve) => {
              toBlob.call(this, (blob) => {
                callback(blob);
                setTimeout(resolve, 0);
              }, ...args);
            });
            HTMLCanvasElement.prototype.toBlob = toBlob;
          };
        }"""
    )
    page.click("#poster")
    page.wait_for_function("() => typeof window.finishOldPoster === 'function'")
    expect(page.locator("#poster")).to_be_disabled()
    if change == "anonymous":
        page.check("#anonymous")
        expect(frame.locator("h1")).to_have_text("匿名报告")
    elif change == "scope":
        page.select_option("#scope", "filtered")
        expect(frame.get_by_role("heading", name="统计范围内的筛选列表")).to_be_visible()
    else:
        page.locator("#preview .close").click()
        expect(page.locator("#preview")).to_be_hidden()
    page.evaluate("() => window.finishOldPoster()")
    assert page.evaluate("window.testDownloadNames") == []
    if change == "anonymous":
        with page.expect_download() as download:
            page.click("#poster")
        assert "匿名报告" in download.value.suggested_filename
        assert UID not in download.value.suggested_filename


def test_mobile(page):
    page.set_viewport_size({"width": 390, "height": 844})
    page.click("#theme")
    page.click("#bangumi")
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    preview(page)
    assert page.locator("#preview").evaluate("el=>el.scrollWidth<=el.clientWidth")
    page.keyboard.press("Escape")
    page.reload()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    expect(page.locator("#bangumi")).to_have_attribute("aria-current", "page")


def test_autosave(page, tmp_path):
    search(page)
    expect(page.locator("#message")).to_contain_text("已自动保存")
    assert len(list(tmp_path.glob("steam/*.html"))) == 1


def test_web(page, tmp_path):
    preview(page)
    expect(page.locator("#save")).to_be_hidden()
    assert not list(tmp_path.iterdir())


def test_missing_page_is_not_zero(page):
    search(page, "fail")
    expect(page.locator("#message")).to_contain_text("读取失败")
    expect(page.locator("#dashboard")).to_contain_text("暂未取得收藏数据")
    expect(page.locator(".metric")).to_have_count(0)
    expect(page.locator("#export")).to_have_count(0)


def test_switch_keeps_filters_without_fetch(page, site):
    search(page, "large")
    expect(page.locator(".badge")).to_have_text("调查报告")
    page.select_option("#analysis", "1")
    page.select_option("#filter", "2")
    page.click("#next")
    page.click("#steam")
    page.click("#bangumi")
    expect(page.locator("#analysis")).to_have_value("1")
    expect(page.locator("#filter")).to_have_value("2")
    expect(page.locator(".pager span")).to_contain_text("2 / 42")
    expect(page.locator("#q")).to_have_value("large")
    assert len(site[1]) == 20
    page.click("#reset")
    expect(page.locator(".badge")).to_have_text("示例报告")
    page.click("#steam")
    page.click("#bangumi")
    expect(page.locator("#q")).to_have_value("")


def test_scope_enrichment_skips_unavailable(page, site):
    search(page, "short")
    page.click("#extend")
    expect(page.locator("#message")).to_contain_text("1 部暂不可用")
    expect(page.locator(".panels")).to_contain_text("音乐")
    assert site[1] == [("short", 0), "subjects/1", "subjects/3"]
    expect(page.locator("#extend")).to_have_count(0)
    page.select_option("#analysis", "1")
    expect(page.locator("#extend")).to_be_visible()


def test_changed_total_does_not_mix(page, site):
    search(page, "changed")
    expect(page.locator("#message")).to_contain_text("收藏已变化")
    expect(page.locator(".badge")).to_have_text("部分数据")
    expect(page.locator(".detail")).to_contain_text("50/60")
    page.click("#retry")
    expect(page.locator("#retry")).to_be_visible()
    assert site[1] == [("changed", 0), ("changed", 50)] * 2


def test_blank_input_does_not_discard_collection_resume(page, site):
    search(page, "retry")
    expect(page.locator("#retry")).to_be_visible()
    page.fill("#q", "   ")
    page.press("#q", "Enter")
    expect(page.locator("#message")).to_contain_text("请先输入")
    expect(page.locator("#retry")).to_be_visible()
    page.click("#retry")
    expect(page.locator(".badge")).to_have_text("调查报告")
    assert site[1] == [("retry", 0), ("retry", 50), ("retry", 50)]


def test_json_download_keeps_store_cooldown(page, monkeypatch):
    from datiaocha.errors import AppError

    def limited(*args):
        raise AppError("商店限流", 429, retry_after=60)

    monkeypatch.setattr(SteamClient, "get_store_metadata", limited)
    search(page)
    page.click("#extend")
    expect(page.locator("#retry")).to_contain_text("等待")
    with page.expect_download():
        page.click("#transfer")
    expect(page.locator("#retry")).to_be_visible()
    expect(page.locator("#retry")).to_be_disabled()
    expect(page.locator("#extend")).to_be_disabled()
    expect(page.locator("#submit")).to_be_disabled()


def test_cooldown_retained(page):
    search(page, "throttle")
    expect(page.locator("#retry")).to_be_disabled()
    expect(page.locator("#retry")).to_contain_text("等待")
    expect(page.locator("#submit")).to_be_disabled()
    page.click("#steam")
    page.click("#bangumi")
    expect(page.locator("#retry")).to_be_disabled()


def test_anon_changes_preview_and_file(page, tmp_path):
    search(page, "short")
    expect(page.locator(".badge")).to_have_text("调查报告")
    frame = preview(page)
    page.select_option("#scope", "all")
    page.check("#anonymous")
    expect(frame.locator("h1")).to_have_text("匿名报告")
    expect(frame.locator("main")).to_contain_text("共 4 项")
    page.click("#save")
    expect(page.locator("#saved")).to_contain_text("bangumi/")
    saved = next(tmp_path.glob("bangumi/*.html"))
    assert "测试作者" not in saved.name
    html = saved.read_text(encoding="utf8")
    assert "测试作者" not in html and "作品 3" in html and "匿名报告" in html


def test_resume_after_switch(page, site):
    search(page, "slow")
    expect(page.locator("#message")).to_contain_text("正在读取")
    page.click("#steam")
    site[2].set()
    page.click("#bangumi")
    page.click("#retry")
    expect(page.locator(".badge")).to_have_text("调查报告")
    expect(page.locator(".identity")).to_contain_text("slow")


def test_python_export_to_static_site(page, pages_site):
    import json

    page.emulate_media(reduced_motion="reduce")
    search(page)
    page.click("#extend")
    expect(page.locator(".panels")).to_contain_text("解谜")
    with page.expect_download() as dl:
        page.click("#transfer")
    data = dl.value.path().read_text(encoding="utf8")
    assert "星野" not in data and UID not in data and "ticket" not in data
    assert json.loads(data)["games"][0]["genres"] == ["解谜", "冒险"]
    before = page.locator(".metrics").inner_text()
    page.goto(pages_site + "#steam")
    page.set_input_files(
        "#steamFile",
        {"name": "games.json", "mimeType": "application/json", "buffer": data.encode()},
    )
    expect(page.locator("#message")).to_contain_text("未上传")
    expect(page.locator(".panels")).to_contain_text("解谜")
    expect(page.locator("#extend")).to_have_count(0)
    assert page.locator(".metrics").inner_text() == before


def test_scope_and_history_roundtrip(page, tmp_path):
    search(page)
    expect(page.locator(".metrics")).to_contain_text("16.7 小时")
    page.click('[data-exclude-app="1"]')
    expect(page.locator("#steamScope")).to_have_value("custom")
    expect(page.locator(".metrics")).to_contain_text("6.7 小时")
    expect(page.locator(".metrics")).to_contain_text("1.8 小时")
    page.click("#openHistory")
    expect(page.locator("#historySave")).to_be_disabled()
    page.check("#historyEnabled")
    page.click("#historySave")
    expect(page.locator("#historyStatus")).to_contain_text("已保存")
    expect(page.locator("#historyDetail")).to_contain_text("自定义排除")
    with page.expect_download() as downloaded:
        page.click("#historyExport")
    payload = downloaded.value.path().read_bytes()
    entry = json.loads(payload)["snapshots"][0]
    assert entry["scope"] == "custom"
    assert all(app["id"] != 1 for app in entry["games"] + entry["recent"])
    assert "ticket" not in entry
    page.keyboard.press("Escape")
    page.click('[data-exclude-app="1"]')
    expect(page.locator(".metrics")).to_contain_text("16.7 小时")

    page.reload()
    page.click("#openHistory")
    expect(page.locator("#historyEnabled")).to_be_checked()
    expect(page.locator("#historyDetail")).to_contain_text("6.7 小时")
    expect(page.locator("#historySave")).to_be_disabled()
    page.once("dialog", lambda dialog: dialog.accept())
    page.click("#historyClear")
    expect(page.locator("#historyStatus")).to_contain_text("已清理 1 份")
    file = tmp_path / "history.json"
    file.write_bytes(payload)
    page.set_input_files("#historyFile", file)
    expect(page.locator("#historyStatus")).to_contain_text("已导入 1 份")
    page.set_input_files("#historyFile", file)
    expect(page.locator("#historyStatus")).to_contain_text("跳过 1 份")
    expect(page.locator("#historySnapshot option")).to_have_count(1)
    page.set_viewport_size({"width": 360, "height": 820})
    assert page.locator("#historyDialog").evaluate("(el) => el.scrollWidth <= el.clientWidth")


def test_history_comparison_calendar_and_legacy_archives(page):
    def record(number, platform, account, observed, **data):
        return {
            "id": f"40000000-0000-0000-0000-{number:012d}",
            "version": 1,
            "platform": platform,
            "account": account,
            "name": "快照测试",
            "recordedAt": observed or "2026-05-05T13:00:00Z",
            "partial": False,
            **({"observedAt": observed} if observed else {}),
            **data,
        }

    steam = [
        record(
            1,
            "steam",
            UID,
            None,
            scope="all",
            games=[{"id": 10, "title": "旧游戏", "minutes": 60}],
            recent=None,
        ),
        record(
            2,
            "steam",
            UID,
            "2026-05-08T13:00:00Z",
            scope="all",
            games=[
                {"id": 10, "title": "旧游戏", "minutes": 150},
                {"id": 20, "title": "新记录", "minutes": 600},
            ],
            recent=None,
        ),
    ]

    def animation(identifier, status, rating):
        return {
            "id": str(identifier),
            "title": f"动画 {identifier}",
            "type": status,
            "rate": rating,
            "score": 8,
            "releaseYear": "2025",
            "collectionUpdatedAt": None,
        }

    bangumi = [
        record(3, "bangumi", "42", "2026-05-05T13:00:00Z", scope=2, items=[animation(1, 3, 8)]),
        record(
            4,
            "bangumi",
            "42",
            "2026-05-08T13:00:00Z",
            scope=2,
            items=[animation(1, 2, 10), animation(2, 2, 10)],
        ),
    ]
    data = json.dumps({"format": "tastescope-history", "version": 1, "snapshots": steam + bangumi})
    page.click("#openHistory")
    page.check("#historyEnabled")
    page.set_input_files(
        "#historyFile",
        {"name": "history.json", "mimeType": "application/json", "buffer": data.encode()},
    )
    expect(page.locator("#historyStatus")).to_contain_text("已导入 4 份")
    page.select_option("#historyAccount", "steam:" + UID)
    page.select_option("#historyView", "compare")
    detail = page.locator("#historyDetail")
    expect(page.locator("#historyBaseline option")).to_have_count(1)
    expect(detail).to_contain_text("1 小时 30 分钟")
    expect(detail).to_contain_text("净变化 +1")
    expect(detail).to_contain_text("旧快照仅有保存时间")

    page.set_viewport_size({"width": 390, "height": 844})
    page.select_option("#historyView", "trend")
    expect(page.locator("#trendPlot svg")).to_be_visible()
    page.select_option("#trendField", "hours")
    expect(page.locator("#trendPlot strong")).to_contain_text("1 → 12.5")
    page.select_option("#historyAccount", "bangumi:42")
    for mode, title in (("week", "周报"), ("month", "月报"), ("year", "年报")):
        page.select_option("#historyView", mode)
        expect(detail.get_by_role("heading", name=title)).to_be_visible()
        expect(detail).to_contain_text("实际覆盖区间")
        expect(detail).to_contain_text("新增 2 部")
        expect(detail).to_contain_text("8.00 → 10.00")
        expect(detail).to_contain_text("净变化 +2")
    page.fill("#historyPeriodDate", "2025-05-08")
    expect(detail).to_contain_text("暂无可计算的覆盖区间")
    assert page.locator("#historyDialog").evaluate("(el) => el.scrollWidth <= el.clientWidth")


def test_share_card_manual_merge_and_actual_png_sizes(page):
    page.route("https://**/*", lambda route: route.abort())
    page.route("**/api/v3/bangumi/cover", lambda route: route.fulfill(status=502))
    page.click("#bangumi")
    page.click("#openShareCard")
    expect(page.locator("#share-steam")).not_to_be_checked()
    expect(page.locator("#share-bangumi")).not_to_be_checked()
    expect(page.locator("#shareDownload")).to_be_disabled()
    page.check("#share-steam")
    expect(page.locator("#shareCaption")).to_contain_text("Steam ·")
    page.check("#share-bangumi")
    expect(page.locator("#shareCaption")).to_contain_text("Steam × Bangumi")
    page.select_option("#shareWorkPlatform", "bangumi")
    expect(page.locator("#shareWorkList button[aria-pressed='true']")).to_have_count(1)
    page.locator("#shareWorkList button[aria-pressed='false']").first.click()
    expect(page.locator("#shareWorkStatus")).to_contain_text("已选 2 / 2")
    page.check("#shareArt")
    expect(page.locator("#shareStatus")).to_contain_text("部分图片不可用")
    page.uncheck("#shareArt")
    canvas = page.locator("#shareCanvas")
    anonymous = canvas.evaluate("(el) => el.toDataURL()")
    page.uncheck("#shareAnonymous")
    page.fill("#shareSignature", "此签名仅在本人预览中显示")
    page.check("#shareQR")
    assert canvas.evaluate("(el) => el.toDataURL()") != anonymous
    page.check("#shareAnonymous")
    expect(page.locator("#shareNamed")).to_be_hidden()
    assert canvas.evaluate("(el) => el.toDataURL()") == anonymous
    page.set_viewport_size({"width": 390, "height": 844})
    page.select_option("#shareTheme", "paper")
    page.check("#shareCustomAccent")
    page.locator("#shareAccent").fill("#4b686c")
    for shape, width, height in (
        ("square", 1080, 1080),
        ("portrait", 1080, 1920),
        ("landscape", 1920, 1080),
    ):
        page.select_option("#shareSize", shape)
        with page.expect_download() as artifact:
            page.click("#shareDownload")
        file = artifact.value.path().read_bytes()
        assert file[:8] == b"\x89PNG\r\n\x1a\n"
        assert int.from_bytes(file[16:20], "big") == width
        assert int.from_bytes(file[20:24], "big") == height
        assert artifact.value.suggested_filename.startswith("TasteScope_share-card_")
    assert page.locator("#shareDialog").evaluate("(el) => el.scrollWidth <= el.clientWidth")


def test_recap_keyboard_quiz_touch_and_share_focus(page):
    page.route("https://**/*", lambda route: route.abort())
    page.click("#openRecap")
    expect(page.locator("#recapSlideTitle")).to_be_focused()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#recapPosition")).to_contain_text("第 2 /")
    if page.locator("#recapSkip").count():
        page.click("#recapSkip")
        expect(page.locator("#recapFeedback")).to_contain_text("正确答案")
    page.locator("#recapStage").evaluate(
        """el => {
          const a = new Touch({identifier: 1, target: el, clientX: 240, clientY: 20});
          const b = new Touch({identifier: 1, target: el, clientX: 130, clientY: 22});
          el.dispatchEvent(new TouchEvent('touchstart', {touches: [a]}));
          el.dispatchEvent(new TouchEvent('touchend', {changedTouches: [b]}));
        }"""
    )
    expect(page.locator("#recapPosition")).to_contain_text("第 3 /")
    page.keyboard.press("Escape")
    expect(page.locator("#openRecap")).to_be_focused()
    page.click("#bangumi")
    page.click("#openRecap")
    page.keyboard.press("End")
    expect(page.locator("#recapSlideTitle")).to_have_text("回顾结束")
    page.click("#recapShare")
    expect(page.locator("#shareDialog")).to_be_visible()
    expect(page.locator("#share-bangumi")).to_be_checked()
    expect(page.locator("#share-steam")).not_to_be_checked()


def test_cover_fetches_shared_during_preview_changes(page, monkeypatch):
    import base64
    import threading

    from datiaocha.clients.bangumi import BangumiClient

    items = [
        {
            "id": str(i),
            "title": f"动画{i}",
            "type": 2,
            "rate": 10,
            "score": 7.3,
            "tags": [],
            "poster": f"https://lain.bgm.tv/pic/cover/l/ab/cd/{i}.jpg",
        }
        for i in range(1, 13)
    ]
    monkeypatch.setattr(BangumiClient, "collections", lambda *_: {"items": items, "total": 12})
    release = threading.Event()
    first = threading.Event()
    keys = []
    responses = []
    marker = page.evaluate("""() => {
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.fillStyle = '#11ee22'
        ctx.fillRect(0, 0, 300, 150)
        return ctx.canvas.toDataURL().split(',')[1]
    }""")

    def cover(self, key):
        keys.append(key)
        first.set()
        release.wait(5)
        return base64.b64decode(marker), "image/png"

    monkeypatch.setattr(BangumiClient, "cover", cover)
    page.on("response", lambda r: responses.append(r.status) if r.url.endswith("/cover") else None)
    page.route("https://**/*", lambda route: route.abort())
    search(page, "covers")
    expect(page.locator(".badge")).to_have_text("调查报告")
    frame = preview(page)
    assert keys == []
    try:
        page.check("#exportCovers")
        assert first.wait(2)
        page.check("#anonymous")
        page.select_option("#scope", "all")
        expect(page.locator("#download")).to_be_disabled()
    finally:
        release.set()
    expect(frame.locator("h1")).to_have_text("匿名报告")
    expect(frame.locator("main")).to_contain_text("共 12 项")
    page.select_option("#scope", "summary")
    expect(page.locator("#download")).to_be_enabled()
    assert len(keys) == len(set(keys)) == 12
    assert responses == [200] * 12


def test_interactive_charts_and_offline_document_match(page, tmp_path):
    page.route("https://**/*", lambda route: route.abort())
    page.check("#lightCharts")
    page.select_option("#steamChartPeriod", "recent")
    tile = page.locator(".steam-map-tile").first
    tile.focus()
    expect(tile).to_have_attribute("aria-pressed", "true")
    frame = preview(page)
    expect(page.locator("#exportCovers")).to_be_disabled()
    expect(frame.locator(".chart-figure > p").first).to_contain_text("近两周")
    expect(frame.get_by_role("heading", name="称号与代表徽章")).to_be_visible()
    page.keyboard.press("Escape")
    page.click("#bangumi")
    page.select_option("#scoreYear", "2020")
    count = page.locator(".score-count")
    expect(count).to_contain_text("可比较的作品")
    page.click("#scoreBrush")
    plot = page.locator(".score-plot")
    plot.scroll_into_view_if_needed()
    position = plot.bounding_box()
    page.mouse.move(position["x"] + 4, position["y"] + 4)
    page.mouse.down()
    page.mouse.move(
        position["x"] + position["width"] - 4, position["y"] + position["height"] - 4, steps=5
    )
    page.mouse.up()
    expect(page.locator(".score-selection")).to_be_visible()
    expect(page.locator("#posterScope")).to_contain_text("个人评分为 10 分")
    page.select_option("#posterMode", "favorites")
    expect(page.locator("#posterScope")).to_contain_text("个人")
    page.select_option("#preferenceMode", "rated")
    expect(page.locator("#preferenceNote")).to_contain_text("样本")
    frame = preview(page)
    summaries = frame.locator(".chart-figure > p").all_text_contents()
    assert any("2020" in line and "框选范围" in line for line in summaries)
    with page.expect_download() as artifact:
        page.click("#download")
    output = tmp_path / "charts.html"
    artifact.value.save_as(output)
    page.context.set_offline(True)
    page.goto(output.as_uri())
    expect(page.locator(".chart-figure img").first).to_be_visible()
    assert page.locator(".chart-figure > p").all_text_contents() == summaries
    assert page.pdf(format="A4", print_background=True).startswith(b"%PDF")


def test_duo_sources_anonymous_card_and_exit(page, site):
    page.route("https://**/*", lambda r: r.abort())
    search(page)
    expect(page.locator("#extend")).to_be_visible()
    page.click("#openHistory")
    page.check("#historyEnabled")
    page.click("#historySave")
    expect(page.locator("#historyStatus")).to_contain_text("已保存")
    page.keyboard.press("Escape")
    page.set_viewport_size({"width": 360, "height": 820})
    page.click("#openDuo")
    page.click("#duoHistory")
    page.click("#duoUse")
    expect(page.locator("#duoSummary")).to_contain_text("同一账号")
    page.click("#duoB")
    raw = {
        "format": "tastescope-steam",
        "version": 1,
        "libraryScope": "all",
        "name": "Secret friend",
        "games": [{"id": 1, "title": "Hello", "minutes": 600}],
        "recent": [],
    }
    page.set_input_files(
        "#duoInput",
        {
            "name": "library.json",
            "mimeType": "application/json",
            "buffer": json.dumps(raw).encode(),
        },
    )
    expect(page.locator("#duoSummary")).to_contain_text("25%")
    page.context.set_offline(True)
    page.click("#duoSwap")
    expect(page.locator("#duoA")).to_contain_text("Secret friend")
    page.select_option("#duoSort", "gap")
    page.check("#duoRows input")
    page.click("#duoArt summary")
    canvas = page.locator("#duoCanvas")
    expect(canvas).to_have_attribute("width", "1080")
    anon = canvas.evaluate("el=>el.toDataURL()")
    page.check("#duoNames")
    assert canvas.evaluate("el=>el.toDataURL()") != anon
    page.uncheck("#duoNames")
    assert canvas.evaluate("el=>el.toDataURL()") == anon
    with page.expect_download() as dl:
        page.click("#duoDownload")
    assert dl.value.suggested_filename.startswith("TasteScope_duo_")
    assert dl.value.path().read_bytes()[:4] == bytes([137, 80, 78, 71])
    assert page.locator("#duoDialog").evaluate("el=>el.scrollWidth<=el.clientWidth")
    page.click("#duoClose")
    expect(page.locator("#duoDialog")).to_be_empty()
    expect(page.locator(".identity")).not_to_contain_text("Secret friend")


def test_duo_reuses_only_fresh_store_metadata_and_draws_filtered_games(page):
    page.route(
        "**/api/v3/steam/genres",
        lambda r: r.fulfill(json={"ok": True, "appType": "game", "genres": ["解谜"]}),
    )
    search(page)
    page.click("#extend")
    expect(page.locator("#message")).to_contain_text("补全完成")
    page.click("#openDuo")
    page.route(
        "**/api/v3/steam/summary",
        lambda r: r.fulfill(
            json={
                "ok": True,
                "id": "76561198000000002",
                "name": "B",
                "games": [
                    {"id": 1, "title": "Game 0", "minutes": 0},
                    {"id": 2, "title": "Game 1", "minutes": 123},
                    {"id": 4, "title": "Game 3", "minutes": 0},
                ],
                "recent": [],
                "warnings": [],
            }
        ),
    )
    page.fill("#duoQuery", "76561198000000002")
    page.click("#duoSubmit")
    expect(page.locator("#duoSummary")).to_contain_text("共同游戏2")
    expect(page.locator("#duoSummary")).to_contain_text("都启动过的游戏1")
    page.select_option("#duoFilter", "one")
    page.click("#duoDraw")
    expect(page.locator("#duoDrawResult")).to_contain_text("《Game 0》")
    expect(page.locator("#duoDrawResult")).to_contain_text("另行确认联机支持")
    page.fill("#duoSearch", "Game 3")
    expect(page.locator("#duoDrawResult")).to_be_empty()
    expect(page.locator("#duoDraw")).to_be_disabled()
    page.click("#duoClose")
    expect(page.locator("#q")).to_have_value(UID)


def test_duo_lookup_cancel_and_keep_a(page, site):
    search(page, "short")
    expect(page.locator(".badge")).to_have_text("调查报告")
    page.click("#openDuo")
    page.fill("#duoQuery", "slow")
    page.click("#duoSubmit")
    expect(page.locator("#duoNotice")).to_contain_text("读取收藏")
    page.click("#duoCancel")
    site[2].set()
    expect(page.locator("#duoNotice")).to_contain_text("已保留")
    page.fill("#duoQuery", "fail")
    page.click("#duoSubmit")
    expect(page.locator("#duoNotice")).to_contain_text("读取失败")
    page.fill("#duoQuery", "large")
    page.click("#duoSubmit")
    expect(page.locator("#duoSummary")).to_contain_text("共同看过")
    page.click("#duoDraw")
    expect(page.locator("#duoDrawResult")).to_contain_text("随机选出")
    page.keyboard.press("Escape")
    expect(page.locator("#q")).to_have_value("short")
    expect(page.locator("#list a")).to_have_count(4)


def test_scene_and_section_navigation(page):
    for platform in ("bangumi", "steam"):
        page.click("#" + platform)
        for width in [320, 390, 768, 1280]:
            page.set_viewport_size({"width": width, "height": 844})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("[data-jump=reportCharts]")
        expect(page.locator("#reportCharts")).to_be_in_viewport()
        page.click("[data-jump=hero]")
        expect(page.locator("#hero")).to_be_in_viewport()


def test_classification_persistence_and_restore(page):
    search(page)
    expect(page.locator("#manageClasses")).to_be_visible()
    page.click("#manageClasses")
    page.fill("#classSearch", "Game")
    page.click("#classPage")
    page.click("[data-class-set=game]")
    page.check("#classKeep")
    page.click("#classApply")
    expect(page.locator(".steam-scope")).to_contain_text("分类覆盖 100%")
    page.select_option("#steamScope", "games")
    expect(page.locator(".steam-scope")).to_contain_text("纳入 4 / 4")
    with page.expect_download() as dl:
        page.click("#transfer")
    items = json.loads(dl.value.path().read_bytes())["games"]
    assert len(items) == 4 and all(item["manualKind"] == "game" for item in items)
    page.reload()
    search(page)
    expect(page.locator(".steam-scope")).to_contain_text("手动标记 4")
    page.click("#openDiscover")
    expect(page.locator("#discoverIdeas")).to_contain_text("没有可确认")
    page.keyboard.press("Escape")
    page.click("#manageClasses")
    page.click("#classRestore")
    page.uncheck("#classKeep")
    page.click("#classApply")
    expect(page.locator(".steam-scope")).to_contain_text("手动标记 0")


def test_dual_interests_and_discover(page):
    page.route("https://**/*", lambda r: r.abort())
    page.click("#bangumi")
    page.set_viewport_size({"width": 360, "height": 812})
    page.click("#openDiscover")
    expect(page.locator("#discoverIdeas article").first).to_be_visible()
    first = page.locator("#discoverIdeas a").first.inner_text()
    page.locator("[data-skip]").first.click()
    expect(page.locator("#discoverIdeas")).not_to_contain_text(first)
    page.click("#discoverUndo")
    page.check("#discoverSide0")
    expect(page.locator("#discoverCross")).to_be_empty()
    page.check("#discoverSide1")
    expect(page.locator("#discoverCross")).to_contain_text("能匹配题材")
    expect(page.locator("#discoverCross article").first).to_be_visible()
    assert page.locator("#discoverDialog").evaluate("el=>el.scrollWidth<=el.clientWidth")
    page.uncheck("#discoverSide1")
    expect(page.locator("#discoverCross")).to_be_empty()


def test_grid_background_and_native_share(page):
    page.route("https://**/*", lambda r: r.abort())
    page.evaluate("""() => {
      Object.defineProperty(navigator, 'canShare', {value: () => true})
      Object.defineProperty(navigator, 'share', {value: async ({files}) => {
        const f = files[0]
        window.sharedFile = [f.name,f.type,f.size]
      }})
    }""")
    page.click("#sharePoster")
    page.check("#shareGrid")
    expect(page.locator("#shareWorkStatus")).to_contain_text("9 / 9")
    page.locator("#shareWorkList [aria-pressed=true]").first.click()
    page.click("#shareFill")
    expect(page.locator("#shareWorkStatus")).to_contain_text("9 / 9")
    page.select_option("#shareTheme", "sky")
    canvas = page.locator("#shareCanvas")
    original = canvas.evaluate("el=>el.toDataURL()")
    page.select_option("#shareBackdrop", "island")
    expect(page.locator("#shareDownload")).to_be_enabled()
    assert canvas.evaluate("el=>el.toDataURL()") != original
    page.select_option("#shareBackdrop", "plain")
    assert canvas.evaluate("el=>el.toDataURL()") == original
    page.set_viewport_size({"width": 360, "height": 812})
    page.click("#shareNative")
    assert page.evaluate("sharedFile.slice(0,2)") == ["TasteScope.png", "image/png"]
    with page.expect_download() as dl:
        page.click("#shareDownload")
    assert dl.value.path().stat().st_size == page.evaluate("sharedFile[2]")
    assert page.locator("#shareDialog").evaluate("el=>el.scrollWidth<=el.clientWidth")


def test_steam_probe_cancel_and_no_cold_query(page, site):
    calls = []
    pending = []

    def hold(route):
        pending.append(route)

    page.route("**/api/steam-probe", hold)
    page.on("request", lambda r: calls.append(r.url) if "/api/v3/steam/" in r.url else None)
    with page.expect_request("**/api/steam-probe"):
        page.click("#steamProbe")
    expect(page.locator("#probeLabel")).to_have_text("取消检测")
    page.click("#steamProbe")
    expect(page.locator("#connectionPanel")).to_be_hidden()
    pending[0].fulfill(status=502)
    page.unroute("**/api/steam-probe")
    page.click("#steamProbe")
    expect(page.locator("#probeResult")).to_have_text("连接检测通过")
    expect(page.locator("#probeHelp")).to_contain_text("实际查询")
    assert not calls and not site[1]


def test_new_share_background_is_local_and_resettable(page):
    import base64

    page.route("https://**/*", lambda r: r.abort())
    page.click("#sharePoster")
    canvas = page.locator("#shareCanvas")
    orig = canvas.evaluate("el=>el.toDataURL()")
    page.context.set_offline(True)
    page.select_option("#shareBackdrop", "local")
    page.set_input_files(
        "#sharePhoto",
        {
            "name": "test.png",
            "mimeType": "image/png",
            "buffer": base64.b64decode(orig.split(",")[1]),
        },
    )
    expect(page.locator("#shareDownload")).to_be_enabled()
    assert canvas.evaluate("el=>el.toDataURL()") != orig
    page.select_option("#shareBackdrop", "plain")
    assert canvas.evaluate("el=>el.toDataURL()") == orig
    page.select_option("#shareBackdrop", "local")
    page.set_input_files(
        "#sharePhoto", {"name": "not.jpg", "mimeType": "image/jpeg", "buffer": b"bad image"}
    )
    expect(page.locator("#shareStatus")).to_contain_text("背景不可用")
    page.keyboard.press("Escape")
    page.click("#sharePoster")
    assert page.locator("#sharePhoto").evaluate("el=>el.files.length") == 0
    expect(page.locator("#shareBackdrop")).to_have_value("plain")
