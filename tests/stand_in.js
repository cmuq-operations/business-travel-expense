// Runs the real apps-script/Code.gs with stand-ins for Google's services and for OpenAI,
// so nothing leaves this computer. The travel requests in these checks are invented.
const fs = require('fs'), path = require('path'), vm = require('vm');
const at = f => path.resolve(__dirname, '..', 'apps-script', f);

const answer = reading => ({code: 200, text: JSON.stringify({choices: [{finish_reason: 'stop', message: {content: JSON.stringify(reading)}}]})});

// Google drops null values from what Code.gs returns to the page
const asGoogleSends = v => Array.isArray(v) ? v.map(asGoogleSends)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, asGoogleSends(x)])) : v;

function appsScript({props = {}, reply} = {}) {
  const store = {AI_CHECK: 'on', OPENAI_API_KEY: 'sample-key', OPENAI_MODEL: 'sample-model', ...props};
  const calls = [], logs = [];
  const output = content => ({getContent: () => content, setContent(c) { content = c; return this; }, setTitle() { return this; }, addMetaTag() { return this; }});
  const ctx = {
    console: {log: m => logs.push(m)},
    PropertiesService: {getScriptProperties: () => ({
      getProperties: () => ({...store}), getProperty: k => store[k] ?? null, setProperty: (k, v) => { store[k] = v; }, deleteProperty: k => { delete store[k]; }
    })},
    HtmlService: {createHtmlOutputFromFile: n => output(fs.readFileSync(at(`${n}.html`), 'utf8'))},
    Utilities: {formatDate: () => '2027-04-20', base64Encode: s => Buffer.from(s, 'latin1').toString('base64')},
    UrlFetchApp: {fetch: (url, options) => {
      calls.push({url, options, body: JSON.parse(options.payload)});
      const r = reply();
      if (r instanceof Error) throw r;
      return {getResponseCode: () => r.code, getContentText: () => r.text};
    }}
  };
  vm.runInNewContext(fs.readFileSync(at('Code.gs'), 'utf8'), ctx);
  return Object.assign(ctx, {calls, logs, store});
}

module.exports = {answer, asGoogleSends, appsScript};
