import pytest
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
    expect(frame.locator("main")).to_contain_text("共 1 项")
    page.select_option("#scope", "all")
    expect(frame.locator("main")).to_contain_text("共 1000 项")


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
