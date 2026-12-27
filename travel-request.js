// ============================================================
// Travel request reader
// Sends the uploaded files to Code.gs (Apps Script), which asks the AI to read them, and fills in the
// form in index.html with the answer. The AI only reads: this file picks the rate for each destination,
// leaves out personal days, and lists what the staff member must check. Everything stays editable.
// ============================================================
const READER_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
const READER_MAX_FILES = 10, READER_MAX_MB = 20, READER_MAX_PICTURE_MB = 8;
const READER_ERRORS = {
  not_enabled: 'Reading is switched off right now. You can fill in the form below yourself.',
  too_large: 'The files are too large to read together. Add only the travel request, or save the PDF at a smaller size.',
  bad_request: 'One of the files could not be used. Add a PDF or a picture, then try again.',
  timeout_or_unreachable: 'Reading took too long. Try again, or add only the travel request.',
  rate_limited: 'The reading service is busy or out of credit. Try again in a few minutes. If it keeps happening, tell the COO\'s office.',
  incomplete: 'The files are too long to read in one go. Add only the travel request.',
  unreadable_file: 'One of the files could not be opened. Remove it, add it again, and try once more.'
};
const READER_FAILED = 'The files could not be read. Try again, or fill in the form below yourself. If it keeps happening, tell the COO\'s office.';

let requestFiles = [];
let requestMeals = [];   // provided meals found in the files, applied each time the daily grid is generated
let readerRun = 0;       // so that an answer that arrives after "Start over" is ignored

// ---- Words and dates ----
const isDate = s => /^20\d\d-\d\d-\d\d$/.test(s || '') && toISODate(new Date(s + 'T00:00:00')) === s;
const nextDay = (iso, n = 1) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return toISODate(d); };
const joinWords = a => a.length < 2 ? a.join('') : a.length === 2 ? `${a[0]} and ${a[1]}` : `${a.slice(0, -1).join(', ')}, and ${a[a.length - 1]}`;
// "St. John's" and "Saint Johns", "Zürich" and "Zurich", compare as the same name
const plainName = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\bsaint\b/g, 'st');

// ---- Finding the rate for a destination ----
// A listed location can hold several names: "Boston / Cambridge", "Mexico City, D.F.", "Los Cabos (Cabo San Lucas and ...)"
function listedNames(location) {
  const names = [];
  location.split('/').forEach(part => {
    names.push(part.replace(/\(.*$/, '').split(',')[0]);
    const inside = part.match(/\(([^)]*)\)/);
    if (inside) names.push(...inside[1].split(/,| and /));
  });
  return names.map(plainName).filter(Boolean);
}

// GSA covers these parts of Virginia and Maryland under the District of Columbia rate
const DC_AREA = {
  VA: {cities: ['alexandria', 'falls church', 'fairfax'], counties: ['arlington', 'fairfax']},
  MD: {cities: [], counties: ['montgomery', 'prince georges']}
};

// GSA's "County/Location Defined" text, such as "Suffolk, city of Cambridge" or "Orange / Ventura less the city of Santa Monica"
function areaCovers(area, city, county) {
  return area.split(/[/,]/).some(part => {
    const text = part.replace(/\b(less|excluding)\b.*$/i, '').trim();
    const town = text.match(/^city (?:limits )?of (.+)$/i);
    if (town) return plainName(town[1]) === city;
    return !!county && plainName(text.replace(/\bcount(y|ies)\b/i, '')) === county;
  });
}

