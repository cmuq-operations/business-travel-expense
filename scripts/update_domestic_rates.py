#!/usr/bin/env python3
"""Convert a GSA per diem rates workbook into data/domestic-rates.json.

Usage (from the repository root):
    pip install openpyxl
    python3 scripts/update_domestic_rates.py FY2027_PerDiemRates.xlsx \
        --url https://www.gsa.gov/system/files/FY2027_PerDiemRates_Validated090126.xlsx

The workbook is GSA's fiscal year rates file, listed under "Per diem files" at
https://www.gsa.gov/travel/plan-book/per-diem-rates/per-diem-files
(GSA names it "PerDiemMasterRatesFile" or "PerDiemRates" depending on the year).

The meal breakdown tiers (mieBreakdown) are kept from the current JSON file.
Check them each year against https://www.gsa.gov/travel/per-diem-rates/mie-breakdowns
The script stops if any M&IE rate in the workbook has no matching tier.

Season dates are written as MM/DD (for example "06/01"), which is the format
index.html reads. Rows that cover the whole fiscal year are written with empty
season dates, meaning "year-round".

"area" is GSA's "County/Location Defined" text. The travel request reader uses it
to find the rate for a town that GSA covers by county but does not list by name.
"""

import argparse
import datetime
import json
import pathlib
import re
import sys

try:
    import openpyxl
except ImportError:
    sys.exit("This script needs openpyxl. Install it with: pip install openpyxl")

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "data" / "domestic-rates.json"
MONTHS = {name: i for i, name in enumerate(
    ["january", "february", "march", "april", "may", "june", "july",
     "august", "september", "october", "november", "december"], start=1)}


def parse_season(value):
    """'October 1', 'October 1, 2026' or a date cell -> (month, day); blank -> None."""
    if value is None:
        return None
    if isinstance(value, (datetime.date, datetime.datetime)):
        return (value.month, value.day)
    text = str(value).strip()
    if not text:
        return None
    m = re.fullmatch(r"([A-Za-z]+)\s+(\d{1,2})(?:,\s*\d{4})?", text)
    if not m or m.group(1).lower() not in MONTHS:
        sys.exit(f"Unrecognised season date in workbook: {text!r}")
    return (MONTHS[m.group(1).lower()], int(m.group(2)))


def day_of_year(month_day):
    # Use a non-leap year; 29 February is not used by GSA seasons.
    return datetime.date(2027, *month_day).timetuple().tm_yday


