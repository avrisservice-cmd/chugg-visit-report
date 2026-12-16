'use strict';
/* Runs cloud/Code.gs against the in-memory stand-ins with made-up data only (every customer starts with TEST).
   node cloud/test/run.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { makeEnv } = require('./gas-mock');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const KEY = 'test-key-0123456789abcdef', PW = 'test-password';
const CLIENT_COLS = ['Client ID', 'Status', 'Client name', 'Site name', 'Address', 'City', 'Contact person', 'Designation', 'Mobile', 'Email',
  'CHUGG size', 'Created by', 'Created on', 'Approved by', 'Approved on', 'Notes', 'Merged into', 'Installed on', 'Commissioned on', 'Plant serial no.'];
const SUMMARY = ['Pre-installation report', 'Installation report', 'Post-installation reports', 'Latest post-installation report',
  'Latest post-installation date', 'Last visit date', 'Next action'];

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

/** A fresh world: a master register laid out like the real one (made-up clients), plus one old register. */
function world() {
  const env = makeEnv();
  const ctx = vm.createContext({ ...env, JSON, Math, String, Number, Object, Array, Error, Buffer, isFinite, RegExp });
  vm.runInContext(CODE, ctx, { filename: 'Code.gs' });
  const ss = ctx.SpreadsheetApp.create('AVRIS CHUGG Master Register');
  ss.sheets[0].name = 'Clients';
  const cl = ss.sheets[0];
  cl.maxCols = 27;
  cl.data.push([...CLIENT_COLS, ...SUMMARY]);
  SUMMARY.forEach((_, i) => { cl.formulas[`1,${CLIENT_COLS.length + i + 1}`] = '={"x"; MAP(...)}'; });
  const add = (id, name, mobile, status = 'Active') => cl.data.push([id, status, name, '', 'TEST address', 'Chennai', 'TEST Person', 'Manager', mobile, 'test@example.com', 'CHUGG 75', 'Migration', '', '', '', '', '', '', '', '']);
  add('AVC-0001', 'TEST Alpha School', '9000000001');
  add('AVC-0002', 'TEST Beta Hotel', '9000000002');
  add('AVC-0003', 'TEST Gamma Mills', '9000000003');
  const rep = ss.insertSheet('Reports');
  rep.data.push(['Submission ID', 'Client ID', 'Report type', 'Report number', 'Visit date', 'Visited by', 'Prepared by', 'Status', 'PDF link', 'Word link', 'Data JSON link', 'Email status', 'WhatsApp status', 'Created at', 'Updated at', 'Drive folder']);
  rep.data.push(['aaaaaaaa-0000-4000-8000-000000000001', 'AVC-0001', 'P.I', 'Avris/CHUGG/P.I/001/26-27', '', 'TEST Tech', 'TEST Tech', 'Completed', '', '', '', '', '', '', '', '']);
  const num = ss.insertSheet('Numbers');
  num.data.push(['Report no.', 'Seq', 'FY', 'Draft id', 'Issued at (IST)', 'Issued by', 'Folder id', 'Folder link']);
  num.data.push(['Avris/CHUGG/P.I/001/26-27', 1, '26-27', 'aaaaaaaa00004000800000000000000a', '10/12/2026 10:00', 'TEST Tech', '', '']);
  // An old (protocol 7) post-installation register holding one report the master does not have yet.
  const old = ctx.SpreadsheetApp.create('Old register');
  old.sheets[0].name = 'Reports';
  old.sheets[0].data.push(['Report no.', 'Seq', 'FY', 'Customer', 'Visit date', 'Prepared by', 'Customer mobile', 'Customer notified', 'Record status', 'Generated at (IST)', 'Plant model']);
  old.sheets[0].data.push(['Avris/CHUGG/P.I/002/26-27', 2, '26-27', 'TEST Beta Hotel', '12/12/2026', 'TEST Tech', '9000000002', 'WhatsApp +919000000002 (2026-12-12)', 'Active', '12/12/2026 11:00', 'CHUGG 75']);
  old.insertSheet('Numbers').data.push(['Report no.', 'Seq', 'FY', 'Draft id', 'Issued at (IST)', 'Issued by', 'Folder id', 'Folder link'],
    ['Avris/CHUGG/P.I/002/26-27', 2, '26-27', 'bbbbbbbb00004000800000000000000b', '12/12/2026 10:59', 'TEST Tech', '', '']);
  Object.assign(env._props, { ACCESS_KEY: KEY, ADMIN_PASSWORD: PW, MASTER_ID: ss.getId(), SHEET_ID_POST: old.getId(), 'counter:PI:26-27': '2' });
  env._setNow(Date.UTC(2026, 11, 16, 6, 0));   // 16 Dec 2026, 11:30 IST
  const call = (op, body = {}) => {
    vm.runInContext('MASTER_ = null', ctx);   // each web request starts fresh, as in Apps Script
    const out = ctx.doPost({ postData: { contents: JSON.stringify({ key: KEY, op, ...body }) } });
    return JSON.parse(out.s);
  };
  const ok = (op, body) => { const r = call(op, body); assert.strictEqual(r.ok, true, `${op}: ${r.error}`); return r; };
  return { env, ctx, ss, call, ok, sheet: (n) => ss.getSheetByName(n) };
}

