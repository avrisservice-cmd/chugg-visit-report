/**
 * AVRIS Visit Report: numbering, Drive filing and the customer-based master register (protocol 8).
 *
 * What this does
 *   1. Issues the next report number, one counter per report type per financial year (restarts each 1 April):
 *      pre-installation Avris/CHUGG/S.A/NNN/FY, installation Avris/CHUGG/I.R/NNN/FY, post-installation Avris/CHUGG/P.I/NNN/FY.
 *   2. Files each generated report in Drive: AVRIS Visit Reports / <FY> / <NNN - Customer> / (PDF, Word, CSV, report data, Photos).
 *   3. Keeps ONE master spreadsheet built around customers ("AVRIS CHUGG Master Register"):
 *        Customers        one row per customer site, ID AVC-0001, AVC-0002 ... issued here under a lock, never changed or reused
 *        Reports        one row per report (Submission ID, Customer ID, type, number, status, links, send status)
 *        Customer View    pick a customer ID, see its details and every report (formulas only)
 *        Staff          names, roles, mobiles
 *        S.A / INST / P.I details   every field of each report type (the columns of the old registers)
 *        Hour metre readings, Numbers (log of every number issued), Outbox (emails sent), Errors, Feedback
 *   4. Emails reports and customer approvals, with service@avristech.com always in Cc, and logs them in Outbox.
 *   5. Master login: checks the admin password, lists the register, approves and merges customers.
 *
 * Every write finds its column by the header text in row 1, never by position, so a column moved by hand
 * keeps working. Columns whose header cell is a formula (the Customers summary columns) are never written.
 *
 * Secrets are NOT in this file. Set them once in the script editor: Project Settings (gear icon),
 * Script Properties, Add script property:
 *   ACCESS_KEY      the key the app sends (same value as src/cloud.js)
 *   ADMIN_PASSWORD  the master login password (8 characters or more)
 *
 * Changing this file later: Deploy, Manage deployments, edit (pencil), Version: New version, Deploy.
 * Never "New deployment": that makes a new URL and every phone stops saving.
 */

const PROTOCOL = 13;   // 13: Client renamed Customer everywhere (tabs, headers, emails). 7: separate registers per type. 8: one master register built around customer IDs. 9: customer step in the app. 10: resumable uploads, send IDs, daily health check. 11: visited by, staff list. 12: failure alerts, feedback
const MASTER_NAME = 'AVRIS CHUGG Master Register';
const MASTER_ID_DEFAULT = '1F9fmcnxBwYQcTvt4PdKpGIRQ91uEilrCAcv_pfHeMlo';   // used until the MASTER_ID script property is set
const ROOT_NAME = 'AVRIS Visit Reports';
const TZ = 'Asia/Kolkata';
const PREFIX = { pre: 'Avris/CHUGG/S.A/', inst: 'Avris/CHUGG/I.R/', post: 'Avris/CHUGG/P.I/' };
const COUNTER = { pre: 'counter:', inst: 'counter:IR:', post: 'counter:PI:' };   // script property keys (kept from earlier versions)
const TYPE_CODE = { pre: 'S.A', inst: 'INST', post: 'P.I' };
const KINDS = ['pre', 'inst', 'post'];
const KIND_LABEL = { pre: 'Pre-installation', inst: 'Installation', post: 'Post-installation' };
const DETAIL_TAB = { pre: 'S.A details', inst: 'INST details', post: 'P.I details' };
const OLD_SHEET_PROP = { pre: 'SHEET_ID_PRE', inst: 'SHEET_ID_INST', post: 'SHEET_ID_POST' };   // the three registers of protocol 6-7

// Failure alerts, the 7 pm summary of the day's failures, and new feedback go to this list.
// It is empty in GitHub on purpose (the repository is public): fill it in the LIVE script only, for example
// const ADMIN_ALERT_EMAILS = ['someone@avristech.com', 'other@avristech.com'];
// While it is empty, everything goes to the script owner (avrisservice@gmail.com).
const ADMIN_ALERT_EMAILS = [];
const ALERT_GAP_SECONDS = 600;   // the same error is emailed at most once every 10 minutes
const CRM_EMAIL = 'service@avristech.com';   // always in Cc (named CRM_EMAIL for older copies)
const EMAIL_DOMAINS = ['avristech.com'];
const OWNER_EMAIL = 'avrisservice@gmail.com';
const EXTRA_EMAILS = [];
const ALLOW_ANY_RECIPIENT = true;   // false: only EMAIL_DOMAINS, OWNER_EMAIL and EXTRA_EMAILS
const EMAIL_FROM_NAME = 'AVRIS Site Visit Reports';

// ------------------------------------------------------------------ tab layouts (header names are the contract)
const CLIENT_COLS = ['Customer ID', 'Status', 'Customer name', 'Site name', 'Address', 'City', 'Contact person', 'Designation', 'Mobile', 'Email',
  'CHUGG size', 'Created by', 'Created on', 'Approved by', 'Approved on', 'Notes', 'Merged into', 'Installed on', 'Commissioned on', 'Plant serial no.'];
const REPORT_COLS = ['Submission ID', 'Customer ID', 'Report type', 'Report number', 'Visit date', 'Visited by', 'Prepared by', 'Status',
  'PDF link', 'Word link', 'Data JSON link', 'Email status', 'WhatsApp status', 'Created at', 'Updated at', 'Drive folder'];
const NUMBER_COLS = ['Report no.', 'Seq', 'FY', 'Draft id', 'Issued at (IST)', 'Issued by', 'Folder id', 'Folder link'];
const STAFF_COLS = ['Name', 'Role', 'Mobile', 'Email', 'Active'];
const OUTBOX_COLS = ['Queued at (IST)', 'Channel', 'Report number', 'Customer ID', 'To', 'Cc', 'Subject', 'Attachments', 'Status', 'Attempts',
  'Last attempt (IST)', 'Error', 'Sent at (IST)', 'Sent by', 'Send ID'];
const ERROR_COLS = ['Logged at (IST)', 'Source', 'Operation', 'Report number', 'Customer ID', 'Submission ID', 'User', 'Device', 'Message', 'Details', 'App version', 'Alert'];
const FEEDBACK_COLS = ['Submitted at (IST)', 'Submitted by', 'Role', 'Screen', 'Report number', 'Message', 'Status', 'Reply', 'Replied at (IST)',
  'Type', 'Feedback ID', 'App version', 'Device', 'Outbox', 'Log', 'Screenshot'];
const FEEDBACK_TYPES = ['Bug', 'Wrong data', 'Idea'];
const FEEDBACK_STATUS = ['New', 'In progress', 'Fixed'];

// Detail tabs: every field the app sends, per report type (the columns of the earlier registers).
const PRE_COLS = ['Report no.', 'Seq', 'FY', 'Customer', 'Visit date', 'Address', 'Site type', 'Contact', 'Phone', 'Email',
  'People served/day', 'Meals per day', 'Waste per day (kg)', 'Recommended plant', 'Plant space (ft)', 'Distance to kitchen (m)',
  'Follow-up', 'Prepared by', 'Generated at (IST)', 'Record status', 'Lead status', 'Photos', 'Drive folder', 'PDF', 'Last updated (IST)',
  'Type', 'Report date', 'Approved by (customer)', 'Customer mobile', 'Customer email', 'Customer notified', 'Remarks', 'Visited by'];
const INST_COLS = ['Report no.', 'Seq', 'FY', 'Customer', 'Installation date', 'Visit date', 'Report date', 'Unloaded at site on',
  'Installed by', 'Plant number', 'Plant description', 'Site code', 'Address', 'Contact', 'Phone', 'Email',
  '10. Water hardness', '11. Residual chlorine', '12. Valve on gas holder', '13. Flexi hose holder to balloon',
  '14. PVC gas pipe and water trap', '15. Burner in kitchen', '16. Booster pump, controller, sensor', '17. Initial cow dung charged',
  '18. Water jacket filled', '19. Crusher installed', '20. Slurry pump installed', '21. IoT device installed',
  '22. CHUGG logo sticker', '23. AVRIS logo sticker', '24. Contact us sticker', '25. QR code sticker',
  '26. SOP explained to', '27. Follow-up / pending work', '28. Materials handed over',
  'Prepared by', 'Approved by (customer)', 'Customer mobile', 'Customer email', 'Customer notified', 'Remarks',
  'Photos', 'Type', 'Generated at (IST)', 'Record status', 'Drive folder', 'PDF', 'Last updated (IST)', 'Visited by'];
const POST_COLS = ['Report no.', 'Seq', 'FY', 'Customer', 'Visit date', 'Report date', 'Visit reason', 'Problem reported',
  'Installed on', 'Commissioned on', 'Complaint received on', 'Complaint by', 'Plant model', 'Serial number',
  'Address', 'Contact', 'Phone', 'Email', 'Number of bins', 'Weight per bin (kg)', 'Waste per day (kg)',
  'Gas production', 'Gas used per day', 'Hour meter reading (hrs)', 'Previous reading (hrs)', 'Previous reading date', 'Meter reset',
  'Hours since last reading', 'Average hrs per day',
  'Recirculation done', 'Leakage in plant / gas holder', 'Water jacket level', 'Food waste crusher', 'Inlet feed pump',
  'Sludge / recirculation pump', 'Float switch', 'Sensor and controller', 'Booster pump', 'Gas stove', 'IoT device',
  'pH (paper)', 'pH (IoT)', 'Root cause', 'Action taken', 'Parts repaired', 'Parts replaced', 'Internal action notes', 'Follow-up',
  'Prepared by', 'Approved by (customer)', 'Customer mobile', 'Customer email', 'Customer notified', 'Remarks',
  'Photos', 'Type', 'Generated at (IST)', 'Record status', 'Drive folder', 'PDF', 'Last updated (IST)', 'Visited by'];
