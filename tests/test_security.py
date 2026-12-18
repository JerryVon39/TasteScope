"""文件与静态资源隔离。"""

from __future__ import annotations

import pytest
from datiaocha.settings import BASE_DIR, Settings
from datiaocha.web import create_app

WEB_DIR = BASE_DIR / "public"
INDEX_HTML = WEB_DIR / "index.html"

# 项目中真实存在、绝不允许通过 HTTP 读到的文件
SENSITIVE_EXISTING_FILES = [
    "/.env",
    "/.env.example",
    "/.gitignore",
    "/README.md",
    "/pyproject.toml",
    "/requirements.txt",
    "/requirements-dev.txt",
    "/start.bat",
]

# 源码 / 测试 / 文档路径（即使存在也必须 404）
SOURCE_PATHS = [
    "/datiaocha/__init__.py",
    "/datiaocha/settings.py",
    "/datiaocha/web/__init__.py",
    "/web/index.html",
    "/web/css/base.css",
    "/tests/conftest.py",
    "/tests/fixtures/golden/steam_report.html",
    "/docs/CONTRACTS.md",
    "/tools/snapshot_reports.py",
]

# 路径穿越向量：任何一条返回 200 都视为安全缺陷
TRAVERSAL_VECTORS = [
    "/output/../.env",
    "/output/..%2F.env",
    "/output/%2e%2e/.env",
    "/output/%2e%2e%2f.env",
    "/output/....//.env",
    "/output/..%5c.env",
    "/output/%252e%252e%252f.env",
    "/output/steam/../.env",
    "/output/steam/..%2F..%2F.env",
    "/css/../../.env",
    "/css/..%2f..%2f.env",
    "/js/../../.env",
    "/js/..%5c..%5c.env",
    "/api/reports/../.env",
    "/api/reports/..%2F.env",
    "/api/reports/%2e%2e/settings.py",
    "/api/reports/..%5c.env",
    "/api/reports/steam/../../.env",
]


@pytest.fixture
def output_dir(tmp_path):
    target = tmp_path / "output"
    target.mkdir()
    return target


@pytest.fixture
def app(output_dir):
    application = create_app(Settings(api_key="test-key", output_dir=output_dir))
    yield application


@pytest.fixture
def client(app):
    return app.test_client()


# ============================================================
# 白名单内的资源可访问
# ============================================================


def test_index_page_served(client):
    resp = client.get("/", buffered=True)
    assert resp.status_code == 200
    assert "text/html" in resp.content_type
    assert resp.get_data(as_text=True) == INDEX_HTML.read_text(encoding="utf-8")


def test_frontend_assets_served(client):
    cases = {
        "/css/base.css": WEB_DIR / "css" / "base.css",
        "/css/report.css": WEB_DIR / "css" / "report.css",
        "/js/main.js": WEB_DIR / "js" / "main.js",
        "/js/stats.js": WEB_DIR / "js" / "stats.js",
        "/js/report.js": WEB_DIR / "js" / "report.js",
    }
    for path, file_path in cases.items():
        resp = client.get(path, buffered=True)
        assert resp.status_code == 200, f"{path} 应可访问"
        assert resp.data == file_path.read_bytes(), f"{path} 内容必须与磁盘一致"
        if path.startswith("/css/"):
            assert "text/css" in resp.content_type
        elif path.startswith("/js/"):
            assert "javascript" in resp.content_type


def test_favicon_returns_204(client):
    resp = client.get("/favicon.ico")
    assert resp.status_code == 204
    assert resp.data == b""


@pytest.mark.parametrize("path", SENSITIVE_EXISTING_FILES + SOURCE_PATHS)
def test_whitelisted_out_paths_return_404(client, path):
    resp = client.get(path)
    assert resp.status_code == 404, f"{path} 泄露了白名单外文件"
    # 404 应为统一 JSON 错误结构，而不是文件内容
    assert resp.is_json
    payload = resp.get_json()
    assert payload == {"ok": False, "error": "资源不存在"}


def test_dotfiles_are_never_served(client, output_dir):
    """即便 output_dir（含平台子目录）内真实存在 dotfile，也必须 404。"""
    secret = output_dir / ".env"
    secret.write_text("STEAM_API_KEY=should-not-leak", encoding="utf-8")
    platform_dir = output_dir / "steam"
    platform_dir.mkdir()
    (platform_dir / ".env").write_text("STEAM_API_KEY=should-not-leak", encoding="utf-8")
    for path in (
        "/output/.env",
        "/api/reports/.env",
        "/output/.hidden.html",
        "/output/steam/.env",
        "/api/reports/steam/.env",
    ):
        resp = client.get(path)
        assert resp.status_code == 404, path
        assert "should-not-leak" not in resp.get_data(as_text=True)


def test_directory_paths_are_not_listed(client):
    for path in (
        "/output",
        "/output/",
        "/output/steam/",
        "/api/reports/",
        "/api/reports/steam/",
        "/css/",
        "/js/",
        "/web/",
    ):
        assert client.get(path).status_code == 404, path


def test_static_folder_is_disabled(app):
    """应用绝不能把项目根目录注册为静态目录。"""
    assert app.static_folder is None


# ============================================================
# 路径穿越
# ============================================================


@pytest.mark.parametrize("path", TRAVERSAL_VECTORS)
def test_traversal_vectors_are_not_200(client, path):
    resp = client.get(path)
    assert resp.status_code != 200, f"路径穿越成功: {path}"
    body = resp.get_data(as_text=True)
    # 不得泄露项目文件特征内容
    for marker in ("STEAM_API_KEY", "class Settings", "pytest", "@app."):
        assert marker not in body, f"{path} 响应中泄露了 {marker!r}"


# ============================================================