const draft = (n) => n.toString(16).padStart(32, '0');
const generate = (w, type, d, row, extra = {}) => {
  const iss = w.ok('issue', { draft: d, type, by: 'TEST Tech', ...extra });
  w.ok('begin', { number: iss.number, customer: row.Customer });
  w.ok('files', { number: iss.number, items: [
    { sub: '', name: 'r.pdf', mime: 'application/pdf', b64: 'AA==' }, { sub: '', name: 'r.docx', mime: 'x', b64: 'AA==' },
    { sub: '', name: 'report data.json', mime: 'application/json', b64: 'AA==' }] });
  const r = w.ok('row', { number: iss.number, row: { 'Prepared by': 'TEST Tech', 'Visit date': '15/12/2026', ...row }, generated: true });
  return { number: iss.number, client: r.client_id };
};

test('ping reports protocol 13 and the master sheet', () => {
  const w = world();
  const p = w.ok('ping');
  assert.strictEqual(p.protocol, 13);
  assert.strictEqual(p.sheet_url, w.ss.getUrl());
  ['Staff', 'Outbox', 'Errors', 'Feedback', 'S.A details', 'INST details', 'P.I details', 'Hour metre readings'].forEach((n) => assert.ok(w.sheet(n), n + ' tab made'));
});

test('first request after version 13: Client becomes Customer in tabs, headers and the view; rows and formulas stay', () => {
  const w = world();
  const view = w.ss.insertSheet('Client View');
  view.data.push(['Client ID', 'AVC-0001'], ['Pick a client ID in the yellow box. Merged clients show the reports of every client merged into them.'], ['Client name', '']);
  view.formulas['3,2'] = '=XLOOKUP($B$1, Clients!$A$2:$A, Clients!C$2:C)';
  const before = w.ss.getSheetByName('Clients').data.slice(1).map((r) => r.join('|'));
  w.ok('ping');
  assert.strictEqual(w.ss.getSheetByName('Clients'), null, 'no Clients tab is left or made again');
  const cu = w.sheet('Customers');
  assert.deepStrictEqual(cu.data[0].slice(0, 3), ['Customer ID', 'Status', 'Customer name']);
  assert.deepStrictEqual(cu.data.slice(1).map((r) => r.join('|')), before, 'every customer row unchanged');
  assert.ok(Object.keys(cu.formulas).length >= 6, 'summary formula headers kept');
  assert.strictEqual(w.sheet('Reports').data[0][1], 'Customer ID');
  const v = w.sheet('Customer View');
  assert.strictEqual(v.data[0][0], 'Customer ID'); assert.strictEqual(v.data[0][1], 'AVC-0001', 'the picked ID is kept');
  assert.strictEqual(v.data[1][0], 'Pick a customer ID in the yellow box. Merged customers show the reports of every customer merged into them.');
  assert.strictEqual(v.data[2][0], 'Customer name');
  w.ok('ping');   // again: nothing changes, nothing breaks
  assert.strictEqual(w.ss.sheets.filter((x) => /Customer/.test(x.name)).length, 2);
});

test('wrong key and wrong master password are refused', () => {
  const w = world();
  const r = w.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'nope', op: 'ping' }) } });
  assert.match(JSON.parse(r.s).error, /Wrong access key/);
  assert.match(w.call('admin', { password: 'bad' }).error, /Wrong master password/);
  w.ok('admin', { password: PW });
});

test('missing secret gives a clear message', () => {
  const w = world();
  delete w.env._props.ACCESS_KEY;
  assert.match(w.call('ping').error, /script property ACCESS_KEY/);
});

test('numbers continue the counter, repeat for the same draft, and keep each type separate', () => {
  const w = world();
  const a = w.ok('issue', { draft: draft(1), type: 'post', by: 'TEST Tech' });
  assert.strictEqual(a.number, 'Avris/CHUGG/P.I/003/26-27');
  assert.strictEqual(w.ok('issue', { draft: draft(1), type: 'post' }).number, a.number);
  assert.strictEqual(w.ok('issue', { draft: draft(2), type: 'pre' }).number, 'Avris/CHUGG/S.A/001/26-27');
  assert.strictEqual(w.ok('issue', { draft: draft(3), type: 'inst' }).number, 'Avris/CHUGG/I.R/001/26-27');
  const row = w.sheet('Reports').objects().find((r) => r['Report number'] === a.number);
  assert.strictEqual(row.Status, 'Draft');
  assert.strictEqual(row['Submission ID'], '00000000-0000-0000-0000-000000000001');
});