const DETAIL_COLS = { pre: PRE_COLS, inst: INST_COLS, post: POST_COLS };
const DETAIL_NUMERIC = {
  pre: ['Seq', 'People served/day', 'Meals per day', 'Waste per day (kg)', 'Distance to kitchen (m)', 'Photos'],
  inst: ['Seq', 'Photos'],
  post: ['Seq', 'Number of bins', 'Weight per bin (kg)', 'Waste per day (kg)', 'Hour meter reading (hrs)', 'Previous reading (hrs)',
    'Hours since last reading', 'Average hrs per day', 'Photos'],
};
const HOUR_SHEET = 'Hour metre readings';
const HOUR_COLS = ['Report no.', 'Customer', 'Plant model', 'Serial number', 'Visit date', 'Meter display', 'Previous meter display',
  'Reading (hrs)', 'Previous reading (hrs)', 'Previous reading date', 'Meter reset', 'Hours since last reading', 'Average hrs per day',
  'Hour metre photo', 'Drive folder', 'Prepared by', 'Record status', 'Logged at (IST)'];
const HOUR_NUMERIC = ['Reading (hrs)', 'Previous reading (hrs)', 'Hours since last reading', 'Average hrs per day'];

const TABS = [   // name, columns, numeric columns (all others are stored as plain text)
  ['Customers', CLIENT_COLS, []], ['Reports', REPORT_COLS, []], ['Staff', STAFF_COLS, []],
  [DETAIL_TAB.pre, PRE_COLS, DETAIL_NUMERIC.pre], [DETAIL_TAB.inst, INST_COLS, DETAIL_NUMERIC.inst], [DETAIL_TAB.post, POST_COLS, DETAIL_NUMERIC.post],
  [HOUR_SHEET, HOUR_COLS, HOUR_NUMERIC], ['Numbers', NUMBER_COLS, ['Seq']], ['Outbox', OUTBOX_COLS, []],
  ['Errors', ERROR_COLS, []], ['Feedback', FEEDBACK_COLS, []],
];
const DATE_COLS = { Customers: ['Created on', 'Approved on', 'Installed on', 'Commissioned on'], Reports: ['Visit date', 'Created at', 'Updated at'] };

// ------------------------------------------------------------------ set-up
/** Run once from the editor after pasting this file: checks the secrets, opens the master register and
 *  copies in any report the old registers have that the master does not (reports made before the switch). */
function setup() {
  secret_('ACCESS_KEY', 16);
  const m = master_();
  Logger.log('Master register: ' + m.ss.getUrl());
  Logger.log('Drive folder: ' + root_().getUrl());
  Logger.log(catchUp());
  Logger.log('Emails left today: ' + MailApp.getRemainingDailyQuota());   // asks for the Send email permission
  Logger.log(installHealthCheck());
}

// ------------------------------------------------------------------ daily health check
/** Makes the daily check run every morning (about 7 am IST). Safe to run again: it never makes a second trigger. */
function installHealthCheck() {
  const handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  const out = [];
  if (handlers.indexOf('dailyHealthCheck') < 0) { ScriptApp.newTrigger('dailyHealthCheck').timeBased().everyDays(1).atHour(7).inTimezone(TZ).create(); out.push('Daily health check set for about 7 am.'); }
  else out.push('Daily health check already set.');
  if (handlers.indexOf('dailyErrorSummary') < 0) { ScriptApp.newTrigger('dailyErrorSummary').timeBased().everyDays(1).atHour(19).inTimezone(TZ).create(); out.push('Failure summary set for about 7 pm.'); }
  else out.push('Failure summary already set.');
  return out.join(' ');
}
/** Tests what saving needs: the master register, the Drive folder (writing a file), Drive space and the email quota.
 *  Emails the admins when something is wrong. If the script's own permission has expired this cannot run at all;
 *  Google then emails the script owner (avrisservice@gmail.com) that the trigger failed. */
function dailyHealthCheck() {
  const bad = [], notes = [];
  const check = function (what, fn) { try { const n = fn(); if (n) notes.push(what + ': ' + n); } catch (e) { bad.push(what + ': ' + (e && e.message || e)); } };
  check('Master register', function () {
    const m = master_();
    ['Customers', 'Reports', 'Numbers'].forEach(function (n) { if (!tab_(m, n).col[n === 'Numbers' ? 'Report no.' : n === 'Customers' ? 'Customer ID' : 'Report number']) throw refuse_(n + ' tab has lost its key column'); });
    return 'opens, ' + tab_(m, 'Reports').rows.length + ' reports';
  });
  check('Drive folder', function () {
    const f = root_().createFile('health-check.txt', 'ok ' + stamp_(new Date()));
    f.setTrashed(true);
    return 'a test file was written';
  });
  check('Drive space', function () {
    const used = DriveApp.getStorageUsed(), lim = DriveApp.getStorageLimit();
    const pct = lim > 0 ? Math.round(used * 100 / lim) : 0;
    if (lim > 0 && pct >= 95) throw new Error('Drive is ' + pct + '% full. Uploads will fail when it is full.');
    return pct + '% used';
  });
  check('Email quota', function () {
    const left = MailApp.getRemainingDailyQuota();
    if (left < 10) throw new Error('only ' + left + ' emails left today');
    return left + ' emails left today';
  });
  const props = PropertiesService.getScriptProperties();
  props.setProperty('HEALTH_LAST', stamp_(new Date()) + ' ' + (bad.length ? 'PROBLEM: ' + bad.join('; ') : 'ok'));
  if (bad.length) {
    logError_('health check', 'dailyHealthCheck', '', '', bad.join('; '), 'script', 'emailed (daily check)');
    const to = adminEmails_().join(',');
    try {
      MailApp.sendEmail({ to: to, subject: 'AVRIS visit report app: problem found by the daily check', name: EMAIL_FROM_NAME,
        body: 'The daily check of the AVRIS visit report script found a problem. Reports may not reach the register until it is fixed.\n\n' +
          bad.map(function (b) { return '- ' + b; }).join('\n') + '\n\nWorking:\n' + notes.map(function (b) { return '- ' + b; }).join('\n') +
          '\n\nWhat to do: open the script as avrisservice@gmail.com and run setup once (it asks for permission again if it has expired). ' +
          'For a full Drive, empty the trash or free space. For the email quota, wait until tomorrow. Reports wait on the phones and upload once this is fixed.' });
    } catch (e) { /* the quota itself may be the problem: it is in the Errors tab */ }
  }
  return bad.length ? 'PROBLEM: ' + bad.join('; ') : 'ok: ' + notes.join('; ');
}

/** Copies every report from the three earlier registers that is not yet in the master. Safe to run again. */
function catchUp() {
  return withLock_(function () {
    const m = master_();
    const props = PropertiesService.getScriptProperties();
    const have = {};
    tab_(m, 'Numbers').rows.forEach(function (r) { have[String(r['Report no.'])] = true; });
    const haveRep = {};
    tab_(m, 'Reports').rows.forEach(function (r) { haveRep[String(r['Report number'])] = true; });
    let added = 0;
    KINDS.forEach(function (k) {
      const id = props.getProperty(OLD_SHEET_PROP[k]);
      if (!id) return;
      let old;
      try { old = SpreadsheetApp.openById(id); } catch (e) { return; }
      const nums = readTab_(old.getSheetByName('Numbers'));
      const reps = readTab_(old.getSheetByName('Reports'));
      const hours = readTab_(old.getSheetByName(HOUR_SHEET));
      nums.forEach(function (n) {
        const no = String(n['Report no.'] || '');
        if (!no || have[no]) return;
        appendObj_(tab_(m, 'Numbers'), n);
        have[no] = true;
      });
      reps.forEach(function (r) {
        const no = String(r['Report no.'] || '');
        if (!no || haveRep[no]) return;
        upsertObj_(tab_(m, DETAIL_TAB[k]), 'Report no.', no, r);
        const h = hours.filter(function (x) { return String(x['Report no.']) === no; })[0];
        if (h) upsertObj_(tab_(m, HOUR_SHEET), 'Report no.', no, h);
        const num = nums.filter(function (x) { return String(x['Report no.']) === no; })[0] || {};
        reportRow_(m, k, no, r, { draft: num['Draft id'], generated: !!r['Generated at (IST)'], void: r['Record status'] === 'Void',
          folderId: num['Folder id'], folderUrl: num['Folder link'] || r['Drive folder'] });
        haveRep[no] = true;
        added++;
      });
    });
    return 'Caught up: ' + added + ' report(s) copied from the earlier registers.';
  });
}

function doGet() {
  return json_({ ok: true, service: 'AVRIS Visit Report register', protocol: PROTOCOL });
}

let REQ_ = {};   // the request being answered: who, which report, which app version (for the Errors tab)
function doPost(e) {
  let req = {};
  REQ_ = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    REQ_ = { op: String(req.op || ''), by: clean_(req.by, 60), number: String(req.number || ''), client: String(req.client_id || ''),
      submission: String(req.submission || req.draft || ''), version: clean_(req.app_version, 40), device: String(req.device || '').slice(0, 200) };
    if (!same_(String(req.key || ''), secret_('ACCESS_KEY', 16))) throw refuse_('Wrong access key.');
    switch (req.op) {
      case 'ping': return json_(opPing_());
      case 'issue': return json_(opIssue_(req));
      case 'begin': return json_(opBegin_(req));
      case 'files': return json_(opFiles_(req));
      case 'row': return json_(opRow_(req));
      case 'email': return json_(opEmail_(req));
      case 'notify': return json_(opNotify_(req));
      case 'admin': return json_(opAdmin_(req));
      case 'admin_list': return json_(opAdminList_(req));
      case 'set_test': return json_(opSetTest_(req));
      case 'suggest_name': return json_(opSuggestName_(req));
      case 'names': return json_(opNames_(req));
      case 'clients': return json_(opClients_(req));
      case 'client_new': return json_(opClientNew_(req));
      case 'client_approve': return json_(opClientApprove_(req));
      case 'client_merge': return json_(opClientMerge_(req));
      case 'client_update': return json_(opClientUpdate_(req));
      case 'staff_save': return json_(opStaffSave_(req));
      case 'log': return json_(opLog_(req));
      case 'feedback': return json_(opFeedback_(req));
      case 'feedback_list': return json_(opFeedbackList_(req));
      case 'feedback_set': return json_(opFeedbackSet_(req));
      default: throw refuse_('Unknown request.');
    }
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/^Wrong (access key|master password)/.test(msg)) { /* not logged: it would fill the tab */ }
    else if (err && err.refused) logError_('script', req.op, req.number, req.client_id, msg, req.by, 'not alerted (request refused)');
    else if (!(err && err._logged)) failure_(String(req.op || 'request'), err);
    return json_({ ok: false, error: msg });
  }
}

