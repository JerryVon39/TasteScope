"""系统证书、网络重试与统一会话。"""

from __future__ import annotations

import ssl
import time
from functools import lru_cache

import certifi
import requests
from requests.adapters import HTTPAdapter

#: 幂等请求遇到瞬时网络错误时的默认总尝试次数（含首次请求）。
DEFAULT_ATTEMPTS = 3
#: 首次重试前的等待秒数，之后按 2 倍退避（0.6s → 1.2s → …）。
DEFAULT_BACKOFF = 0.6
#: 连接建立阶段的超时上限（秒）。国内直连 Steam 时 SYN 常被丢弃，
#: 限制连接超时可以让失败快速暴露并进入重试，而不是干等满整个读取超时。
MAX_CONNECT_TIMEOUT = 10
#: 换一条连接通常就能恢复的瞬时网络错误：连接被重置（WinError 10054）、
#: 连接/读取超时等。HTTP 4xx/5xx 不在此列，由调用方判断。
RETRYABLE_ERRORS = (requests.ConnectionError, requests.Timeout)


def retry_after(response):
    """支持秒数和 HTTP 日期，非法提示回退一分钟。"""
    from email.utils import parsedate_to_datetime
    from math import ceil

    raw = response.headers.get("Retry-After", "").strip()
    try:
        seconds = (
            int(raw)
            if raw.isdecimal()
            else ceil(parsedate_to_datetime(raw).timestamp() - time.time())
        )
        return max(1, min(seconds, 86400))
    except (ValueError, TypeError, OverflowError, OSError):
        return 60


def retry_timeout(timeout: int | float) -> tuple[float, float]:
    """把统一超时拆成 ``(连接超时, 读取超时)``，供 requests 使用。

    连接超时被限制在 :data:`MAX_CONNECT_TIMEOUT` 秒以内：被墙/丢包的连接
    会很快失败并触发重试；读取超时仍使用配置的 ``STEAM_TIMEOUT``。
    """
    total = float(timeout)
    return (min(total, MAX_CONNECT_TIMEOUT), total)


def request_with_retry(
    session: requests.Session,
    method: str,
    url: str,
    *,
    attempts: int = DEFAULT_ATTEMPTS,
    backoff: float = DEFAULT_BACKOFF,
    before_request=None,
    deadline: float | None = None,
    **kwargs,
) -> requests.Response:
    """发送幂等请求；遇到瞬时网络错误时按指数退避重试。

    - 只在**网络层**错误（:data:`RETRYABLE_ERRORS`）时重试，HTTP 4xx/5xx
      直接返回响应，由调用方 ``raise_for_status``；
    - 重试耗尽时抛出最后一次 ``requests.ConnectionError`` / ``requests.Timeout``；
    - 仅用于 GET 等幂等请求（Steam Web API 全部是 GET）。

    国内网络直连 ``api.steampowered.com`` 时常出现
    ``ConnectionResetError(10054)`` 或连接超时；单次失败不应让整次查询失败。
    """
    total_attempts = max(1, int(attempts))
    for attempt in range(1, total_attempts + 1):
        try:
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining < 0.2:
                    raise requests.Timeout()
                # 每次尝试都重新约束连接及读取等待，给后续接口留出时间。
                connect, read = kwargs["timeout"]
                kwargs["timeout"] = (min(connect, remaining / 2), min(read, remaining / 2))
            if before_request:
                before_request()
            return session.request(method, url, **kwargs)
        except RETRYABLE_ERRORS:
            if attempt >= total_attempts:
                raise
            pause = backoff * (2 ** (attempt - 1))
            if deadline is not None and time.monotonic() + pause + 0.2 >= deadline:
                raise requests.Timeout() from None
            time.sleep(pause)
    raise RuntimeError("unreachable")  # pragma: no cover - 循环内必定 return 或 raise


@lru_cache(maxsize=1)
def create_ssl_context() -> ssl.SSLContext:
    """信任「Windows 系统证书库 + certifi」的 SSL 上下文。

    部分国内网络会对 HTTPS 做透明拦截（系统已信任其根证书，浏览器因此正常），
    而 requests 默认只信任 certifi 包，会导致证书校验失败。这里与浏览器行为保持一致。

    结果进程内缓存：Windows 证书库加载约 1 秒，若每个 Session 都重建会明显拖慢
    首次请求；SSLContext 在客户端模式下可安全复用。
    """
    ctx = ssl.create_default_context()
    try:
        ctx.load_verify_locations(certifi.where())
    except (OSError, ssl.SSLError):
        pass
    return ctx


class SystemTrustAdapter(HTTPAdapter):
    """使用系统证书库 + certifi 的 HTTPS 适配器。

    requests 新版不再支持把 SSLContext 直接传给 verify，需通过适配器注入。
    """

    def init_poolmanager(self, *args, **kwargs):  # noqa: ANN002, ANN003
        kwargs["ssl_context"] = create_ssl_context()
        return super().init_poolmanager(*args, **kwargs)


def build_session(
    timeout: int = 30,
    proxies: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> requests.Session:
    """构建带系统证书信任的 Session。"""
    session = requests.Session()
    session.mount("https://", SystemTrustAdapter())
    session.mount("http://", HTTPAdapter())
    if proxies:
        session.proxies.update(proxies)
    if headers:
        session.headers.update(headers)
    # 供调用方读取默认超时，避免每个方法都改签名
    session.request_timeout = timeout  # type: ignore[attr-defined]
    return session
