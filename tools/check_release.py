"""本地核对将进入 Git 的文件，在无 .env 的隔离目录导入 Vercel 入口。"""

import argparse
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = {
    "public/index.html",
    "public/css/base.css",
    "public/css/scene.css",
    "public/art/last-train.webp",
    "public/art/sky-island.webp",
    "public/js/steam-connection.js",
    "public/css/report.css",
    "public/js/demo.js",
    "public/js/main.js",
    "public/js/discover.js",
    "public/js/trends.js",
    "public/js/library-tools.js",
    "public/js/duo.js",
    "public/js/duo-model.js",
    "public/js/report.js",
    "public/js/stats.js",
    "public/js/view.js",
    "public/js/visualizations.js",
    "public/js/chart-data.js",
    "public/js/chart-canvas.js",
    "public/js/achievements.js",
    "public/js/preferences.js",
    "public/js/taste-panels.js",
    "public/js/recap-data.js",
    "public/js/recap.js",
    "public/js/share-card.js",
    "public/js/share.js",
    "public/js/runtime.js",
    "public/js/steam-file.js",
    "public/js/history.js",
    "public/js/history-model.js",
    "public/js/history-compare.js",
}
RUNTIME = {"app.py", "pyproject.toml", "requirements.txt", "vercel.json"}
SENSITIVE = re.compile(
    r"""(?ix)(?:\b[0-9a-f]{32}\b|rediss?://[^\s@]+:[^\s@]{10,}@|-----BEGIN\ [A-Z\ ]*PRIVATE\ KEY-----|(?:ghp_|github_pat_)[a-z0-9_]{25,})"""
)


def source_zip(files):
    from tomllib import loads

    version = loads((ROOT / "pyproject.toml").read_text(encoding="utf8"))["project"]["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:\.dev[0-9]+)?", version):
        raise SystemExit("Invalid version")
    target = ROOT / ".local" / "release"
    target.mkdir(parents=True, exist_ok=True)
    archive = target / f"TasteScope-v{version}-source.zip"
    with tempfile.TemporaryDirectory(dir=target) as temp:
        staged = Path(temp) / archive.name
        with zipfile.ZipFile(staged, "w", compression=zipfile.ZIP_DEFLATED) as z:
            for name in sorted(files):
                z.write(ROOT / name, name)
        with zipfile.ZipFile(staged) as z:
            if set(z.namelist()) != files or z.testzip() is not None:
                raise SystemExit("Invalid archive")
        staged.replace(archive)
    print("Local source snapshot:", archive)


def check(bundle=False):
    raw = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z"], cwd=ROOT)
    names = {v.decode() for v in raw.split(b"\0") if v}
    files = {n for n in names if (ROOT / n).is_file()}
    actual = {p.relative_to(ROOT).as_posix() for p in (ROOT / "public").rglob("*") if p.is_file()}
    if actual != PUBLIC or not (PUBLIC | RUNTIME) <= files:
        raise SystemExit("Unexpected public files or missing application files")
    allowed_roots = {"datiaocha", "public", "docs", "scripts", "tests", "tools", "pages", "worker"}
    allowed_files = RUNTIME | {
        ".github/workflows/ci.yml",
        ".github/workflows/pages.yml",
        "start-pages.bat",
        ".gitattributes",
        ".gitignore",
        ".env.example",
        ".vercelignore",
        "CHANGELOG.md",
        "README.md",
        "LICENSE",
        "requirements-dev.txt",
        "start.bat",
    }
    for name in sorted(files):
        if name not in allowed_files and name.split("/")[0] not in allowed_roots:
            raise SystemExit(f"Unexpected release input: {name}")
        p = ROOT / name
        if (
            p.is_symlink()
            or not p.resolve().is_relative_to(ROOT)
            or name.split("/")[0]
            in {"archive", "output", "logs", ".vercel", ".local", ".venv", "pytest-of-1"}
            or name.startswith("tests/e2e/screenshots/")
            or p.suffix in {".key", ".pem", ".log", ".rdb"}
            or p.name.startswith(".dev.vars")
            or (name.startswith("worker/") and p.suffix not in {".mjs", ".jsonc", ".md"})
            or (p.name.startswith(".env") and name != ".env.example")
        ):
            raise SystemExit(f"Private path in release inputs: {name}")
        if p.suffix not in {".png", ".webp"} and SENSITIVE.search(p.read_text(encoding="utf8")):
            raise SystemExit(f"Review possible credential in {name}")
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "PATH",
            "HOME",
            "SYSTEMROOT",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "WINDIR",
            "LOCALAPPDATA",
            "APPDATA",
        }
    }
    env.update(
        DATIAOCHA_MODE="production",
        DATIAOCHA_SITE_URL="https://app.test",
        DATIAOCHA_SECRET_KEY=secrets.token_urlsafe(40),
        BANGUMI_DEVELOPER="example",
        REDIS_URL="rediss://:test@localhost:6379",
        DATIAOCHA_DATA_REGIONS="local simulation",
        VERCEL="1",
    )
    # 测试入口导入和无登录状态的健康检查。不会建立 Redis 连接或发出平台请求。
    with tempfile.TemporaryDirectory() as scratch:
        for name in files:
            if name in RUNTIME | PUBLIC or name.startswith("datiaocha/"):
                dest = Path(scratch) / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, dest)
        subprocess.run(
            [
                sys.executable,
                "-B",
                "-c",
                """
from app import app
c=app.test_client()
health=c.get("/api/health",base_url="https://app.test").get_json()
assert health["public"] and not health["steam"] and not health["local"] and not health["autosave"]
assert all("save" not in str(rule) for rule in app.url_map.iter_rules())
assert c.get("/api/health",base_url="https://other.test").status_code in (400,403)
""",
            ],
            cwd=scratch,
            env=env,
            check=True,
        )
    print(
        f"Release entrypoint verified offline ({len(files)} files checked, {len(PUBLIC)} static assets)."
    )

    if bundle:
        source_zip(files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--bundle",
        action="store_true",
        help="Write a checked local source ZIP without Git history.",
    )
    check(parser.parse_args().bundle)
