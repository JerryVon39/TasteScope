"""本地双平台报告存储。"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

PLATFORMS = ("steam", "bangumi")
PLATFORM_LABELS = {"steam": "Steam", "bangumi": "班固米"}

# Windows 文件名非法字符（含控制字符）
_INVALID_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
# 单个文件名片段最大长度
_MAX_COMPONENT_LEN = 48
# 文件名（不含 .html）最大长度
_MAX_STEM_LEN = 140
# 消毒后为空时的兜底
_FALLBACK_IDENTIFIER = "unknown"


def validate_platform(platform: str) -> str:
    """校验平台名，返回小写规范值。"""
    value = str(platform or "").strip().lower()
    if value not in PLATFORMS:
        raise ValueError(f"未知平台: {platform!r}")
    return value


def sanitize_identifier(value: str) -> str:
    """把任意标识符净化为可安全拼接进文件名的片段（保留 Unicode）。

    - 仅保留最后一段路径（同时处理 ``/`` 与 ``\\``），杜绝目录穿越；
    - 非法字符替换为下划线，``..`` 替换为下划线；
    - 去掉首尾空白与点，空结果回退为 ``unknown``。
    """
    text = str(value or "").strip()
    text = re.split(r"[\\/]", text)[-1] if text else ""
    text = _INVALID_CHARS.sub("_", text)
    text = text.replace("..", "_")
    text = re.sub(r"\s+", " ", text)
    text = text.strip(" .")
    if not text:
        return _FALLBACK_IDENTIFIER
    return text[:_MAX_COMPONENT_LEN]


def sanitize_name(value: str) -> str:
    """用户名 / 昵称片段：保留 Unicode，允许为空（不塞 ``unknown``）。"""
    text = str(value or "").strip()
    text = _INVALID_CHARS.sub("_", text)
    text = re.sub(r"\s+", " ", text)
    text = text.strip(" ._")
    if not text:
        return ""
    return text[:_MAX_COMPONENT_LEN]


def report_filename(
    platform: str,
    subject_name: str = "",
    subject_id: str = "",
    when: datetime | None = None,
) -> str:
    """生成报告文件名（不落盘）：``平台_用户名_ID_时间.html``。

    用户名与 ID 相同或为空时自动去重 / 省略，保证文件名可读且唯一。
    """
    platform = validate_platform(platform)
    name = sanitize_name(subject_name)
    ident = sanitize_name(subject_id)

    parts = [platform]
    if name:
        parts.append(name)
    if ident and ident != name:
        parts.append(ident)
    parts.append((when or datetime.now()).strftime("%Y%m%d_%H%M%S"))

    stem = "_".join(parts)[:_MAX_STEM_LEN].rstrip(" ._")
    return f"{stem}.html"


def platform_dir(output_dir: Path | str, platform: str) -> Path:
    """返回某平台的报告目录（不创建）。"""
    return Path(output_dir) / validate_platform(platform)


def save_report(
    html: str,
    platform: str,
    subject_name: str = "",
    subject_id: str = "",
    output_dir: Path | str = Path("output"),
    when: datetime | None = None,
) -> dict:
    platform = validate_platform(platform)
    out_dir = platform_dir(output_dir, platform)
    out_dir.mkdir(parents=True, exist_ok=True)

    if out_dir.resolve().parent != Path(output_dir).resolve():
        raise OSError("平台目录超出报告保存目录")
    filename = report_filename(platform, subject_name, subject_id, when)
    for i in range(1, 1001):
        path = out_dir / (filename if i == 1 else f"{Path(filename).stem}_{i}.html")
        try:
            handle = path.open("x", encoding="utf-8", newline="\n")
        except FileExistsError:
            continue
        try:
            with handle:
                handle.write(html)
        except (OSError, UnicodeError):
            path.unlink(missing_ok=True)
            raise
        return {
            "platform": platform,
            "filename": path.name,
            "relative_path": f"{platform}/{path.name}",
            "path": str(path),
        }
    raise OSError("同名报告过多")
