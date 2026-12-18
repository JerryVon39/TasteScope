"""Vercel 的唯一公网入口，绝不读取本地 .env 或启用本机写盘。"""

from datiaocha.web.production import create_public_app

app = create_public_app()