// how: 'name' (listed by name), 'area' (its county is listed), 'other' (the catch-all rate), or 'none' (staff must choose)
function findUsRate(stay) {
  const city = plainName(stay.city), county = plainName(String(stay.us_county || '').replace(/\bcounty\b/i, ''));
  const state = String(stay.us_state || '').toUpperCase();
  if (!US_STATES.some(s => s[0] === state)) return {type: 'domestic', how: 'none'};
  if (NON_CONUS_STATES.includes(state)) return {type: 'domestic', state, how: 'uncovered'};
  const cities = [...new Map(domesticRates.filter(r => r.s === state).map(r => [r.c, r])).values()];
  if (state === 'DC') return {type: 'domestic', state, city: cities[0].c, how: 'name'};
  const named = cities.find(r => listedNames(r.c).some(n => n === city || n === city + ' city'));
  if (named) return {type: 'domestic', state, city: named.c, how: 'name'};
  const dc = DC_AREA[state];
  if (dc && (dc.cities.includes(city) || dc.counties.includes(county))) {
    return {type: 'domestic', state: 'DC', city: domesticRates.find(r => r.s === 'DC').c, how: 'area'};
  }
  const byArea = cities.find(r => areaCovers(r.a, city, county));
  if (byArea) return {type: 'domestic', state, city: byArea.c, how: 'area'};
  return {type: 'domestic', state, city: '__STANDARD__', how: 'other'};
}

// The State Department's spelling, where it differs from the usual one
const LISTED_AS = {
  porto: 'oporto', ghent: 'gent', dusseldorf: 'duesseldorf', tubingen: 'tuebingen', hanover: 'hannover', heraklion: 'iraklion',
  daegu: 'taegu', daejeon: 'taejon', jeju: 'cheju', gwangju: 'kwangju', bangalore: 'bengaluru', kiev: 'kyiv'
};

function findForeignRate(stay) {
  const posts = [...new Set(internationalRates.filter(r => r.c === stay.country).map(r => r.p))];
  const base = {type: 'international', country: posts.length ? stay.country : ''};
  const usual = plainName(stay.city), city = LISTED_AS[usual] || usual;
  if (city) {
    const named = posts.find(p => listedNames(p).includes(city));
    if (named) return {...base, post: named, how: 'name'};
    // "Frankfurt" for "Frankfurt am Main", only when a single location fits
    const close = posts.filter(p => listedNames(p).some(n => n.startsWith(city + ' ') || city.startsWith(n + ' ')));
    if (close.length === 1) return {...base, post: close[0], how: 'close'};
  }
  const other = posts.find(p => /^other\b/i.test(p));
  if (other && city) return {...base, post: other, how: 'other'};
  if (posts.length === 1) return {...base, post: posts[0], how: 'close'};
  return {...base, how: 'none'};
}

const findRate = stay => stay.country === 'UNITED STATES' ? findUsRate(stay)
  : stay.country === 'US TERRITORY' ? {type: 'domestic', how: 'uncovered'} : findForeignRate(stay);

// ---- From flights to stays ----
// Each journey starts a stay that ends on the day of the next journey. The journey home only ends the last stay.
function staysFrom(flights) {
  const stays = [];
  flights.forEach((f, i) => {
    if (f.goes_home) return;
    const next = flights[i + 1];
    stays.push({...f, start: isDate(f.date) ? f.date : '', end: next && isDate(next.date) ? next.date : ''});
  });
  return stays;
}

// Personal days are not paid, so each stay is split around them. The first or last day left on its own
// next to personal days is only the journey, which the university would have paid for on a business day.
function withoutPersonalDays(stays, personal) {
  const out = [];
  stays.forEach(stay => {
    if (!personal.size || !stay.start || !stay.end || stay.end < stay.start || daysBetween(stay.start, stay.end) > 400) { out.push(stay); return; }
    let run = null;
    for (let d = stay.start; d <= stay.end; d = nextDay(d)) {
      if (personal.has(d)) { run = null; continue; }
      if (run) run.end = d;
      else { run = {...stay, start: d, end: d}; out.push(run); }
    }
  });
  const alone = s => s.start && s.start === s.end;
  while (out.length > 1 && alone(out[out.length - 1]) && personal.has(nextDay(out[out.length - 1].start, -1))) out.pop();
  while (out.length > 1 && alone(out[0]) && personal.has(nextDay(out[0].start))) out.shift();
  return out;
}

