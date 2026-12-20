"""生成只含公开静态资源的 GitHub Pages 目录，支持本机子路径预览。"""

import argparse
import json
import re
import tempfile
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "dist" / "pages"
PREFIX = "/TasteScope/"
ASSETS = (
    "index.html",
    "css/base.css",
    "css/scene.css",
    "art/last-train.webp",
    "art/sky-island.webp",
    "js/steam-connection.js",
    "js/main.js",
    "js/discover.js",
    "js/trends.js",
    "js/library-tools.js",
    "js/duo.js",
    "js/duo-model.js",
    "js/demo.js",
    "js/stats.js",
    "js/report.js",
    "js/view.js",
    "js/visualizations.js",
    "js/chart-data.js",
    "js/chart-canvas.js",
    "js/achievements.js",
    "js/preferences.js",
    "js/taste-panels.js",
    "js/recap-data.js",
    "js/recap.js",
    "js/share-card.js",
    "js/share.js",
    "js/steam-file.js",
    "js/history.js",
    "js/history-model.js",
    "js/history-compare.js",
    "js/runtime.js",
)
POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: https://lain.bgm.tv https://lain.bangumi.lol https://avatars.steamstatic.com https://avatars.fastly.steamstatic.com https://avatars.akamai.steamstatic.com "
    "https://shared.fastly.steamstatic.com https://shared.akamai.steamstatic.com https://shared.cloudflare.steamstatic.com https://cdn.akamai.steamstatic.com https://cdn.cloudflare.steamstatic.com; connect-src 'self' https://api.bgm.tv; "
    "frame-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'"
)


def site_files(worker_url=None, *, alternate="", approved_host=""):
    if worker_url is None:
        config = json.loads((ROOT / "pages" / "config.json").read_text(encoding="utf8"))
        worker_url = config["worker"]
        alternate = config.get("steamAlternate", "")
        approved_host = config.get("approvedSteamHost", "")
    if worker_url and not re.fullmatch(
        r"https://tastescope-steam[.][a-z0-9-]+[.]workers[.]dev", worker_url
    ):
        raise ValueError("Unexpected Worker origin")
    if alternate and (
        not worker_url
        or alternate == worker_url
        or not re.fullmatch(r"(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}", approved_host)
        or alternate != "https://" + approved_host
    ):
        raise ValueError("Unexpected alternate Steam origin")
    policy = (
        POLICY.replace(
            "connect-src 'self' https://api.bgm.tv",
            "connect-src 'self' https://api.bgm.tv "
            + " ".join(filter(None, [worker_url, alternate])),
        )
        if worker_url
        else POLICY
    )

    files = {}
    for name in ASSETS:
        path = ROOT / "pages" / "runtime.js" if name == "js/runtime.js" else ROOT / "public" / name
        if not path.resolve().is_relative_to(ROOT) or path.is_symlink():
            raise ValueError(f"Unexpected asset path {name}")
        if path.suffix == ".webp":
            raw = path.read_bytes()
            if raw[:4] != b"RIFF" or raw[8:12] != b"WEBP":
                raise ValueError(f"Invalid image {name}")
            files[name] = raw
            continue
        source = path.read_text(encoding="utf-8")
        if name == "js/runtime.js":
            source = source.replace("../public/js/steam-connection.js", "./steam-connection.js")
            if "const worker = ''" not in source:
                raise ValueError("Missing Worker configuration")
            source = source.replace("const worker = ''", "const worker = " + json.dumps(worker_url))
            source = source.replace(
                "const alternate = ''", "const alternate = " + json.dumps(alternate)
            )
            css = (ROOT / "public/css/report.css").read_text(encoding="utf8")
            source += "\nexport function reportStyles(){return " + json.dumps(css) + "}\n"
        if name == "index.html":
            head = '<meta charset="utf-8" />'
            if source.count(head) != 1:
                raise ValueError("Missing HTML head")
            source = source.replace(
                head,
                head
                + f'\n<meta name="referrer" content="no-referrer">\n<meta http-equiv="Content-Security-Policy" content="{policy}">',
            )
        if any(
            term in source
            for term in (
                "/api/health",
                "/api/v3",
                "/api/auth",
                "STEAM_API_KEY",
                "STEAM_GUEST_API_KEY",
                "STEAM_KEY_OWNER_ID",
                "STEAM_GUEST_OWNER_ID",
                "STEAM_TOOL_ACCOUNT_ID",
                "TOKEN_KEY",
                "REDIS_URL",
                "DATIAOCHA_SECRET_KEY",
            )
        ):
            raise ValueError(f"Server dependency in {name}")
        files[name] = source.encode("utf8")
    files[".nojekyll"] = b""
    return files


def build(dest):
    files = site_files()
    dest.mkdir(exist_ok=True, parents=True)
    for path in dest.rglob("*"):
        if (
            path.is_symlink()
            or not path.resolve().is_relative_to(dest.resolve())
            or (path.is_file() and path.relative_to(dest).as_posix() not in files)
        ):
            raise ValueError(f"Unexpected file in Pages output: {path.name}")
    for name, contents in files.items():
        path = dest / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(contents)
    return files


def package(files):
    directory = ROOT / ".local" / "release"
    directory.mkdir(exist_ok=True, parents=True)
    path = directory / "TasteScope-pages.zip"
    with tempfile.TemporaryDirectory(dir=directory) as scratch:
        staged = Path(scratch) / path.name
        with zipfile.ZipFile(staged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        with zipfile.ZipFile(staged) as archive:
            if archive.testzip() or set(archive.namelist()) != set(files):
                raise ValueError("Invalid ZIP")
        staged.replace(path)
    return path


def preview_server(files, port=0):
    # 仅从构建时内存清单返回数据，目录外的任何文件都不会被访问。
    class PreviewServer(ThreadingHTTPServer):
        # A browser can open six connections before the first accept. With the default
        # backlog of five, restoring tabs on Windows could drop required JS modules.
        request_queue_size = 64

    class Preview(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path).path
            if path in {"/", PREFIX.rstrip("/")}:
                self.send_response(302)
                self.send_header("Location", PREFIX)
                self.end_headers()
                return
            name = path[len(PREFIX) :] or "index.html"
            if not path.startswith(PREFIX) or name not in files:
                self.send_error(404)
                return
            data = files[name]
            types = {".css": "text/css", ".js": "text/javascript", ".html": "text/html"}
            self.send_response(200)
            self.send_header(
                "Content-Type",
                "image/webp"
                if name.endswith(".webp")
                else types.get(Path(name).suffix, "text/plain") + "; charset=utf-8",
            )
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    return PreviewServer(("127.0.0.1", port), Preview)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", action="store_true")
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--port", type=int, default=3457)
    args = parser.parse_args()
    files = build(DEST)
    print(f"Pages: {len(files)} files in {DEST}")
    if args.zip:
        print(package(files))
    if args.preview or args.open:
        try:
            server = preview_server(files, args.port)
        except OSError as exc:
            parser.exit(
                1, f"无法在 127.0.0.1:{args.port} 启动静态预览。请检查端口是否被占用。\n{exc}\n"
            )
        with server:
            url = f"http://127.0.0.1:{server.server_port}{PREFIX}"
            print(url, flush=True)
            if args.open:
                webbrowser.open(url)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
