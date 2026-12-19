# CMU Per Diem Meal & Incidentals Calculator

A self-service tool for Carnegie Mellon University travelers to calculate per diem meal and incidentals reimbursement amounts under the [CMU Business Travel Expense Policy](https://www.cmu.edu/policies/financial-management/business-travel-expense.html).

The calculator is published on a **Google Site**. This repository is the source: changes are made here, built into a single file, and pasted into the Google Site.

## Files

| Path | What it is |
|------|------------|
| `index.html` | The calculator (source). |
| `data/domestic-rates.json` | GSA domestic (CONUS) rates, the standard rate, and the M&IE meal breakdown tiers. |
| `data/international-rates.json` | State Department foreign (OCONUS) rates and the GSA OCONUS meal breakdown table ($1 to $265). |
| `scripts/update_domestic_rates.py` | Converts GSA's yearly rates spreadsheet into `data/domestic-rates.json`. |
| `scripts/build_google_site.py` | Bundles `index.html` and both rate files into one file for Google Sites. |
| `google-site/per-diem-calculator.html` | **The file to paste into Google Sites.** Built by the script; do not edit it by hand. |
| `tests/check_calculator.js` | Automated checks of the calculator against known answers. |

## Why a build step

Google Sites cannot host separate files. It only accepts one block of pasted code (an "Embed code" block). The build script places the rate data inside the page, so the single file works on its own, with no server and no internet connection.

## Publishing on Google Sites (first time)

1. **Get the file.** Use `google-site/per-diem-calculator.html` from this repository (or rebuild it, see below).
2. **Copy its contents as plain text.** Either open the file on GitHub and use the "Copy raw file" button, or open it in a plain text editor (Notepad on Windows; on a Mac use VS Code, or TextEdit with "Ignore rich text commands" ticked in the Open dialog). Select all and copy.
3. **Add it to the site.** In Google Sites, open the **Pages** panel, click **+**, and choose **Full page embed** (recommended, so the calculator gets the whole page). Click **Add embed**, choose **Embed code**, paste, click **Next**, then **Insert**.
   - Alternatively, on an existing page use **Insert > Embed > Embed code**, then drag the box so it is tall enough.
4. **Choose who can see it.** Under the arrow next to **Publish**, open **Publish settings** to limit viewing (for example, to people at CMU only).
5. **Publish**, then test: choose a destination, generate the daily grid, and try **Print / Save PDF** and **Copy**.

## Updating the Google Site

The Google Site keeps its own copy of the pasted code. **Changes in this repository do not reach the site until the file is pasted again and the site is republished.**

1. Make the change in `index.html` or `data/*.json`.
2. Rebuild: `python3 scripts/build_google_site.py` (Python 3, no extra packages).
3. Commit both the source change and the rebuilt `google-site/per-diem-calculator.html`.
4. In Google Sites, open the embed, choose **Edit**, replace all of the code with the new file's contents, then **Publish**.

## Updating rates

Update domestic rates once per year and international rates as needed, then follow "Updating the Google Site" above. The footer reads the rate set and effective dates from the data files, so it updates itself; change the version and "App updated" date in `index.html` only when the code changes.

### Domestic (CONUS) rates: `data/domestic-rates.json`
- **Source:** [GSA Per Diem Files](https://www.gsa.gov/travel/plan-book/per-diem-rates/per-diem-files) (the fiscal year rates spreadsheet, for example `FY2027_PerDiemRates_Validated090126.xlsx`).
- **When:** Published mid-August, effective October 1.
- **How:**
  1. Download the new year's spreadsheet from the GSA page.
  2. Run (once: `pip install openpyxl`):
     `python3 scripts/update_domestic_rates.py <downloaded file>.xlsx --url <the file's GSA link>`
  3. The script rewrites `data/domestic-rates.json` and checks that every city's seasons cover the year and that every M&IE rate has a meal breakdown tier. It stops with a message if anything does not fit.
- **Meal breakdown tiers:** kept from the current file. If GSA changes them (see [M&IE breakdowns](https://www.gsa.gov/travel/per-diem-rates/mie-breakdowns)), update `mieBreakdown` in the JSON before running the script.

### International (OCONUS) rates: `data/international-rates.json`
- **Source:** [State Department Office of Allowances](https://allowances.state.gov/web920/per_diem.asp).
- **When:** The State Department revises rates monthly.
- **Meal breakdown:** Uses the GSA OCONUS breakdown table in `mieBreakdown` (M&IE $1 to $265). Above $265, the tool uses Breakfast 15%, Lunch 25%, Dinner 40%, Incidentals 20%.

## Calculation rules

| Rule | Detail |
|------|--------|
| First/last travel day | 75% of daily M&IE rate |
| Extended stay | More than 30 consecutive days in one location: 60% of daily M&IE rate, from the first day there. Each location is counted separately. |
| Transition day (city change) | Both cities appear for the shared date; assign meals to the city where they were eaten; incidentals counted once |
| Provided meals | Meal component deducted; incidentals always included |
| Lodging (per diem option) | Charged per night, so not on the final checkout day |
| Non-employees | Must use actual receipts (this tool is for per diem employees only) |

The calculator also:
- **Blocks overlapping segments.** Two segments may share only one date (the day of travel between them).
- **Flags gaps** between segments, because days not covered by a segment are not paid.
- **Flags travel outside the loaded rates' period:** domestic days outside the loaded GSA fiscal year, and international days before the loaded rates took effect.

**Not covered:** Alaska, Hawaii, and U.S. territories (Puerto Rico, Guam, and others). Their rates are set by the Defense Travel Management Office, not GSA or the State Department.

## Printing on Google Sites

Google Sites runs embedded code inside a restricted frame, where browsers can ignore a page's request to open the print dialog. When the calculator is embedded, **Print / Save PDF** opens a print-ready copy in a new browser tab and prints from there. If the dialog does not open, press Ctrl+P (Windows) or Cmd+P (Mac) in that tab.

## Testing locally

- **Built file:** open `google-site/per-diem-calculator.html` directly in a browser. It works offline.
- **Source version:** run `python3 -m http.server` in the repository root and open <http://localhost:8000>. A server is needed because browsers block a page opened from disk from reading the `data/` files.

## Automated checks

`tests/check_calculator.js` opens the built file in a headless browser and checks results against known answers (standard rate, seasonal lodging, overlaps and gaps, the 60% rule, the justification text, and more). Run it after any change, before pasting into Google Sites:

```
npm install playwright && npx playwright install chromium   # once
python3 scripts/build_google_site.py && node tests/check_calculator.js
```

It prints PASS or FAIL for each check. Some expected amounts assume the FY2027 domestic rates, so they need updating when the rates change each year.
