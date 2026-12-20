"""跨实例共享配额、撤销标记及公开游戏类型缓存。"""

import hashlib
import hmac
import ipaddress
import json
import secrets
import time
from contextlib import contextmanager
from urllib.parse import urlsplit

from flask import request
from redis import Redis, RedisError
from redis.backoff import NoBackoff
from redis.retry import Retry

from ..errors import AppError

# 每次尝试原子清理、计数、登记，返回还需等待的秒数。
WINDOW = """
local now, width, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now-width)
if redis.call('ZCARD', KEYS[1]) >= limit then
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    return math.max(1, math.ceil((tonumber(oldest[2])+width-now)/1000))
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], width)
return 0
"""
RELEASE = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


def connect(url):
    parsed = urlsplit(url)
    if (
        parsed.scheme != "rediss"
        or not parsed.hostname
        or not parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise RuntimeError("REDIS_URL 必须是带密码的 rediss:// 地址，不能附带查询参数")
    return Redis.from_url(
        url,
        ssl_cert_reqs="required",
        ssl_check_hostname=True,
        decode_responses=True,
        socket_connect_timeout=2,
        socket_timeout=3,
        retry=Retry(NoBackoff(), 0),
        max_connections=12,
    )


class Shared:
    def __init__(self, client, secret, namespace, vercel):
        self.client = client
        self.secret = secret.encode()
        self.prefix = "dtc:v3:" + namespace + ":"
        self.vercel = vercel

    def digest(self, value):
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    def source(self):
        raw = request.headers.get("X-Vercel-Forwarded-For") if self.vercel else request.remote_addr
        try:
            ip = ipaddress.ip_address(raw)
        except ValueError:
            raise AppError("无法确认访问来源", 403) from None
        if ip.version == 6:
            ip = ip.ipv4_mapped or ipaddress.ip_network((ip, 64), strict=False).network_address
        return self.digest(str(ip))

    def call(self, method, *args, **kwargs):
        try:
            return getattr(self.client, method)(*args, **kwargs)
        except (RedisError, OSError):
            raise AppError("共享服务暂时不可用，请稍后重试。", 503) from None

    def limit(self, name, count, seconds=60):
        wait = self.call(
            "eval",
            WINDOW,
            1,
            self.prefix + "quota:" + name,
            time.time_ns() // 1000000,
            seconds * 1000,
            count,
            secrets.token_hex(12),
        )
        if wait:
            raise AppError("已达到请求上限，请稍后再试。", 429, retry_after=wait)

    def steam_call(self):
        self.limit("steam-web", 90000, 86400)

    @contextmanager
    def exclusive(self, key, ttl):
        token = secrets.token_hex(16)
        key = self.prefix + "pending:" + key
        if not self.call("set", key, token, nx=True, ex=ttl):
            raise AppError("相同查询正在进行，请稍后重试。", 429, retry_after=3)
        try:
            yield
        finally:
            try:
                self.call("eval", RELEASE, 1, key, token)
            except AppError:
                pass  # 仅解锁失败时等待 TTL，不丢弃已取得的结果

    def store_metadata(self, appid, fetch):
        key = self.prefix + "store-metadata-v2:" + str(appid)
        cached = self.call("get", key)
        if cached is not None:
            return json.loads(cached)
        with self.exclusive("genre:" + str(appid), 15):
            self.limit("steam-store", 120)
            metadata = fetch(appid)
            ttl = 604800 if metadata["genres"] or metadata["appType"] or metadata["cover"] else 20
            self.call("set", key, json.dumps(metadata), ex=ttl)
            return metadata
