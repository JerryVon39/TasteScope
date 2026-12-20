"""仅把结构化报告块写入本机，模板固定，所有文本由 Jinja 转义。"""

import base64

from jinja2 import Environment, FileSystemLoader

from ..errors import AppError
from ..settings import BASE_DIR
from .storage import PLATFORMS, save_report

WEB = BASE_DIR / "public"
env = Environment(
    loader=FileSystemLoader(str(BASE_DIR / "datiaocha" / "reports" / "templates")), autoescape=True
)


def save_document(payload, directory):
    platform = payload.get("platform")
    model = payload.get("report")
    if platform not in PLATFORMS or not isinstance(model, dict):
        raise AppError("报告格式错误")

    identifier = payload.get("id", "")
    if not isinstance(identifier, str) or len(identifier) > 64:
        raise AppError("报告账号格式错误")

    def check_fields(obj, fields):
        if not isinstance(obj, dict) or not all(
            isinstance(obj.get(field), str) for field in fields
        ):
            raise AppError("报告缺少文本字段")

    check_fields(model, ["name", "caption", "source"])
    charts = model.get("charts", [])
    if not isinstance(charts, list) or len(charts) > 12:
        raise AppError("报告图表数量无效")
    for chart in charts:
        check_fields(chart, ["title", "note", "image"])
        image = chart["image"]
        mime, sep, encoded = image.partition(",")
        signatures = {
            "data:image/png;base64": b"\x89PNG\r\n\x1a\n",
            "data:image/jpeg;base64": b"\xff\xd8\xff",
        }
        if not sep or mime not in signatures or len(encoded) > 2_000_000:
            raise AppError("报告图表图片无效")
        try:
            if not base64.b64decode(encoded, validate=True).startswith(signatures[mime]):
                raise ValueError
        except ValueError:
            raise AppError("报告图表图片无效") from None
        rows = chart.get("rows")
        if (
            not isinstance(rows, list)
            or len(rows) > 80
            or any(
                not isinstance(row, list)
                or not 1 <= len(row) <= 3
                or not all(isinstance(cell, str) for cell in row)
                for row in rows
            )
        ):
            raise AppError("报告图表明细无效")
    sections = model.get("sections")
    if not isinstance(sections, list) or not 1 <= len(sections) <= 32:
        raise AppError("报告章节无效")
    for block in sections:
        check_fields(block, ["title", "note"])
        rows = block.get("rows")
        if not isinstance(rows, list) or len(rows) > 50000:
            raise AppError("报告行数无效")
        if "bars" in block:
            bars = block["bars"]
            if (
                not isinstance(bars, list)
                or len(bars) != len(rows)
                or any(type(v) is not int or not 0 <= v <= 100 for v in bars)
            ):
                raise AppError("报告图表数据无效")
        for row in rows:
            if (
                not isinstance(row, list)
                or len(row) != 3
                or not all(isinstance(v, str) for v in row)
            ):
                raise AppError("报告内容无效")
    html = env.get_template("report.html.j2").render(
        model=model, platform=platform, css=(WEB / "css" / "report.css").read_text(encoding="utf-8")
    )
    try:
        (identifier + html).encode("utf-8")
    except UnicodeEncodeError:
        raise AppError("报告包含无效字符") from None
    saved = save_report(html, platform, model["name"], identifier, directory)
    return {"relative_path": saved["relative_path"], "filename": saved["filename"]}