// ------------------------------------------------------------------ operations
function opPing_() {
  const m = master_();
  const fy = fyLabel_(new Date());
  let mail = '';
  try { mail = 'ok, ' + MailApp.getRemainingDailyQuota() + ' left today'; } catch (e) { mail = 'no permission: ' + e.message; }
  const url = m.ss.getUrl();
  return { ok: true, protocol: PROTOCOL, folder_url: root_().getUrl(), sheet_url: url, sheet_urls: { pre: url, inst: url, post: url },
    fy: fy, last_issued: lastSeq_(m, fy, 'pre'), last_issued_post: lastSeq_(m, fy, 'post'), last_issued_inst: lastSeq_(m, fy, 'inst'),
    test: testState_(), installers: namesGet_('INSTALLERS', DEFAULT_INSTALLERS),
    hour_sheet_url: url + '#gid=' + m.ss.getSheetByName(HOUR_SHEET).getSheetId(),
    email_domains: ALLOW_ANY_RECIPIENT ? [] : EMAIL_DOMAINS, email: mail };
}

/** Issues the next number. Safe to repeat for the same draft id: the same number comes back. */
function opIssue_(req) {
  const draft = String(req.draft || '');
  if (!/^[a-f0-9]{8,64}$/.test(draft)) throw refuse_('Bad report id.');
  const kind = kindOfType_(req.type);
  return withLock_(function () {
    const m = master_();
    const nt = tab_(m, 'Numbers');
    const hit = nt.rows.filter(function (r) { return String(r['Draft id']) === draft; })[0];
    if (hit) return { ok: true, number: String(hit['Report no.']), seq: Number(hit['Seq']), fy: String(hit['FY']), existing: true };
    const fy = fyLabel_(new Date());
    const props = PropertiesService.getScriptProperties();
    const ckey = COUNTER[kind] + fy;
    const seq = Math.max(lastSeq_(m, fy, kind), Number(props.getProperty(ckey) || 0)) + 1;
    const number = PREFIX[kind] + pad_(seq, 3) + '/' + fy;
    appendObj_(nt, { 'Report no.': number, 'Seq': seq, 'FY': fy, 'Draft id': draft, 'Issued at (IST)': stamp_(new Date()), 'Issued by': clean_(req.by, 60) });
    props.setProperty(ckey, String(seq));
    const cid = req.client_id ? resolveClient_(m, req.client_id) : '';
    reportRow_(m, kind, number, { 'Prepared by': clean_(req.by, 60) }, { draft: draft, clientId: cid, status: 'Draft' });
    return { ok: true, number: number, seq: seq, fy: fy, existing: false, client_id: cid };
  });
}

/** Makes (or finds) the report's Drive folder, names it, and clears its Photos folder ready for a fresh upload. */
function opBegin_(req) {
  return withLock_(function () {
    const m = master_();
    const nt = tab_(m, 'Numbers');
    const hit = numberRow_(nt, req.number);
    const kind = kindOf_(req.number);
    const want = (kind === 'post' ? 'PI ' : kind === 'inst' ? 'IR ' : '') + pad_(Number(hit['Seq']), 3) + ' - ' + (clean_(req.customer, 60) || 'Untitled');
    let folder = null;
    const fid = String(hit['Folder id'] || '');
    if (fid) { try { folder = DriveApp.getFolderById(fid); } catch (e) { folder = null; } }
    if (folder && folder.isTrashed()) folder = null;
    if (!folder) {
      folder = guard_('make the report folder in Drive', function () { return childFolder_(childFolder_(root_(), String(hit['FY'])), want); });
      setCells_(nt, hit._row, { 'Folder id': folder.getId(), 'Folder link': folder.getUrl() });
    } else if (folder.getName() !== want) {
      guard_('rename the report folder in Drive', function () { folder.setName(want); });
    }
    // Photos not in this upload are removed. Older apps send no list: then every photo is removed and sent again.
    const keep = Array.isArray(req.keep) ? req.keep.map(fileName_) : null;
    guard_('clear old photos in Drive', function () {
      const photos = childFolder_(folder, 'Photos');
      const old = photos.getFiles();
      while (old.hasNext()) { const f = old.next(); if (!keep || keep.indexOf(f.getName()) < 0) f.setTrashed(true); }
    });
    return { ok: true, folder_url: folder.getUrl() };
  });
}

/** Saves a batch of files. Each item: { sub: '' | 'Photos', name, mime, b64 }. A file with the same name is replaced. */
function opFiles_(req) {
  const m = master_();
  const hit = numberRow_(tab_(m, 'Numbers'), req.number);
  if (req.submission && String(req.submission).replace(/-/g, '') !== String(hit['Draft id'])) throw refuse_('This file belongs to another report (Submission ID does not match).');
  const fid = String(hit['Folder id'] || '');
  if (!fid) throw refuse_('The report folder does not exist yet.');
  const folder = DriveApp.getFolderById(fid);
  const saved = [];
  (req.items || []).forEach(function (it) {
    const name = fileName_(it.name);
    const target = it.sub === 'Photos' ? childFolder_(folder, 'Photos') : folder;
    guard_('save ' + (it.sub === 'Photos' ? 'a photo' : 'a report file') + ' to Drive (' + name + ')', function () {
      const old = target.getFilesByName(name);
      while (old.hasNext()) old.next().setTrashed(true);
      const blob = Utilities.newBlob(Utilities.base64Decode(String(it.b64 || '')), String(it.mime || 'application/octet-stream'), name);
      saved.push({ name: name, url: target.createFile(blob).getUrl() });
    });
  });
  return { ok: true, saved: saved };
}

/** Adds or updates a report: its detail row, its Reports row (with the client), and the hour metre row. */
function opRow_(req) {
  return withLock_(function () {
    const m = master_();
    const kind = kindOf_(req.number);
    const hit = numberRow_(tab_(m, 'Numbers'), req.number);
    const folderUrl = String(hit['Folder link'] || ''), fid = String(hit['Folder id'] || '');
    const links = folderLinks_(fid);
    const dt = tab_(m, DETAIL_TAB[kind]);
    const prev = dt.rows.filter(function (r) { return String(r['Report no.']) === String(req.number); })[0] || {};
    const now = stamp_(new Date());
    const src = req.row || {};
    const row = {};
    Object.keys(src).forEach(function (c) { if (src[c] !== undefined && src[c] !== null) row[c] = src[c]; });
    row['Report no.'] = req.number; row['Seq'] = hit['Seq']; row['FY'] = hit['FY'];
    row['Generated at (IST)'] = (prev['Generated at (IST)'] && String(prev['Generated at (IST)'])) || (req.generated ? now : '');
    row['Record status'] = req.void ? 'Void' : 'Active';
    row['Drive folder'] = folderUrl; row['PDF'] = links.pdf; row['Last updated (IST)'] = now;
    const r = upsertObj_(dt, 'Report no.', req.number, row);
    const cid = reportRow_(m, kind, req.number, row, { draft: hit['Draft id'], clientId: req.client_id, generated: req.generated, void: req.void,
      folderId: fid, folderUrl: folderUrl, links: links });
    if (req.hour) {
      const h = {};
      Object.keys(req.hour).forEach(function (c) { h[c] = req.hour[c]; });
      h['Report no.'] = req.number; h['Hour metre photo'] = links.meter; h['Drive folder'] = folderUrl;
      h['Record status'] = req.void ? 'Void' : 'Active'; h['Logged at (IST)'] = now;
      upsertObj_(tab_(m, HOUR_SHEET), 'Report no.', req.number, h);
    }
    return { ok: true, sheet_url: m.ss.getUrl(), row: r, client_id: cid };
  });
}

/** Emails the report (PDF and Word attached). Subject and body are built by the app. */
/** A repeat of an email already sent (same Send ID, after an answer was lost) is not sent again. */
function alreadySent_(req) {
  const id = String(req.send_id || '');
  if (!id) return null;
  const hit = tab_(master_(), 'Outbox').rows.filter(function (r) { return String(r['Send ID']) === id && r['Status'] === 'Sent'; })[0];
  return hit ? { ok: true, repeat: true, sent_to: String(hit['To']).split(/,\s*/), cc: String(hit['Cc']).split(/,\s*/).filter(String), remaining: MailApp.getRemainingDailyQuota() } : null;
}

function opEmail_(req) {
  const again = alreadySent_(req);
  if (again) return again;
  const to = recipients_(req.to, true);
  if (!to.length) throw refuse_('Add at least one email address.');
  if (to.length > 20) throw refuse_('Send to 20 people or fewer at a time.');
  const subject = clean_(req.subject, 200) || 'AVRIS site visit report';
  const blobs = blobs_(req.attachments, 'application/octet-stream', 'The attachments are larger than 20 MB, which Gmail cannot send. Use the Drive folder link instead.');
  const left = MailApp.getRemainingDailyQuota();
  if (left < to.length) throw refuse_('The daily email limit of this Google account has been reached. Try again tomorrow.');
  const cc = ccList_(req.cc, to);
  guard_('send the report email', function () {
    MailApp.sendEmail({ to: to.join(','), cc: cc.join(','), subject: subject, body: String(req.text || ''), htmlBody: String(req.html || ''),
      attachments: blobs, name: EMAIL_FROM_NAME, replyTo: clean_(req.reply_to, 120).indexOf('@') > 0 ? String(req.reply_to).trim() : undefined });
  });
  logOutbox_(req, to, cc, subject, blobs);
  return { ok: true, sent_to: to, cc: cc, remaining: left - to.length };
}

/** Emails the approval notice (customer copy attached) to the customer and anyone else in Sent to. */
function opNotify_(req) {
  const again = alreadySent_(req);
  if (again) return again;
  const list = recipients_(Array.isArray(req.to) ? req.to : String(req.to || '').split(/[,;\s]+/), false);
  if (!list.length) throw refuse_('No email address to send to.');
  if (list.length > 15) throw refuse_('Too many addresses.');
  const subject = clean_(req.subject, 200) || 'AVRIS visit report approved';
  const blobs = blobs_(req.attachments, 'application/pdf', 'The report is larger than 20 MB, which Gmail cannot send.');
  const left = MailApp.getRemainingDailyQuota();
  if (left < 1) throw refuse_('The daily email limit of this Google account has been reached. Try again tomorrow.');
  const cc = ccList_(req.cc, list);
  guard_('send the customer email', function () {
    MailApp.sendEmail({ to: list.join(','), cc: cc.join(','), subject: subject, body: String(req.text || ''), htmlBody: String(req.html || ''), attachments: blobs, name: EMAIL_FROM_NAME });
  });
  logOutbox_(req, list, cc, 'Customer approval: ' + subject, blobs);
  return { ok: true, sent_to: list, cc: cc, remaining: left - 1 };
}

