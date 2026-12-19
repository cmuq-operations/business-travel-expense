#!/usr/bin/env python3
"""Build the single-file version of the calculator for Google Sites.

Google Sites cannot host separate files, so the rate data in data/*.json is
bundled into one HTML file that can be pasted into a Google Sites
"Embed code" block.

Usage (from the repository root):
    python3 scripts/build_google_site.py

Output:
    google-site/per-diem-calculator.html

Edit index.html and data/*.json, never the output file: it is overwritten on
every build.
"""

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / "index.html"
OUTPUT = ROOT / "google-site" / "per-diem-calculator.html"
MARKER = "<!-- PER_DIEM_DATA -->"


def load_json(name):
    with open(ROOT / "data" / name, encoding="utf-8") as f:
        return json.load(f)


def main():
    html = SOURCE.read_text(encoding="utf-8")
    if html.count(MARKER) != 1:
        sys.exit(f"Expected exactly one {MARKER} line in index.html; found {html.count(MARKER)}.")

    data = {
        "domestic": load_json("domestic-rates.json"),
        "international": load_json("international-rates.json"),
    }

    # Compact JSON, made safe to sit inside a <script> tag.
    payload = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    payload = payload.replace("</", "<\\/").replace("<!--", "<\\!--")

    block = (
        "<script>\n"
        "// Rate data bundled by scripts/build_google_site.py.\n"
        "// Do not edit it here: edit data/*.json and run the build again.\n"
        f"window.PER_DIEM_DATA = {payload};\n"
        "</script>"
    )

    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(html.replace(MARKER, block), encoding="utf-8")

    size_kb = OUTPUT.stat().st_size / 1024
    print(f"Wrote {OUTPUT.relative_to(ROOT)} ({size_kb:,.0f} KB)")
    print(f"  Domestic: {data['domestic']['metadata'].get('fiscalYear', '?')}, "
          f"{len(data['domestic']['rates'])} rate rows")
    print(f"  International: effective {data['international']['metadata'].get('effectiveDate', '?')}, "
          f"{len(data['international']['rates'])} rate rows")


if __name__ == "__main__":
    main()
