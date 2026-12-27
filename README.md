# CMU-Q Per Diem Calculator

Staff upload a travel request, and the form fills itself in: the traveler, the destinations and dates, the rates, the provided meals, and a justification for Oracle of 240 characters or fewer. They can also fill in the form themselves.

It is set up the same way as the Expense Pre-check: a Google Apps Script web app on a Google Site, with the OpenAI key kept in the script's settings.

1. The page sends the files to `Code.gs`, which asks OpenAI to read them. The files are not saved by this tool.
2. OpenAI returns only what the files show: names, dates, places, provided meals, personal days, and the reason for the trip.
3. The page's own code finds the rates, calculates the amounts, and writes the justification. The AI does none of these.
4. The page lists what to check, such as a town that is not on the rate list. Everything it filled in can be changed.

## Setup (about 20 minutes, all in the browser)

**1. Create the project**
1. Go to [script.google.com](https://script.google.com), signed in with your CMU account, and click **New project**. Name it "Per diem calculator". Keep it separate from the other tools' projects.
2. Open **Project Settings** (gear icon) and tick **Show "appsscript.json" manifest file in editor**.
3. In the **Editor**, replace the contents of `Code.gs` and `appsscript.json` with the files of the same name in the `apps-script` folder.
4. Click **+**, then **HTML**, and name the file `index`. Replace its contents with `apps-script/index.html`. On GitHub, use the **Copy raw file** button.
5. Click **Save**.

**2. Add the key and test it**
1. In **Project Settings > Script Properties**, add `OPENAI_API_KEY` and `OPENAI_MODEL`. Use the same approved CMU account and model as the Expense Pre-check. `OPENAI_BASE_URL` and `OPENAI_REASONING_EFFORT` are optional. **Never put the key in this repository.**
2. In the editor, choose `testRead` and click **Run**. It sends one tiny invented travel request. The log should show `"status": 200`, "Sample Traveler", and "Vienna".
3. Add the property `AI_CHECK` with the value `on`. Run `checkSetup`. It should end with "Staff can upload a travel request: yes".

**3. Deploy it and add it to the Site**
1. Click **Deploy > New deployment > Web app**. Check that **Execute as** is "Me" and **Who has access** is "Anyone within Carnegie Mellon University". Click **Deploy** and approve the permission.
2. Open the Web app URL and try one travel request. Compare every field with the request.
3. In the Google Site, click **Insert > Embed > By URL**, paste the Web app URL, and publish the Site, restricted to CMU.

To switch off uploads and keep the manual form, set `AI_CHECK` to `off`. It takes effect the next time the page is opened.

## When something changes

1. Edit the source files, not the copies in `apps-script`.
2. Run `python3 scripts/build_apps_script.py`, then the checks below. Commit the sources and the `apps-script` folder together.
3. In Apps Script, paste `Code.gs` and `index` again, together. Click **Deploy > Manage deployments > Edit (pencil) > New version > Deploy**. The address stays the same.

| Path | What it is |
|------|------------|
| `apps-script/` | **The files to paste into Apps Script.** Built by the script. |
| `index.html`, `styles.css` | The page: the form, the calculation, and the justification. |
| `travel-request.js` | The upload box, matching a destination to its rate, and the list of points to check. |
| `server/Code.src.gs` | The Apps Script code. How the AI reads files is the text between the backticks near the top. |
| `data/domestic-rates.json` | GSA domestic (CONUS) rates, the standard rate, and the M&IE meal breakdown tiers. |
| `data/international-rates.json` | State Department foreign (OCONUS) rates and the GSA OCONUS meal breakdown table ($1 to $265). |
| `scripts/` | `build_apps_script.py` builds `apps-script/`. `update_domestic_rates.py` converts GSA's yearly spreadsheet. |
| `brand/` | Fonts, lockup, and tokens from the CMU-Q Design System. |
| `tests/` | Automated checks. |

## If something goes wrong

| What you see | Cause | Fix |
|---|---|---|
| "Reading is switched off right now" | `AI_CHECK` is not `on`, or the key or model is missing | Run `checkSetup` |
| "Reading took too long" | One request in Apps Script is limited to about a minute | Add only the travel request, or use a faster model |
| "Busy or out of credit" | OpenAI returned 429 | Open **Executions** to see its message. For `insufficient_quota`, add credit |
| "The files could not be read" | OpenAI refused the key, model, or file | Open **Executions**: the log shows its message, never the key |

## Updating rates

Update domestic rates once per year and international rates as needed, then follow "When something changes" above. The footer reads the rate set and effective dates from the data files, so it updates itself; change the version and "App updated" date in `index.html` only when the code changes.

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

## How a travel request is read

- **Destinations:** a U.S. town that GSA does not name is matched by its county, then the standard rate is used. A foreign city that the State Department does not name gets that country's "Other" rate. Both are flagged for checking.
- **Personal days** are left out, and per diem covers the business days around them. If the request gives no dates for them, the page asks.
- **Provided meals** are deducted only when a file shows them, such as a conference schedule. A travel request alone usually does not, so the page asks staff to tick them.
- **Students, visitors, and same-day trips** show a Stop, because they cannot use per diem.
- **Groups:** the form covers one employee at a time.

## The justification

The page writes it, so it always matches the meals and dates in the daily breakdown. It follows what the Expense Pre-check looks for, for example:

> QTR000123 - N. Al-Hassan - Breakfast, lunch, dinner, and incidentals in Vienna, May 31-Jun. 6, 2027 (7 days; first and last days at 75%), to present a paper on warehouse robotics at the Example Conference. Not claimed: lunch (Jun. 1-3).

If it does not fit in 240 characters, it drops the dates of the meals not claimed first, and shortens the purpose last, with a note to staff. To change the wording, edit the trip details.

## Printing on Google Sites

Google Sites runs the page inside a restricted frame, where browsers can ignore a request to print. There, **Print / Save PDF** opens a print-ready copy in a new tab. If the print dialog does not open, press Ctrl+P (Windows) or Cmd+P (Mac) in that tab.

## Automated checks

```
npm install playwright && npx playwright install chromium   # once
python3 scripts/build_apps_script.py
node tests/check_calculator.js        # amounts and the manual form
node tests/check_travel_request.js    # uploads, filling in the form, and the justification
```

Each prints PASS or FAIL. The second runs the real `Code.gs` with stand-ins for Google and OpenAI, so it needs no key and sends nothing. It cannot check how well the AI reads a real request. Some expected amounts assume the FY2027 domestic rates, so they need updating when the rates change each year. Use invented data only in this repository.

To try the page on your computer, open `apps-script/index.html` in a browser. Only the manual form works there.