// ------------------------------------------------------------------ clients
/** The client list for the app (cached on the phone for offline search), with every report's summary and the
 *  fields a new report can be pre-filled from. Merged clients are included with their pointer. */
function opClients_(req) {
  const m = master_();
  const fmtD = function (v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'dd/MM/yyyy') : String(v || ''); };
  const clients = tab_(m, 'Customers').rows.filter(function (c) { return c['Customer ID']; }).map(function (c) {
    return { id: String(c['Customer ID']), status: String(c['Status'] || ''), name: String(c['Customer name'] || ''), site: String(c['Site name'] || ''),
      address: String(c['Address'] || ''), city: String(c['City'] || ''), contact: String(c['Contact person'] || ''),
      designation: String(c['Designation'] || ''), mobile: String(c['Mobile'] || ''), email: String(c['Email'] || ''),
      size: String(c['CHUGG size'] || ''), installed: fmtD(c['Installed on']), commissioned: fmtD(c['Commissioned on']),
      serial: String(c['Plant serial no.'] || ''), merged_into: String(c['Merged into'] || ''), notes: String(c['Notes'] || ''),
      created_by: String(c['Created by'] || ''), created_on: fmtD(c['Created on']), approved_by: String(c['Approved by'] || ''), approved_on: fmtD(c['Approved on']) };
  });
  const det = {};
  KINDS.forEach(function (k) { tab_(m, DETAIL_TAB[k]).rows.forEach(function (r) { det[String(r['Report no.'])] = r; }); });
  const hours = {};
  tab_(m, HOUR_SHEET).rows.forEach(function (r) { hours[String(r['Report no.'])] = r; });
  const reports = tab_(m, 'Reports').rows.filter(function (r) { return r['Report number'] && r['Customer ID'] && r['Status'] !== 'Draft'; }).map(function (r) {
    const no = String(r['Report number']), d = det[no] || {}, h = hours[no] || {};
    const o = { no: no, client: String(r['Customer ID']), type: String(r['Report type']), visit: fmtD(r['Visit date']), status: String(r['Status']),
      by: String(r['Visited by'] || r['Prepared by'] || ''), pdf: String(r['PDF link'] || ''), word: String(r['Word link'] || ''), folder: String(r['Drive folder'] || '') };
    const f = {};
    if (o.type === 'S.A') { f.site_type = d['Site type']; f.served = d['People served/day']; f.plant = d['Recommended plant']; f.waste = d['Waste per day (kg)']; }
    if (o.type === 'INST') { f.plant_no = d['Plant number']; f.size = d['Plant description']; f.installed = fmtD(d['Installation date']); f.unloaded = fmtD(d['Unloaded at site on']); }
    if (o.type === 'P.I') { f.model = d['Plant model']; f.serial = d['Serial number']; f.installed = fmtD(d['Installed on']); f.commissioned = fmtD(d['Commissioned on']);
      f.meter = String(h['Meter display'] || ''); }
    Object.keys(f).forEach(function (k) { f[k] = String(f[k] === undefined || f[k] === null ? '' : f[k]); if (!f[k]) delete f[k]; });
    o.fill = f;
    return o;
  });
  return { ok: true, clients: clients, reports: reports, staff: staffList_(m), at: new Date().toISOString() };
}

// ------------------------------------------------------------------ staff
const STAFF_ROLES = ['Technician', 'Report writer', 'Both'];
function staffList_(m) {
  return tab_(m, 'Staff').rows.filter(function (r) { return String(r['Name'] || '').trim(); }).map(function (r) {
    return { name: String(r['Name']).trim(), role: String(r['Role'] || ''), mobile: String(r['Mobile'] || ''), email: String(r['Email'] || ''),
      active: String(r['Active'] || 'Yes') !== 'No' };
  });
}
/** Master only: add a person to Staff, or change one (found by their current name). Nobody is deleted: set Active to No. */
function opStaffSave_(req) {
  adminOk_(req);
  const p = req.person || {};
  const name = clean_(p.name, 60);
  if (!name) throw refuse_('Type the name.');
  const role = String(p.role || '');
  if (role && STAFF_ROLES.indexOf(role) < 0) throw refuse_('Role must be Technician, Report writer or Both.');
  const email = String(p.email || '').trim().toLowerCase();
  if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(email)) throw refuse_('"' + email + '" is not an email address.');
  return withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Staff');
    const key = function (s) { return String(s || '').trim().toLowerCase(); };
    const orig = String(req.original || '').trim();
    const hit = orig ? t.rows.filter(function (r) { return key(r['Name']) === key(orig); })[0] : null;
    if (orig && !hit) throw refuse_('There is no ' + orig + ' in Staff.');
    if (t.rows.some(function (r) { return key(r['Name']) === key(name) && r !== hit; })) throw refuse_(name + ' is already in Staff.');
    const row = { 'Name': name, 'Role': role, 'Mobile': mobile_(p.mobile), 'Email': email, 'Active': p.active === false || p.active === 'No' ? 'No' : 'Yes' };
    if (hit) setCells_(t, hit._row, row); else appendObj_(t, row);
    return { ok: true, staff: staffList_(m) };
  });
}

const CLIENT_FIELDS = { name: 'Customer name', site: 'Site name', address: 'Address', city: 'City', contact: 'Contact person', designation: 'Designation',
  mobile: 'Mobile', email: 'Email', size: 'CHUGG size', installed: 'Installed on', commissioned: 'Commissioned on', serial: 'Plant serial no.', notes: 'Notes' };
/** Client fields from the app, cleaned. Only the keys present are returned (so an edit changes only what was sent). */
function clientFields_(c) {
  const out = {};
  Object.keys(CLIENT_FIELDS).forEach(function (k) {
    if (c[k] === undefined || c[k] === null) return;
    let v = String(c[k]).trim();
    if (k === 'mobile') v = mobile_(v);
    else if (k === 'email') v = v.toLowerCase().slice(0, 120);
    else if (k === 'address' || k === 'notes') v = v.replace(/\s*\n\s*/g, ', ').slice(0, 500);
    else if (k === 'installed' || k === 'commissioned') { if (v && !date_(v)) throw refuse_('Type dates as dd/mm/yyyy.'); }
    else v = clean_(v, 120);
    if (k === 'email' && v && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(v)) throw refuse_('"' + v + '" is not an email address.');
    out[CLIENT_FIELDS[k]] = v;
  });
  return out;
}

/** Adds a client. Employees make Provisional clients (and Bharath gets an email to approve them); the master
 *  login (password sent) adds Active clients directly. Safe to repeat: the app sends a ref, and the same ref
 *  always returns the same client ID, so a retry after a lost answer never makes a duplicate. */
function opClientNew_(req) {
  const admin = !!req.password;
  if (admin) adminOk_(req);
  const c = req.client || {};
  const fields = clientFields_(c);
  if (!fields['Customer name']) throw refuse_('Type the customer name.');
  const ref = String(req.ref || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  const made = withLock_(function () {
    const props = PropertiesService.getScriptProperties();
    if (ref && props.getProperty('CLIENT_REF:' + ref)) return { id: props.getProperty('CLIENT_REF:' + ref), again: true };
    const m = master_();
    const id = newClient_(m, fields, admin ? 'Bharath V' : (clean_(req.by, 60) || 'App'));
    if (admin) setCells_(tab_(m, 'Customers'), clientRow_(tab_(m, 'Customers'), id)._row, { 'Status': 'Active', 'Approved by': 'Bharath V', 'Approved on': today_() });
    if (ref) props.setProperty('CLIENT_REF:' + ref, id);
    return { id: id, again: false, row: clientRow_(tab_(m, 'Customers'), id)._row };
  });
  if (!admin && !made.again) notifyAdmin_(made.id, made.row, fields, req.by, req.report_type);
  return { ok: true, client_id: made.id, status: admin ? 'Active' : 'Provisional' };
}

/** Emails Bharath that a provisional client was added, with links to approve it. A mail failure never fails the request. */
function notifyAdmin_(id, row, f, by, rtype) {
  try {
    const props = PropertiesService.getScriptProperties();
    const to = adminEmails_().join(',');
    const m = master_();
    const sheetLink = m.ss.getUrl() + '#gid=' + m.ss.getSheetByName('Customers').getSheetId() + '&range=A' + row;
    const app = props.getProperty('APP_URL');
    const appLink = app ? app.replace(/#.*$/, '') + '#/admin/clients/' + id : '';
    const lines = [['Customer ID', id], ['Customer name', f['Customer name']], ['Site', f['Site name']], ['Address', f['Address']], ['City', f['City']],
      ['Contact', [f['Contact person'], f['Designation']].filter(String).join(', ')], ['Mobile', f['Mobile']], ['Email', f['Email']],
      ['CHUGG size', f['CHUGG size']], ['Added by', clean_(by, 60)], ['For report', rtype || '']].filter(function (x) { return x[1]; });
    const esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
    const text = 'A new customer was added in the visit report app and needs your approval.\n\n' +
      lines.map(function (x) { return x[0] + ': ' + x[1]; }).join('\n') +
      '\n\n' + (appLink ? 'Approve, edit or merge it in the app: ' + appLink + '\n' : 'Approve, edit or merge it in the app: Master login, Customers.\n') +
      'The row in the master register: ' + sheetLink + '\n';
    const html = '<p>A new customer was added in the visit report app and needs your approval.</p><table cellpadding="4" style="border-collapse:collapse">' +
      lines.map(function (x) { return '<tr><td style="color:#555">' + esc(x[0]) + '</td><td><b>' + esc(x[1]) + '</b></td></tr>'; }).join('') + '</table>' +
      (appLink ? '<p><a href="' + esc(appLink) + '">Approve, edit or merge it in the app</a></p>' : '<p>Approve, edit or merge it in the app: Master login, Customers.</p>') +
      '<p><a href="' + esc(sheetLink) + '">Open the row in the master register</a></p>';
    MailApp.sendEmail({ to: to, subject: 'New customer to approve: ' + id + ' ' + f['Customer name'], body: text, htmlBody: html, name: EMAIL_FROM_NAME });
  } catch (e) { failure_('email Bharath about a new customer', e, { client: id, by: by }); }
}

/** Master only: change any client's details. The Client ID and status are not changed here. */
function opClientUpdate_(req) {
  adminOk_(req);
  const fields = clientFields_(req.client || {});
  if (fields['Customer name'] === '') throw refuse_('The customer name cannot be empty.');
  return withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Customers');
    const c = clientRow_(t, req.client_id);
    setCells_(t, c._row, fields);
    return { ok: true };
  });
}

