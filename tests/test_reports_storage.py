from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

import pytest
from datiaocha.reports.storage import (
    PLATFORMS,
    platform_dir,
    report_filename,
    sanitize_identifier,
    sanitize_name,
    save_report,
)

WHEN = datetime(2026, 10, 22, 6, 30, 0)
STAMP = "20261022_063000"
NAME_JP = "星野ひなた"
NAME_CN = "星凪しじま"
STEAM_ID = "76561198000000001"


# ============================================================
# 平台白名单
# ============================================================


def test_platforms_constant():
    assert PLATFORMS == ("steam", "bangumi")


def test_platform_dir():
    base = Path("some-output")
    assert platform_dir(base, "steam") == base / "steam"
    assert platform_dir(base, "BANGUMI") == base / "bangumi"
    assert platform_dir(str(base), "steam") == base / "steam"


@pytest.mark.parametrize("platform", ["banguimi", "", None, "steam/../evil", "STEAM2"])
def test_invalid_platform_raises_value_error(platform):
    with pytest.raises(ValueError):
        report_filename(platform, "名字", "1")
    with pytest.raises(ValueError):
        platform_dir(Path("out"), platform)
    with pytest.raises(ValueError):
        save_report("<html></html>", platform, "名字", "1", Path("unused"))


# ============================================================
# 文件名规则
# ============================================================


def test_report_filename_keeps_unicode_name_and_id():
    """中文 / 日文必须保留，不得被转码或替换成下划线。"""
    filename = report_filename("steam", NAME_JP, STEAM_ID, when=WHEN)
    assert filename == f"steam_{NAME_JP}_{STEAM_ID}_{STAMP}.html"
    assert "星" in filename and "ひなた" in filename

    filename = report_filename("bangumi", NAME_CN, "sampleuser", when=WHEN)
    assert filename == f"bangumi_{NAME_CN}_sampleuser_{STAMP}.html"

    filename = report_filename("steam", "demo", "123", when=WHEN)
    assert filename == f"steam_demo_123_{STAMP}.html"


def test_report_filename_omits_empty_and_dedupes_same_name_and_id():
    assert report_filename("steam", "", "", when=WHEN) == f"steam_{STAMP}.html"
    assert report_filename("steam", NAME_JP, "", when=WHEN) == f"steam_{NAME_JP}_{STAMP}.html"
    assert report_filename("steam", "", STEAM_ID, when=WHEN) == f"steam_{STEAM_ID}_{STAMP}.html"
    # 用户名与 ID 相同只保留一份
    assert report_filename("steam", "demo", "demo", when=WHEN) == f"steam_demo_{STAMP}.html"


def test_report_filename_normalizes_platform_case():
    assert report_filename("STEAM", NAME_JP, STEAM_ID, when=WHEN).startswith("steam_")
    assert report_filename("Bangumi", NAME_CN, "sampleuser", when=WHEN).startswith("bangumi_")


def test_report_filename_replaces_windows_illegal_characters():
    filename = report_filename("bangumi", 'a/b\\c:d*e?f<g>h|i"j', "id/../x", when=WHEN)
    assert filename == f"bangumi_a_b_c_d_e_f_g_h_i_j_id_.._x_{STAMP}.html"
    for forbidden in ("/", "\\", ":", "*", "?", "<", ">", "|", '"', "\x00"):
        assert forbidden not in filename, f"文件名残留非法字符 {forbidden!r}: {filename}"


def test_report_filename_blocks_path_traversal_in_subject():
    filename = report_filename("bangumi", "../../evil", "..\\..\\evil", when=WHEN)
    assert filename == f"bangumi_evil_{STAMP}.html"
    assert "/" not in filename and "\\" not in filename


def test_report_filename_control_characters_and_long_names():
    filename = report_filename("steam", "bad\x00name", "1", when=WHEN)
    assert "\x00" not in filename
    assert filename.startswith("steam_bad_name_1_")

    long_name = "名" * 200
    filename = report_filename("steam", long_name, STEAM_ID, when=WHEN)
    name_part = filename[len("steam_") : -len(f"_{STEAM_ID}_{STAMP}.html")]
    assert len(name_part) == 48, "单个文件名片段必须截断到 48 字符"


def test_report_filename_default_timestamp_is_now():
    filename = report_filename("steam", NAME_JP, STEAM_ID)
    assert re.fullmatch(rf"steam_{NAME_JP}_{STEAM_ID}_\d{{8}}_\d{{6}}\.html", filename), filename


