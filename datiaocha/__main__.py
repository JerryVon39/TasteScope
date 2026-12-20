"""仅在回环地址启动本机应用。"""

import os
import sys
import webbrowser
from threading import Thread, Timer

import requests
from werkzeug.serving import make_server

from . import __version__, create_app
from .logging_conf import setup_logging
from .settings import load_settings


def main():
    cfg = load_settings()
    setup_logging()
    app = create_app(cfg, local=True)
    url = f"http://127.0.0.1:{cfg.port}/"
    check = "--check" in sys.argv
    if "--open" in sys.argv and not check:
        try:
            with requests.Session() as client:
                client.trust_env = False
                response = client.get(url + "api/health", timeout=0.8, allow_redirects=False)
                if (
                    response.ok
                    and response.json().get("version") == __version__
                    and response.json().get("local")
                ):
                    if not os.getenv("DATIAOCHA_NO_BROWSER"):
                        webbrowser.open(url)
                    return
        except (requests.RequestException, ValueError, AttributeError):
            pass
    with make_server("127.0.0.1", 0 if check else cfg.port, app, threaded=True) as server:
        if check:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with requests.Session() as client:
                    client.trust_env = False
                    base = f"http://127.0.0.1:{server.server_port}"
                    for path in ["/", "/js/main.js", "/css/base.css", "/api/health"]:
                        client.get(base + path, timeout=3).raise_for_status()
                    print("Local smoke test passed", __version__)
            finally:
                server.shutdown()
                thread.join(3)
            return
        print(
            f"TasteScope · 大调查 v{__version__}  {url}\n报告目录  {cfg.output_dir}\n按 Ctrl+C 停止",
            flush=True,
        )
        if "--open" in sys.argv and not os.getenv("DATIAOCHA_NO_BROWSER"):
            Timer(0.35, webbrowser.open, args=(url,)).start()
        server.serve_forever()


if __name__ == "__main__":
    main()