def check_season_coverage(city_rows, label):
    """Seasonal rows for one city must cover every day of the year exactly once."""
    covered = [0] * 366
    for row in city_rows:
        start = day_of_year(tuple(map(int, row["seasonBegin"].split("/"))))
        end = day_of_year(tuple(map(int, row["seasonEnd"].split("/"))))
        days = range(start, end + 1) if start <= end else [*range(start, 366), *range(1, end + 1)]
        for d in days:
            covered[d] += 1
    gaps = [d for d in range(1, 366) if covered[d] == 0]
    overlaps = [d for d in range(1, 366) if covered[d] > 1]
    if gaps or overlaps:
        sys.exit(f"{label}: seasons have {len(gaps)} uncovered and {len(overlaps)} double-covered days.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("workbook", help="GSA per diem rates .xlsx file")
    parser.add_argument("--url", default="", help="Where the workbook was downloaded from (recorded in metadata)")
    parser.add_argument("--out", default=str(DEFAULT_OUTPUT), help="Output JSON path (default: data/domestic-rates.json)")
    args = parser.parse_args()

    existing = json.loads(DEFAULT_OUTPUT.read_text(encoding="utf-8"))
    tiers = existing["mieBreakdown"]
    tier_totals = {t["total"] for t in tiers}

    sheet = openpyxl.load_workbook(args.workbook, read_only=True, data_only=True).worksheets[0]
    rows = list(sheet.iter_rows(values_only=True))

    # Title row, e.g. "FY2027 Per Diem Rates - Effective October 1, 2026"
    title = next((str(c) for r in rows[:5] for c in r if c and "Per Diem Rates" in str(c)), "")
    m = re.search(r"FY\s?(\d{4}).*Effective\s+([A-Za-z]+ \d{1,2}, \d{4})", title)
    if not m:
        sys.exit(f"Could not read the fiscal year and effective date from the title row: {title!r}")
    fiscal_year = f"FY{m.group(1)}"
    effective = datetime.datetime.strptime(m.group(2), "%B %d, %Y").date().isoformat()

    # Header row: find columns by name, since GSA's layout changes between years
    header_idx = next((i for i, r in enumerate(rows)
                       if {"STATE", "DESTINATION"} <= {str(c).strip().upper() for c in r if c}), None)
    if header_idx is None:
        sys.exit("Could not find the header row (STATE, DESTINATION, ...).")
    header = [str(c).strip().upper() if c else "" for c in rows[header_idx]]

    def column(match, name):
        for i, h in enumerate(header):
            if match(h):
                return i
        sys.exit(f"Could not find the {name} column in the header row: {header}")

    c_state = column(lambda h: h == "STATE", "STATE")
    c_dest = column(lambda h: h == "DESTINATION", "DESTINATION")
    c_area = column(lambda h: h.startswith("COUNTY"), "COUNTY/LOCATION DEFINED")
    c_begin = column(lambda h: h == "SEASON BEGIN", "SEASON BEGIN")
    c_end = column(lambda h: h == "SEASON END", "SEASON END")
    c_lodging = column(lambda h: "LODGING" in h, "lodging rate")
    c_mie = column(lambda h: "M&IE" in h, "M&IE")

    rates, standard = [], None
    for r in rows[header_idx + 1:]:
        dest = str(r[c_dest] or "").strip()
        if not dest:
            continue
        if dest.lower().startswith("standard conus rate"):
            standard = {"mie": int(r[c_mie]), "lodging": int(r[c_lodging])}
            continue
        begin, end = parse_season(r[c_begin]), parse_season(r[c_end])
        if (begin is None) != (end is None):
            sys.exit(f"{dest}: has a season start or end date, but not both.")
        year_round = begin is None or (begin == (10, 1) and end == (9, 30))
        rates.append({
            "state": str(r[c_state] or "").strip(),
            "city": dest,
            "area": " ".join(str(r[c_area] or "").split()),
            "mie": int(r[c_mie]),
            "lodging": int(r[c_lodging]),
            "seasonBegin": "" if year_round else f"{begin[0]:02d}/{begin[1]:02d}",
            "seasonEnd": "" if year_round else f"{end[0]:02d}/{end[1]:02d}",
        })

    # Checks
    if standard is None:
        sys.exit("Could not find the 'Standard CONUS rate' row.")
    missing = sorted(({r["mie"] for r in rates} | {standard["mie"]}) - tier_totals)
    if missing:
        sys.exit(f"M&IE rates {missing} have no meal breakdown tier. Update mieBreakdown first.")
    by_city = {}
    for r in rates:
        by_city.setdefault((r["state"], r["city"]), []).append(r)
    for (state, city), city_rows in by_city.items():
        if len(city_rows) > 1:
            if any(not r["seasonBegin"] for r in city_rows):
                sys.exit(f"{city}, {state}: mixes year-round and seasonal rows.")
            check_season_coverage(city_rows, f"{city}, {state}")

    output = {
        "metadata": {
            "source": "U.S. General Services Administration (GSA)",
            "fiscalYear": fiscal_year,
            "effectiveDate": effective,
            "lastUpdated": datetime.date.today().isoformat(),
            "downloadUrl": args.url or existing["metadata"].get("downloadUrl", ""),
            "standardRate": standard,
            "notes": "Seasonal lodging rates use MM/DD season dates; empty dates mean year-round. "
                     "Cities not listed use the standard CONUS rate.",
        },
        "mieBreakdown": tiers,
        "rates": rates,
    }
    out = pathlib.Path(args.out)
    out.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"Wrote {out} ({fiscal_year}, effective {effective})")
    print(f"  {len(by_city)} locations, {len(rates)} rate rows, "
          f"{sum(1 for v in by_city.values() if len(v) > 1)} with seasonal rates")
    print(f"  Standard rate: M&IE ${standard['mie']}, lodging ${standard['lodging']}")


if __name__ == "__main__":
    main()
