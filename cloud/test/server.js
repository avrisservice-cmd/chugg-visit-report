'use strict';
/* A local stand-in for the Google script, for testing the app in a browser with made-up data only.
   node cloud/test/server.js [port]   then send the app's script requests to http://127.0.0.1:<port>/exec
   GET /state returns the fake sheets and the emails "sent". */
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { makeEnv } = require('./gas-mock');

const KEY = process.env.TEST_KEY || 'test-key-0123456789abcdef', PW = process.env.TEST_PW || 'test-password';
const env = makeEnv();
const ctx = vm.createContext({ ...env, JSON, Math, String, Number, Object, Array, Error, Buffer, isFinite, RegExp });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });

const CLIENT_COLS = ['Client ID', 'Status', 'Client name', 'Site name', 'Address', 'City', 'Contact person', 'Designation', 'Mobile', 'Email',
  'CHUGG size', 'Created by', 'Created on', 'Approved by', 'Approved on', 'Notes', 'Merged into', 'Installed on', 'Commissioned on', 'Plant serial no.'];
const ss = ctx.SpreadsheetApp.create('AVRIS CHUGG Master Register');
ss.sheets[0].name = 'Clients';
const cl = ss.sheets[0];
cl.maxCols = 27;
cl.data.push([...CLIENT_COLS, 'Pre-installation report', 'Installation report', 'Post-installation reports', 'Latest post-installation report', 'Latest post-installation date', 'Last visit date', 'Next action']);
for (let i = 21; i <= 27; i++) cl.formulas[`1,${i}`] = '={...}';
const d = (s) => { const [a, b, c] = s.split('/'); return new env.Date(Date.UTC(+c, +b - 1, +a) - 330 * 60000); };
cl.data.push(['AVC-0001', 'Active', 'TEST Alpha School', 'North Campus', 'TEST 1 Main Road', 'Chennai', 'TEST Asha', 'Supervisor', '9000000001', 'alpha@example.com', 'CHUGG 75', 'Migration', d('01/12/2026'), 'Bharath V', d('01/12/2026'), '', '', d('05/11/2024'), d('04/12/2024'), 'TEST-C-75-0001']);
cl.data.push(['AVC-0002', 'Active', 'TEST Beta Hotel', '', 'TEST 2 Beach Road', 'Chennai', 'TEST Ravi', 'Chef', '9000000002', 'beta@example.com', '', 'Migration', d('01/12/2026'), 'Bharath V', d('01/12/2026'), '', '', '', '', '']);
cl.data.push(['AVC-0003', 'Merged', 'TEST Beta Hotel (old)', '', '', 'Chennai', '', '', '9000000002', '', '', 'Migration', d('01/12/2026'), '', '', '', 'AVC-0002', '', '', '']);
cl.data.push(['AVC-0004', 'Provisional', 'TEST Gamma Mills', '', '', 'Erode', 'TEST Kumar', 'Admin', '9000000004', '', '', 'TEST Tech', d('10/12/2026'), '', '', '', '', '', '', '']);
const tab = (name, rows) => { const s = ss.insertSheet(name); s.maxCols = 70; rows.forEach((r) => s.data.push(r)); return s; };
tab('Reports', [['Submission ID', 'Client ID', 'Report type', 'Report number', 'Visit date', 'Visited by', 'Prepared by', 'Status', 'PDF link', 'Word link', 'Data JSON link', 'Email status', 'WhatsApp status', 'Created at', 'Updated at', 'Drive folder'],
  ['u1', 'AVC-0002', 'INST', 'Avris/CHUGG/I.R/001/26-27', d('01/12/2026'), 'TEST Tech', 'TEST Tech', 'Completed', 'https://example.invalid/i1.pdf', '', '', '', '', '', '', ''],
  ['u2', 'AVC-0003', 'P.I', 'Avris/CHUGG/P.I/001/26-27', d('10/12/2026'), 'TEST Tech', 'TEST Tech', 'Completed', 'https://example.invalid/p1.pdf', 'https://example.invalid/p1.docx', '', '', '', '', '', '']]);
tab('INST details', [['Report no.', 'Customer', 'Plant number', 'Plant description', 'Installation date', 'Unloaded at site on'],
  ['Avris/CHUGG/I.R/001/26-27', 'TEST Beta Hotel', 'TEST-C-150-0002', 'CHUGG 150', '01/12/2026', '28/11/2026']]);
tab('P.I details', [['Report no.', 'Customer', 'Plant model', 'Serial number', 'Installed on', 'Commissioned on'],
  ['Avris/CHUGG/P.I/001/26-27', 'TEST Beta Hotel', 'CHUGG 150', 'TEST-C-150-0002', '01/12/2026', '05/12/2026']]);
tab('Hour metre readings', [['Report no.', 'Meter display'], ['Avris/CHUGG/P.I/001/26-27', '00123:45']]);
tab('Numbers', [['Report no.', 'Seq', 'FY', 'Draft id', 'Issued at (IST)', 'Issued by', 'Folder id', 'Folder link'],
  ['Avris/CHUGG/I.R/001/26-27', 1, '26-27', 'a'.repeat(32), '01/12/2026 10:00', 'TEST Tech', '', ''],
  ['Avris/CHUGG/P.I/001/26-27', 1, '26-27', 'b'.repeat(32), '10/12/2026 10:00', 'TEST Tech', '', '']]);
ss.sheets.forEach((s) => { s.maxCols = Math.max(s.maxCols, 70); });
cl.maxCols = 27;
Object.assign(env._props, { ACCESS_KEY: KEY, ADMIN_PASSWORD: PW, MASTER_ID: ss.getId(), ADMIN_EMAIL: 'admin@example.com', APP_URL: 'https://example.invalid/', TEST_MODE: '1' });

const log = [];
const drive = () => ss.getSheetByName('Numbers').objects().filter((n) => n['Folder id']).map((n) => {
  const f = env._Drive.folders[n['Folder id']];
  const ls = (fo) => fo.files.filter((x) => !x.trashed).map((x) => ({ name: x.name, size: (x.blob.bytes || []).length }));
  const ph = f.folders.find((x) => x.name === 'Photos');
  return { number: n['Report no.'], files: ls(f), photos: ph ? ls(ph) : [] };
});
const state = () => ({ sheets: Object.fromEntries(ss.sheets.map((s) => [s.name, s.objects()])), mail: env._mail.map((m) => ({ to: m.to, subject: m.subject })), log, drive: drive() });
const port = Number(process.argv[2] || 8765);
http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
  if (req.method === 'GET' && req.url.startsWith('/state')) { res.writeHead(200, cors); res.end(JSON.stringify(state())); return; }
  if (req.method === 'GET') { res.writeHead(200, cors); res.end(ctx.doGet().s); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    vm.runInContext('MASTER_ = null', ctx);
    let out, op = '', number = '';
    try { const j = JSON.parse(body); op = j.op; number = j.number || ''; } catch { /* not JSON */ }
    try { out = ctx.doPost({ postData: { contents: body } }).s; } catch (e) { out = JSON.stringify({ ok: false, error: 'server: ' + e.message }); }
    log.push({ op, number, bytes: Buffer.byteLength(body), ok: /"ok":true/.test(out) });
    res.writeHead(200, cors); res.end(out);
  });
}).listen(port, '127.0.0.1', () => console.log('fake script on', port));