function opClientApprove_(req) {
  adminOk_(req);
  return withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Customers');
    const c = clientRow_(t, req.client_id);
    if (c['Status'] === 'Merged') throw refuse_(c['Customer ID'] + ' was merged into ' + c['Merged into'] + '.');
    setCells_(t, c._row, { 'Status': 'Active', 'Approved by': 'Bharath V', 'Approved on': today_() });
    return { ok: true };
  });
}

/** Merges one client into another. The merged client keeps its ID, gets Status Merged and a pointer to the survivor;
 *  clients already merged into it are re-pointed, so a pointer never leads to another merged client. */
function opClientMerge_(req) {
  adminOk_(req);
  return withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Customers');
    const from = clientRow_(t, req.from), into = clientRow_(t, resolveClient_(m, req.into));
    if (from['Customer ID'] === into['Customer ID']) throw refuse_('A customer cannot be merged into itself.');
    const note = [String(from['Notes'] || ''), 'Merged into ' + into['Customer ID'] + ' on ' + stamp_(new Date())].filter(String).join('. ');
    setCells_(t, from._row, { 'Status': 'Merged', 'Merged into': into['Customer ID'], 'Notes': note });
    t.rows.forEach(function (c) { if (String(c['Merged into']) === from['Customer ID']) setCells_(t, c._row, { 'Merged into': into['Customer ID'] }); });
    return { ok: true, into: into['Customer ID'] };
  });
}

/** Issues the next client ID under the caller's lock. The high-water mark is kept in a script property as well as
 *  read from the sheet, so a deleted row never frees its ID. */
function newClient_(m, fields, by) {
  const t = tab_(m, 'Customers');
  const props = PropertiesService.getScriptProperties();
  let max = Number(props.getProperty('CLIENT_SEQ') || 0);
  t.rows.forEach(function (c) { const n = /^AVC-(\d+)$/.exec(String(c['Customer ID'])); if (n) max = Math.max(max, Number(n[1])); });
  const id = 'AVC-' + pad_(max + 1, 4);
  props.setProperty('CLIENT_SEQ', String(max + 1));
  const row = {};
  Object.keys(fields).forEach(function (k) { row[k] = fields[k]; });
  row['Customer ID'] = id; row['Status'] = 'Provisional'; row['Created by'] = by; row['Created on'] = today_();
  appendObj_(t, row);
  return id;
}

/** A client ID as given, or its survivor when it was merged. Throws when the ID does not exist. */
function resolveClient_(m, id) {
  const t = tab_(m, 'Customers');
  let c = clientRow_(t, id);
  for (let i = 0; i < 10 && c['Status'] === 'Merged' && c['Merged into']; i++) c = clientRow_(t, c['Merged into']);
  return String(c['Customer ID']);
}

/** Finds the client of a report the app sent without a client ID: same name AND same mobile number.
 *  Names are compared without case, spaces or punctuation, against "Client name" and "Client name Site name".
 *  When nothing matches on both, a new Provisional client is made for the master login to check. */
function matchClient_(m, kind, no, row, by) {
  const name = norm_(row['Customer']);
  const mob = mobile_(row['Customer mobile'] || row['Phone']);
  if (!name) return '';
  const t = tab_(m, 'Customers');
  const hits = t.rows.filter(function (c) {
    if (c['Status'] === 'Merged') return false;
    const names = [norm_(c['Customer name']), norm_(String(c['Customer name']) + ' ' + String(c['Site name'] || ''))];
    return names.indexOf(name) >= 0 && mob && mobile_(c['Mobile']) === mob;
  });
  if (hits.length === 1) return String(hits[0]['Customer ID']);
  const contact = String(row['Approved by (customer)'] || row['Contact'] || '');
  return newClient_(m, {
    'Customer name': clean_(row['Customer'], 120), 'Address': String(row['Address'] || '').slice(0, 400),
    'Contact person': contact.split(/[,(]/)[0].trim(), 'Designation': ((/,\s*(.+)$/.exec(contact) || /\(([^)]+)\)/.exec(contact) || [])[1] || '').trim(),
    'Mobile': mob, 'Email': String(row['Customer email'] || row['Email'] || '').toLowerCase(),
    'CHUGG size': String(row['Recommended plant'] || row['Plant model'] || row['Plant description'] || ''),
    'Notes': 'Made automatically from report ' + no + (hits.length > 1 ? ' (' + hits.length + ' customers matched; check for duplicates)' : ' (no customer matched on name and mobile)'),
  }, clean_(by, 60) || 'App');
}

/** Adds or updates the Reports row of one report. Returns its client ID. */
function reportRow_(m, kind, no, row, o) {
  const t = tab_(m, 'Reports');
  const prev = t.rows.filter(function (r) { return String(r['Report number']) === String(no); })[0] || {};
  let cid = String(prev['Customer ID'] || '');
  if (o.clientId) cid = resolveClient_(m, o.clientId);
  if (!cid && (row['Customer'])) cid = matchClient_(m, kind, no, row, row['Prepared by']);
  const sent = notified_(row['Customer notified']);
  const links = o.links || folderLinks_(o.folderId);
  const status = o.void ? 'Void' : o.generated ? 'Completed' : (o.status || prev['Status'] || 'Draft');
  const out = {
    'Submission ID': prev['Submission ID'] || uuid_(o.draft), 'Customer ID': cid, 'Report type': TYPE_CODE[kind], 'Report number': no,
    'Status': status, 'Updated at': new Date(),
  };
  if (row['Visit date']) out['Visit date'] = date_(row['Visit date']);
  if (row['Prepared by']) out['Prepared by'] = row['Prepared by'];
  const vby = row['Visited by'] || (kind === 'inst' ? row['Installed by'] : row['Prepared by']);
  if (vby) out['Visited by'] = vby;
  if (links.pdf) out['PDF link'] = links.pdf;
  if (links.word) out['Word link'] = links.word;
  if (links.json) out['Data JSON link'] = links.json;
  if (o.folderUrl) out['Drive folder'] = o.folderUrl;
  if (row['Customer notified'] !== undefined) { out['Email status'] = sent.email; out['WhatsApp status'] = sent.whatsapp; }
  if (row['WhatsApp status']) out['WhatsApp status'] = String(row['WhatsApp status']);
  if (!prev['Created at']) out['Created at'] = row['Generated at (IST)'] ? date_(row['Generated at (IST)']) : new Date();
  upsertObj_(t, 'Report number', no, out);
  if (cid && o.generated) fillBlanks_(m, cid, row);
  return cid;
}

/** Fills empty contact fields of a client from a report. Never overwrites what is already there. */
function fillBlanks_(m, cid, row) {
  const t = tab_(m, 'Customers');
  const c = clientRow_(t, cid);
  const contact = String(row['Approved by (customer)'] || '');
  const want = { 'Contact person': contact.split(',')[0].trim(), 'Designation': (contact.split(',')[1] || '').trim(),
    'Mobile': mobile_(row['Customer mobile']), 'Email': String(row['Customer email'] || '').toLowerCase(),
    'CHUGG size': String(row['Recommended plant'] || row['Plant model'] || row['Plant description'] || '') };
  const set = {};
  Object.keys(want).forEach(function (k) { if (want[k] && !String(c[k] || '').trim()) set[k] = want[k]; });
  if (Object.keys(set).length) setCells_(t, c._row, set);
}

// ------------------------------------------------------------------ master login
function adminOk_(req) {
  const pw = secret_('ADMIN_PASSWORD', 8);
  if (!same_(String(req.password || ''), pw)) {
    Utilities.sleep(1200);   // slows down guessing
    throw refuse_('Wrong master password.');
  }
}
function opAdmin_(req) {
  adminOk_(req);
  const m = master_();
  const url = m.ss.getUrl();
  return { ok: true, sheet_url: url, sheet_urls: { pre: url, inst: url, post: url }, folder_url: root_().getUrl(),
    hour_sheet_url: url + '#gid=' + m.ss.getSheetByName(HOUR_SHEET).getSheetId() };
}

/** Every report (from the three detail tabs, with its client ID), newest first, for the app's admin screen. */
function opAdminList_(req) {
  adminOk_(req);
  const m = master_();
  const cidOf = {};
  tab_(m, 'Reports').rows.forEach(function (r) { cidOf[String(r['Report number'])] = String(r['Customer ID'] || ''); });
  let rows = [];
  KINDS.forEach(function (k) {
    const sh = m.ss.getSheetByName(DETAIL_TAB[k]);
    const vals = sh.getDataRange().getDisplayValues();
    const head = (vals[0] || []).map(function (x) { return String(x).trim(); });
    vals.slice(1).forEach(function (r, n) {
      if (!String(r[0] || '').trim()) return;
      const o = {};
      head.forEach(function (c, i) { if (c) o[c] = r[i]; });
      if (!o['Type']) o['Type'] = KIND_LABEL[k];
      o['Customer ID'] = cidOf[o['Report no.']] || '';
      o._t = when_(o['Last updated (IST)']) || when_(o['Generated at (IST)']); o._n = n;
      rows.push(o);
    });
  });
  rows.sort(function (a, b) { return (b._t - a._t) || (b._n - a._n); });
  rows = rows.slice(0, 2000).map(function (o) { delete o._t; delete o._n; return o; });
  const url = m.ss.getUrl();
  return { ok: true, columns: PRE_COLS, rows: rows, sheet_url: url, sheet_urls: { pre: url, inst: url, post: url } };
}

