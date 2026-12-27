"""Step 7: pack the web page into one file for a public website, without comments or readable code.

    python -m src.build_page                                        writes build/index.html
    python -m src.build_page ../portfolio/airfoil-lab/index.html    or straight to where it belongs

Styles, scripts, networks and fonts all go into that one file. This needs Node.js: its npx runs esbuild, which
shortens the code, and downloads it the first time. Shortening takes out the comments and most of the names. It cannot
hide what the page does, because a browser has to receive everything it runs.
"""
import argparse
import base64
import re
import shutil
import subprocess
from pathlib import Path

from src import config

ESBUILD = "esbuild@0.25"
PORTFOLIO = "https://msahal31100-dot.github.io/portfolio/"
ALLOWED = (PORTFOLIO, "https://www.linkedin.com/in/", "mailto:", "tel:")        # what the signature and the contact card point to. Never the code
FONT_CREDIT = "/* Font: Source Sans 3, (c) 2023 Adobe, SIL Open Font License 1.1, https://openfontlicense.org */"


def read(name):
    return (config.WEB_DIR / name).read_text(encoding="utf-8")


def shorten(code, kind):
    """Run JavaScript ('js') or styles ('css') through esbuild."""
    npx = shutil.which("npx")
    if not npx:
        raise SystemExit("This step needs Node.js, from https://nodejs.org")
    run = subprocess.run([npx, "--yes", ESBUILD, "--minify", "--target=es2021", f"--loader={kind}"],
                         input=code, capture_output=True, text=True, encoding="utf-8")
    if run.returncode:
        raise SystemExit(run.stderr)
    return run.stdout.strip()


def font_as_text(match):
    font = base64.b64encode((config.WEB_DIR / match[1]).read_bytes()).decode()
    return f'url("data:font/woff2;base64,{font}")'


def build():
    """The whole page as one text."""
    page = re.sub(r"<!--.*?-->", "", read("index.html"), flags=re.S)
    page = re.sub(r"\n\s+", "\n", page)

    style = shorten(read("style.css"), "css")
    style = re.sub(r'url\("?(fonts/[\w.-]+)"?\)', font_as_text, style)
    page = re.sub(r'<link rel="stylesheet"[^>]*>', lambda _: f"<style>{FONT_CREDIT}\n{style}</style>", page)

    # All scripts in one function, so that the names inside can be shortened too.
    tags = re.compile(r'(?:<script src="[^"]+"></script>\s*)+')
    names = re.findall(r'<script src="([\w.]+)', page)
    script = shorten("(() => {\n" + "\n".join(read(name) for name in names) + "\n})();", "js")
    page = tags.sub(lambda _: f"<script>{script}</script>\n", page)

    rest = page.replace(f'href="{PORTFOLIO}"', "")
    links = re.findall(r'(?:src|href)="(?!data:|#)([^"]*)"', rest.replace(script, ""))
    left = [link for link in links if not link.startswith(ALLOWED)] + re.findall(r"src/\w+\.py|github\.\w+", rest)
    if left or page.count("<script>") != 1:
        raise SystemExit(f"The page still points somewhere else: {left}")
    return page


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Pack the web page into one file.")
    parser.add_argument("target", nargs="?", type=Path, default=config.ROOT / "build" / "index.html")
    target = parser.parse_args().target
    page = build()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(page, encoding="utf-8", newline="\n")
    print(f"{target}: {len(page.encode()) / 1000:.0f} kB")