test('numbering restarts on 1 April', () => {
  const w = world();
  w.env._setNow(Date.UTC(2027, 2, 31, 18, 29));   // 31 Mar 2027 23:59 IST
  assert.strictEqual(w.ok('issue', { draft: draft(10), type: 'post' }).number, 'Avris/CHUGG/P.I/003/26-27');
  w.env._setNow(Date.UTC(2027, 2, 31, 18, 31));   // 1 Apr 2027 00:01 IST
  assert.strictEqual(w.ok('issue', { draft: draft(11), type: 'post' }).number, 'Avris/CHUGG/P.I/001/27-28');
});

test('a report without a client ID matches on name AND mobile', () => {
  const w = world();
  const g = generate(w, 'post', draft(20), { Customer: 'test beta-hotel', 'Customer mobile': '+91 90000 00002', 'Customer notified': 'Email a@example.com (2026-12-15)' });
  assert.strictEqual(g.client, 'AVC-0002');
  const r = w.sheet('Reports').objects().find((x) => x['Report number'] === g.number);
  assert.strictEqual(r.Status, 'Completed');
  assert.ok(r['PDF link'] && r['Word link'] && r['Data JSON link'], 'links filled');
  assert.strictEqual(r['Email status'], 'Sent 15/12/2026 to a@example.com');
  assert.strictEqual(r['WhatsApp status'], 'Not recorded');
  assert.ok(r['Visit date'] instanceof w.ctx.Date || r['Visit date'] instanceof Date, 'visit date stored as a date');
  assert.strictEqual(w.sheet('P.I details').objects().find((x) => x['Report no.'] === g.number).Customer, 'test beta-hotel');
});

test('same name but another mobile makes a new Provisional client; never merges on mobile alone', () => {
  const w = world();
  const g = generate(w, 'post', draft(21), { Customer: 'TEST Beta Hotel', 'Customer mobile': '9111111111', 'Approved by (customer)': 'TEST Ravi, Chef' });
  assert.strictEqual(g.client, 'AVC-0004');
  const c = w.sheet('Customers').objects().find((x) => x['Customer ID'] === 'AVC-0004');
  assert.strictEqual(c.Status, 'Provisional');
  assert.strictEqual(c['Contact person'], 'TEST Ravi');
  assert.strictEqual(c.Designation, 'Chef');
  assert.match(c.Notes, /no customer matched/);
  const g2 = generate(w, 'post', draft(22), { Customer: 'TEST Somebody Else', 'Customer mobile': '9000000001' });
  assert.strictEqual(g2.client, 'AVC-0005');
});

test('client IDs are sequential, never reused after a row is deleted', () => {
  const w = world();
  const a = w.ok('client_new', { client: { name: 'TEST New One', mobile: '9222222222' }, by: 'TEST Tech' }).client_id;
  const b = w.ok('client_new', { client: { name: 'TEST New Two' }, by: 'TEST Tech' }).client_id;
  assert.deepStrictEqual([a, b], ['AVC-0004', 'AVC-0005']);
  const cl = w.sheet('Customers');
  cl.data = cl.data.filter((r) => r[0] !== 'AVC-0005');   // someone deletes the row by hand
  assert.strictEqual(w.ok('client_new', { client: { name: 'TEST New Three' } }).client_id, 'AVC-0006');
  assert.strictEqual(cl.objects().find((x) => x['Customer ID'] === a).Status, 'Provisional');
  assert.match(w.call('client_new', { client: { name: '' } }).error, /customer name/);
});

test('a report given a client ID uses it; a merged ID resolves to the survivor', () => {
  const w = world();
  assert.match(w.call('client_merge', { password: 'bad', from: 'AVC-0003', into: 'AVC-0001' }).error, /Wrong master password/);
  w.ok('client_merge', { password: PW, from: 'AVC-0003', into: 'AVC-0001' });
  w.ok('client_merge', { password: PW, from: 'AVC-0001', into: 'AVC-0002' });   // chain: 0003 must now point to 0002
  const cl = w.sheet('Customers').objects();
  assert.strictEqual(cl.find((x) => x['Customer ID'] === 'AVC-0003')['Merged into'], 'AVC-0002');
  assert.strictEqual(cl.find((x) => x['Customer ID'] === 'AVC-0001').Status, 'Merged');
  const g = generate(w, 'pre', draft(30), { Customer: 'Anything', 'Customer mobile': '1' }, { client_id: 'AVC-0003' });
  assert.strictEqual(g.client, 'AVC-0002');
  assert.strictEqual(w.ok('clients').clients.find((c) => c.id === 'AVC-0001').merged_into, 'AVC-0002', 'merged clients carry their pointer');
  assert.match(w.call('issue', { draft: draft(31), type: 'pre', client_id: 'AVC-9999' }).error, /no customer AVC-9999/);
});

