'use strict';
/* In-memory stand-ins for the Google Apps Script services Code.gs uses (Sheets, Drive, Properties, Lock, Mail,
   Utilities, ContentService). Enough to run the script's logic in Node with made-up data. */

let idn = 0;
const newId = (p) => `${p}${(++idn).toString(36).padStart(6, '0')}`;

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  getDisplayValues() {
    return this.getValues().map((r) => r.map((v) => (v instanceof Date ? fmt(v, 'dd/MM/yyyy') : String(v))));
  }
  getFormulas() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sh.formulas[`${this.r + i},${this.c + j}`] || '');
      out.push(row);
    }
    return out;
  }
  setValue(x) { return this.setValues([[x]]); }
  setValues(v) {
    if (v.length !== this.nr || v[0].length !== this.nc) throw new Error(`setValues size mismatch ${v.length}x${v[0].length} vs ${this.nr}x${this.nc}`);
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) {
      const key = `${this.r + i},${this.c + j}`;
      if (this.sh.spill(this.r + i, this.c + j)) throw new Error(`Wrote into a formula column at ${key}`);
      this.sh.set(this.r + i, this.c + j, v[i][j]);
    }
    return this;
  }
  setFontWeight() { return this; }
  setNumberFormat() { return this; }
}

class Sheet {
  constructor(ss, name) { this.ss = ss; this.name = name; this.data = []; this.formulas = {}; this.id = ++idn; this.maxRows = 1000; this.maxCols = 26; }
  get(r, c) { return (this.data[r - 1] || [])[c - 1] ?? ''; }
  set(r, c, v) { while (this.data.length < r) this.data.push([]); const row = this.data[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  /** A cell below a header formula belongs to that formula's spill area. */
  spill(r, c) { return r > 1 && !!this.formulas[`1,${c}`]; }
  getName() { return this.name; }
  setName(n) { if (this.ss.sheets.some((x) => x !== this && x.name === n)) throw new Error('A sheet named ' + n + ' already exists.'); this.name = n; return this; }
  getSheetId() { return this.id; }
  getLastRow() { for (let i = this.data.length; i > 0; i--) if ((this.data[i - 1] || []).some((v) => v !== '' && v !== null)) return i; return 0; }
  getLastColumn() { return this.data.reduce((a, r) => { let n = r.length; while (n && (r[n - 1] === '' || r[n - 1] === null)) n--; return Math.max(a, n); }, Object.keys(this.formulas).reduce((a, k) => Math.max(a, Number(k.split(',')[1])), 0)); }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(_, n) { this.maxCols += n; }
  getRange(r, c, nr = 1, nc = 1) { if (c + nc - 1 > this.maxCols) throw new Error(`Range beyond column ${this.maxCols}`); return new Range(this, r, c, nr, nc); }
  getDataRange() { return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  appendRow(v) { const r = this.getLastRow() + 1; v.forEach((x, i) => this.set(r, i + 1, x)); }
  setFrozenRows() {}
  /** Test helper: the rows as objects keyed by header. */
  objects() {
    const head = this.getRange(1, 1, 1, this.getLastColumn()).getValues()[0];
    return this.data.slice(1).filter((r) => r.some((v) => v !== '')).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  }
  /** Test helper: move a column (as a person would drag it). */
  moveColumn(from, to) {
    const take = (arr) => { const v = arr.splice(from - 1, 1)[0]; arr.splice(to - 1, 0, v === undefined ? '' : v); };
    const w = this.getLastColumn();
    this.data.forEach((r) => { while (r.length < w) r.push(''); take(r); });
  }
}

class Spreadsheet {
  constructor(name) { this.name = name; this.id = newId('ss'); this.sheets = []; }
  getId() { return this.id; }
  getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}`; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return this.sheets; }
  insertSheet(n) { const s = new Sheet(this, n); this.sheets.push(s); return s; }
}

class File {
  constructor(name, blob, parent) { this.name = name; this.blob = blob; this.parent = parent; this.id = newId('f'); this.trashed = false; }
  getName() { return this.name; } getId() { return this.id; } getUrl() { return `https://drive.google.com/file/d/${this.id}/view`; }
  setTrashed(t) { this.trashed = t; } isTrashed() { return this.trashed; }
  moveTo() {}
}
const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
class Folder {
  constructor(name) { this.name = name; this.id = newId('d'); this.folders = []; this.files = []; this.trashed = false; Drive.folders[this.id] = this; }
  getName() { return this.name; } setName(n) { this.name = n; } getId() { return this.id; }
  getUrl() { return `https://drive.google.com/drive/folders/${this.id}`; }
  isTrashed() { return this.trashed; }
  getFoldersByName(n) { return iter(this.folders.filter((f) => f.name === n)); }
  createFolder(n) { const f = new Folder(n); this.folders.push(f); return f; }
  getFiles() { return iter(this.files.filter((f) => !f.trashed)); }
  getFilesByName(n) { return iter(this.files.filter((f) => f.name === n && !f.trashed)); }
  createFile(blob, content) { if (typeof blob === 'string') blob = { getName: () => blob, bytes: Buffer.from(String(content || '')) }; const f = new File(blob.getName(), blob, this); this.files.push(f); return f; }
}
const Drive = { folders: {}, sheets: {} };

function fmt(d, pattern) {
  const ist = new Date(d.getTime() + 330 * 60000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return pattern.replace('yyyy', ist.getUTCFullYear()).replace('MM', p(ist.getUTCMonth() + 1)).replace('dd', p(ist.getUTCDate()))
    .replace('HH', p(ist.getUTCHours())).replace('mm', p(ist.getUTCMinutes()));
}

function makeEnv() {
  idn = 0; Drive.folders = {}; Drive.sheets = {};
  const props = {};
  const cache = {};
  const mail = [];
  let now = null;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(now === null ? RealDate.now() : now); }
    static now() { return now === null ? RealDate.now() : now; }
  }
  let held = false;
  const env = {
    Date: FakeDate,
    Logger: { log: (m) => env._log.push(String(m)) },
    SpreadsheetApp: {
      openById: (id) => { const s = Drive.sheets[id]; if (!s) throw new Error('not found'); return s; },
      create: (n) => { const s = new Spreadsheet(n); s.insertSheet('Sheet1'); Drive.sheets[s.id] = s; return s; },
    },
    DriveApp: {
      getFolderById: (id) => { const f = Drive.folders[id]; if (!f) throw new Error('no folder'); return f; },
      createFolder: (n) => new Folder(n),
      getFileById: () => ({ moveTo() {} }),
      getStorageUsed: () => env._storage[0], getStorageLimit: () => env._storage[1],
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({
      tryLock: () => { if (held) throw new Error('Lock already held: nested withLock_'); held = true; return true; },
      releaseLock: () => { held = false; } }) },
    MailApp: { getRemainingDailyQuota: () => env._quota, sendEmail: (o) => mail.push(o) },
    ScriptApp: { getProjectTriggers: () => env._triggers, newTrigger: (fn) => { const t = { fn }; const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, inTimezone: () => b, create: () => { env._triggers.push({ getHandlerFunction: () => fn }); return t; } }; return b; } },
    Utilities: {
      formatDate: (d, tz, p) => fmt(d, p),
      parseDate: (s, tz, p) => { const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(s); return new FakeDate(RealDate.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 60000); },
      base64Decode: (s) => Buffer.from(s, 'base64'),
      newBlob: (bytes, mime, name) => ({ getName: () => name, bytes, mime }),
      sleep: () => {},
      base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'),
      computeDigest: (alg, s) => [...require('crypto').createHash('md5').update(String(s)).digest()],
      DigestAlgorithm: { MD5: 'MD5' },
      getUuid: () => '00000000-0000-4000-8000-' + String(++idn).padStart(12, '0'),
    },
    CacheService: { getScriptCache: () => ({ get: (k) => { const v = cache[k]; return v && v.until > (now === null ? RealDate.now() : now) ? v.v : null; },
      put: (k, v, secs) => { cache[k] = { v, until: (now === null ? RealDate.now() : now) + (secs || 600) * 1000 }; } }) },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    _props: props, _mail: mail, _quota: 100, _storage: [10, 100], _triggers: [], _log: [], _setNow: (t) => { now = t; }, _Spreadsheet: Spreadsheet, _Drive: Drive, _Folder: Folder,
  };
  return env;
}

module.exports = { makeEnv, Spreadsheet, Drive };