/** Installer names: the tap buttons every device shows on the installation report. */
const DEFAULT_INSTALLERS = ['Deepak Marimuthu', 'Deepak Kumar T', 'Gonesh', 'Devendran', 'Nor Bahadur'];
function namesGet_(key, dflt) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) return dflt ? dflt.slice() : [];
  try { return JSON.parse(v); } catch (e) { return dflt ? dflt.slice() : []; }
}
function namesSet_(key, list) { PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(list)); }
const nameKey_ = function (s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); };
function opSuggestName_(req) {
  const name = clean_(req.name, 60);
  if (!name) throw refuse_('No name.');
  return withLock_(function () {
    const have = namesGet_('INSTALLERS', DEFAULT_INSTALLERS).map(nameKey_);
    const sug = namesGet_('NAME_SUGGESTIONS');
    if (have.indexOf(nameKey_(name)) < 0 && !sug.some(function (x) { return nameKey_(x.name) === nameKey_(name); })) {
      sug.push({ name: name, by: clean_(req.by, 60), at: stamp_(new Date()) });
      namesSet_('NAME_SUGGESTIONS', sug.slice(-200));
    }
    return { ok: true };
  });
}
function opNames_(req) {
  adminOk_(req);
  return withLock_(function () {
    let list = namesGet_('INSTALLERS', DEFAULT_INSTALLERS), sug = namesGet_('NAME_SUGGESTIONS');
    const drop = function (n) { sug = sug.filter(function (x) { return nameKey_(x.name) !== nameKey_(n); }); };
    if (req.add) { const n = clean_(req.add, 60); if (n && list.map(nameKey_).indexOf(nameKey_(n)) < 0) list.push(n); drop(n); }
    if (req.remove) list = list.filter(function (x) { return nameKey_(x) !== nameKey_(req.remove); });
    if (req.dismiss) drop(req.dismiss);
    if (req.add || req.remove || req.dismiss) { namesSet_('INSTALLERS', list); namesSet_('NAME_SUGGESTIONS', sug); }
    return { ok: true, installers: list, suggestions: sug };
  });
}
function testState_() {
  const p = PropertiesService.getScriptProperties();
  return { on: p.getProperty('TEST_MODE') !== '0', mobile: p.getProperty('TEST_MOBILE') || '', email: p.getProperty('TEST_EMAIL') || '',
    by: p.getProperty('TEST_BY') || '', at: p.getProperty('TEST_AT') || '' };
}
function opSetTest_(req) {
  adminOk_(req);
  const p = PropertiesService.getScriptProperties();
  p.setProperty('TEST_MODE', req.on ? '1' : '0');
  if (req.mobile !== undefined) p.setProperty('TEST_MOBILE', String(req.mobile || '').replace(/\D/g, '').slice(-10));
  if (req.email !== undefined) p.setProperty('TEST_EMAIL', clean_(String(req.email || '').toLowerCase(), 120));
  p.setProperty('TEST_BY', 'Bharath V'); p.setProperty('TEST_AT', stamp_(new Date()));
  return { ok: true, test: testState_() };
}

// ------------------------------------------------------------------ sheet access by header name
let MASTER_ = null;
/** The master spreadsheet; every tab is checked and any missing column is added at the end (rows never shift). */
function master_() {
  if (MASTER_) return MASTER_;
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('MASTER_ID') || MASTER_ID_DEFAULT;
  let ss;
  try { ss = SpreadsheetApp.openById(id); } catch (e) { throw new Error('The master register (' + MASTER_NAME + ') cannot be opened. Check the MASTER_ID script property.'); }
  if (!props.getProperty('MASTER_ID')) props.setProperty('MASTER_ID', id);
  customerWording_(ss);
  TABS.forEach(function (t) {
    let sh = ss.getSheetByName(t[0]);
    if (!sh) { sh = ss.insertSheet(t[0]); header_(sh, t[1], t[2]); }
    else syncHeader_(sh, t[1], t[2]);
  });
  MASTER_ = { ss: ss, cache: {} };
  return MASTER_;
}

/** Once, on the first request after version 13 is deployed: "Client" becomes "Customer" in the register.
 *  Tabs are renamed (Google keeps every formula pointing at them), header cells and the Customer View labels are
 *  changed, and nothing else moves, so every row, formula and link stays as it was. Safe to run again. */
function customerWording_(ss) {
  const rename = { 'Clients': 'Customers', 'Client View': 'Customer View' };
  Object.keys(rename).forEach(function (from) {
    const sh = ss.getSheetByName(from);
    if (sh && !ss.getSheetByName(rename[from])) sh.setName(rename[from]);
  });
  const words = { 'Client ID': 'Customer ID', 'Client name': 'Customer name' };
  ['Customers', 'Reports', 'Outbox', 'Errors'].forEach(function (n) {
    const sh = ss.getSheetByName(n);
    if (!sh || sh.getLastColumn() < 1) return;
    const r = sh.getRange(1, 1, 1, sh.getLastColumn());
    const v = r.getValues()[0], f = r.getFormulas()[0];
    v.forEach(function (x, i) { const k = String(x).trim(); if (!f[i] && words[k]) sh.getRange(1, i + 1).setValue(words[k]); });
  });
  const view = ss.getSheetByName('Customer View');
  if (view && view.getLastRow() > 0) {
    const r = view.getRange(1, 1, view.getLastRow(), 1);
    const v = r.getValues(), f = r.getFormulas();
    v.forEach(function (x, i) {
      if (f[i][0] || typeof x[0] !== 'string' || !/client/i.test(x[0])) return;
      view.getRange(i + 1, 1).setValue(x[0].replace(/\bClient(s?)\b/g, 'Customer$1').replace(/\bclient(s?)\b/g, 'customer$1'));
    });
  }
}

/** A tab's rows as objects keyed by header (with _row, the 1-based sheet row). Cached for one request. */
function tab_(m, name) {
  if (m.cache[name]) return m.cache[name];
  const sh = m.ss.getSheetByName(name);
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (x) { return String(x || '').trim(); });
  const formulas = sh.getRange(1, 1, 1, lastCol).getFormulas()[0];
  const col = {};
  head.forEach(function (c, i) { if (c && !(c in col)) col[c] = i + 1; });
  const ro = {};   // header cells that are formulas: their columns are filled by the sheet, never written
  head.forEach(function (c, i) { if (formulas[i]) ro[c] = true; });
  const data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues() : [];
  const rows = [];
  data.forEach(function (r, i) {
    if (r.every(function (v) { return v === '' || v === null; })) return;
    const o = { _row: i + 2 };
    head.forEach(function (c, j) { if (c && !(c in o)) o[c] = r[j]; });
    rows.push(o);
  });
  const t = { sh: sh, name: name, col: col, ro: ro, rows: rows, numeric: numericOf_(name) };
  m.cache[name] = t;
  return t;
}
function numericOf_(name) { const t = TABS.filter(function (x) { return x[0] === name; })[0]; return t ? t[2] : []; }
function readTab_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  const v = sh.getDataRange().getValues();
  const head = v[0].map(function (x) { return String(x || '').trim(); });
  return v.slice(1).filter(function (r) { return String(r[0] || '').trim(); }).map(function (r) {
    const o = {}; head.forEach(function (c, i) { if (c) o[c] = r[i]; }); return o;
  });
}

/** Writes the given fields into one row, cell by header name. Unknown names and formula columns are skipped.
 *  Neighbouring columns are written together. */
function setCells_(t, row, obj) {
  const cells = [];
  Object.keys(obj).forEach(function (k) {
    if (k.charAt(0) === '_' || !(k in t.col) || t.ro[k]) return;
    cells.push([t.col[k], value_(t, k, obj[k])]);
  });
  cells.sort(function (a, b) { return a[0] - b[0]; });
  for (let i = 0; i < cells.length;) {
    let j = i;
    while (j + 1 < cells.length && cells[j + 1][0] === cells[j][0] + 1) j++;
    const a = cells[i][0], vals = cells.slice(i, j + 1).map(function (c) { return c[1]; });
    guard_('write to the ' + t.name + ' tab', function () { t.sh.getRange(row, a, 1, vals.length).setValues([vals]); });
    i = j + 1;
  }
  const hit = t.rows.filter(function (r) { return r._row === row; })[0];
  if (hit) Object.keys(obj).forEach(function (k) { if (k in t.col && !t.ro[k]) hit[k] = obj[k]; });
}
function appendObj_(t, obj) {
  const row = Math.max(t.sh.getLastRow(), t.rows.reduce(function (a, r) { return Math.max(a, r._row); }, 1)) + 1;
  const o = { _row: row };
  Object.keys(obj).forEach(function (k) { if (k in t.col) o[k] = obj[k]; });
  t.rows.push(o);
  setCells_(t, row, obj);
  return row;
}
function upsertObj_(t, key, val, obj) {
  const hit = t.rows.filter(function (r) { return String(r[key]) === String(val); })[0];
  if (hit) { setCells_(t, hit._row, obj); return hit._row; }
  return appendObj_(t, obj);
}
const CELL_MAX = 45000;   // Sheets refuses more than 50,000 characters in a cell; the full report is in report data.json
function value_(t, k, v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' && v.length > CELL_MAX) v = v.slice(0, CELL_MAX) + ' [cut: the full text is in report data.json]';
  if (v instanceof Date) return v;
  if ((DATE_COLS[t.name] || []).indexOf(k) >= 0) return date_(v) || String(v);
  if (t.numeric.indexOf(k) >= 0) { const n = Number(String(v).replace(/,/g, '')); return String(v) !== '' && isFinite(n) ? n : String(v); }
  return String(v);
}
function clientRow_(t, id) {
  const c = t.rows.filter(function (r) { return String(r['Customer ID']) === String(id || '').trim().toUpperCase(); })[0];
  if (!c) throw refuse_('There is no customer ' + id + '.');
  return c;
}
function numberRow_(t, number) {
  const hit = t.rows.filter(function (r) { return String(r['Report no.']) === String(number); })[0];
  if (!hit) throw refuse_('That report number was not issued by the register.');
  return hit;
}

/** Keeps a tab's header in line with the expected columns. An empty tab gets the full header; one with rows
 *  keeps its columns and gets any missing ones added at the end, so existing rows never shift. */
