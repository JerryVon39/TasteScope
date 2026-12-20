"""应用配置：统一从环境变量 / 项目根目录 .env 读取。

所有外部可调项集中在此，便于测试注入（临时目录、临时端口、关闭自动落盘）。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

from . import __version__

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 3456
DEFAULT_TIMEOUT = 30
DEFAULT_BANGUMI_AGENT = f"local/TasteScope/{__version__}"


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _build_proxies() -> dict[str, str] | None:
    """代理优先级：STEAM_PROXY > HTTPS_PROXY > HTTP_PROXY。"""
    proxy_url = (
        os.getenv("STEAM_PROXY", "") or os.getenv("HTTPS_PROXY", "") or os.getenv("HTTP_PROXY", "")
    ).strip()
    if not proxy_url:
        return None
    return {"http": proxy_url, "https": proxy_url}


@dataclass(frozen=True)
class Settings:
    """不可变运行配置。"""

    api_key: str = ""
    proxies: dict[str, str] | None = None
    timeout: int = DEFAULT_TIMEOUT
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    output_dir: Path = BASE_DIR / "output"
    autosave_reports: bool = False
    bangumi_mirror: bool = False
    bangumi_agent: str = DEFAULT_BANGUMI_AGENT
    bangumi_proxy: str = ""

    @property
    def has_api_key(self) -> bool:
        return bool(self.api_key) and self.api_key != "your_api_key_here"

    def require_api_key(self) -> str:
        """返回可用的 Steam API Key，缺失时给出可操作的错误。"""
        if not self.has_api_key:
            raise ValueError(
                "未找到有效的 STEAM_API_KEY。\n"
                "请将 .env.example 复制为 .env，并填入你的 Steam API Key。\n"
                "获取地址: https://steamcommunity.com/dev/apikey"
            )
        return self.api_key


def load_settings(env_file: Path | str | None = None) -> Settings:
    """加载配置。测试可传入独立 .env 或直接依赖环境变量。"""
    load_dotenv(Path(env_file) if env_file else (BASE_DIR / ".env"))

    output_dir = Path(os.getenv("DATIAOCHA_OUTPUT_DIR", "") or (BASE_DIR / "output"))
    if not output_dir.is_absolute():
        output_dir = BASE_DIR / output_dir

    return Settings(
        api_key=os.getenv("STEAM_API_KEY", "").strip(),
        proxies=_build_proxies(),
        timeout=max(1, min(30, _env_int("STEAM_TIMEOUT", DEFAULT_TIMEOUT))),
        host=DEFAULT_HOST,
        bangumi_agent=os.getenv("BANGUMI_USER_AGENT", DEFAULT_BANGUMI_AGENT),
        bangumi_proxy=os.getenv("BANGUMI_PROXY", "").strip(),
        bangumi_mirror=_env_bool("BANGUMI_MIRROR", False),
        port=max(1, min(65535, _env_int("DATIAOCHA_PORT", DEFAULT_PORT))),
        output_dir=output_dir,
        autosave_reports=_env_bool("DATIAOCHA_AUTOSAVE", False),
    )