// ---- Filling in the form ----
function fillSegment(stay, rate) {
  addSegment();
  const seg = segments[segments.length - 1];
  const set = (field, value) => { document.getElementById(`seg_${seg.id}_${field}`).value = value; };
  if (rate.type === 'international') {
    setSegType(seg.id, 'international');
    if (rate.country) { set('country', rate.country); onCountryChange(seg.id); }
    if (rate.post) { set('post', rate.post); onIntlPostChange(seg.id); }
  } else if (rate.state) {
    set('state', rate.state);
    onStateChange(seg.id);
    if (rate.city) { set('city', rate.city); onDomCityChange(seg.id); }
  }
  seg.place = rate.how === 'none' || rate.how === 'uncovered' ? '' : (stay.city || '');
  set('start', stay.start);
  set('end', stay.end);
}

function rateNote(stay, rate) {
  const place = [stay.city, stay.country === 'UNITED STATES' ? stay.us_state : ''].filter(Boolean).join(', ') || 'The destination';
  if (rate.how === 'uncovered') return ['stop', `${place}: Alaska, Hawaii, and U.S. territories have their own rates, which this tool does not hold. Get the rate from the Defense Travel Management Office (travel.dod.mil).`];
  if (rate.how === 'none') return ['check', `${place}: no rate could be chosen from the request. Choose the destination below.`];
  if (rate.how === 'area') return ['check', `${place} is not listed by name. GSA covers its area with the rate for ${rate.city}, which is used here. Confirm the county.`];
  if (rate.how === 'close') return ['check', `${place}: the rate for ${rate.post} is used. Confirm that it is the right location.`];
  if (rate.how === 'other') {
    return ['check', rate.type === 'domestic'
      ? `${place} is not on GSA's list, so the standard rate is used. Confirm that its county is not listed under another city.`
      : `${place} is not on the State Department's list for ${titleCase(rate.country)}, so the "Other" rate is used. If the list has it under another spelling, choose it below.`];
  }
  return null;
}

// Fills in the form and returns the points to show: [['stop' | 'check' | 'good', text], ...]
function applyReading(r) {
  const notes = [];
  const flights = r.flights || [], personalDays = r.personal_days || [];
  resetForm();
  document.getElementById('requestNumber').value = r.request_number || '';
  document.getElementById('travelerName').value = r.traveler_name || '';
  document.getElementById('department').value = r.department || '';
  document.getElementById('tripPurpose').value = r.purpose || '';

  const who = r.traveler_name || 'The traveler';
  if (r.traveler_type === 'student' || r.traveler_type === 'not_employee') {
    notes.push(['stop', `${who} is listed as ${r.traveler_type === 'student' ? 'a student' : 'someone who is not an employee'}. Per diem is only for CMU employees. Claim the actual costs with receipts instead.`]);
  }
  if (r.group) notes.push(['check', 'This request is for a group. Per diem is worked out for one employee at a time, and students cannot claim it. Do this once for each employee, with their own name.']);

  const personal = new Set();
  personalDays.forEach(p => {
    if (!isDate(p.first) || !isDate(p.last) || daysBetween(p.first, p.last) > 400) return;
    for (let d = p.first; d <= p.last; d = nextDay(d)) personal.add(d);
  });
  const allStays = staysFrom(flights);
  const stays = withoutPersonalDays(allStays, personal);
  requestMeals = (r.provided_meals || []).filter(m => isDate(m.first) && isDate(m.last) && m.first <= m.last && (m.meals || []).length);

  if (segments.length) { segments = []; document.getElementById('segmentsContainer').innerHTML = ''; }
  const rateNotes = new Set();
  stays.forEach(stay => {
    const rate = findRate(stay);
    fillSegment(stay, rate);
    const note = rateNote(stay, rate);
    if (note) rateNotes.add(JSON.stringify(note));
  });
  if (!stays.length) { addSegment(); notes.push(['check', 'No destination was found. Choose it below, with the dates.']); }
  rateNotes.forEach(n => notes.push(JSON.parse(n)));

  const dated = stays.length > 0 && stays.every(s => s.start && s.end);
  if (stays.length && !dated) notes.push(['check', 'A start or end date is missing from the request. Add it below, then click Generate Daily Grid.']);
  if (dated && stays[0].start === stays[stays.length - 1].end) {
    notes.push(['stop', 'The trip starts and ends on the same day. Per diem needs an overnight stay. Claim the actual costs instead.']);
  }

  if (personal.size) {
    notes.push(['check', `Personal days are left out: ${describeDates([...personal].sort())}. Per diem covers only the business days around them. Confirm the dates.`]);
  } else if (r.personal_travel === 'yes') {
    notes.push(['check', 'The request includes personal travel, but not its dates. Per diem cannot cover personal days. Change the dates below so that they cover only the business days.']);
  }

  const ready = dated && segments.every(s => s.destination);
  if (ready) generateGrid();
  if (requestMeals.length) {
    requestMeals.forEach(m => notes.push(['check', `Deducted as provided: ${joinWords(m.meals)}, ${describeDates(datesBetween(m.first, m.last))} (${m.source}). Confirm, and tick any others below.`]));
  } else {
    notes.push(['check', 'The files do not show any provided meals. If the hotel, host, or conference provides one, tick it in the daily breakdown so that it is deducted.']);
  }
  if (!r.purpose) notes.push(['check', 'No business reason was found. Add the trip purpose below: the justification needs it.']);
  if (!r.traveler_name) notes.push(['check', 'No traveler name was found. Add it below.']);
  (r.unclear || []).slice(0, 5).forEach(t => notes.push(['check', t]));

  const filled = [r.request_number && 'request number', r.traveler_name && 'traveler', r.department && 'department', r.purpose && 'purpose',
    stays.length && (stays.length === 1 ? 'destination' : 'destinations'), stays.some(s => s.start) && 'dates'].filter(Boolean);
  if (filled.length) notes.push(['good', `Filled in: ${joinWords(filled)}. Lodging is set to paid directly. Change it below if you are claiming the lodging rate.`]);
  const order = {stop: 0, check: 1, good: 2};
  return notes.sort((a, b) => order[a[0]] - order[b[0]]);
}

