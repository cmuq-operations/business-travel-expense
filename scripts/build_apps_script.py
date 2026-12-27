#!/usr/bin/env python3
"""Build the files to paste into the Apps Script project behind the Google Site.

Apps Script serves one HTML file, so the styles, scripts, fonts, logo, and rate
data are placed inside it.

Usage (from the repository root):
    python3 scripts/build_apps_script.py

Output (never edit these: they are overwritten on every build):
    apps-script/index.html        the page
    apps-script/Code.gs           the server script, with the country list for the AI
    apps-script/appsscript.json   the project settings
"""

import base64
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "apps-script"
MARKER = "<!-- PER_DIEM_DATA -->"
TYPES = {".woff2": "font/woff2", ".webp": "image/webp"}


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def data_uri(name, slash):
    """A file as a data: address. Apps Script can treat // as a comment, so the second slash is written as `slash`."""
    encoded = base64.b64encode((ROOT / name).read_bytes()).decode("ascii")
    return f"data:{TYPES[pathlib.Path(name).suffix]};base64," + re.sub(r"(?<=/)/", lambda _: slash, encoded)


def script(text):
    """JavaScript made safe to sit inside a <script> tag, without its comment lines."""
    text = re.sub(r"^[ \t]*//.*\n", "", text, flags=re.M)
    text = re.sub(r"[ \t]+// .*$", "", text, flags=re.M)
    if "//" in text:
        at = text.index("//")
        sys.exit(f"A script still contains //, which Apps Script can cut off: ...{text[max(0, at - 60):at + 40]!r}")
    return "<script>\n" + text.replace("</script", "<\\/script").replace("<!--", "<\\!--") + "</script>"


def main():
    html = read("index.html")
    if html.count(MARKER) != 1:
        sys.exit(f"Expected exactly one {MARKER} line in index.html; found {html.count(MARKER)}.")

    data = {
        "domestic": json.loads(read("data/domestic-rates.json")),
        "international": json.loads(read("data/international-rates.json")),
    }
    payload = json.dumps(data, separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/").replace("//", "/\\/")

    # The page's own scripts first, then the ones in separate files, then the data
    html = re.sub(r"<script>\n(.*?)</script>", lambda m: script(m.group(1)), html, flags=re.S)
    html = re.sub(r'<script src="([^"]+)"></script>', lambda m: script(read(m.group(1))), html)
    html = html.replace(MARKER, f"<script>window.PER_DIEM_DATA = {payload};</script>")

    def styles(m):
        css = re.sub(r'url\("([^"]+\.woff2)"\)', lambda f: f'url("{data_uri(f.group(1), chr(92) + "/")}")', read(m.group(1)))
        return f"<style>\n{css}</style>"
    html = re.sub(r'<link rel="stylesheet" href="([^"]+)">', styles, html)
    html = re.sub(r'src="([^"]+\.webp)"', lambda m: f'src="{data_uri(m.group(1), "&#47;")}"', html)

    countries = sorted({r["country"] for r in data["international"]["rates"]}) + ["UNITED STATES", "US TERRITORY"]
    server = read("server/Code.src.gs")
    if server.count("{{COUNTRIES}}") != 1:
        sys.exit("Expected exactly one {{COUNTRIES}} in server/Code.src.gs.")

    OUT.mkdir(exist_ok=True)
    (OUT / "index.html").write_text(html, encoding="utf-8")
    (OUT / "Code.gs").write_text(server.replace("{{COUNTRIES}}", json.dumps(countries, ensure_ascii=False)), encoding="utf-8")
    (OUT / "appsscript.json").write_text(read("server/appsscript.json"), encoding="utf-8")

    print(f"Wrote apps-script/index.html ({(OUT / 'index.html').stat().st_size / 1024:,.0f} KB), Code.gs, and appsscript.json")
    print(f"  Domestic: {data['domestic']['metadata']['fiscalYear']}, {len(data['domestic']['rates'])} rate rows")
    print(f"  International: effective {data['international']['metadata']['effectiveDate']}, "
          f"{len(data['international']['rates'])} rate rows, {len(countries) - 2} countries")


if __name__ == "__main__":
    main()