test('approve sets Active, approver and date', () => {
  const w = world();
  const id = w.ok('client_new', { client: { name: 'TEST To Approve' } }).client_id;
  w.ok('client_approve', { password: PW, client_id: id });
  const c = w.sheet('Customers').objects().find((x) => x['Customer ID'] === id);
  assert.strictEqual(c.Status, 'Active');
  assert.strictEqual(c['Approved by'], 'Bharath V');
});

test('writes follow the header names after columns are moved by hand', () => {
  const w = world();
  w.sheet('Reports').moveColumn(4, 1);   // Report number becomes column A
  w.ok('ping');   // the first request renames Clients to Customers
  w.sheet('Customers').moveColumn(3, 6);   // Customer name moved right
  const g = generate(w, 'post', draft(40), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' });
  assert.strictEqual(g.client, 'AVC-0001');
  const r = w.sheet('Reports').objects().find((x) => x['Report number'] === g.number);
  assert.strictEqual(r['Customer ID'], 'AVC-0001');
  assert.strictEqual(r['Report type'], 'P.I');
  const id = w.ok('client_new', { client: { name: 'TEST After Move' } }).client_id;
  assert.strictEqual(w.sheet('Customers').objects().find((x) => x['Customer ID'] === id)['Customer name'], 'TEST After Move');
});

test('the Customers formula columns are never written (the mock throws if they are)', () => {
  const w = world();
  w.ok('client_new', { client: { name: 'TEST Formula Guard' } });
  generate(w, 'post', draft(50), { Customer: 'TEST Formula Guard', 'Customer mobile': '9333333333' });
});

test('regenerating a report updates its row instead of adding one, and Void is kept', () => {
  const w = world();
  const g = generate(w, 'post', draft(60), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' });
  w.ok('row', { number: g.number, row: { Customer: 'TEST Alpha School' }, void: true });
  const rows = w.sheet('Reports').objects().filter((x) => x['Report number'] === g.number);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Status, 'Void');
  assert.strictEqual(rows[0]['Customer ID'], 'AVC-0001');
});

test('hour metre row is written for post-installation reports', () => {
  const w = world();
  const iss = w.ok('issue', { draft: draft(70), type: 'post' });
  w.ok('begin', { number: iss.number, customer: 'TEST Alpha School' });
  w.ok('row', { number: iss.number, row: { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' }, hour: { Customer: 'TEST Alpha School', 'Reading (hrs)': '12.5' }, generated: true });
  const h = w.sheet('Hour metre readings').objects().find((x) => x['Report no.'] === iss.number);
  assert.strictEqual(h['Reading (hrs)'], 12.5);
});

test('emails are logged in Outbox with the client ID; CRM always in Cc', () => {
  const w = world();
  const g = generate(w, 'post', draft(80), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' });
  w.ok('notify', { to: ['customer@example.com'], subject: 'TEST', number: g.number, by: 'TEST Tech', attachments: [{ name: 'a.pdf', b64: 'AA==' }] });
  assert.strictEqual(w.env._mail[0].cc, 'service@avristech.com');
  const o = w.sheet('Outbox').objects().pop();
  assert.strictEqual(o['Customer ID'], 'AVC-0001');
  assert.strictEqual(o.Status, 'Sent');
});

test('errors are logged in the Errors tab', () => {
  const w = world();
  w.call('begin', { number: 'Avris/CHUGG/P.I/999/26-27' });
  assert.match(w.sheet('Errors').objects().pop().Message, /not issued/);
});

test('catchUp copies reports from the old registers once, mapped to their client', () => {
  const w = world();
  w.ctx.catchUp(); vm.runInContext('MASTER_ = null', w.ctx); w.ctx.catchUp();
  const r = w.sheet('Reports').objects().filter((x) => x['Report number'] === 'Avris/CHUGG/P.I/002/26-27');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0]['Customer ID'], 'AVC-0002');
  assert.strictEqual(r[0]['WhatsApp status'], 'Sent 12/12/2026 to +919000000002');
  assert.strictEqual(r[0]['Submission ID'], 'bbbbbbbb-0000-4000-8000-00000000000b');
  assert.strictEqual(w.sheet('Numbers').objects().filter((x) => x['Report no.'] === 'Avris/CHUGG/P.I/002/26-27').length, 1);
  // the next number continues after the copied one
  assert.strictEqual(w.ok('issue', { draft: draft(90), type: 'post' }).number, 'Avris/CHUGG/P.I/003/26-27');
});

test('admin list carries every report with its client ID', () => {
  const w = world();
  const g = generate(w, 'post', draft(95), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' });
  const l = w.ok('admin_list', { password: PW });
  assert.strictEqual(l.rows.find((x) => x['Report no.'] === g.number)['Customer ID'], 'AVC-0001');
});

test('a provisional client is made once per ref, and Bharath is emailed with the approval link', () => {
  const w = world();
  w.env._props.ADMIN_EMAIL = 'admin@example.com';
  w.env._props.APP_URL = 'https://example.invalid/';
  const body = { client: { name: 'TEST Offline Kitchen', site: 'Block B', mobile: '+91 94444 44444', email: 'Kitchen@Example.com' }, ref: 'ref-123', by: 'TEST Tech', report_type: 'Post-installation' };
  const a = w.ok('client_new', body), b = w.ok('client_new', body);
  assert.strictEqual(a.client_id, b.client_id);
  assert.strictEqual(a.status, 'Provisional');
  assert.strictEqual(w.sheet('Customers').objects().filter((c) => c['Customer name'] === 'TEST Offline Kitchen').length, 1);
  assert.strictEqual(w.env._mail.length, 1, 'one email, not two');
  assert.strictEqual(w.env._mail[0].to, 'avrisservice@gmail.com', 'ADMIN_ALERT_EMAILS is empty in GitHub: the script owner gets it');
  assert.match(w.env._mail[0].htmlBody, /#\/admin\/clients\/AVC-0004/);
  assert.match(w.env._mail[0].body, /range=A5/);
  const c = w.sheet('Customers').objects().find((x) => x['Customer ID'] === a.client_id);
  assert.strictEqual(c.Mobile, '9444444444');
  assert.strictEqual(c.Email, 'kitchen@example.com');
  assert.match(w.call('client_new', { client: { name: 'TEST Bad', email: 'nope' } }).error, /not an email/);
});

test('the master login adds Active clients and edits; employees cannot edit', () => {
  const w = world();
  const a = w.ok('client_new', { client: { name: 'TEST Direct Add', installed: '05/11/2024' }, password: PW });
  assert.strictEqual(a.status, 'Active');
  assert.strictEqual(w.env._mail.length, 0, 'no approval email for the master');
  const c = w.sheet('Customers').objects().find((x) => x['Customer ID'] === a.client_id);
  assert.strictEqual(c['Approved by'], 'Bharath V');
  assert.ok(c['Installed on'] instanceof Date || typeof c['Installed on'] === 'object', 'installed on stored as a date');
  assert.match(w.call('client_update', { client_id: 'AVC-0001', client: { name: 'Hacked' } }).error, /master password/);
  w.ok('client_update', { password: PW, client_id: 'AVC-0001', client: { city: 'Coimbatore', mobile: '9000000009' } });
  const e = w.sheet('Customers').objects().find((x) => x['Customer ID'] === 'AVC-0001');
  assert.strictEqual(e.City, 'Coimbatore');
  assert.strictEqual(e['Customer name'], 'TEST Alpha School', 'fields not sent stay as they were');
  assert.match(w.call('client_update', { password: PW, client_id: 'AVC-0001', client: { name: '' } }).error, /cannot be empty/);
  assert.match(w.call('client_new', { client: { name: 'TEST X' }, password: 'wrong' }).error, /Wrong master password/);
});

test('the client list carries reports and the fields to pre-fill from', () => {
  const w = world();
  const iss = w.ok('issue', { draft: draft(200), type: 'inst', client_id: 'AVC-0002' });
  w.ok('begin', { number: iss.number, customer: 'TEST Beta Hotel' });
  w.ok('row', { number: iss.number, client_id: 'AVC-0002', generated: true,
    row: { Customer: 'TEST Beta Hotel', 'Visit date': '01/12/2026', 'Plant number': 'TEST-C-75-01', 'Plant description': 'CHUGG 75', 'Installation date': '01/12/2026' } });
  const p = w.ok('issue', { draft: draft(201), type: 'post', client_id: 'AVC-0002' });
  w.ok('begin', { number: p.number, customer: 'TEST Beta Hotel' });
  w.ok('row', { number: p.number, client_id: 'AVC-0002', generated: true, row: { Customer: 'TEST Beta Hotel', 'Visit date': '10/12/2026' },
    hour: { 'Meter display': '00012:30' } });
  w.ok('issue', { draft: draft(202), type: 'pre', client_id: 'AVC-0002' });   // a draft: left out of the list
  const l = w.ok('clients');
  assert.ok(l.clients.length >= 3 && l.at);
  const mine = l.reports.filter((r) => r.client === 'AVC-0002');
  assert.deepStrictEqual(mine.map((r) => r.type).sort(), ['INST', 'P.I']);
  const inst = mine.find((r) => r.type === 'INST');
  assert.deepStrictEqual(inst.fill, { plant_no: 'TEST-C-75-01', size: 'CHUGG 75', installed: '01/12/2026' });
  assert.strictEqual(inst.visit, '01/12/2026');
  assert.strictEqual(mine.find((r) => r.type === 'P.I').fill.meter, '00012:30');
});

test('a repeated email (same Send ID, answer lost) is not sent twice', () => {
  const w = world();
  const g = generate(w, 'post', draft(300), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001' });
  const body = { to: ['customer@example.com'], subject: 'TEST', number: g.number, by: 'TEST Tech', send_id: 'send-abc', attachments: [{ name: 'a.pdf', b64: 'AA==' }] };
  w.ok('notify', body);
  const again = w.ok('notify', body);
  assert.strictEqual(again.repeat, true);
  assert.strictEqual(w.env._mail.length, 1);
  w.ok('notify', { ...body, send_id: 'send-def' });
  assert.strictEqual(w.env._mail.length, 2, 'a new Send ID is a new email');
  assert.strictEqual(w.sheet('Outbox').objects().filter((o) => o['Send ID'] === 'send-abc').length, 1);
});

test('files are checked against the Submission ID; photos already uploaded are kept on a retry', () => {
  const w = world();
  const iss = w.ok('issue', { draft: draft(310), type: 'post' });
  w.ok('begin', { number: iss.number, customer: 'TEST Alpha School', keep: ['Photo 01.jpg', 'Photo 02.jpg'] });
  assert.match(w.call('files', { number: iss.number, submission: draft(999), items: [{ sub: 'Photos', name: 'Photo 01.jpg', b64: 'AA==' }] }).error, /Submission ID/);
  w.ok('files', { number: iss.number, submission: draft(310), items: [{ sub: 'Photos', name: 'Photo 01.jpg', b64: 'AA==' }] });
  w.ok('files', { number: iss.number, submission: draft(310), items: [{ sub: 'Photos', name: 'Photo 09 - old.jpg', b64: 'AA==' }] });
  w.ok('begin', { number: iss.number, customer: 'TEST Alpha School', keep: ['Photo 01.jpg', 'Photo 02.jpg'] });   // the retry
  const fid = w.sheet('Numbers').objects().find((r) => r['Report no.'] === iss.number)['Folder id'];
  const photos = w.env._Drive.folders[fid].folders.find((f) => f.name === 'Photos').files.filter((f) => !f.trashed).map((f) => f.name);
  assert.deepStrictEqual(photos, ['Photo 01.jpg'], 'kept photo stays, a photo no longer in the report goes');
  w.ok('files', { number: iss.number, submission: draft(310), items: [{ sub: 'Photos', name: 'Photo 01.jpg', b64: 'AA==' }] });
  assert.strictEqual(w.env._Drive.folders[fid].folders.find((f) => f.name === 'Photos').files.filter((f) => !f.trashed).length, 1, 'same name replaces, never doubles');
});

test('a cell over 45,000 characters is cut, with a note', () => {
  const w = world();
  const iss = w.ok('issue', { draft: draft(320), type: 'post' });
  w.ok('begin', { number: iss.number, customer: 'TEST Alpha School' });
  w.ok('row', { number: iss.number, client_id: 'AVC-0001', generated: true, row: { Customer: 'TEST Alpha School', Remarks: 'x'.repeat(60000) } });
  const r = w.sheet('P.I details').objects().find((x) => x['Report no.'] === iss.number);
  assert.ok(r.Remarks.length < 50000 && /full text is in report data\.json/.test(r.Remarks));
});

test('the daily health check passes quietly, and emails the admins when something fails', () => {
  const w = world();
  w.env._props.ADMIN_EMAIL = 'admin@example.com';
  assert.match(w.ctx.installHealthCheck(), /set/);
  w.ctx.installHealthCheck();
  assert.strictEqual(w.env._triggers.length, 2, 'two triggers (7 am check, 7 pm summary), never more');
  assert.match(w.ctx.dailyHealthCheck(), /^ok/);
  assert.strictEqual(w.env._mail.length, 0);
  w.env._quota = 3; w.env._storage = [97, 100];
  const r = w.ctx.dailyHealthCheck();
  assert.match(r, /Drive is 97% full/); assert.match(r, /only 3 emails/);
  assert.strictEqual(w.env._mail.length, 1);
  assert.strictEqual(w.env._mail[0].to, 'avrisservice@gmail.com');
  assert.match(w.sheet('Errors').objects().pop().Message, /97% full/);
  delete w.env._props.MASTER_ID; vm.runInContext('MASTER_ = null', w.ctx);
  w.env._props.MASTER_ID = 'missing';
  assert.match(w.ctx.dailyHealthCheck(), /Master register: The master register/);
});

test('Visited by goes to the Reports tab and the detail tab', () => {
  const w = world();
  const g = generate(w, 'post', draft(400), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001', 'Prepared by': 'TEST Writer', 'Visited by': 'TEST Tech A, TEST Tech B' });
  const r = w.sheet('Reports').objects().find((x) => x['Report number'] === g.number);
  assert.strictEqual(r['Visited by'], 'TEST Tech A, TEST Tech B');
  assert.strictEqual(r['Prepared by'], 'TEST Writer');
  assert.strictEqual(w.sheet('P.I details').objects().find((x) => x['Report no.'] === g.number)['Visited by'], 'TEST Tech A, TEST Tech B');
});

test('staff: everyone gets the list; only the master adds and changes people', () => {
  const w = world();
  w.ok('ping');   // makes the Staff tab
  w.sheet('Staff').data.push(['TEST Tech A', 'Technician', '', '', 'Yes']);
  assert.deepStrictEqual(w.ok('clients').staff.map((x) => x.name), ['TEST Tech A']);
  assert.match(w.call('staff_save', { person: { name: 'TEST Sneaky' } }).error, /master password/);
  w.ok('staff_save', { password: PW, person: { name: 'TEST Tech B', role: 'Both', mobile: '+91 90000 11111' } });
  assert.match(w.call('staff_save', { password: PW, person: { name: 'test tech b' } }).error, /already in Staff/);
  assert.match(w.call('staff_save', { password: PW, person: { name: 'TEST X', role: 'Boss' } }).error, /Role must be/);
  const l = w.ok('staff_save', { password: PW, original: 'TEST Tech A', person: { name: 'TEST Tech A', role: 'Technician', active: false } }).staff;
  assert.deepStrictEqual(l.map((x) => [x.name, x.role, x.active, x.mobile]), [['TEST Tech A', 'Technician', false, ''], ['TEST Tech B', 'Both', true, '9000011111']]);
});

test('a Drive failure is logged and alerted once per 10 minutes; a refused request is logged, not alerted', () => {
  const w = world();
  const iss = w.ok('issue', { draft: draft(500), type: 'post', by: 'TEST Tech' });
  w.ok('begin', { number: iss.number, customer: 'TEST Alpha School' });
  const real = w.env._Folder.prototype.createFile;
  w.env._Folder.prototype.createFile = () => { throw new Error('Drive storage quota exceeded 123'); };
  const body = { number: iss.number, by: 'TEST Tech', client_id: 'AVC-0001', app_version: '2026.12.16-test', submission: draft(500), items: [{ sub: 'Photos', name: 'Photo 01.jpg', b64: 'AA==' }] };
  assert.match(w.call('files', body).error, /quota exceeded/);
  let errs = w.sheet('Errors').objects();
  let e = errs[errs.length - 1];
  assert.strictEqual(e.Operation, 'save a photo to Drive (Photo 01.jpg)');
  assert.strictEqual(e['Report number'], iss.number); assert.strictEqual(e.User, 'TEST Tech'); assert.strictEqual(e['App version'], '2026.12.16-test');
  assert.strictEqual(e['Customer ID'], 'AVC-0001'); assert.strictEqual(e.Alert, 'emailed');
  assert.strictEqual(errs.filter((x) => /quota exceeded/.test(x.Message)).length, 1, 'logged once, not twice (guard and request)');
  assert.strictEqual(w.env._mail.length, 1);
  assert.match(w.env._mail[0].subject, /AVRIS app failure: save a photo/);
  w.call('files', { ...body, items: [{ sub: 'Photos', name: 'Photo 01.jpg', b64: 'AA==' }] });
  e = w.sheet('Errors').objects().pop();
  assert.match(e.Alert, /^batched/); assert.strictEqual(w.env._mail.length, 1, 'same error within 10 minutes: no second email');
  w.env._setNow(Date.UTC(2026, 11, 16, 6, 11));
  w.call('files', body);
  assert.strictEqual(w.env._mail.length, 2, 'after 10 minutes it is emailed again');
  w.env._Folder.prototype.createFile = real;
  w.call('client_new', { client: { name: '' }, by: 'TEST Tech' });
  e = w.sheet('Errors').objects().pop();
  assert.match(e.Alert, /^not alerted/); assert.strictEqual(w.env._mail.length, 2);
});

test('a sheet write failure is caught, logged and alerted (and a failing Errors tab does not loop)', () => {
  const w = world();
  w.ok('ping');
  const rep = w.sheet('Reports');
  const realGet = rep.getRange.bind(rep);
  rep.getRange = (r, c, nr, nc) => { const g = realGet(r, c, nr, nc); if (r > 1) g.setValues = () => { throw new Error('Service Spreadsheets timed out'); }; return g; };
  assert.match(w.call('issue', { draft: draft(510), type: 'post', by: 'TEST Tech' }).error, /timed out/);
  const e = w.sheet('Errors').objects().pop();
  assert.strictEqual(e.Operation, 'write to the Reports tab'); assert.strictEqual(e.Alert, 'emailed');
  const errs = w.sheet('Errors'); const realE = errs.getRange.bind(errs);
  errs.getRange = (r, c, nr, nc) => { const g = realE(r, c, nr, nc); if (r > 1) g.setValues = () => { throw new Error('Errors tab broken'); }; return g; };
  assert.match(w.call('issue', { draft: draft(511), type: 'post', by: 'TEST Tech' }).error, /timed out/);
});

test('app failures arrive with the log op, once per log ID, and are alerted', () => {
  const w = world();
  const entry = { id: 'log-1', action: 'WhatsApp not sent', message: 'TEST Tech said the WhatsApp message did not send', number: 'Avris/CHUGG/P.I/001/26-27', client: 'AVC-0001', by: 'TEST Tech' };
  w.ok('log', { entry, app_version: 'v-test' });
  w.ok('log', { entry, app_version: 'v-test' });
  const rows = w.sheet('Errors').objects().filter((x) => x.Operation === 'WhatsApp not sent');
  assert.strictEqual(rows.length, 1); assert.strictEqual(rows[0].Source, 'app'); assert.strictEqual(rows[0]['App version'], 'v-test');
  assert.strictEqual(w.env._mail.length, 1);
});

test('the 7 pm summary lists the day\'s failures, and says nothing on a clean day', () => {
  const w = world();
  assert.match(w.ctx.dailyErrorSummary(), /No failures/);
  assert.strictEqual(w.env._mail.length, 0);
  ['a', 'b', 'c'].forEach((x, i) => w.ok('log', { entry: { id: 'l' + x, action: 'upload', message: 'Drive timed out ' + (100 + i), by: 'TEST Tech', number: 'Avris/CHUGG/P.I/00' + i + '/26-27' } }));
  w.ok('log', { entry: { id: 'ld', action: 'WhatsApp not sent', message: 'not confirmed in 10 minutes', by: 'TEST Tech B' } });
  w.call('client_new', { client: { name: '' } });   // refused: not in the summary
  const before = w.env._mail.length;
  assert.match(w.ctx.dailyErrorSummary(), /4 failure/);
  const m = w.env._mail[before];
  assert.match(m.subject, /4 failure\(s\) today, 16\/12\/2026/);
  assert.match(m.body, /upload: Drive timed out …\n  3 time\(s\)/);
  assert.match(m.body, /WhatsApp not sent/);
});

test('feedback is saved once with its screenshot, emailed, and only the master changes its status', () => {
  const w = world();
  const fb = { id: 'fb-1', type: 'Wrong data', text: 'TEST The hour reading is wrong', by: 'TEST Tech', role: 'employee', screen: '#/r/x/4', number: 'Avris/CHUGG/P.I/001/26-27',
    version: 'v-test', device: 'TEST phone', outbox: 2, log: 'line 1\nline 2', photo: { b64: Buffer.from('jpegdata').toString('base64'), mime: 'image/jpeg', name: 'shot.jpg' } };
  w.ok('feedback', { feedback: fb }); assert.strictEqual(w.ok('feedback', { feedback: fb }).repeat, true);
  const rows = w.sheet('Feedback').objects();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Status, 'New'); assert.strictEqual(rows[0].Type, 'Wrong data'); assert.strictEqual(rows[0].Outbox, '2');
  assert.match(rows[0].Screenshot, /drive\.google\.com\/file/);
  assert.strictEqual(w.env._mail.length, 1); assert.match(w.env._mail[0].subject, /feedback \(Wrong data\) from TEST Tech/);
  assert.match(w.call('feedback', { feedback: { id: 'fb-2', text: '' } }).error, /Describe/);
  assert.match(w.call('feedback_set', { id: 'fb-1', status: 'Fixed' }).error, /master password/);
  const l = w.ok('feedback_set', { password: PW, id: 'fb-1', status: 'Fixed', reply: 'Corrected' }).feedback;
  assert.strictEqual(l[0].status, 'Fixed'); assert.strictEqual(l[0].reply, 'Corrected');
  assert.match(w.call('feedback_set', { password: PW, id: 'fb-1', status: 'Done' }).error, /Status must be/);
  assert.strictEqual(w.ok('feedback_list', { password: PW }).feedback.length, 1);
});

test('WhatsApp status from the app goes to the Reports tab', () => {
  const w = world();
  const g = generate(w, 'post', draft(520), { Customer: 'TEST Alpha School', 'Customer mobile': '9000000001', 'WhatsApp status': 'Not sent (TEST Tech said No) 16/12/2026 11:30 to +919000000001' });
  assert.match(w.sheet('Reports').objects().find((x) => x['Report number'] === g.number)['WhatsApp status'], /^Not sent/);
});

console.log(`\n${passed} tests passed`);