function datesBetween(first, last) {
  const out = [];
  for (let d = first; d <= last && out.length < 400; d = nextDay(d)) out.push(d);
  return out;
}

// Called by generateGrid, so the meals stay deducted when the trip is changed and the grid is made again
function applyProvidedMeals() {
  requestMeals.forEach(m => days.forEach(day => {
    if (day.dateStr < m.first || day.dateStr > m.last) return;
    if (m.meals.includes('breakfast')) day.providedBreakfast = true;
    if (m.meals.includes('lunch')) day.providedLunch = true;
    if (m.meals.includes('dinner')) day.providedDinner = true;
  }));
}

// ---- The upload box ----
const readerEl = id => document.getElementById(id);
function showProblem(text) { readerEl('requestProblem').textContent = text; }

function addRequestFiles(files) {
  const good = files.filter(f => READER_TYPES.includes(f.type));
  const all = [...requestFiles, ...good], MB = 1024 * 1024;
  if (good.some(f => f.type !== 'application/pdf' && f.size > READER_MAX_PICTURE_MB * MB)) return showProblem('That picture is above 8 MB. Save it as a smaller JPG or as a PDF.');
  if (all.length > READER_MAX_FILES || all.reduce((s, f) => s + f.size, 0) > READER_MAX_MB * MB) return showProblem(`Use up to ${READER_MAX_FILES} files and ${READER_MAX_MB} MB in total.`);
  showProblem(good.length < files.length ? 'Use a PDF, PNG, JPG, or WebP file. Save a Word file as a PDF first.' : '');
  requestFiles = all;
  renderRequestFiles();
}