# ============================================================
# sanitize_name / sanitize_identifier
# ============================================================


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("", ""),
        ("   ", ""),
        ("...", ""),
        (NAME_JP, NAME_JP),
        (NAME_CN, NAME_CN),
        ("a/b", "a_b"),
        ("a\\b", "a_b"),
        ("a:b*c?", "a_b_c"),
        ("trim_me_", "trim_me"),
    ],
)
def test_sanitize_name(raw, expected):
    assert sanitize_name(raw) == expected


def test_sanitize_name_keeps_inner_spaces_but_shortens():
    assert sanitize_name("名字 空格") == "名字 空格"
    assert len(sanitize_name("x" * 500)) == 48


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("", "unknown"),
        ("   ", "unknown"),
        ("name", "name"),
        ("../evil", "evil"),
        ("..\\..\\evil", "evil"),
        ("a/b", "b"),
        ("a\\b", "b"),
        ("bad:name?.html", "bad_name_.html"),
    ],
)
def test_sanitize_identifier(raw, expected):
    assert sanitize_identifier(raw) == expected


# ============================================================
# save_report：平台目录 + 返回元数据 + 同秒重名
# ============================================================


def test_save_report_returns_complete_metadata(tmp_path):
    result = save_report("<html>报告内容</html>", "steam", NAME_JP, STEAM_ID, tmp_path, when=WHEN)
    assert set(result) == {"platform", "filename", "relative_path", "path"}
    assert result["platform"] == "steam"
    assert result["filename"] == f"steam_{NAME_JP}_{STEAM_ID}_{STAMP}.html"
    assert result["relative_path"] == f"steam/{result['filename']}"
    assert Path(result["path"]) == tmp_path / "steam" / result["filename"]
    assert Path(result["path"]).read_text(encoding="utf-8") == "<html>报告内容</html>"
    assert (tmp_path / "steam").is_dir()


def test_save_report_creates_platform_directory(tmp_path):
    result = save_report("<html>b</html>", "bangumi", NAME_CN, "sampleuser", tmp_path, when=WHEN)
    assert (tmp_path / "bangumi").is_dir()
    assert (tmp_path / "bangumi" / result["filename"]).is_file()
    assert not (tmp_path / "steam").exists()


def test_save_report_accepts_str_output_dir(tmp_path):
    result = save_report("<html>x</html>", "steam", "demo", "123", str(tmp_path), when=WHEN)
    assert Path(result["path"]).is_file()
    assert result["relative_path"].startswith("steam/")


def test_save_report_same_second_appends_counter(tmp_path):
    first = save_report("<html>1</html>", "steam", NAME_JP, STEAM_ID, tmp_path, when=WHEN)
    second = save_report("<html>2</html>", "steam", NAME_JP, STEAM_ID, tmp_path, when=WHEN)
    third = save_report("<html>3</html>", "steam", NAME_JP, STEAM_ID, tmp_path, when=WHEN)

    assert first["filename"] == f"steam_{NAME_JP}_{STEAM_ID}_{STAMP}.html"
    assert second["filename"] == f"steam_{NAME_JP}_{STEAM_ID}_{STAMP}_2.html"
    assert third["filename"] == f"steam_{NAME_JP}_{STEAM_ID}_{STAMP}_3.html"
    contents = {Path(item["path"]).read_text(encoding="utf-8") for item in (first, second, third)}
    assert contents == {"<html>1</html>", "<html>2</html>", "<html>3</html>"}


def test_save_report_duplicates_do_not_cross_platform_dirs(tmp_path):
    steam = save_report("<html>s</html>", "steam", "同名", "1", tmp_path, when=WHEN)
    bangumi = save_report("<html>b</html>", "bangumi", "同名", "1", tmp_path, when=WHEN)
    assert steam["filename"].startswith("steam_")
    assert bangumi["filename"].startswith("bangumi_")
    assert steam["filename"].split("_", 1)[1] == bangumi["filename"].split("_", 1)[1]
    assert Path(steam["path"]).parent != Path(bangumi["path"]).parent


def test_save_report_traversal_subject_stays_inside_platform_dir(tmp_path):
    result = save_report(
        "<html>evil</html>", "bangumi", "../../evil", "..\\..\\evil", tmp_path, when=WHEN
    )
    assert "/" not in result["filename"]
    assert "\\" not in result["filename"]
    assert Path(result["path"]).parent == tmp_path / "bangumi"
    written = sorted(
        path.relative_to(tmp_path).as_posix() for path in tmp_path.rglob("*") if path.is_file()
    )
    assert written == [f"bangumi/{result['filename']}"]
