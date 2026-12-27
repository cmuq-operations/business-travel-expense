// Automated checks for the per diem calculator.
//
// Runs the built page (apps-script/index.html), using the manual form only, in a
// headless browser and compares its results with known answers.
//
// Setup (once):   npm install playwright && npx playwright install chromium
// Run:            python3 scripts/build_apps_script.py && node tests/check_calculator.js
//
// The expected amounts assume the FY2027 GSA domestic rates. When the rates are
// updated each year, some expected amounts here will need updating too.

const path = require('path');
const { chromium } = require('playwright');

const FILE = 'file://' + path.resolve(__dirname, '..', 'apps-script', 'index.html');
let failures = 0;

function check(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got:      ${JSON.stringify(actual)}\n      expected: ${typeof expected === 'function' ? '(condition)' : JSON.stringify(expected)}`}`);
  if (!ok) failures++;
}

async function freshPage(browser) {
  const page = await browser.newPage();
  page.on('pageerror', e => { console.log('FAIL  page error: ' + e.message); failures++; });
  await page.goto(FILE);
  await page.waitForFunction(() => typeof domesticRates !== 'undefined' && domesticRates.length > 0);
  return page;
}

// Fill one segment. dest is ['STATE', 'City' | '__STANDARD__'] or ['intl', 'COUNTRY', 'Post'].
async function setSegment(page, n, dest, start, end) {
  if (dest[0] === 'intl') {
    await page.click(`#seg_${n}_btnIntl`);
    await page.selectOption(`[id="seg_${n}_country"]`, dest[1]);
    await page.selectOption(`[id="seg_${n}_post"]`, dest[2]);
  } else {
    await page.selectOption(`[id="seg_${n}_state"]`, dest[0]);
    await page.selectOption(`[id="seg_${n}_city"]`, dest[1]);
  }
  await page.fill(`[id="seg_${n}_start"]`, start);
  await page.fill(`[id="seg_${n}_end"]`, end);
}

const generate = page => page.getByRole('button', {name: 'Generate Daily Grid'}).click();
const status = page => page.locator('#globalStatus').innerText();
const summaryValue = (page, label) => page.evaluate(label => {
  const box = [...document.querySelectorAll('#summaryGrid .summary-box')]
    .find(b => b.querySelector('.label').textContent.trim() === label);
  return box ? box.querySelector('.value').textContent.trim() : null;
}, label);

