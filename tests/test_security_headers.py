"""安全响应头测试（本地单机服务的最小必要集合）。"""

from __future__ import annotations

from datiaocha.settings import Settings
from datiaocha.web import create_app

EXPECTED_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
}


def _client(tmp_path):
    app = create_app(Settings(output_dir=tmp_path))
    return app.test_client()


def test_security_headers_on_api(tmp_path):
    response = _client(tmp_path).get("/api/health")
    assert response.status_code == 200
    for name, value in EXPECTED_HEADERS.items():
        assert response.headers.get(name) == value


def test_security_headers_on_page_and_errors(tmp_path):
    client = _client(tmp_path)
    for path in ("/", "/no-such-route"):
        response = client.get(path, buffered=True)
        for name, value in EXPECTED_HEADERS.items():
            assert response.headers.get(name) == value, (path, name)
