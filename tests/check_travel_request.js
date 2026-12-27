// Automated checks for the travel request reader: upload, filling in the form, and the justification.
//
// Uses the page as Code.gs serves it, with stand-ins for Google and OpenAI (tests/stand_in.js). It checks what the
// page does with the AI's answer. It cannot check how well the AI reads a real request: use testRead and a real
// request in Apps Script for that.
//
// Run: python3 scripts/build_apps_script.py && node tests/check_travel_request.js
// Set OUT to a folder to save screenshots there.

const { chromium } = require('playwright');
const { answer, appsScript, asGoogleSends } = require('./stand_in');

let failures = 0;
function check(name, actual, expected) {
  const ok = typeof expected === 'function' ? !!expected(actual) : actual === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got:      ${JSON.stringify(actual)}\n      expected: ${typeof expected === 'function' ? '(condition)' : JSON.stringify(expected)}`}`);
  if (!ok) failures++;
}

const flight = (date, city, country, more = {}) => ({date, goes_home: false, city, country, us_state: null, us_county: null, ...more});
const home = date => flight(date, 'Doha', 'QATAR', {goes_home: true});
// An invented round trip to a conference in Vienna
const vienna = (change = {}) => ({
  is_travel_request: true, request_number: 'QTR000123', traveler_name: 'Noor Al-Hassan', group: false, traveler_type: 'employee', department: 'Computer Science',
  event: 'Example Robotics Conference', purpose: 'to present a paper on warehouse robotics at the Example Conference',
  flights: [flight('2027-05-31', 'Vienna', 'AUSTRIA'), home('2027-06-06')],
  personal_travel: 'no', personal_days: [], provided_meals: [{first: '2027-06-01', last: '2027-06-03', meals: ['lunch'], source: 'conference schedule, page 2'}], unclear: [], ...change
});

const pdf = {name: 'request.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample')};
let browser;

async function open({reply = () => answer(vienna()), props, delay = 0, viewport = {width: 1200, height: 900}} = {}) {
  const server = appsScript({props, reply});
  const page = await (await browser.newContext({viewport})).newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => { console.log('FAIL  page error: ' + e.message); failures++; });
  const outside = [];
  page.on('request', r => { if (!/^(data:|blob:|https:\/\/sample\.test\/$)/.test(r.url())) outside.push(r.url()); });
  await page.exposeFunction('serverRead', async raw => { await new Promise(r => setTimeout(r, delay)); return asGoogleSends(server.readTravelRequest(raw)); });
  await page.addInitScript(() => {
    const runner = (yes, no) => ({withSuccessHandler: f => runner(f, no), withFailureHandler: f => runner(yes, f), readTravelRequest: raw => { window.serverRead(raw).then(yes, no); }});
    window.google = {script: {run: runner()}};
  });
  await page.route('https://sample.test/', r => r.fulfill({contentType: 'text/html', body: server.doGet().getContent()}));
  await page.goto('https://sample.test/');
  await page.waitForFunction(() => typeof domesticRates !== 'undefined' && domesticRates.length > 0 && segments.length > 0);
  return {page, server, outside};
}
const read = async (page, files = [pdf]) => {
  await page.setInputFiles('#requestInput', files);
  await page.click('#btnReadRequest');
  await page.waitForFunction(() => !document.getElementById('btnReadRequest').disabled);
};
const notes = page => page.$$eval('#requestNoteList li', ls => ls.map(l => `${l.children[0].textContent}: ${l.children[1].textContent}`));
const segs = page => page.evaluate(() => segments.map(s => `${s.destination} ${document.getElementById(`seg_${s.id}_start`).value} ${document.getElementById(`seg_${s.id}_end`).value}`));
const just = page => page.inputValue('#justificationText');
const net = page => page.locator('.summary-box.total .value').innerText();
const has = text => list => list.some(n => n.includes(text));