function renderRequestFiles() {
  const list = readerEl('requestFileList');
  list.textContent = '';
  requestFiles.forEach((f, i) => {
    const li = document.createElement('li'), name = document.createElement('span'), remove = document.createElement('button');
    name.textContent = f.name;
    remove.type = 'button'; remove.className = 'link'; remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${f.name}`);
    remove.onclick = () => { requestFiles.splice(i, 1); renderRequestFiles(); };
    li.append(name, remove);
    list.append(li);
  });
}

function showRequestNotes(notes) {
  const box = readerEl('requestNotes'), list = readerEl('requestNoteList');
  list.textContent = '';
  const words = {stop: 'Stop', check: 'Check', good: 'Done'};
  notes.forEach(([level, text]) => {
    const li = document.createElement('li'), mark = document.createElement('span'), p = document.createElement('p');
    mark.className = `mark ${level}`; mark.textContent = words[level];
    p.textContent = text;
    li.append(mark, p);
    list.append(li);
  });
  box.classList.toggle('hidden', !notes.length);
}

const fileToBase64 = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('unreadable_file'));
  r.readAsDataURL(file);
});

async function readRequest() {
  if (!requestFiles.length) return showProblem('Add the travel request first.');
  const mine = ++readerRun, button = readerEl('btnReadRequest');
  showProblem(''); showRequestNotes([]);
  button.disabled = true; button.textContent = 'Reading your files';
  readerEl('requestStatus').textContent = 'This can take up to a minute.';
  try {
    const files = await Promise.all(requestFiles.map(async f => ({name: f.name, type: f.type, data: await fileToBase64(f)})));
    const reply = await new Promise((resolve, reject) => google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).readTravelRequest(JSON.stringify({files})));
    if (mine !== readerRun) return;
    const reading = reply && reply.status === 200 && reply.body.reading;
    if (!reading) throw new Error(reply && reply.body && reply.body.error || 'failed');
    if (!reading.is_travel_request || (!(reading.flights || []).length && !reading.traveler_name)) {
      return showProblem('No trip was found in these files, so the form was not changed. Add the travel request, or fill in the form below yourself.');
    }
    showRequestNotes(applyReading(reading));
    const heading = readerEl('requestNotesTitle');
    heading.focus({preventScroll: true});
    heading.scrollIntoView({block: 'start'});
  } catch (e) {
    if (mine === readerRun) showProblem(READER_ERRORS[e && e.message] || READER_FAILED);
  } finally {
    if (mine === readerRun) { button.disabled = false; button.textContent = 'Fill in my per diem'; readerEl('requestStatus').textContent = ''; }
  }
}

function resetForm() {
  ['requestNumber', 'travelerName', 'department', 'tripPurpose'].forEach(id => { readerEl(id).value = ''; });
  requestMeals = [];
  segments = []; days = [];
  readerEl('segmentsContainer').innerHTML = '';
  setLodging('direct');
  showStatus('globalStatus', '', '');
  readerEl('bulkSelectCard').classList.add('hidden');
  readerEl('summaryCard').classList.add('hidden');
}

function startOver() {
  readerRun++;
  requestFiles = []; renderRequestFiles();
  showProblem(''); showRequestNotes([]);
  readerEl('btnReadRequest').textContent = 'Fill in my per diem';
  readerEl('requestStatus').textContent = '';
  readerEl('btnReadRequest').disabled = false;
  resetForm();
  addSegment();
}

function startReader() {
  const on = !!(window.APPS_SCRIPT && window.APPS_SCRIPT.on);
  readerEl('requestUpload').classList.toggle('hidden', !on);
  readerEl('requestOff').classList.toggle('hidden', on);
  if (!on) {
    readerEl('requestOff').textContent = window.APPS_SCRIPT ? READER_ERRORS.not_enabled
      : 'Reading a travel request works when this page is opened from the CMU-Q Google Site. Here, fill in the form below yourself.';
    return;
  }
  const drop = readerEl('requestDrop'), input = readerEl('requestInput');
  input.onchange = () => { addRequestFiles([...input.files]); input.value = ''; };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addRequestFiles([...e.dataTransfer.files]); };
  document.addEventListener('paste', e => {
    const pictures = [...(e.clipboardData ? e.clipboardData.files : [])].filter(f => f.type.startsWith('image/'));
    if (pictures.length) { e.preventDefault(); addRequestFiles(pictures.map((f, i) => new File([f], `screenshot ${requestFiles.length + i + 1}.${f.type.split('/')[1]}`, {type: f.type}))); }
  });
}