function syncHeader_(sh, cols, numeric) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (x) { return String(x || '').trim(); });
  if (head.every(function (x) { return !x; })) { header_(sh, cols, numeric); return; }
  const add = cols.filter(function (c) { return head.indexOf(c) < 0; });
  if (!add.length) return;
  let end = head.length; while (end && !head[end - 1]) end--;
  if (sh.getMaxColumns() < end + add.length) sh.insertColumnsAfter(sh.getMaxColumns(), end + add.length - sh.getMaxColumns());
  sh.getRange(1, end + 1, 1, add.length).setValues([add]).setFontWeight('bold');
  add.forEach(function (c, i) { if (numeric.indexOf(c) < 0) sh.getRange(1, end + 1 + i, sh.getMaxRows(), 1).setNumberFormat('@'); });
}
function header_(sheet, cols, numeric) {
  if (sheet.getMaxColumns() < cols.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols.length - sheet.getMaxColumns());
  sheet.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  cols.forEach(function (c, i) { if (numeric.indexOf(c) < 0) sheet.getRange(1, i + 1, sheet.getMaxRows(), 1).setNumberFormat('@'); });
}

// ------------------------------------------------------------------ helpers
function root_() {
  const props = PropertiesService.getScriptProperties();
  const rid = props.getProperty('ROOT_ID');
  if (rid) { try { const f = DriveApp.getFolderById(rid); if (!f.isTrashed()) return f; } catch (e) { /* gone: make a new one */ } }
  const f = guard_('make the AVRIS Visit Reports folder in Drive', function () { return DriveApp.createFolder(ROOT_NAME); });
  props.setProperty('ROOT_ID', f.getId());
  return f;
}
function secret_(name, min) {
  const v = String(PropertiesService.getScriptProperties().getProperty(name) || '');
  if (v.length < min) throw new Error('The script property ' + name + ' has not been set (Project Settings, Script Properties).');
  return v;
}
/** Links to the PDF, Word file, report data and hour metre photo in a report folder. */
function folderLinks_(fid) {
  const out = { pdf: '', word: '', json: '', meter: '' };
  if (!fid) return out;
  try {
    const folder = DriveApp.getFolderById(fid);
    const it = folder.getFiles();
    while (it.hasNext()) {
      const f = it.next(), n = f.getName();
      if (!out.pdf && /\.pdf$/i.test(n)) out.pdf = f.getUrl();
      else if (!out.word && /\.docx$/i.test(n)) out.word = f.getUrl();
      else if (!out.json && /^report data\.json$/i.test(n)) out.json = f.getUrl();
    }
    const p = childFolder_(folder, 'Photos').getFiles();
    while (p.hasNext()) { const f = p.next(); if (/^Hour metre photo\./i.test(f.getName())) { out.meter = f.getUrl(); break; } }
  } catch (e) { /* folder gone: leave the links blank */ }
  return out;
}
/** "WhatsApp +91... (2026-12-11); Email a@b.com (2026-12-11)" to send-status texts. */
function notified_(v) {
  const s = String(v || '');
  const pick = function (re) { const m = re.exec(s); return m ? 'Sent ' + m[2].split('-').reverse().join('/') + ' to ' + m[1] : 'Not recorded'; };
  return { whatsapp: pick(/WhatsApp\s+(\S+)\s+\((\d{4}-\d{2}-\d{2})\)/i), email: pick(/Email\s+(\S+)\s+\((\d{4}-\d{2}-\d{2})\)/i) };
}
function logOutbox_(req, to, cc, subject, blobs) {
  try {
    withLock_(function () {
      const m = master_();
      let cid = '';
      try { cid = String((tab_(m, 'Reports').rows.filter(function (r) { return String(r['Report number']) === String(req.number || ''); })[0] || {})['Customer ID'] || ''); } catch (e) { cid = ''; }
      const now = stamp_(new Date());
      appendObj_(tab_(m, 'Outbox'), { 'Queued at (IST)': now, 'Channel': 'Email', 'Report number': String(req.number || ''), 'Customer ID': cid,
        'To': to.join(', '), 'Cc': cc.join(', '), 'Subject': subject, 'Attachments': blobs.map(function (b) { return b.getName(); }).join(', '),
        'Status': 'Sent', 'Attempts': '1', 'Last attempt (IST)': now, 'Sent at (IST)': now, 'Sent by': clean_(req.by, 60), 'Send ID': String(req.send_id || '') });
    });
  } catch (e) { /* the email went; a log failure must not report it as failed */ }
}
/** A request turned down on purpose (bad input, no permission): logged, never alerted. */
function refuse_(msg) { const e = new Error(msg); e.refused = true; return e; }

function adminEmails_() {
  const list = ADMIN_ALERT_EMAILS.map(function (a) { return String(a || '').trim().toLowerCase(); }).filter(function (a) { return /@/.test(a); });
  return list.length ? list : [OWNER_EMAIL];
}

/** Runs one Drive, Sheets or email step. A failure is written to Errors and the admins are alerted, then it is
 *  passed on so the request still fails (the app keeps the report and retries). */
function guard_(action, fn) {
  try { return fn(); } catch (e) {
    if (!(e && (e.refused || e._logged))) failure_(action, e);
    throw e;
  }
}

let IN_FAILURE_ = false;
/** Records a failure: one row in Errors, and an email to the admins (the same error at most once in 10 minutes). */
function failure_(action, err, extra) {
  const msg = String((err && err.message) || err);
  if (err && typeof err === 'object') err._logged = true;
  if (IN_FAILURE_) return;   // writing the log itself failed: do not loop
  IN_FAILURE_ = true;
  try {
    const x = extra || {};
    const ctx = { by: x.by || REQ_.by || '', number: x.number || REQ_.number || '', client: x.client || REQ_.client || '',
      submission: x.submission || REQ_.submission || '', version: x.version || REQ_.version || '', device: x.device || REQ_.device || '' };
    const source = x.source || 'script';
    const alert = alert_(source + '|' + action + '|' + msg.replace(/\d+/g, '#').slice(0, 200),
      'AVRIS app failure: ' + action + ' - ' + msg.slice(0, 80),
      'Something failed in the AVRIS visit report ' + (source === 'app' ? 'app' : 'script') + '.\n\n' +
      'What: ' + action + '\nError: ' + msg + '\nWhen: ' + stamp_(new Date()) + ' IST' +
      (ctx.by ? '\nUser: ' + ctx.by : '') + (ctx.number ? '\nReport: ' + ctx.number : '') + (ctx.client ? '\nClient: ' + ctx.client : '') +
      (ctx.version ? '\nApp version: ' + ctx.version : '') + (x.details ? '\nDetails: ' + String(x.details).slice(0, 1500) : '') +
      '\n\nThe report stays on the phone and is retried by itself. Every failure is in the Errors tab of the master register' +
      (MASTER_ ? ': ' + MASTER_.ss.getUrl() : '.') + '\nThe same error is emailed at most once every 10 minutes; a summary of the day comes at 7 pm.');
    logError_(source, action, ctx.number, ctx.client, msg, ctx.by, alert, { submission: ctx.submission, version: ctx.version, device: ctx.device, details: x.details });
  } finally { IN_FAILURE_ = false; }
}

/** Emails the admins unless the same alert went out in the last 10 minutes. Returns what happened, for the Errors tab. */
function alert_(key, subject, body) {
  const cache = CacheService.getScriptCache();
  const k = 'ALERT:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, key));
  if (cache.get(k)) return 'batched (same error emailed in the last 10 minutes)';
  cache.put(k, '1', ALERT_GAP_SECONDS);
  try { MailApp.sendEmail({ to: adminEmails_().join(','), subject: subject, body: body, name: EMAIL_FROM_NAME }); return 'emailed'; }
  catch (e) { return 'alert email failed: ' + e.message; }
}

function logError_(source, op, number, clientId, message, by, alert, more) {
  try {
    const m = master_(), o = more || {};
    appendObj_(tab_(m, 'Errors'), { 'Logged at (IST)': stamp_(new Date()), 'Source': source, 'Operation': String(op || ''),
      'Report number': String(number || ''), 'Customer ID': String(clientId || ''), 'Submission ID': String(o.submission || REQ_.submission || ''),
      'User': clean_(by, 60), 'Device': String(o.device || REQ_.device || '').slice(0, 200), 'Message': String(message).slice(0, 500),
      'Details': String(o.details || '').slice(0, 2000), 'App version': String(o.version || REQ_.version || ''), 'Alert': alert || '' });
  } catch (e) { /* never let logging hide the real error */ }
}

/** A failure seen on the phone (an upload that keeps failing, a WhatsApp message not sent). Safe to repeat: the same
 *  log ID is recorded once. */