(async () => {
  const browser = await chromium.launch();
  let p;

  // 1. Standard rate ("All other locations"), M&IE only and with per diem lodging
  p = await freshPage(browser);
  await setSegment(p, 0, ['PA', '__STANDARD__'], '2027-03-08', '2027-03-10');
  await generate(p);
  check('Standard rate: M&IE for 3 days (75% + 100% + 75% of $68)', await summaryValue(p, 'Net Reimbursable M&IE'), '$170.00');
  await p.click('#btnLodgingPerDiem');
  check('Standard rate: lodging for 2 nights at $113', await summaryValue(p, 'Total Lodging Per Diem'), '$226.00');
  await p.close();

  // 2. Seasonal lodging uses each night's own season
  p = await freshPage(browser);
  await p.click('#btnLodgingPerDiem');
  await setSegment(p, 0, ['AL', 'Gulf Shores'], '2027-05-30', '2027-06-02');
  check('Rate line shows the seasonal lodging range',
    await p.locator('[id="seg_0_rateInfo"]').innerText(), t => t.includes('$144 to $221/night'));
  await generate(p);
  check('Seasonal lodging: $177 + $177 + $221, none on checkout day', await summaryValue(p, 'Total Lodging Per Diem'), '$575.00');
  // Rate line refreshes when the lodging mode changes
  await p.click('#btnLodgingDirect');
  check('Rate line drops lodging when lodging is paid directly',
    await p.locator('[id="seg_0_rateInfo"]').innerText(), t => !t.includes('Lodging'));
  // "Deduct all" box follows the three meal boxes
  for (const cell of ['bCell_1', 'lCell_1', 'dCell_1']) await p.click(`[id="${cell}"] input`);
  check('"Deduct all" box ticks when all three meals are ticked', await p.isChecked('[id="allChk_1"]'), true);
  await p.click('[id="lCell_1"] input');
  check('"Deduct all" box clears when one meal is unticked', await p.isChecked('[id="allChk_1"]'), false);
  await p.close();

  // 3. Alaska and Hawaii are not covered
  p = await freshPage(browser);
  await p.selectOption('[id="seg_0_state"]', 'AK');
  check('Alaska: no rates offered',
    await p.$$eval('[id="seg_0_city"] option', os => os.map(o => o.textContent)), v => v.length === 1 && v[0] === 'Not covered by this tool');
  await generate(p);
  check('Alaska: grid is not generated', await status(p), 'Please select a destination for all segments.');
  await p.close();

  // 4. Overlapping segments are blocked; gaps are flagged
  p = await freshPage(browser);
  await setSegment(p, 0, ['NY', 'New York City'], '2027-04-05', '2027-04-07');
  await p.click('text=+ Add Another Destination');
  await setSegment(p, 1, ['PA', '__STANDARD__'], '2027-04-06', '2027-04-09');
  await generate(p);
  check('Overlapping dates are blocked', await status(p), t => t.includes('overlap'));
  check('Overlapping dates: no grid shown', await p.isVisible('#summaryCard'), false);
  await p.fill('[id="seg_1_start"]', '2027-04-10');
  await p.fill('[id="seg_1_end"]', '2027-04-12');
  await generate(p);
  check('Gap between segments is flagged',
    await status(p), t => t.includes('No destination covers the 2 days between April 7, 2027 and April 10, 2027'));
  check('Gap: grid is still generated', await p.isVisible('#summaryCard'), true);
  await p.close();

  // 5. 60% applies per location (more than 30 consecutive days in one place)
  p = await freshPage(browser);
  await setSegment(p, 0, ['NY', 'New York City'], '2027-01-04', '2027-01-23');   // 20 days
  await p.click('text=+ Add Another Destination');
  await setSegment(p, 1, ['MA', 'Boston / Cambridge'], '2027-01-23', '2027-02-06'); // 15 days
  await generate(p);
  check('35-day trip split 20 + 15 days: no day at 60%', await p.evaluate(() => days.some(d => d.isExtended)), false);
  await p.close();

  p = await freshPage(browser);
  await setSegment(p, 0, ['PA', '__STANDARD__'], '2027-01-04', '2027-02-02');      // 30 days
  await generate(p);
  check('30 days in one location: not extended', await p.evaluate(() => days.some(d => d.isExtended)), false);
  await p.fill('[id="seg_0_end"]', '2027-02-03');                                  // 31 days
  await generate(p);
  check('31 days in one location: every day extended', await p.evaluate(() => days.every(d => d.isExtended)), true);
  check('31 days: middle day is 60% of $68', await p.evaluate(() => days[1].adjustedMIE), 40.8);
  await p.close();

  // 6. Justification describes runs of consecutive days, never mixing rates
  p = await freshPage(browser);
  await setSegment(p, 0, ['NY', 'New York City'], '2027-01-01', '2027-01-05');
  await p.click('text=+ Add Another Destination');
  await setSegment(p, 1, ['PA', '__STANDARD__'], '2027-01-05', '2027-02-10');      // 37 days: 60%
  await p.click('text=+ Add Another Destination');
  await setSegment(p, 2, ['MA', 'Boston / Cambridge'], '2027-02-10', '2027-02-14');
  await generate(p);
  const just = await p.inputValue('#justificationText');
  check('Justification: names the long-stay rate and where it applies', just, t => t.includes('60% rate in Pennsylvania; first and last days at 75%'));
  check('Justification: dates and number of days', just, t => t.includes('Jan. 1-Feb. 14, 2027 (45 days;'));
  check('Justification: 240 characters or fewer', just.length, n => n <= 240);
  check('Justification: says what is missing', await p.locator('#justNote').innerText(), t => t.includes('travel request number, traveler name, and trip purpose'));
  // Segment headings renumber after a removal
  await p.click('#seg_1 .btn-remove');
  check('Segments renumber after removing one',
    await p.$$eval('.segment-header h3', hs => hs.map(h => h.textContent)), v => JSON.stringify(v) === '["Segment 1","Segment 2"]');
  await p.close();

  // 7. Travel outside the period the loaded rates cover is flagged
  p = await freshPage(browser);
  await setSegment(p, 0, ['NY', 'New York City'], '2026-09-29', '2026-10-02');
  await generate(p);
  check('Domestic days before FY2027 are flagged', await status(p), t => t.includes('2 days of this trip fall outside that period'));
  await p.close();

  p = await freshPage(browser);
  await setSegment(p, 0, ['intl', 'QATAR', 'Doha'], '2026-02-26', '2026-03-02');
  await generate(p);
  check('International days before the rates took effect are flagged', await status(p), t => t.includes('3 days of this trip are before that date'));
  await p.close();

  // 8. 29 February uses the season that contains 28 February
  p = await freshPage(browser);
  check('Leap day matches a season ending 02/28', await p.evaluate(() => getSeasonalRate(
    [{l: 1, sb: '03/01', se: '09/30'}, {l: 2, sb: '10/01', se: '02/28'}], new Date(2028, 1, 29)).l), 2);
  await p.close();

  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})();
