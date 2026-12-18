"""pytest 全局配置与 fixtures。"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def pytest_configure(config):
    config.addinivalue_line("markers", "e2e: 需要浏览器的端到端测试")


@pytest.fixture(autouse=True)
def _clear_steam_genre_cache():
    """每个测试前清空 Steam 类型进程缓存，避免用例相互影响。"""
    from datiaocha.clients.steam import clear_genre_cache

    clear_genre_cache()
    yield
    clear_genre_cache()


@pytest.fixture(scope="session")
def browser():
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        instance = p.chromium.launch()
        yield instance
        instance.close()
