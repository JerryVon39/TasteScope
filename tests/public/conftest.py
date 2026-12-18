"""临时隔离 Redis，禁止访问用户已有数据库。"""

import os
import secrets
import shutil
import socket
import subprocess
import time

import pytest
from datiaocha.web.production import create_public_app
from redis import Redis, RedisError


@pytest.fixture(scope="session")
def store(tmp_path_factory):
    directory = tmp_path_factory.mktemp("private-redis")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    password = secrets.token_hex(24)
    conf = directory / "test.conf"
    conf.write_text(
        f'bind 127.0.0.1\nport {port}\nrequirepass {password}\nsave ""\nappendonly no\n',
        encoding="ascii",
    )
    server = shutil.which("redis-server")
    if not server:
        pytest.fail("本地公网测试需要 PATH 中存在 redis-server")
    proc = subprocess.Popen(
        [server, conf.name],
        cwd=directory,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    client = Redis(
        host="127.0.0.1", port=port, password=password, decode_responses=True, socket_timeout=2
    )
    try:
        for _ in range(100):
            if proc.poll() is not None:
                pytest.fail("临时 Redis 未启动")
            try:
                if client.ping():
                    break
            except RedisError:
                time.sleep(0.05)
        else:
            pytest.fail("Redis 连接超时")
        yield client
    finally:
        client.close()
        conf.unlink(missing_ok=True)
        if proc.poll() is None:
            proc.terminate()
        proc.wait(5)


@pytest.fixture
def config():
    return {
        "DATIAOCHA_MODE": "production",
        "DATIAOCHA_SITE_URL": "https://app.test",
        "DATIAOCHA_SECRET_KEY": secrets.token_hex(32),
        "DATIAOCHA_NAMESPACE": secrets.token_hex(8),
        "DATIAOCHA_DATA_REGIONS": "测试环境",
        "BANGUMI_DEVELOPER": "test",
        "STEAM_API_KEY": "test-only",
        "DATIAOCHA_REPOSITORY": "https://github.com/example/datiaocha",
    }


@pytest.fixture
def public(config, store):
    return create_public_app(config, store=store)