const scenarios = {
  async 'A round trip with provided lunches'() {
    const {page, server, outside} = await open();
    if (process.env.OUT) await page.screenshot({path: `${process.env.OUT}/1-start.png`});
    await page.click('#btnReadRequest');
    check('Asks for a file first', await page.innerText('#requestProblem'), 'Add the travel request first.');
    await read(page);
    check('Fields are filled in', await page.evaluate(() => ['requestNumber', 'travelerName', 'department'].map(i => document.getElementById(i).value).join('|')), 'QTR000123|Noor Al-Hassan|Computer Science');
    check('Destination and dates are filled in', JSON.stringify(await segs(page)), '["Vienna, AUSTRIA 2027-05-31 2027-06-06"]');
    // Worked out here from the rate file, separately from the page
    const intl = require('../data/international-rates.json');
    const rate = intl.rates.find(r => r.country === 'AUSTRIA' && r.post === 'Vienna').mie, meals = intl.mieBreakdown.find(t => t.total === rate);
    check('Amount: 5 full days, 2 days at 75%, less 3 lunches', await net(page), `$${(5 * rate + 2 * 0.75 * rate - 3 * meals.lunch).toFixed(2)}`);
    check('Justification', await just(page), 'QTR000123 - N. Al-Hassan - Breakfast, lunch, dinner, and incidentals in Vienna, May 31-Jun. 6, 2027 (7 days; first and last days at 75%), to present a paper on warehouse robotics at the Example Conference. Not claimed: lunch (Jun. 1-3).');
    check('Provided lunches are pointed out', await notes(page), has('Check: Deducted as provided: lunch, Jun. 1-3, 2027 (conference schedule, page 2)'));
    check('No stop for an employee', await notes(page), l => !l.some(n => n.startsWith('Stop')));
    if (process.env.OUT) await page.screenshot({path: `${process.env.OUT}/2-filled.png`, fullPage: true});
    // Staff can change anything, and the justification follows
    await page.fill('#tripPurpose', 'Example Conference');
    check('A changed purpose goes into the justification', await just(page), t => t.includes('75%). Purpose: Example Conference.'));
    await page.fill('[id^="seg_"][id$="_end"]', '2027-06-05');
    await page.keyboard.press('Tab');
    check('Says when the amounts are out of date', await page.innerText('#globalStatus'), t => t.startsWith('You changed the trip.'));
    await page.getByRole('button', {name: 'Generate Daily Grid'}).click();
    check('The provided lunches stay deducted after a change', await just(page), t => t.includes('May 31-Jun. 5, 2027 (6 days') && t.includes('Not claimed: lunch (Jun. 1-3).'));
    await page.click('text=Start over');
    check('Start over empties the form', [await page.inputValue('#travelerName'), await page.isVisible('#summaryCard'), (await segs(page)).length].join(), ',false,1');
    // What the server sends
    const sent = server.calls[0].body;
    check('One request, not stored by OpenAI, with a strict answer format', server.calls.length === 1 && sent.store === false && sent.response_format.json_schema.strict === true, true);
    check('The page never holds the key', (await page.content()).includes('sample-key'), false);
    check('The log holds no names', server.logs.join(' '), t => t.startsWith('Read 1 files and 2 flights') && !t.includes('Noor'));
    check('The page loads nothing from other sites', outside.length, 0);
  },

  async 'Two U.S. cities, one covered by its county'() {
    const {page} = await open({reply: () => answer(vienna({flights: [
      flight('2027-03-07', 'Pittsburgh', 'UNITED STATES', {us_state: 'PA', us_county: 'Allegheny'}),
      flight('2027-03-10', 'Cupertino', 'UNITED STATES', {us_state: 'CA', us_county: 'Santa Clara County'}), home('2027-03-13')], provided_meals: []}))});
    await read(page);
    check('Both cities, sharing the day of travel', JSON.stringify(await segs(page)), '["Pittsburgh, PA 2027-03-07 2027-03-10","Sunnyvale / Palo Alto / San Jose, CA 2027-03-10 2027-03-13"]');
    check('The county match is pointed out', await notes(page), has('Check: Cupertino, CA is not listed by name.'));
    check('The justification names the city visited', await just(page), t => t.includes('in Pittsburgh and Cupertino, Mar. 7-13, 2027 (7 days; first and last days at 75%)') && !t.includes('Not claimed'));
    check('Says to look for provided meals', await notes(page), has('The files do not show any provided meals.'));
  },

  async 'Personal days'() {
    let {page} = await open({reply: () => answer(vienna({personal_travel: 'yes', personal_days: [{first: '2027-06-04', last: '2027-06-05'}]}))});
    await read(page);
    check('Personal days before the flight home: per diem ends on the last business day', JSON.stringify(await segs(page)), '["Vienna, AUSTRIA 2027-05-31 2027-06-03"]');
    check('Personal days are pointed out', await notes(page), has('Personal days are left out: Jun. 4-5, 2027.'));
    ({page} = await open({reply: () => answer(vienna({personal_travel: 'yes', personal_days: [{first: '2027-06-03', last: '2027-06-03'}], provided_meals: []}))}));
    await read(page);
    check('A personal day in the middle: not covered', await page.evaluate(() => days.map(d => d.dateStr.slice(5)).join()), '05-31,06-01,06-02,06-04,06-05,06-06');
    check('The justification leaves the personal day out', await just(page), t => t.includes('May 31-Jun. 2, 2027 and Jun. 4-6, 2027 (6 days'));
    ({page} = await open({reply: () => answer(vienna({personal_travel: 'yes'}))}));
    await read(page);
    check('Personal travel without dates is flagged', await notes(page), has('includes personal travel, but not its dates'));
  },

  async 'Who cannot claim, and places with no rate'() {
    let {page} = await open({reply: () => answer(vienna({traveler_type: 'student', group: true}))});
    await read(page);
    check('A student: stop, shown first', (await notes(page))[0], t => t.startsWith('Stop: Noor Al-Hassan is listed as a student.'));
    check('A group: flagged', await notes(page), has('This request is for a group.'));
    ({page} = await open({reply: () => answer(vienna({flights: [flight('2027-06-01', 'San Juan', 'US TERRITORY'), home('2027-06-04')], provided_meals: []}))}));
    await read(page);
    check('A U.S. territory: stop, and no amount', [has('Stop: San Juan: Alaska, Hawaii, and U.S. territories')(await notes(page)), await page.isVisible('#summaryCard')].join(), 'true,false');
    ({page} = await open({reply: () => answer(vienna({flights: [flight('2027-06-01', 'Hallstatt', 'AUSTRIA'), home('2027-06-01')], provided_meals: []}))}));
    await read(page);
    check('A same-day trip: stop', await notes(page), has('Stop: The trip starts and ends on the same day.'));
    check('A town that is not listed: "Other" rate, flagged', [(await segs(page))[0].startsWith('Other, AUSTRIA'), has('Hallstatt is not on the State Department\'s list for Austria')(await notes(page))].join(), 'true,true');
    ({page} = await open({reply: () => answer(vienna({flights: [flight('2027-06-01', 'Vienna', 'AUSTRIA')], purpose: null, traveler_name: null, provided_meals: []}))}));
    await read(page);
    check('Missing values are asked for', await notes(page), l => has('start or end date is missing')(l) && has('No business reason was found')(l) && has('No traveler name was found')(l));
  },

  async 'When reading fails, the manual form still works'() {
    const cases = [
      ['no credit', {reply: () => ({code: 429, text: 'insufficient_quota'})}, 'busy or out of credit'],
      ['a time limit', {reply: () => new Error('Timeout')}, 'Reading took too long.'],
      ['an unreadable answer', {reply: () => ({code: 200, text: 'not json'})}, 'The files could not be read.'],
      ['a file that is not a travel request', {reply: () => answer(vienna({is_travel_request: false}))}, 'No trip was found in these files, so the form was not changed.']
    ];
    for (const [name, options, message] of cases) {
      const {page} = await open(options);
      await page.fill('#travelerName', 'Typed Earlier');
      await read(page);
      check(`After ${name}: says so and keeps what was typed`, [(await page.innerText('#requestProblem')).includes(message), await page.inputValue('#travelerName')].join(), 'true,Typed Earlier');
    }
    const {page, server} = await open({props: {AI_CHECK: 'off'}});
    check('Switched off: no upload box, and it says why', [await page.isVisible('#requestUpload'), (await page.innerText('#requestOff')).startsWith('Reading is switched off')].join(), 'false,true');
    check('Switched off: the server refuses too', server.readTravelRequest('{}').status, 503);
    await page.selectOption('[id="seg_0_state"]', 'PA');
    await page.selectOption('[id="seg_0_city"]', 'Pittsburgh');
    await page.fill('[id="seg_0_start"]', '2027-03-08'); await page.fill('[id="seg_0_end"]', '2027-03-10');
    await page.getByRole('button', {name: 'Generate Daily Grid'}).click();
    check('Switched off: the manual form works', await just(page), t => t.includes('in Pittsburgh, Mar. 8-10, 2027'));
    const wrong = await open();
    await wrong.page.setInputFiles('#requestInput', [{name: 'request.docx', mimeType: 'application/msword', buffer: Buffer.from('x')}]);
    check('A Word file is refused with advice', await wrong.page.innerText('#requestProblem'), t => t.includes('Save a Word file as a PDF first.'));
  },

  async 'Start over while reading'() {
    const {page} = await open({delay: 400});
    await page.setInputFiles('#requestInput', [pdf]);
    await page.click('#btnReadRequest');
    await page.click('text=Start over');
    await page.waitForTimeout(700);
    check('A late answer is ignored', [await page.inputValue('#travelerName'), await page.isVisible('#requestNotes'), await page.isEnabled('#btnReadRequest')].join(), ',false,true');
  },

  async 'Text from a file is never run as code, and card numbers are removed'() {
    const bad = '<img src=x onerror="window.hacked=1">';
    const {page} = await open({reply: () => answer(vienna({traveler_name: bad, unclear: [bad, 'Card 4111 1111 1111 1111 is shown.'], provided_meals: [{first: '2027-06-01', last: '2027-06-01', meals: ['lunch'], source: bad}], flights: [flight('2027-05-31', bad, 'AUSTRIA'), home('2027-06-03')]}))});
    await read(page);
    await page.waitForTimeout(200);
    check('Text from a file is not run', await page.evaluate(() => window.hacked), undefined);
    check('Card numbers are removed', await notes(page), has('Card [number removed] is shown.'));
  },

  async 'Every listed location finds its own rate'() {
    const {page} = await open();
    const wrong = await page.evaluate(() => {
      const out = [];
      new Set(internationalRates.map(r => JSON.stringify([r.c, r.p]))).forEach(k => {
        const [country, post] = JSON.parse(k), got = findRate({country, city: post.replace(/\(.*/, '').split('/')[0].split(',')[0]});
        if (got.post !== post) out.push(`${k} -> ${got.post}`);
      });
      new Set(domesticRates.map(r => JSON.stringify([r.s, r.c]))).forEach(k => {
        const [us_state, c] = JSON.parse(k);
        c.split('/').forEach(city => { const got = findRate({country: 'UNITED STATES', us_state, city}); if (got.city !== c) out.push(`${k} ${city} -> ${got.city}`); });
      });
      return out;
    });
    check('Names match', wrong.join('\n'), '');
    const find = (city, us_state, us_county, country = 'UNITED STATES') => page.evaluate(s => { const r = findRate(s); return `${r.state || r.country}: ${r.city || r.post} (${r.how})`; }, {city, us_state, us_county, country});
    check('New York', await find('New York', 'NY', 'New York'), 'NY: New York City (name)');
    check('Brooklyn, by county', await find('Brooklyn', 'NY', 'Kings'), 'NY: New York City (area)');
    check('Arlington, VA uses the DC rate', await find('Arlington', 'VA', 'Arlington'), 'DC: District of Columbia (area)');
    check('Bethesda, MD uses the DC rate', await find('Bethesda', 'MD', 'Montgomery'), 'DC: District of Columbia (area)');
    check('Santa Monica has its own rate', await find('Santa Monica', 'CA', 'Los Angeles'), 'CA: Santa Monica (name)');
    check('Anaheim, by county', await find('Anaheim', 'CA', 'Orange'), 'CA: Los Angeles (area)');
    check('Waltham, by county, not Cambridge', await find('Waltham', 'MA', 'Middlesex'), 'MA: Burlington / Woburn (area)');
    check('Allentown uses the standard rate', await find('Allentown', 'PA', 'Lehigh'), 'PA: __STANDARD__ (other)');
    check('Frankfurt', await find('Frankfurt', null, null, 'GERMANY'), 'GERMANY: Frankfurt am Main (close)');
    check('Porto, spelled Oporto on the list', await find('Porto', null, null, 'PORTUGAL'), 'PORTUGAL: Oporto (name)');
    check('Zürich', await find('Zürich', null, null, 'SWITZERLAND'), 'SWITZERLAND: Zurich (name)');
  },

  async 'The justification always fits'() {
    const {page} = await open();
    await read(page);
    const result = await page.evaluate(() => {
      let seed = 7; const pick = n => (seed = (seed * 16807) % 2147483647) % n;
      const words = 'to present discuss research with partners at the International Conference on Sample Systems and review results for Example University'.split(' ');
      const bad = [];
      for (let i = 0; i < 3000; i++) {
        const len = 1 + pick(45);
        days = Array.from({length: len}, (_, k) => ({
          dateStr: nextDay('2026-12-20', k + (k > 5 && i % 3 === 0 ? 2 : 0)), place: ['Vienna', 'Rio de Janeiro', 'Thiruvananthapuram', 'Washington, DC'][Math.min(3, Math.floor(k / (4 + pick(9))))],
          isExtended: i % 5 === 0 && len > 30, isFirstOrLast: k === 0 || k === len - 1, lodgingNight: k < len - 1,
          providedBreakfast: pick(3) === 0, providedLunch: pick(3) === 0, providedDinner: pick(4) === 0}));
        lodgingMode = i % 2 ? 'direct' : 'perdiem';
        document.getElementById('travelerName').value = pick(4) ? 'Maximiliana Featherstonehaugh-Cholmondeley' : 'A. One';
        document.getElementById('tripPurpose').value = Array.from({length: pick(40)}, () => words[pick(words.length)]).join(' ');
        const {text} = generateJustification();
        if (textLength(text) > 240 || /undefined|null|NaN| ,|\.\./.test(text) || !text.includes('QTR000123')) bad.push(text);
      }
      return bad.slice(0, 3);
    });
    check('3,000 varied trips: 240 characters or fewer, with no broken text', JSON.stringify(result), '[]');
  }
};

(async () => {
  browser = await chromium.launch();
  // Each scenario has its own page and its own server, so they run at the same time
  await Promise.all(Object.entries(scenarios).map(([name, run]) => run().catch(e => { console.log(`FAIL  ${name}, stopped: ${e.message.split('\n')[0]}`); failures++; })));
  // The editor functions that staff run during setup
  const server = appsScript({reply: () => answer(vienna())});
  server.checkSetup(); server.testRead();
  check('checkSetup is ready and never prints the key', server.logs[0], t => t.includes('index is the per diem page: yes') && t.includes('upload a travel request: yes') && !t.includes('sample-key'));
  check('testRead gets an answer', server.logs[server.logs.length - 1], t => t.includes('"status": 200'));
  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})();