function opLog_(req) {
  const e = req.entry || {};
  const id = String(e.id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  const cache = CacheService.getScriptCache();
  if (id && cache.get('LOG:' + id)) return { ok: true, repeat: true };
  failure_(clean_(e.action, 80) || 'app', String(e.message || 'Unknown problem').slice(0, 500),
    { source: 'app', by: clean_(e.by || req.by, 60), number: String(e.number || ''), client: String(e.client || ''), details: String(e.details || '').slice(0, 2000) });
  if (id) cache.put('LOG:' + id, '1', 21600);
  return { ok: true };
}

/** Run every evening (about 7 pm IST): one email listing the day's failures, if there were any. */
function dailyErrorSummary() {
  const m = master_();
  const today = Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy');
  const rows = tab_(m, 'Errors').rows.filter(function (r) {
    return String(r['Logged at (IST)']).indexOf(today) === 0 && !/^not alerted/.test(String(r['Alert'] || ''));
  });
  if (!rows.length) return 'No failures today.';
  const groups = {};
  rows.forEach(function (r) {
    const k = r['Operation'] + ': ' + String(r['Message']).replace(/\d{3,}/g, '…');
    const g = groups[k] || (groups[k] = { n: 0, first: r['Logged at (IST)'], last: '', users: {}, reports: {} });
    g.n++; g.last = r['Logged at (IST)'];
    if (r['User']) g.users[r['User']] = 1;
    if (r['Report number']) g.reports[r['Report number']] = 1;
  });
  const lines = Object.keys(groups).sort(function (a, b) { return groups[b].n - groups[a].n; }).map(function (k) {
    const g = groups[k];
    return '- ' + k + '\n  ' + g.n + ' time(s), ' + String(g.first).slice(11) + ' to ' + String(g.last).slice(11) +
      (Object.keys(g.users).length ? '; users: ' + Object.keys(g.users).join(', ') : '') + (Object.keys(g.reports).length ? '; reports: ' + Object.keys(g.reports).slice(0, 10).join(', ') : '');
  });
  guard_('daily summary email', function () {
    MailApp.sendEmail({ to: adminEmails_().join(','), name: EMAIL_FROM_NAME, subject: 'AVRIS app: ' + rows.length + ' failure(s) today, ' + today,
      body: 'Failures recorded today in the AVRIS visit report app and script:\n\n' + lines.join('\n') +
        '\n\nEvery row is in the Errors tab: ' + m.ss.getUrl() + '#gid=' + m.ss.getSheetByName('Errors').getSheetId() });
  });
  return rows.length + ' failure(s) emailed.';
}

// ------------------------------------------------------------------ feedback
/** Anyone signed in can send feedback (with an optional screenshot). Saved in Feedback with Status New; the admins
 *  get an email. Safe to repeat: the same Feedback ID is saved once. */
function opFeedback_(req) {
  const f = req.feedback || {};
  const id = String(f.id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  if (!id) throw refuse_('Feedback without an ID.');
  const type = FEEDBACK_TYPES.indexOf(f.type) >= 0 ? f.type : 'Bug';
  const text = String(f.text || '').trim().slice(0, 4000);
  if (!text) throw refuse_('Describe the problem or idea.');
  const made = withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Feedback');
    const hit = t.rows.filter(function (r) { return String(r['Feedback ID']) === id; })[0];
    if (hit) return { row: hit._row, again: true };
    let shot = '';
    if (f.photo && f.photo.b64) {
      shot = guard_('save feedback screenshot to Drive', function () {
        const bytes = Utilities.base64Decode(String(f.photo.b64));
        if (bytes.length > 8 * 1024 * 1024) throw refuse_('The screenshot is larger than 8 MB.');
        const folder = childFolder_(root_(), 'Feedback');
        return folder.createFile(Utilities.newBlob(bytes, String(f.photo.mime || 'image/jpeg'), fileName_(id + ' ' + (f.photo.name || 'screenshot.jpg')))).getUrl();
      });
    }
    const row = appendObj_(t, { 'Submitted at (IST)': stamp_(new Date()), 'Submitted by': clean_(f.by || req.by, 60), 'Role': clean_(f.role, 20),
      'Screen': String(f.screen || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 120), 'Report number': clean_(f.number, 60), 'Message': text, 'Status': 'New', 'Type': type, 'Feedback ID': id,
      'App version': clean_(f.version, 40), 'Device': String(f.device || '').slice(0, 300), 'Outbox': String(f.outbox == null ? '' : f.outbox),
      'Log': String(f.log || '').slice(0, 6000), 'Screenshot': shot });
    return { row: row, again: false, shot: shot, url: m.ss.getUrl() + '#gid=' + m.ss.getSheetByName('Feedback').getSheetId() + '&range=A' + row };
  });
  if (!made.again) {
    try {
      guard_('feedback email', function () {
        const app = PropertiesService.getScriptProperties().getProperty('APP_URL');
        MailApp.sendEmail({ to: adminEmails_().join(','), name: EMAIL_FROM_NAME, subject: 'AVRIS app feedback (' + type + ') from ' + (clean_(f.by || req.by, 60) || 'someone'),
          body: type + ' from ' + (clean_(f.by || req.by, 60) || 'someone') + (f.number ? ', report ' + f.number : '') + ':\n\n' + text +
            '\n\nScreen: ' + String(f.screen || '').slice(0, 120) + '\nApp version: ' + clean_(f.version, 40) + '\nDevice: ' + String(f.device || '').slice(0, 300) +
            '\nWaiting to upload on that phone: ' + (f.outbox == null ? '?' : f.outbox) + (made.shot ? '\nScreenshot: ' + made.shot : '') +
            '\n\nIn the register: ' + made.url + (app ? '\nIn the app: ' + app.replace(/#.*$/, '') + '#/admin/feedback' : '') });
      });
    } catch (e) { /* saved; the email failure is in Errors and alerted */ }
  }
  return { ok: true, repeat: made.again };
}
function feedbackRows_(m) {
  return tab_(m, 'Feedback').rows.filter(function (r) { return r['Feedback ID'] || r['Message']; }).map(function (r) {
    return { id: String(r['Feedback ID'] || ('row-' + r._row)), at: String(r['Submitted at (IST)'] || ''), by: String(r['Submitted by'] || ''), role: String(r['Role'] || ''),
      type: String(r['Type'] || ''), text: String(r['Message'] || ''), status: String(r['Status'] || 'New'), reply: String(r['Reply'] || ''),
      replied: String(r['Replied at (IST)'] || ''), screen: String(r['Screen'] || ''), number: String(r['Report number'] || ''),
      version: String(r['App version'] || ''), device: String(r['Device'] || ''), outbox: String(r['Outbox'] || ''), log: String(r['Log'] || ''), shot: String(r['Screenshot'] || '') };
  }).reverse();
}
function opFeedbackList_(req) {
  adminOk_(req);
  return { ok: true, feedback: feedbackRows_(master_()) };
}
function opFeedbackSet_(req) {
  adminOk_(req);
  if (req.status && FEEDBACK_STATUS.indexOf(req.status) < 0) throw refuse_('Status must be New, In progress or Fixed.');
  return withLock_(function () {
    const m = master_();
    const t = tab_(m, 'Feedback');
    const id = String(req.id || '');
    const hit = t.rows.filter(function (r) { return String(r['Feedback ID'] || ('row-' + r._row)) === id; })[0];
    if (!hit) throw refuse_('That feedback was not found.');
    const set = {};
    if (req.status) set['Status'] = req.status;
    if (req.reply !== undefined) { set['Reply'] = String(req.reply || '').slice(0, 2000); set['Replied at (IST)'] = stamp_(new Date()); }
    setCells_(t, hit._row, set);
    return { ok: true, feedback: feedbackRows_(m) };
  });
}

function recipients_(list, restrict) {
  const owner = OWNER_EMAIL.toLowerCase(), out = [];
  (list || []).forEach(function (a) {
    a = String(a || '').trim().toLowerCase();
    if (!a) return;
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(a)) throw refuse_('"' + a + '" is not an email address.');
    if (restrict && !ALLOW_ANY_RECIPIENT && a !== owner && EXTRA_EMAILS.indexOf(a) < 0 && EMAIL_DOMAINS.indexOf(a.split('@')[1]) < 0) {
      throw refuse_(a + ' is outside AVRIS. Reports can be emailed to @' + EMAIL_DOMAINS.join(', @') + ' addresses only.');
    }
    if (out.indexOf(a) < 0) out.push(a);
  });
  return out;
}
function blobs_(list, mime, tooBig) {
  let total = 0;
  const out = (list || []).map(function (f) {
    const bytes = Utilities.base64Decode(String(f.b64 || ''));
    total += bytes.length;
    return Utilities.newBlob(bytes, String(f.mime || mime), fileName_(f.name));
  });
  if (total > 20 * 1024 * 1024) throw refuse_(tooBig);
  return out;
}
/** Cc: service@avristech.com always, plus any valid addresses the app asked for that are not already in To. */
function ccList_(want, to) {
  const out = [];
  [CRM_EMAIL].concat(Array.isArray(want) ? want : []).forEach(function (a) {
    a = String(a || '').trim().toLowerCase();
    if (a && /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(a) && to.indexOf(a) < 0 && out.indexOf(a) < 0) out.push(a);
  });
  return out.slice(0, 10);
}
function lastSeq_(m, fy, kind) {
  let max = 0;
  tab_(m, 'Numbers').rows.forEach(function (r) {
    if (String(r['FY']) === fy && String(r['Report no.']).indexOf(PREFIX[kind]) === 0) max = Math.max(max, Number(r['Seq']) || 0);
  });
  return max;
}
function kindOfType_(t) { return t === 'inst' ? 'inst' : t === 'post' ? 'post' : 'pre'; }
function kindOf_(number) {
  const n = String(number || '');
  return n.indexOf(PREFIX.inst) === 0 ? 'inst' : n.indexOf(PREFIX.post) === 0 ? 'post' : 'pre';
}
function childFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return parent.createFolder(name);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw refuse_('The register is busy. Try again in a moment.');
  try { return fn(); } finally { lock.releaseLock(); }
}
function fyLabel_(d) {
  const ym = Utilities.formatDate(d, TZ, 'yyyy-MM').split('-');
  const y = Number(ym[0]), mo = Number(ym[1]);
  const start = mo >= 4 ? y : y - 1;
  return pad_(start % 100, 2) + '-' + pad_((start + 1) % 100, 2);
}
/** 'dd/mm/yyyy' or 'dd/mm/yyyy HH:mm' (as typed in India) to a Date in IST; '' when it is not a date. */
function date_(v) {
  if (v instanceof Date) return v;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(String(v || '').trim());
  if (!m) return '';
  return Utilities.parseDate(m[3] + '-' + pad_(m[2], 2) + '-' + pad_(m[1], 2) + ' ' + pad_(m[4] || 0, 2) + ':' + (m[5] || '00'), TZ, 'yyyy-MM-dd HH:mm');
}
function today_() { return date_(Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy')); }
function uuid_(hex) {
  const h = String(hex || '').toLowerCase();
  if (/^[a-f0-9]{32}$/.test(h)) return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  return Utilities.getUuid();
}
const norm_ = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
const mobile_ = function (s) { const d = String(s || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d; };
function when_(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/.exec(String(v || ''));
  return m ? Number(m[3] + m[2] + m[1] + m[4] + m[5]) : 0;
}
const pad_ = function (n, w) { let s = String(n); while (s.length < w) s = '0' + s; return s; };
const stamp_ = function (d) { return Utilities.formatDate(d, TZ, 'dd/MM/yyyy HH:mm'); };
const clean_ = function (v, max) { return String(v || '').replace(/[\\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); };
const fileName_ = function (v) { return clean_(v, 120) || 'file'; };
const json_ = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
const same_ = function (a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
