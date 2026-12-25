/**
 * Stand-ins for the Google services apps-script/Code.gs uses, so its tests never sign in, open
 * the real sheet or send mail. The sheet copies the parts of Google Sheets that matter here:
 * typed-looking values are converted on the way in (a leading "=" or "+" becomes a formula, "123"
 * a number, "TRUE" a boolean), and rows are seen by another run once written.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const CODE = path.join(__dirname, '..', 'apps-script', 'Code.gs');
const HEADERS = ['Name', 'Base', 'Platform', 'Status', 'Registered', 'BP1', 'BP2', 'Email',
  'Phone', 'SMS', 'Code Used', 'Notes'];

function convert(value) {
  if (typeof value !== 'string') return value;
  if (/^[=+]/.test(value)) return { formula: value };
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  return value;
}

function makeSheet(rows) {
  const sheet = {
    rows,
    afterRead: null,  // runs once, right after a read: stands in for a second run arriving then
    getLastRow: () => rows.length,
    getLastColumn: () => Math.max(0, ...rows.map(r => r.length)),
    setFrozenRows: () => {},
    appendRow(values) { rows.push(values.map(convert)); return sheet; },
    getRange(a, col, numRows = 1, numCols = 1) {
      let row = a;
      if (typeof a === 'string') {
        const m = /^([A-Z])(\d+):([A-Z])(\d*)$/.exec(a);
        if (!m) throw new Error('stand-in: unsupported range ' + a);
        row = Number(m[2]);
        col = m[1].charCodeAt(0) - 64;
        numCols = m[3].charCodeAt(0) - 64 - col + 1;
        numRows = Math.max(1, (m[4] ? Number(m[4]) : Math.max(rows.length, row) + 3) - row + 1);
      }
      if (!(row >= 1 && col >= 1 && numRows >= 1 && numCols >= 1)) throw new Error('Bad range');
      const read = () => Array.from({ length: numRows }, (_, r) =>
        Array.from({ length: numCols }, (_, c) => {
          const v = (rows[row - 1 + r] || [])[col - 1 + c];
          return v === undefined || v === null ? '' : v;
        }));
      const range = {
        getValues() {
          const values = read();
          const hook = sheet.afterRead;
          sheet.afterRead = null;
          if (hook) hook();
          return values;
        },
        getValue: () => range.getValues()[0][0],
        setValues(values) {
          values.forEach((vals, r) => vals.forEach((v, c) => {
            while (rows.length < row + r) rows.push([]);
            rows[row - 1 + r][col - 1 + c] = convert(v);
          }));
          return range;
        },
        setValue: v => range.setValues([[v]]),
      };
      return range;
    },
  };
  return sheet;
}

/** A fresh copy of the program with an empty list. Options: testers (rows), mailFails, lockBusy. */
function load(options = {}) {
  const testers = makeSheet([HEADERS.slice(), ...(options.testers || [])]);
  const sheets = { Testers: testers };
  const world = {
    testers, sheets, sent: [], alerts: [], waiting: [], held: false,
    mailFails: !!options.mailFails, lockBusy: !!options.lockBusy, unflushed: false,
    properties: {}, today: '2027-03-01',
  };
  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: name => sheets[name] || null,
        insertSheet(name) {
          if (sheets[name]) throw new Error('A sheet with that name already exists');
          return (sheets[name] = makeSheet([]));
        },
      }),
      flush() {},
    },
    LockService: {
      getScriptLock: () => ({
        tryLock() {
          if (world.lockBusy || world.held) return false;
          world.held = true;
          return true;
        },
        releaseLock() { world.held = false; },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in world.properties ? world.properties[k] : null),
        setProperty(k, v) { world.properties[k] = String(v); },
      }),
    },
    Utilities: {
      formatDate: () => world.today,
      getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (value, key) =>
        [...crypto.createHmac('sha256', key).update(value).digest()].map(b => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: bytes =>
        Buffer.from(bytes.map(b => b & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    },
    GmailApp: {
      sendEmail(to, subject, body, opts) {
        if (world.mailFails) throw new Error('Service invoked too many times for one day: email.');
        world.sent.push({ to, subject, body, html: opts.htmlBody });
      },
    },
    MailApp: {
      sendEmail(message) {
        if (world.mailFails) throw new Error('Service invoked too many times for one day: email.');
        world.alerts.push(message);
      },
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: text => ({ text, setMimeType() { return this; } }),
    },
    HtmlService: {
      createHtmlOutput: html => ({
        html,
        setTitle() { return this; },
        addMetaTag() { return this; },
      }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CODE, 'utf8'), sandbox);
  world.program = sandbox;
  world.post = data => JSON.parse(sandbox.doPost({
    postData: { contents: typeof data === 'string' ? data : JSON.stringify(data) }, parameter: {},
  }).text);
  world.signUp = (fields = {}) => world.post({
    action: 'register', name: 'Robin Example', email: 'robin@example.com', base: 'PHL',
    platform: 'macOS', ...fields,
  });
  world.people = () => testers.rows.slice(1);
  return world;
}

module.exports = { load, HEADERS };
