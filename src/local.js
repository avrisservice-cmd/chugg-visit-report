'use strict';
/* Local data layer. Stands in for the server: stores reports and photos in this browser (IndexedDB)
   and builds previews and files with the Python engine (worker.js). It answers the same /api/... paths
   the screens already use, so a real server can be put back later without touching the screens. */
(() => {
  const MAX_PHOTOS = 24, MAX_PHOTOS_INST = 44, MAX_PHOTO_BYTES = 15 * 1024 * 1024, TRASH_DAYS = 60;
  const J = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  const E = (msg, status = 400, extra = {}) => J({ error: msg, ...extra }, status);
  const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  // ---------------------------------------------------------------- IndexedDB
  let dbp = null;
  let memory = false;               // browser storage blocked (for example inside a preview pane): keep reports in memory
  const mem = { reports: new Map(), photos: new Map(), kv: new Map() };
  const memStore = (name) => {
    const m = mem[name], keyed = name === 'reports';
    const done = (v) => ({ result: v });
    return {
      get: (k) => done(m.get(k)), getAll: () => done([...m.values()]), getAllKeys: () => done([...m.keys()]),
      put: (v, k) => { m.set(keyed ? v.id : k, v); return done(); }, delete: (k) => { m.delete(k); return done(); },
    };
  };
  function db() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        let rq;
        try { rq = indexedDB.open('avris-visit-report', 1); } catch (e) { rej(e); return; }
        rq.onupgradeneeded = () => {
          const d = rq.result;
          d.createObjectStore('reports', { keyPath: 'id' });
          d.createObjectStore('photos');
          d.createObjectStore('kv');
        };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
        rq.onblocked = () => rej(new Error('blocked'));
      });
    }
    return dbp;
  }
  async function store(name, mode, fn) {
    if (!memory) {
      try { await db(); } catch { memory = true; window.dispatchEvent(new Event('avris-memory')); }
    }
    if (memory) return fn(memStore(name)).result;
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction(name, mode);
      const rq = fn(tx.objectStore(name));
      tx.oncomplete = () => res(rq && rq.result);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }
  const getRec = (id) => store('reports', 'readonly', (s) => s.get(id));
  const allRecs = () => store('reports', 'readonly', (s) => s.getAll());
  const putRec = (rec) => store('reports', 'readwrite', (s) => s.put(rec));
  const delRec = (id) => store('reports', 'readwrite', (s) => s.delete(id));
  const getPhoto = (rid, file) => store('photos', 'readonly', (s) => s.get(rid + '/' + file));
  const putPhoto = (rid, file, blob) => store('photos', 'readwrite', (s) => s.put(blob, rid + '/' + file));
  const delPhoto = (rid, file) => store('photos', 'readwrite', (s) => s.delete(rid + '/' + file));
  const getKv = (k) => store('kv', 'readonly', (s) => s.get(k));
  const putKv = (k, v) => store('kv', 'readwrite', (s) => s.put(v, k));

  // ---------------------------------------------------------------- Python engine (Pyodide, in this page)
  // The runtime, the report code and the engine are packed inside this one HTML file, so nothing is
  // downloaded and no server is needed. They are decoded here and handed to Pyodide.
  const FAKE = 'https://avris.invalid/pyodide/';
  let pyo = null, eng = null, bootP = null;
  const payload = (id) => document.getElementById(id).textContent.trim();
  const unb64 = (str) => { const bin = atob(str); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const gunzip = async (u8) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const unpack = (id, gz) => (gz ? gunzip(unb64(payload(id))) : Promise.resolve(unb64(payload(id))));
  const pause = () => new Promise((r) => setTimeout(r, 30));

  function boot() {
    if (bootP) return bootP;
    bootP = (async () => {
      await pause();   // let the loading screen paint first
      const [wasm, lock, core, engine] = await Promise.all(['d-wasm', 'd-lock', 'd-core', 'd-engine'].map((id) => unpack(id, true)));
      const stdlib = await unpack('d-stdlib', false);
      const served = { [FAKE + 'pyodide.asm.wasm']: [wasm, 'application/wasm'], [FAKE + 'python_stdlib.zip']: [stdlib, 'application/zip'] };
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const f = served[String(input && input.url ? input.url : input)];
        return f ? Promise.resolve(new Response(f[0], { status: 200, headers: { 'Content-Type': f[1] } })) : realFetch(input, init);
      };
      pyo = await window.__avrisLoadPyodide({ indexURL: FAKE, stdLibURL: FAKE + 'python_stdlib.zip', lockFileContents: new TextDecoder().decode(lock) });
      pyo.FS.mkdir('/app');
      pyo.FS.mkdir('/photos');
      pyo.FS.writeFile('/app/avris_core.py', core);
      pyo.FS.writeFile('/app/engine.py', engine);
      pyo.runPython("import sys\nsys.path.insert(0, '/app')");
      eng = pyo.pyimport('engine');
    })();
    bootP.catch(() => { bootP = null; });
    return bootP;
  }
  const ready = { then: (a, b) => boot().then(a, b), catch: (b) => boot().catch(b) };

  function clearPhotos() {
    try { for (const f of pyo.FS.readdir('/photos')) if (f !== '.' && f !== '..') pyo.FS.unlink('/photos/' + f); } catch { /* empty */ }
  }
  async function py(fn, args = [], photos = null) {
    await boot();
    await pause();
    try {
      clearPhotos();
      if (photos) for (const [name, buf] of Object.entries(photos)) pyo.FS.writeFile('/photos/' + name, new Uint8Array(buf));
      let out = eng[fn](...args);
      if (out && typeof out === 'object' && typeof out.toJs === 'function') { const arr = out.toJs(); out.destroy(); out = arr; }
      return out;
    } catch (e) {
      const msg = String((e && e.message) || e);
      const m = /BadInput: (.*)/.exec(msg);
      throw new Error(m ? m[1].trim() : msg.split('\n').filter(Boolean).slice(-1)[0]);
    } finally { clearPhotos(); }
  }
  const pyJson = async (fn, args, photos) => JSON.parse(await py(fn, args, photos));

  // ---------------------------------------------------------------- report helpers
  const fyOf = (d = new Date()) => { const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`; };
  const dataOf = (rec) => JSON.stringify(rec.data);
  const photosOf = (rec) => JSON.stringify(rec.photos.map((p) => ({ file: p.file, caption: p.caption, tag: p.tag, fit: p.fit || 'fill' })));
  const POST_TYPE = 'Post-installation', INST_TYPE = 'Installation';
  const isPost = (rec) => (rec.data || {}).report_type === POST_TYPE;
  const isInst = (rec) => (rec.data || {}).report_type === INST_TYPE;
  const typeOf = (rec) => (isInst(rec) ? INST_TYPE : isPost(rec) ? POST_TYPE : 'Pre-installation');
  // Fingerprint of everything that prints. The preview counts only while the report is unchanged since it was opened.
  function dataHash(rec) {
    const txt = dataOf(rec) + '|' + photosOf(rec);
    let h1 = 0x811c9dc5, h2 = 0;
    for (let i = 0; i < txt.length; i++) { const c = txt.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = (h2 * 31 + c) >>> 0; }
    return h1.toString(16) + h2.toString(16) + ':' + txt.length;
  }
  const PREVIEW_VIEWS = ['team'];   // one preview: the full report
  function previewSeen(rec) {
    const pv = rec.preview || {};
    return pv.hash === dataHash(rec) ? (pv.views || []).filter((v) => PREVIEW_VIEWS.includes(v)) : [];
  }
  const previewOk = (rec) => PREVIEW_VIEWS.every((v) => previewSeen(rec).includes(v));
  const PREVIEW_ITEM = 'Preview the report';

  function logEvent(rec, who, action, detail = '', merge = false) {
    const last = rec.events[rec.events.length - 1];
    if (merge && last && last.action === action && last.who === who && Date.now() - new Date(last.ts).getTime() < 10 * 60 * 1000) {
      const set = new Set(`${last.detail}, ${detail}`.split(', ').filter(Boolean));
      last.detail = [...set].join(', ');
      last.ts = nowIso();
      return;
    }
    rec.events.push({ ts: nowIso(), who, action, detail });
    if (rec.events.length > 200) rec.events.splice(0, rec.events.length - 200);
  }

  async function touch(rec, who, { bump = true } = {}) {
    rec.updated = nowIso();
    rec.updated_by = who;
    if (bump) rec.version += 1;
    const d = await pyJson('derive', [dataOf(rec), photosOf(rec)]);
    rec.derived = { size: d.size, missing_count: d.missing_count };
    await putRec(rec);
    return d;
  }

  function summary(rec) {
    const d = rec.data;
    return {
      id: rec.id, status: rec.status, lead_status: rec.lead_status, version: rec.version, updated: rec.updated,
      updated_by: rec.updated_by, author: rec.author, customer: d.customer, report_no: d.report_no, visit_date: d.visit_date,
      report_type: typeOf(rec), notice: rec.notice || null, client: rec.client || null, wa_pending: rec.wa_pending || null, wa_fail: rec.wa_fail || null,
      notice_wa: rec.notice_wa || (rec.notice && rec.notice.via === 'whatsapp' ? rec.notice : null),
      notice_email: rec.notice_email || (rec.notice && rec.notice.via === 'email' ? rec.notice : null),
      waste_kg: d.waste_kg, size: (rec.derived || {}).size || '', missing_count: (rec.derived || {}).missing_count || 0,
      email_status: rec.email_status || '', sent_at: rec.sent_at, deleted: !!rec.deleted_at, photo_count: rec.photos.length,
      cloud: rec.cloud ? { number: rec.cloud.number || '', pending: rec.cloud.pending || '', error: rec.cloud.error || '', saved: !!rec.cloud.saved_at,
        folder_url: rec.cloud.folder_url || '', sheet_url: rec.cloud.sheet_url || '' } : null,
    };
  }

  async function reportOut(rec) {
    const d = await pyJson('derive', [dataOf(rec), photosOf(rec)]);
    const out = { ...rec.data, ...summary(rec) };
    out.size = d.size; out.missing_count = d.missing_count;
    out.photos = rec.photos.map((p) => ({ file: p.file, caption: p.caption, tag: p.tag, fit: p.fit || 'fill' }));
    out.missing = d.missing; out.recommendation = d.recommendation; out.followup_open = d.followup_open;
    out.summary_rows = d.summary_rows; out.lead_rows = d.lead_rows; out.email_subject = d.email_subject || '';
    out.steps = d.steps; out.report_type = d.report_type; out.hour_since = d.hour_since; out.hour_avg = d.hour_avg; out.hour_hours = d.hour_hours;
    out.wa_number = d.wa_number; out.wa_text = d.wa_text;
    out.preview_views = previewSeen(rec); out.preview_ok = previewOk(rec);
    if (rec.status === 'draft' && !out.preview_ok) { out.missing = [...out.missing, [PREVIEW_ITEM, d.steps.length - 1]]; out.missing_count += 1; }
    out.can_edit = rec.status === 'draft' && !rec.deleted_at;
    out.editors = [];
    out.history = rec.events.slice(-40).reverse().map((e) => ({ ts: e.ts, who: e.who, action: e.action, detail: e.detail }));
    return out;
  }

  const isAdmin = () => !!(window.AvrisAuth && window.AvrisAuth.isAdmin());
  function needEditable(rec) {
    if (rec.deleted_at) return E('This report is in the trash. Restore it to edit.', 409);
    if (rec.status === 'sent') return E('This report is completed. Reopen it to make changes.', 409);
    return null;
  }

  const sniff = (b) => {
    const u = new Uint8Array(b.slice(0, 8));
    if (u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return 'jpg';
    if (u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return 'png';
    return null;
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(16).slice(2) + Date.now().toString(16));

  async function photoMap(rec) {
    const out = {};
    for (const p of rec.photos) { const b = await getPhoto(rec.id, p.file); if (b) out[p.file] = await b.arrayBuffer(); }
    return out;
  }
  const attachment = (bytes, type, name) => new Response(bytes, { status: 200, headers: { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"` } });
  const TYPES = { zip: 'application/zip', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', csv: 'text/csv; charset=utf-8' };

  async function purgeTrash() {
    const cutoff = Date.now() - TRASH_DAYS * 86400000;
    for (const r of await allRecs()) {
      if (r.deleted_at && new Date(r.deleted_at).getTime() < cutoff) {
        for (const p of r.photos) await delPhoto(r.id, p.file);
        await delRec(r.id);
      }
    }
  }

  async function bulkItems(tab) {
    const recs = (await allRecs()).filter((r) => !r.deleted_at && (tab === 'all' || (tab === 'drafts' ? r.status === 'draft' : r.status === 'sent')));
    recs.sort((a, b) => a.data.report_no.localeCompare(b.data.report_no));
    return recs;
  }

  // ---------------------------------------------------------------- backup
  const toB64 = (blob) => new Promise((res) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || ''); f.readAsDataURL(blob); });
  const fromB64 = (b64, type) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); };


  // ---------------------------------------------------------------- Google Drive and Sheets filing
  const OFFLINE = 'No internet connection. Generate needs one so the report gets its official number and is saved to Google Drive. Your answers are safe on this device; try again when you are back online.';
  const JSON_PHOTO_LIMIT = 6 * 1024 * 1024;
  function markPending(rec, mode) {
    if (!rec.cloud || !rec.cloud.number) return;
    rec.cloud.pending = mode === 'full' || rec.cloud.pending === 'full' ? 'full' : mode;
    rec.cloud.seq = (rec.cloud.seq || 0) + 1;
    rec.cloud.error = '';
  }
  // Run a step inside the write queue (used by the upload, which must not hold the queue while it waits on the network).
  function enqueue(fn) { const mine = tail.then(fn, fn); tail = mine.then(() => undefined, () => undefined); return mine; }

  const stampOf = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  /** WhatsApp status for the Reports tab. */
  function waStatus(rec) {
    if (rec.notice_wa) return `Sent (confirmed by ${rec.notice_wa.by || 'the user'}) ${stampOf(rec.notice_wa.at)} to ${rec.notice_wa.to || ''}`.trim();
    if (rec.wa_fail) return rec.wa_fail.reason === 'said No' ? `Not sent (${rec.wa_fail.by || 'the user'} said No) ${stampOf(rec.wa_fail.at)}` : `Not confirmed within 10 minutes (opened ${stampOf(rec.wa_fail.opened)})`;
    if (rec.wa_pending) return `Opened in WhatsApp ${stampOf(rec.wa_pending.at)}, waiting for confirmation`;
    return 'Not sent yet';
  }

  async function buildBundle(id, withFiles) {
    const rec = await getRec(id);
    const dj = dataOf(rec), pj = photosOf(rec);
    const sm = summary(rec);
    const told = [sm.notice_wa ? `WhatsApp ${sm.notice_wa.to || ''} (${sm.notice_wa.at.slice(0, 10)})` : '',
      sm.notice_email ? `Email ${sm.notice_email.to || ''} (${sm.notice_email.at.slice(0, 10)})` : ''].filter(Boolean).join('; ');
    const item = JSON.stringify({ data: rec.data, photos: rec.photos, status: rec.status, lead_status: rec.lead_status, notice: told });
    const row = await pyJson('cloud_row', [item]);
    row['WhatsApp status'] = waStatus(rec);
    const hour = await pyJson('hour_row', [item]);
    const out = { row, hour, client_id: rec.client && !isTemp(rec.client.id) ? rec.client.id : '', customer: rec.data.customer || '', number: rec.cloud.number, deleted: !!rec.deleted_at, status: rec.status, seq: rec.cloud.seq || 0, files: [] };
    if (!withFiles) return out;
    const pm = await photoMap(rec);
    const base = await py('safe_name', [dj]);
    const add = (sub, name, mime, data) => out.files.push({ sub, name, mime, blob: new Blob([data], { type: mime }) });
    for (const k of ['pdf', 'docx', 'csv']) add('', `${base}.${k}`, TYPES[k], await py('export', [dj, pj, k], pm));
    let photoBytes = 0;
    for (let i = 0; i < rec.photos.length; i++) {
      const p = rec.photos[i], b = await getPhoto(rec.id, p.file);
      if (!b) continue;
      photoBytes += b.size;
      const ext = (/\.(\w+)$/.exec(p.file) || [0, 'jpg'])[1];
      const cap = (p.caption || '').trim();
      const nm = p.tag === 'Hour metre' ? `Hour metre photo.${ext}` : `Photo ${String(i + 1).padStart(2, '0')}${isInst(rec) && p.tag ? ' - ' + p.tag : ''}${cap ? ' - ' + cap.slice(0, 60) : ''}.${ext}`;
      add('Photos', nm, b.type || 'image/jpeg', b);
    }
    // A data file in the same format as Settings, Download backup, so a report can be restored from Drive.
    const record = { ...rec };
    if (photoBytes * 1.4 <= JSON_PHOTO_LIMIT) {
      record._photos = {};
      for (const p of rec.photos) { const b = await getPhoto(rec.id, p.file); if (b) record._photos[p.file] = { type: b.type, b64: await toB64(b) }; }
    }
    add('', 'report data.json', 'application/json', JSON.stringify({ app: 'avris-visit-report', version: 1, saved: nowIso(), counters: {}, reports: [record] }));
    return out;
  }

  // A report generated without internet waits here (pending 'issue') until it can get its number.
  async function issueNumber(id) {
    const cl = window.AvrisCloud;
    let rec = await enqueue(() => getRec(id));
    if (!rec || !rec.cloud || rec.cloud.number) return rec;
    if (rec.client && isTemp(rec.client.id)) {
      await flushClientQueue(false);
      rec = await enqueue(() => getRec(id));
      if (isTemp(rec.client.id)) throw fail('The new customer is not sent yet.', 502);
    }
    const type = isInst(rec) ? 'inst' : isPost(rec) ? 'post' : 'pre';
    const issued = await cl.call('issue', { draft: rec.id, by: rec.sent_by || rec.updated_by || '', type, client_id: rec.client ? rec.client.id : undefined }, 25000);
    if (type === 'inst' && String(issued.number).indexOf('Avris/CHUGG/I.R/') !== 0) throw fail('The Google script gave a number that is not an installation number. Update the script.', 502);
    return enqueue(async () => {
      const r2 = await getRec(id);
      if (r2.cloud.number) return r2;
      const res = await pyJson('apply_fields', [dataOf(r2), JSON.stringify({ report_no: issued.number })]);
      r2.data = res.data;
      r2.cloud = { ...r2.cloud, number: issued.number, pending: 'full', error: '', seq: (r2.cloud.seq || 0) + 1 };
      logEvent(r2, r2.sent_by || '', 'number issued', issued.number);
      await putRec(r2);
      fire('avris-synced', id);
      return r2;
    });
  }

  // Uploads one report. The register row (small) goes first, then each file in its own request with the
  // Submission ID, then the row again with the file links. Files already uploaded for this version are skipped
  // on a retry, so a closed tab or a lost connection resumes where it stopped.
  const inflight = new Map();
  function cloudSave(id) {
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      const cl = window.AvrisCloud;
      let snap = await enqueue(() => getRec(id));
      if (!snap || !snap.cloud || !snap.cloud.pending || !cl.enabled()) return snap;
      if (snap.status !== 'sent' && (snap.cloud.pending === 'full' || snap.cloud.pending === 'issue')) return snap;   // reopened for editing: wait for the next Generate
      try {
        if (snap.cloud.pending === 'issue') {
          if (snap.deleted_at) return enqueue(async () => { const r2 = await getRec(id); r2.cloud.pending = ''; await putRec(r2); return r2; });
          snap = await issueNumber(id);
        }
        if (!snap.cloud.number) return snap;
        const wantFiles = snap.cloud.pending === 'full';
        const b = await enqueue(() => buildBundle(id, wantFiles));
        const base = { number: b.number, row: b.row, hour: b.hour, void: b.deleted, client_id: b.client_id || undefined };
        let folder = '';
        if (wantFiles) {
          const keep = b.files.filter((f) => f.sub === 'Photos').map((f) => f.name);
          folder = (await cl.call('begin', { number: b.number, customer: b.customer, keep }, 45000)).folder_url;
          await cl.call('row', { ...base, generated: true }, 45000);   // the report data first: it is in the register even if photos fail
          const up = snap.cloud.up && snap.cloud.up.seq === b.seq ? new Set(snap.cloud.up.names) : new Set();
          for (const f of b.files) {
            if (up.has(f.name)) continue;
            const b64 = await toB64(f.blob);
            // time allowed: a minute plus the file at 30 KB a second (a slow site connection), at most 5.5 minutes (the script's own limit is 6)
            await cl.call('files', { number: b.number, submission: id, items: [{ sub: f.sub, name: f.name, mime: f.mime, b64 }] }, Math.min(330000, 60000 + Math.round(b64.length / 30)));
            up.add(f.name);
            await enqueue(async () => { const r2 = await getRec(id); if (r2 && r2.cloud) { r2.cloud.up = { seq: b.seq, names: [...up] }; r2.cloud.progress = `${up.size} of ${b.files.length} files`; await putRec(r2); } });
            fire('avris-progress', id);
          }
        }
        const reg = await cl.call('row', { ...base, generated: wantFiles }, 45000);
        return await enqueue(async () => {
          const r2 = await getRec(id);
          r2.cloud = { ...r2.cloud, sheet_url: reg.sheet_url, saved_at: nowIso(), error: '', progress: '' };
          if (folder) r2.cloud.folder_url = folder;
          if ((r2.cloud.seq || 0) === b.seq) { r2.cloud.pending = ''; r2.cloud.up = null; }   // nothing changed while uploading
          else setTimeout(syncPending, 1500);                                                // it changed: send the latest version too
          await putRec(r2);
          fire('avris-synced', id);
          return r2;
        });
      } catch (e) {
        const msg = e.message;
        await enqueue(async () => {
          const r2 = await getRec(id);
          if (!(r2 && r2.cloud)) return;
          const same = r2.cloud.error === msg;
          r2.cloud.error = msg; r2.cloud.tries = (r2.cloud.tries || 0) + 1; r2.cloud.last_try = nowIso();
          // Offline is expected at a site and is not a failure. Online, the third failed try (or a new error after that) is reported.
          if (navigator.onLine !== false && window.AvrisMonitor && (r2.cloud.tries === 3 || (r2.cloud.tries > 3 && !same))) {
            window.AvrisMonitor.report('upload to the register', msg, { number: r2.cloud.number || r2.data.report_no, client: r2.client ? r2.client.id : '', by: r2.sent_by || '',
              details: `step: ${r2.cloud.pending}; try ${r2.cloud.tries}; ${r2.cloud.progress || ''}` });
          }
          await putRec(r2);
        });
        fire('avris-progress', id);
        throw e;
      }
    })();
    inflight.set(id, p);
    const done = () => inflight.delete(id);
    p.then(done, done);
    return p;
  }

  // ---------------------------------------------------------------- feedback (queued like everything else)
  const FB_QUEUE = 'feedback.queue';
  const feedbackQueue = async () => (await getKv(FB_QUEUE)) || [];
  async function sendFeedback(fb) {
    await enqueue(async () => { const q = await feedbackQueue(); q.push(fb); await putKv(FB_QUEUE, q); });
    fire('avris-progress');
    try { await flushFeedback(); } catch { /* stays queued */ }
    return { queued: (await feedbackQueue()).some((x) => x.id === fb.id) };
  }
  async function flushFeedback() {
    const cl = window.AvrisCloud;
    if (!cl.enabled() || navigator.onLine === false) return;
    for (const fb of await feedbackQueue()) {
      try { await cl.call('feedback', { feedback: fb, by: fb.by }, 120000); }
      catch (e) { if (cl.isNetwork(e) || e.code === 'HTTP' || e.code === 'BADREPLY') throw e; }   // a refusal is dropped, not retried forever
      await enqueue(async () => { await putKv(FB_QUEUE, (await feedbackQueue()).filter((x) => x.id !== fb.id)); });
    }
    fire('avris-progress');
  }

  /** Everything still waiting to upload: reports (number, data, files) and clients added offline. */
  async function outbox() {
    const items = [];
    for (const r of await allRecs()) {
      if (!(r.cloud && r.cloud.pending)) continue;
      if (r.status !== 'sent' && (r.cloud.pending === 'full' || r.cloud.pending === 'issue')) continue;
      items.push({ id: r.id, kind: 'report', customer: r.data.customer || '', number: r.cloud.number || '', step: r.cloud.pending === 'issue' ? 'number' : r.cloud.pending === 'full' ? 'files' : 'register',
        error: r.cloud.error || '', progress: r.cloud.progress || '', tries: r.cloud.tries || 0 });
    }
    for (const q of await clientQueue()) items.push({ kind: 'client', customer: q.fields.name, number: q.temp, step: 'client', error: '' });
    for (const f of await feedbackQueue()) items.push({ kind: 'feedback', customer: 'Feedback: ' + f.type, number: '', step: 'feedback', error: '' });
    return { items, syncing, online: navigator.onLine !== false };
  }

  // ---------------------------------------------------------------- email to the AVRIS team
  // The Apps Script sends it from the register's Google account, with the PDF and Word report attached.
  const EMAIL_DOMAINS = [];   // empty: any address (the Google script decides; see ALLOW_ANY_RECIPIENT)
  const CRM = 'service@avristech.com';   // always copied (Cc) on report emails
  const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i;
  const fail = (msg, status) => Object.assign(new Error(msg), { status });
  async function emailReport(id, body, who) {
    const cl = window.AvrisCloud;
    if (!cl.enabled()) throw fail('Email is sent through Google Drive. Connect it in Settings first.', 400);
    const to = [...new Set((Array.isArray(body.to) ? body.to : String(body.to || '').split(/[,;\s]+/))
      .map((a) => String(a).trim().toLowerCase()).filter(Boolean))];
    if (!to.length) throw fail('Add at least one email address.', 400);
    const bad = to.find((a) => !EMAIL_RE.test(a));
    if (bad) throw fail(`"${bad}" is not an email address.`, 400);
    if (navigator.onLine === false) throw fail('No internet connection. Email needs one. Try again when you are back online.', 503);
    const note = String(body.note || '').slice(0, 2000);
    const pack = await enqueue(async () => {
      const rec = await getRec(id);
      if (!rec) throw fail('That report was not found.', 404);
      if (rec.deleted_at) throw fail('This report is in the trash.', 409);
      if (rec.status !== 'sent') throw fail('Generate the report first, then email it.', 409);
      const dj = dataOf(rec), pj = photosOf(rec), pm = await photoMap(rec);
      const base = await py('safe_name', [dj]);
      const attachments = [];
      for (const k of ['pdf', 'docx']) {
        const bytes = await py('export', [dj, pj, k], pm);
        attachments.push({ name: `${base}.${k}`, mime: TYPES[k], b64: await toB64(new Blob([bytes], { type: TYPES[k] })) });
      }
      const mail = await pyJson('email_content', [dj, pj, JSON.stringify({
        note, sender: who, folder_url: (rec.cloud && rec.cloud.folder_url) || '', files: attachments.map((a) => a.name) })]);
      return { attachments, mail, number: rec.data.report_no, customer: rec.data.customer };
    });
    let res;
    try {
      res = await cl.call('email', { to, cc: [CRM], subject: pack.mail.subject, text: pack.mail.text, html: pack.mail.html,
        attachments: pack.attachments, number: pack.number, customer: pack.customer, by: who }, 120000);
    } catch (e) {
      const msg = /unknown request/i.test(e.message || '')
        ? 'The Google script is an older version without email. Update it from cloud/Code.gs (see cloud/SETUP.md, step 5).'
        : /permission|authori[sz]/i.test(e.message || '')
          ? 'The Google script needs permission to send email. Open the script, run setup once and allow it (cloud/SETUP.md, step 5).'
          : e.message;
      await enqueue(async () => { const r2 = await getRec(id); if (r2) { r2.email_status = 'failed: ' + msg; logEvent(r2, who, 'email failed', msg.slice(0, 120)); await putRec(r2); } });
      throw fail(msg, 502);
    }
    const sent = (res.sent_to || to).join(', ');
    return enqueue(async () => {
      const r2 = await getRec(id);
      r2.email_status = 'sent to ' + sent;
      logEvent(r2, who, 'emailed to AVRIS team', sent);
      await touch(r2, who);
      return r2;
    });
  }

  // ---------------------------------------------------------------- tell the customer by email (when WhatsApp did not go)
  async function notifyCustomer(id, who, body) {
    const want = [...new Set((Array.isArray((body || {}).to) ? body.to : []).map((a) => String(a || '').trim().toLowerCase()).filter(Boolean))];
    if (!want.length) throw fail('Add at least one email address to Sent to.', 400);
    if (want.length > 15) throw fail('Too many addresses. Keep it to 15.', 400);
    const badAddr = want.find((a) => !EMAIL_RE.test(a));
    if (badAddr) throw fail(`"${badAddr}" is not an email address.`, 400);
    const cl = window.AvrisCloud;
    if (!cl.enabled()) throw fail('Email is sent through Google Drive. Connect it in Settings first.', 400);
    if (navigator.onLine === false) throw fail('No internet connection. Try again when you are back online.', 503);
    const pack = await enqueue(async () => {
      const rec = await getRec(id);
      if (!rec) throw fail('That report was not found.', 404);
      if (rec.status !== 'sent') throw fail('Generate the report first.', 409);
      if (rec.cloud && !rec.cloud.number) throw fail('The report is waiting for its number. It gets one when the phone is online; then send it.', 409);
      if (!rec.send_ids) rec.send_ids = {};
      if (!rec.send_ids.notify) { rec.send_ids.notify = uuid(); await putRec(rec); }   // the same ID on every retry until it goes
      const dj = dataOf(rec), pj = photosOf(rec), pm = await photoMap(rec);
      const mail = await pyJson('notice_content', [dj, pj]);
      const base = await py('safe_name', [dj]);
      const bytes = await py('export', [dj, pj, 'pdf', 'team'], pm);   // the one report document
      const att = { name: `${base}.pdf`, mime: TYPES.pdf, b64: await toB64(new Blob([bytes], { type: TYPES.pdf })) };
      return { mail, att, number: rec.data.report_no, customer: rec.data.customer, send_id: rec.send_ids.notify };
    });
    const payload = { subject: pack.mail.subject, text: pack.mail.text, html: pack.mail.html,
      attachments: [pack.att], number: pack.number, customer: pack.customer, by: who, send_id: pack.send_id };
    // service@ is always copied (Cc), whatever is in the list. Scripts before protocol 4 have no Cc, so it goes in To there.
    const to = want.filter((a) => a !== CRM);
    let proto = 1;
    try { proto = await cl.protocol(); } catch { proto = 1; }
    const send = proto >= 4 ? { to, cc: [CRM] } : { to: [...to, CRM] };
    if (!send.to.length) throw fail('Add the customer email address.', 400);
    try {
      try { await cl.call('notify', { ...payload, ...send }, 120000); }
      catch (e1) {
        // An older Google script has no customer email yet: send it through its team email instead (same Gmail, any address).
        if (!/unknown request/i.test(e1.message || '')) throw e1;
        await cl.call('email', { ...payload, to: [...to, CRM] }, 120000);
      }
    } catch (e) {
      const msg = /outside AVRIS/i.test(e.message || '')
        ? 'The Google script only emails AVRIS addresses. Update it from cloud/Code.gs (cloud/SETUP.md, step 6) so it can email customers.'
        : e.message;
      await enqueue(async () => { const r2 = await getRec(id); if (r2) { logEvent(r2, who, 'customer email failed', msg.slice(0, 120)); await putRec(r2); } });
      throw fail(msg, 502);
    }
    return enqueue(async () => {
      const r2 = await getRec(id);
      r2.notice_email = { via: 'email', to: to.join(', '), cc: CRM, at: nowIso(), by: who };
      if (r2.send_ids) delete r2.send_ids.notify;   // a later resend is a new email
      logEvent(r2, who, 'report emailed', to.join(', ') + ' (cc ' + CRM + ')');
      markPending(r2, 'row');
      await touch(r2, who);
      setTimeout(syncPending, 50);
      return r2;
    });
  }

  // Sends every report that is not yet in Google Drive. Called on start, when the app comes back to the
  // screen, when the connection returns, after each change and every minute; a call made while a run is
  // going is not lost, it starts one more run.
  let syncing = false, again = false;
  async function syncPending() {
    if (!window.AvrisCloud.enabled() || navigator.onLine === false) return;
    if (syncing) { again = true; return; }
    syncing = true;
    try {
      try { await flushClientQueue(false); } catch { /* offline or refused: retried on the next run */ }
      try { await flushFeedback(); } catch { /* offline: retried on the next run */ }
      do {
        again = false;
        for (const r of await allRecs()) {
          if (!(r.cloud && r.cloud.pending)) continue;
          if ((r.cloud.pending === 'full' || r.cloud.pending === 'issue') && r.status !== 'sent') continue;   // reopened for editing: waits for Generate
          try { await cloudSave(r.id); } catch (e) { if (window.AvrisCloud.isNetwork(e)) { again = false; break; } }
        }
      } while (again);
    } finally { syncing = false; }
  }
  const hasPending = async () => (await clientQueue()).length > 0 || (await feedbackQueue()).length > 0 || (await allRecs()).some((r) => r.cloud && r.cloud.pending && !((r.cloud.pending === 'full' || r.cloud.pending === 'issue') && r.status !== 'sent'));

  // ---------------------------------------------------------------- clients
  // The client list (with every report's summary) is cached on the device, so search, prefill and Previous visits
  // work offline. It is refreshed whenever the app is online. A client added while offline gets a temporary ID
  // (NEW-xxxxxx) and waits in a queue; it is sent with a ref, so a retry never makes a duplicate, and the real
  // AVC ID replaces the temporary one in every report on the device. Generate needs the real ID.
  const CL_CACHE = 'clients.cache', CL_QUEUE = 'clients.queue';
  const PLANT_SIZES = [75, 150, 225, 300, 375, 450, 525].map((n) => `CHUGG ${n}`);
  const isTemp = (id) => /^NEW-/.test(String(id || ''));
  // Client names and contacts, so crash reports can blank them out (see monitor.js).
  const clientNames = (c) => { window.__avrisClientNames = (c.clients || []).flatMap((x) => [x.name, [x.name, x.site].filter(Boolean).join(', '), x.contact, x.address]).filter((v) => v && v.length >= 3); };
  setTimeout(() => { clientsCache().then(clientNames).catch(() => {}); }, 1500);
  const clientsCache = async () => (await getKv(CL_CACHE)) || { clients: [], reports: [], at: '' };
  const clientQueue = async () => (await getKv(CL_QUEUE)) || [];
  const fire = (name, detail) => setTimeout(() => { try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch { /* old browser */ } }, 0);
  let clRefresh = null;
  function refreshClients() {
    const cl = window.AvrisCloud;
    if (!cl.enabled() || navigator.onLine === false) return Promise.resolve(null);
    if (clRefresh) return clRefresh;
    clRefresh = (async () => {
      try {
        await flushClientQueue(false);
        const r = await cl.call('clients', {}, 45000);
        const data = { clients: r.clients || [], reports: r.reports || [], staff: r.staff || [], at: r.at || nowIso() };
        await putKv(CL_CACHE, data);
        clientNames(data);
        fire('avris-clients');
        return data;
      } finally { clRefresh = null; }
    })();
    return clRefresh;
  }
  // Sends queued provisional clients. inQueue: already inside the write queue (the Generate route).
  async function flushClientQueue(inQueue) {
    const cl = window.AvrisCloud;
    const q = await clientQueue();
    if (!q.length || !cl.enabled() || navigator.onLine === false) return;
    for (const item of q) {
      const r = await cl.call('client_new', { client: item.fields, ref: item.ref, by: item.by, report_type: item.report_type }, 45000);
      const swap = async () => {
        for (const rec of await allRecs()) {
          if (rec.client && rec.client.id === item.temp) { rec.client = { ...rec.client, id: r.client_id, status: r.status || 'Provisional' }; logEvent(rec, item.by, 'customer sent', r.client_id); await putRec(rec); }
        }
        const rest = (await clientQueue()).filter((x) => x.ref !== item.ref);
        await putKv(CL_QUEUE, rest);
        const cache = await clientsCache();
        if (!cache.clients.some((c) => c.id === r.client_id)) cache.clients.push({ ...fromFields(item.fields), id: r.client_id, status: r.status || 'Provisional' });
        await putKv(CL_CACHE, cache);
      };
      if (inQueue) await swap(); else await enqueue(swap);
    }
    fire('avris-clients');
  }
  const fromFields = (f) => ({ name: f.name || '', site: f.site || '', address: f.address || '', city: f.city || '', contact: f.contact || '',
    designation: f.designation || '', mobile: f.mobile || '', email: f.email || '', size: f.size || '' });
  const digits = (s) => String(s || '').replace(/\D/g, '');
  const normTxt = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  // Every client the device knows: the cache, plus clients added here and not yet sent.
  async function knownClients() {
    const cache = await clientsCache();
    const queued = (await clientQueue()).map((x) => ({ ...fromFields(x.fields), id: x.temp, status: 'Provisional', queued: true }));
    return { cache, list: [...cache.clients, ...queued], queued: queued.length };
  }
  function clientName(c) { return [c.name, c.site].filter(Boolean).join(', '); }
  /** A client by ID; a merged one resolves to the client it was merged into. */
  function resolveClient(list, id) {
    let c = list.find((x) => x.id === id);
    for (let i = 0; c && c.merged_into && i < 10; i++) c = list.find((x) => x.id === c.merged_into) || c;
    return c || null;
  }
  async function searchClients(q) {
    const { cache, list, queued } = await knownClients();
    const live = list.filter((c) => c.status !== 'Merged');
    const t = normTxt(q), d = digits(q);
    let hits;
    if (!t) hits = live.filter((c) => c.status === 'Provisional').concat(live.filter((c) => c.status !== 'Provisional').slice(-15).reverse());
    else {
      const idq = /^(avc|new)?[- ]?\d+$/i.test(q.trim()) ? q.trim().toUpperCase().replace(/\s/g, '') : '';
      const words = t.split(' ');
      hits = live.filter((c) => {
        if (idq && (c.id === idq || c.id.endsWith(idq.replace(/^(AVC|NEW)-?/, '').padStart(4, '0')) || c.id.replace('-', '') === idq)) return true;
        if (d.length >= 4 && digits(c.mobile).includes(d)) return true;
        const hay = normTxt([c.id, c.name, c.site, c.city, c.address, c.contact].join(' '));
        return words.every((w) => hay.includes(w));
      });
      const score = (c) => (c.id === idq ? 0 : normTxt(c.name).startsWith(t) ? 1 : 2);
      hits.sort((a, b) => score(a) - score(b) || clientName(a).localeCompare(clientName(b)));
    }
    return { clients: hits.slice(0, 40), at: cache.at, count: live.length, queued };
  }
  const dkey = (s) => { const x = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '')); return x ? x[3] + x[2].padStart(2, '0') + x[1].padStart(2, '0') : ''; };
  /** The client's reports: from the register (cache) and any on this device not in it yet. Newest first. */
  async function clientVisits(id) {
    const { cache, list } = await knownClients();
    const ids = new Set([id, ...list.filter((c) => c.merged_into === id).map((c) => c.id)]);
    const out = cache.reports.filter((r) => ids.has(r.client));
    const known = new Set(out.map((r) => r.no));
    for (const rec of await allRecs()) {
      if (rec.deleted_at || !rec.client || !ids.has(rec.client.id)) continue;
      const no = (rec.cloud && rec.cloud.number) || '';
      if (no && known.has(no)) continue;
      out.push({ no: no || 'Draft (no number yet)', client: rec.client.id, type: isInst(rec) ? 'INST' : isPost(rec) ? 'P.I' : 'S.A', visit: rec.data.visit_date,
        status: rec.status === 'sent' ? 'Completed' : 'Draft', by: rec.data.prepared_by, local: rec.id, fill: {} });
    }
    out.sort((a, b) => dkey(b.visit).localeCompare(dkey(a.visit)) || String(b.no).localeCompare(String(a.no)));
    return out;
  }
  /** Fields for a new report from the client and its earlier reports. Only empty fields are filled. */
  function prefill(type, c, visits) {
    const f = {};
    const name = clientName(c);
    if (name) f.customer = name;
    if (c.address || c.city) f.address = [c.address, c.address && c.city && !normTxt(c.address).includes(normTxt(c.city)) ? c.city : (c.address ? '' : c.city)].filter(Boolean).join(', ');
    if (c.contact || c.mobile || c.email) f.people = [{ name: c.contact || '', designation: c.designation || '', contact: digits(c.mobile).slice(-10), email: c.email || '' }];
    const latest = (t) => visits.find((r) => r.type === t && r.status !== 'Void' && !r.local) || null;
    const sa = latest('S.A'), ins = latest('INST'), pi = latest('P.I');
    const g = (r, k) => (r && r.fill && r.fill[k]) || '';
    const size = [c.size, g(ins, 'size'), g(pi, 'model'), g(sa, 'plant')].find((v) => PLANT_SIZES.includes(v));
    if (type === POST_TYPE) {
      if (size) f.plant_model = size;
      const serial = c.serial || g(ins, 'plant_no') || g(pi, 'serial');
      if (serial) f.serial_no = serial;
      const inst = c.installed || g(ins, 'installed') || g(pi, 'installed');
      if (inst) f.install_date = inst;
      const comm = c.commissioned || g(pi, 'commissioned');
      if (comm) f.commission_date = comm;
      const meter = digits(g(pi, 'meter'));
      if (meter.length === 7) { f.prev_reading = meter; f.prev_reading_date = pi.visit; }
    } else if (type === INST_TYPE) {
      if (size) f.plant_model = size;
    } else if (sa) {
      if (g(sa, 'site_type')) f.site_type = g(sa, 'site_type');
      if (g(sa, 'served')) f.served = g(sa, 'served');
    }
    return f;
  }
  const blank = (v) => (Array.isArray(v) ? !v.some((p) => p && (p.name || p.contact || p.email)) : !String(v == null ? '' : v).trim());
  /** Puts a client on a draft and fills its empty fields. Runs inside the write queue. */
  async function attachClient(rec, id, who) {
    const { list } = await knownClients();
    const c = resolveClient(list, id);
    if (!c) throw fail('That customer is not in the list on this device. Refresh the customer list and try again.', 404);
    const visits = await clientVisits(c.id);
    const fields = prefill(typeOf(rec), c, visits);
    const done = [];
    for (const [k, v] of Object.entries(fields)) {
      if (!blank(rec.data[k]) && !(rec.data.examples || []).includes(k)) continue;
      try { const r = await pyJson('apply_fields', [dataOf(rec), JSON.stringify({ [k]: v })]); rec.data = r.data; done.push(k); } catch { /* a value the form does not accept: leave it for the person */ }
    }
    rec.client = { id: c.id, status: c.status, name: clientName(c) };
    logEvent(rec, who, 'client', `${c.id}${done.length ? ' (filled: ' + done.join(', ') + ')' : ''}`);
    return done;
  }
  /** Adds a client from the field. Online: sent at once. Offline or no answer: queued with a temporary ID. Never blocks. */
  async function newClient(body, who) {
    const f = body && body.client ? body.client : {};
    const fields = {};
    for (const k of ['name', 'site', 'address', 'city', 'contact', 'designation', 'mobile', 'email', 'size']) fields[k] = String(f[k] || '').trim().slice(0, k === 'address' ? 400 : 120);
    if (!fields.name) throw fail('Type the customer name.', 400);
    fields.mobile = digits(fields.mobile).slice(-10);
    fields.email = fields.email.toLowerCase();
    if (fields.email && !EMAIL_RE.test(fields.email)) throw fail(`"${fields.email}" is not an email address.`, 400);
    const ref = uuid(), cl = window.AvrisCloud;
    const report_type = String((body || {}).report_type || '');
    if (cl.enabled() && navigator.onLine !== false) {
      try {
        const r = await cl.call('client_new', { client: fields, ref, by: who, report_type }, 25000);
        await enqueue(async () => { const cache = await clientsCache(); cache.clients.push({ ...fields, id: r.client_id, status: r.status || 'Provisional' }); await putKv(CL_CACHE, cache); });
        fire('avris-clients');
        return { client: { ...fields, id: r.client_id, status: r.status || 'Provisional' }, sent: true };
      } catch (e) {
        if (!cl.isNetwork(e) && e.code !== 'HTTP' && e.code !== 'BADREPLY') throw fail(e.message, 400);   // a real refusal, such as a bad email
      }
    }
    const temp = 'NEW-' + ref.slice(0, 6).toUpperCase();
    await enqueue(async () => { const q = await clientQueue(); q.push({ ref, temp, fields, by: who, report_type, at: nowIso() }); await putKv(CL_QUEUE, q); });
    fire('avris-clients');
    return { client: { ...fields, id: temp, status: 'Provisional', queued: true }, sent: false };
  }

  // ---------------------------------------------------------------- router
  async function route(method, path, body, who) {
    const url = new URL(path, 'http://local');
    const p = url.pathname, q = url.searchParams;
    who = (who || 'Someone').trim() || 'Someone';
    let m;

    if (p === '/api/meta' && method === 'GET') {
      const meta = await pyJson('meta');
      return J({ meta: { ...meta, email_enabled: window.AvrisCloud.enabled(), default_recipients: [], allowed_email_domains: EMAIL_DOMAINS, local: true, cloud: window.AvrisCloud.enabled() } });
    }

    if (p === '/api/reports' && method === 'GET') {
      const tab = q.get('tab') || 'drafts', term = (q.get('q') || '').toLowerCase();
      let recs = await allRecs();
      recs = recs.filter((r) => (tab === 'trash' ? !!r.deleted_at : !r.deleted_at && (tab === 'all' || (tab === 'drafts' ? r.status === 'draft' : r.status === 'sent'))));
      if (term) recs = recs.filter((r) => [r.data.customer, r.data.report_no, r.author].join(' ').toLowerCase().includes(term));
      recs.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
      return J({ reports: recs.map(summary) });
    }

    if (p === '/api/reports' && method === 'POST') {
      let made;
      const want = body && body.report_type;
      const type = want === POST_TYPE || want === INST_TYPE ? want : 'Pre-installation';
      const me = who === 'Someone' ? '' : who;
      if (window.AvrisCloud.enabled()) {
        // The official number is issued centrally when the report is generated, so a draft carries a placeholder.
        made = await pyJson('blank', [1, me, type]);
        made.data.report_no = `${made.prefix}---/${made.fy}`;
      } else {
        const fy = fyOf();
        const ckey = (type === POST_TYPE ? 'counter:PI:' : type === INST_TYPE ? 'counter:IR:' : 'counter:') + fy;   // each type has its own series
        const all = await allRecs();
        const used = new Set(all.map((r) => r.data.report_no));
        let n = (await getKv(ckey)) || 0;
        do { n += 1; made = await pyJson('blank', [n, me, type]); } while (used.has(made.data.report_no));
        await putKv(ckey, n);
      }
      const ts = nowIso();
      const rec = { id: uuid(), status: 'draft', lead_status: 'New', version: 1, created: ts, updated: ts, updated_by: who, author: who,
        deleted_at: '', sent_at: '', data: made.data, photos: [], events: [], derived: {} };
      logEvent(rec, who, 'created', type);
      if (body && body.client_id) { try { await attachClient(rec, String(body.client_id), who); } catch (e) { return E(e.message, e.status || 400); } }
      await touch(rec, who, { bump: false });
      return J({ report: await reportOut(rec) }, 201);
    }

    if (p === '/api/clients' && method === 'GET') return J(await searchClients(q.get('q') || ''));
    if (p === '/api/staff' && method === 'GET') return J({ staff: (await clientsCache()).staff || [] });
    if (p === '/api/wa-pending' && method === 'GET') {
      const out = (await allRecs()).filter((r) => r.wa_pending && !r.deleted_at).map((r) => ({ id: r.id, customer: r.data.customer, cust_name: r.data.cust_name,
        number: (r.cloud && r.cloud.number) || r.data.report_no, to: r.wa_pending.to, at: r.wa_pending.at }));
      return J({ pending: out });
    }
    if ((m = /^\/api\/clients\/((?:AVC|NEW)-[A-Z0-9]+)$/.exec(p)) && method === 'GET') {
      const { list } = await knownClients();
      const c = resolveClient(list, m[1]);
      if (!c) return E('That customer is not in the list on this device. Refresh the customer list.', 404);
      return J({ client: c, asked: m[1], visits: await clientVisits(c.id) });
    }
    if ((m = /^\/api\/reports\/([a-f0-9]+)\/client$/.exec(p)) && method === 'PUT') {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      const bad = needEditable(rec); if (bad) return bad;
      let done;
      try { done = await attachClient(rec, String((body || {}).client_id || ''), who); } catch (e) { return E(e.message, e.status || 400); }
      await touch(rec, who);
      if (rec.cloud && rec.cloud.number) { markPending(rec, 'row'); await putRec(rec); setTimeout(syncPending, 50); }
      return J({ report: await reportOut(rec), filled: done });
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)$/.exec(p))) {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      if (method === 'GET') return J({ report: await reportOut(rec) });
      if (method === 'PUT') {
        const bad = needEditable(rec); if (bad) return bad;
        if (!body || typeof body.fields !== 'object') return E('Expected JSON.');
        // Prepared by is the signed-in person, set when the report is made. It cannot be typed over.
        if ('prepared_by' in body.fields) {
          delete body.fields.prepared_by;
          if (!String(rec.data.prepared_by || '').trim() && who !== 'Someone') body.fields.prepared_by = who;
          if (!Object.keys(body.fields).length) return J({ report: await reportOut(rec) });
        }
        let res;
        try { res = await pyJson('apply_fields', [dataOf(rec), JSON.stringify(body.fields)]); } catch (e) { return E(e.message); }
        if (res.data.report_no !== rec.data.report_no) {
          const dup = (await allRecs()).some((r) => r.id !== rec.id && r.data.report_no === res.data.report_no);
          if (dup) return E('That report number is already used by another report.', 409);
        }
        let d = null;
        if (res.changed.length) {
          rec.data = res.data;
          logEvent(rec, who, 'edited', res.changed.join(', '), true);
          d = await touch(rec, who);
        } else d = await pyJson('derive', [dataOf(rec), photosOf(rec)]);
        return J({ ok: true, version: rec.version, stale: false, missing_count: d.missing_count, size: d.size, editors: [] });
      }
      if (method === 'DELETE') {
        if (rec.status === 'sent' && !isAdmin()) return E('Only the master login can delete a completed report.', 403);
        if (!rec.deleted_at) { rec.deleted_at = nowIso(); logEvent(rec, who, 'moved to trash'); markPending(rec, 'row'); await touch(rec, who); setTimeout(syncPending, 50); }
        return J({ ok: true });
      }
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)\/sync$/.exec(p)) && method === 'GET') {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      return J({ changed: rec.version !== parseInt(q.get('v'), 10), version: rec.version, updated_by: rec.updated_by, editors: [] });
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)\/(restore|reopen|send|email|lead|layout|previewed|prevhour|notice)$/.exec(p))) {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      const act = m[2];
      if (act === 'restore' && method === 'POST') { rec.deleted_at = ''; logEvent(rec, who, 'restored from trash'); markPending(rec, 'row'); await touch(rec, who); setTimeout(syncPending, 50); return J({ ok: true }); }
      if (act === 'reopen' && method === 'POST') {
        if (!isAdmin()) return E('Only the master login can reopen a completed report.', 403);
        if (rec.deleted_at) return E('Restore this report from the trash first.', 409);
        if (rec.status === 'sent') { rec.status = 'draft'; logEvent(rec, who, 'reopened for editing'); await touch(rec, who); }
        return J({ report: await reportOut(rec) });
      }
      if (act === 'previewed' && method === 'POST') {
        const view = String((body || {}).view || '');
        if (!PREVIEW_VIEWS.includes(view)) return E('Unknown preview view.');
        if (rec.status !== 'draft') return J({ ok: true, views: PREVIEW_VIEWS });
        const hash = dataHash(rec);
        const views = rec.preview && rec.preview.hash === hash ? [...new Set([...(rec.preview.views || []), view])] : [view];
        rec.preview = { hash, views, at: nowIso(), by: who };
        await putRec(rec);   // not an edit: the version stays, so nobody else is told the report changed
        return J({ ok: true, views, preview_ok: previewOk(rec) });
      }
      if (act === 'prevhour' && method === 'GET') {
        // the latest hour metre reading for the same customer on this device, from another post-installation report
        const name = String(rec.data.customer || '').trim().toLowerCase();
        if (!name) return J({ found: null });
        const hits = (await allRecs()).filter((r) => r.id !== rec.id && !r.deleted_at && isPost(r) && r.status === 'sent'
          && String(r.data.customer || '').trim().toLowerCase() === name && String(r.data.hour_reading || '').trim());
        const key = (r) => { const x = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(r.data.visit_date || ''); return x ? x[3] + x[2] + x[1] : ''; };
        hits.sort((a, b) => key(b).localeCompare(key(a)));
        const h = hits[0];
        return J({ found: h ? { reading: h.data.hour_reading, date: h.data.visit_date, report_no: h.data.report_no } : null });
      }
      if (act === 'notice' && method === 'POST') {
        // WhatsApp goes through a wa.me link, so the app cannot see whether it was sent. The person is asked when they
        // come back; No, or no answer within 10 minutes, is a failure: logged in Errors and the admins are alerted.
        const via = String((body || {}).via || '');
        if (!['whatsapp', 'whatsapp_opened', 'whatsapp_no', 'whatsapp_timeout'].includes(via)) return E('Unknown notice.');
        if (rec.status !== 'sent') return E('Generate the report first.', 409);
        const to = String((body || {}).to || (rec.wa_pending && rec.wa_pending.to) || '').slice(0, 40);
        if (via === 'whatsapp_opened') {
          rec.wa_pending = { to, at: nowIso(), by: who };
          logEvent(rec, who, 'WhatsApp opened', to);
        } else if (via === 'whatsapp') {
          rec.notice_wa = { via, to, at: nowIso(), by: who };
          rec.wa_pending = null; rec.wa_fail = null;
          logEvent(rec, who, 'customer notified on WhatsApp', to);
        } else {
          if (!rec.wa_pending && via === 'whatsapp_timeout') return J({ report: await reportOut(rec) });   // answered meanwhile
          const opened = rec.wa_pending ? rec.wa_pending.at : '';
          rec.wa_fail = { reason: via === 'whatsapp_no' ? 'said No' : 'not confirmed within 10 minutes', to, at: nowIso(), opened, by: who };
          rec.wa_pending = null;
          logEvent(rec, who, 'WhatsApp not sent', rec.wa_fail.reason);
          if (window.AvrisMonitor) window.AvrisMonitor.report('WhatsApp not sent', via === 'whatsapp_no'
            ? `${who} said the WhatsApp message to the customer did not send`
            : 'The WhatsApp message was opened but not confirmed within 10 minutes', { number: (rec.cloud && rec.cloud.number) || rec.data.report_no, client: rec.client ? rec.client.id : '', by: who, sentry: false });
        }
        markPending(rec, 'row'); await touch(rec, who); setTimeout(syncPending, 50);
        return J({ report: await reportOut(rec) });
      }
      if (act === 'send' && method === 'POST') {
        const bad = needEditable(rec); if (bad) return bad;
        if (!previewOk(rec)) return E('Open the preview first and check every page, then generate.', 409, { preview: true });
        if (!String(rec.data.prepared_by || '').trim() && who !== 'Someone') rec.data = (await pyJson('apply_fields', [dataOf(rec), JSON.stringify({ prepared_by: who })])).data;
        const tidied = await pyJson('tidy', [dataOf(rec)]);   // capital letters on names, places and sentences
        if (tidied.changed.length) { rec.data = tidied.data; logEvent(rec, who, 'capitalisation tidied', tidied.changed.join(', ')); }
        const d = await pyJson('derive', [dataOf(rec), photosOf(rec)]);
        if (d.missing.length) return E('Some required details are still missing.', 400, { missing: d.missing });
        if (!(rec.client && rec.client.id)) return E('Pick the customer for this report first.', 409, { client: true });
        rec.sent_by = who;
        if (window.AvrisCloud.enabled()) {
          // Generate never waits on the network for long. Online, the number is issued now. Offline, or when the
          // register does not answer, the report is completed on the phone and waits in the outbox for its number.
          let issued = null, why = '';
          if (!(rec.cloud && rec.cloud.number)) {
            if (navigator.onLine === false) why = 'No internet. It gets its number and uploads when the phone is online.';
            else {
              try {
                if (isTemp(rec.client.id)) { await flushClientQueue(true); rec.client = (await getRec(rec.id)).client; }
                if (isTemp(rec.client.id)) throw new Error('The new customer is not sent yet.');
                issued = await window.AvrisCloud.call('issue', { draft: rec.id, by: who, type: isInst(rec) ? 'inst' : isPost(rec) ? 'post' : 'pre', client_id: rec.client.id }, 25000);
                if (isInst(rec) && String(issued.number).indexOf('Avris/CHUGG/I.R/') !== 0) return E('The Google script gave a number that is not an installation number. Update the script (cloud/SETUP.md, step 8).', 502);
              } catch (e) { why = e.message; }
            }
            if (issued) {
              const res = await pyJson('apply_fields', [dataOf(rec), JSON.stringify({ report_no: issued.number })]);
              rec.data = res.data;
              rec.cloud = { number: issued.number, pending: '', error: '', saved_at: '', folder_url: '', sheet_url: '', seq: 0 };
              logEvent(rec, who, 'number issued', issued.number);
            } else {
              rec.cloud = { number: '', pending: 'issue', error: why, saved_at: '', folder_url: '', sheet_url: '', seq: (rec.cloud && rec.cloud.seq) || 0 };
              logEvent(rec, who, 'waiting to upload', why.slice(0, 120));
            }
          }
          markPending(rec, 'full');
        }
        const first = !rec.sent_at;
        rec.status = 'sent';
        if (first) rec.lead_status = 'New';
        rec.sent_at = nowIso();
        logEvent(rec, who, first ? 'report completed' : 'report completed again');
        await touch(rec, who);
        return J({ report: await reportOut(rec) });
      }
      if (act === 'email') return E('Use the Email to AVRIS team button on the report screen.', 405);
      if (act === 'lead' && method === 'PUT') {
        const status = String((body || {}).lead_status || '');
        const meta = await pyJson('meta');
        if (!meta.lead_status.includes(status)) return E('Unknown lead status.');
        if (rec.status !== 'sent') return E('Only completed reports are leads.', 409);
        if (rec.lead_status !== status) { rec.lead_status = status; logEvent(rec, who, 'lead status', status); await touch(rec, who); }
        return J({ ok: true, lead_status: status });
      }
      if (act === 'layout' && method === 'GET') return new Response(await py('layout', [dataOf(rec), photosOf(rec), 'team']), { headers: { 'Content-Type': 'application/json' } });
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)\/export\/(pdf|docx|csv|zip)$/.exec(p)) && method === 'GET') {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      const bytes = m[2] === 'zip' ? await py('bundle', [dataOf(rec), photosOf(rec)], await photoMap(rec)) : await py('export', [dataOf(rec), photosOf(rec), m[2], 'team'], await photoMap(rec));
      const name = await py('safe_name', [dataOf(rec)]);
      return attachment(bytes, TYPES[m[2]], `${name}.${m[2]}`);
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)\/photos$/.exec(p)) && method === 'POST') {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      const bad = needEditable(rec); if (bad) return bad;
      const files = body instanceof FormData ? body.getAll('photos') : [];
      if (!files.length) return E('No photos received.');
      const maxP = isInst(rec) ? MAX_PHOTOS_INST : MAX_PHOTOS;
      if (rec.photos.length + files.length > maxP) return E(`A report can hold up to ${maxP} photos.`);
      const added = [];
      for (const f of files) {
        const buf = await f.arrayBuffer();
        if (buf.byteLength > MAX_PHOTO_BYTES) return E('That photo is too large.');
        const kind = sniff(buf);
        if (!kind) return E('That file is not a supported image. Please use a JPEG or PNG photo.');
        const fit = body instanceof FormData && ['fill', 'whole'].includes(String(body.get('fit'))) ? String(body.get('fit')) : 'fill';
        added.push({ file: `${uuid()}.${kind}`, fit, blob: new Blob([buf], { type: kind === 'jpg' ? 'image/jpeg' : 'image/png' }) });
      }
      const want = body instanceof FormData ? String(body.get('tag') || '') : '';
      const meta = want ? await pyJson('meta') : null;
      const tagOk = (x) => !!meta && (isInst(rec) ? meta.inst_photo_tags : meta.photo_tags).includes(x);
      const tag = tagOk(want) ? want : '';
      if (isInst(rec) && tag && rec.photos.filter((x) => x.tag === tag).length + added.length > meta.inst_photo_max) return E(`Up to ${meta.inst_photo_max} photos per row. Remove one first.`);
      if (tag === (meta && meta.hour_tag)) {   // one hour metre photo per report: a new one replaces the old
        for (const old of rec.photos.filter((x) => x.tag === tag)) await delPhoto(rec.id, old.file);
        rec.photos = rec.photos.filter((x) => x.tag !== tag);
      }
      for (const a of added) { await putPhoto(rec.id, a.file, a.blob); rec.photos.push({ file: a.file, caption: tag && tag === meta.hour_tag ? 'Hour metre reading' : '', tag, fit: a.fit }); }
      logEvent(rec, who, 'photo added', String(added.length));
      await touch(rec, who);
      return J({ report: await reportOut(rec) });
    }

    if ((m = /^\/api\/reports\/([a-f0-9]+)\/photos\/([A-Za-z0-9.]+)$/.exec(p))) {
      const rec = await getRec(m[1]);
      if (!rec) return E('That report was not found.', 404);
      const ph = rec.photos.find((x) => x.file === m[2]);
      if (!ph) return E('That photo was not found.', 404);
      if (method === 'GET') { const b = await getPhoto(rec.id, ph.file); return b ? new Response(b, { headers: { 'Content-Type': b.type || 'image/jpeg' } }) : E('That photo was not found.', 404); }
      const bad = needEditable(rec); if (bad) return bad;
      if (method === 'PUT') {
        ph.caption = String((body || {}).caption ?? ph.caption).slice(0, 300);
        const tag = String((body || {}).tag ?? ph.tag);
        const meta = await pyJson('meta');
        ph.tag = tag && (isInst(rec) ? meta.inst_photo_tags : meta.photo_tags).includes(tag) ? tag : '';
        const fit = String((body || {}).fit ?? ph.fit ?? 'fill');
        ph.fit = fit === 'whole' ? 'whole' : 'fill';
        await touch(rec, who);
        return J({ ok: true });
      }
      if (method === 'DELETE') {
        rec.photos = rec.photos.filter((x) => x.file !== m[2]);
        await delPhoto(rec.id, m[2]);
        logEvent(rec, who, 'photo removed');
        await touch(rec, who);
        return J({ ok: true });
      }
    }

    if ((m = /^\/api\/logo\/(avris|chugg|iso|avrislh)$/.exec(p)) && method === 'GET') {
      return new Response(await py('logo', [m[1]]), { headers: { 'Content-Type': m[1] === 'iso' ? 'image/jpeg' : 'image/png' } });
    }

    if ((m = /^\/api\/export\/all\.(csv|zip)$/.exec(p)) && method === 'GET') {
      const recs = await bulkItems(q.get('tab') || 'sent');
      if (!recs.length) return E('There are no reports to download.', 404);
      const items = []; const photos = {};
      for (const r of recs.slice(0, 100)) {
        items.push({ data: r.data, photos: r.photos.map((x) => ({ file: x.file, caption: x.caption, tag: x.tag, fit: x.fit || 'fill' })), status: r.status,
          lead_status: r.lead_status, sent_at: r.sent_at, updated: r.updated, updated_by: r.updated_by });
        if (m[1] === 'zip') for (const [k, v] of Object.entries(await photoMap(r))) photos[k] = v;
      }
      const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const bytes = await py('bulk', [JSON.stringify(items), m[1]], m[1] === 'zip' ? photos : null);
      return attachment(bytes, m[1] === 'zip' ? 'application/zip' : TYPES.csv, `avris_reports_${day}.${m[1]}`);
    }

    if (p === '/api/backup' && method === 'GET') {
      const out = { app: 'avris-visit-report', version: 1, saved: nowIso(), counters: {}, reports: [] };
      for (const k of await store('kv', 'readonly', (s) => s.getAllKeys())) out.counters[k] = await getKv(k);
      for (const r of await allRecs()) {
        const photos = {};
        for (const ph of r.photos) { const b = await getPhoto(r.id, ph.file); if (b) photos[ph.file] = { type: b.type, b64: await toB64(b) }; }
        out.reports.push({ ...r, _photos: photos });
      }
      const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      return attachment(JSON.stringify(out), 'application/json', `avris_backup_${day}.json`);
    }

    if (p === '/api/restore' && method === 'POST') {
      if (!body || body.app !== 'avris-visit-report' || !Array.isArray(body.reports)) return E('That file is not an AVRIS backup.');
      let n = 0;
      for (const r of body.reports) {
        if (!r || !/^[a-f0-9]+$/.test(r.id || '') || !r.data) continue;
        const photos = r._photos || {}; delete r._photos;
        for (const [file, v] of Object.entries(photos)) await putPhoto(r.id, file, fromB64(v.b64, v.type));
        const have = await getRec(r.id);
        if (!have || (have.updated || '') <= (r.updated || '')) await putRec(r);
        n += 1;
      }
      for (const [k, v] of Object.entries(body.counters || {})) { const cur = (await getKv(k)) || 0; if (v > cur) await putKv(k, v); }
      return J({ restored: n });
    }

    return E('Not found.', 404);
  }

  // Writes run one at a time so overlapping read-modify-write calls cannot overwrite each other.
  // Reads wait for the writes already queued, so an export always includes the latest edits.
  let tail = Promise.resolve();
  async function request(method, path, body, who) {
    let cs;
    if ((cs = /^\/api\/reports\/([a-f0-9]+)\/cloudsave$/.exec(path)) && String(method).toUpperCase() === 'POST') {
      // Uploads wait on the network, so they run outside the write queue and queue only their short local steps.
      try {
        const rec = await cloudSave(cs[1]);
        if (!rec) return E('That report was not found.', 404);
        return J({ report: await reportOut(rec) });
      } catch (e) { return E(e && e.message ? e.message : 'Could not save to Google Drive.', 502); }
    }
    if ((cs = /^\/api\/reports\/([a-f0-9]+)\/notify$/.exec(path)) && String(method).toUpperCase() === 'POST') {
      try { return J({ report: await reportOut(await notifyCustomer(cs[1], (who || 'Someone').trim() || 'Someone', body || {})) }); }
      catch (e) { return E(e && e.message ? e.message : 'Could not send the email.', (e && e.status) || 502); }
    }
    if ((cs = /^\/api\/reports\/([a-f0-9]+)\/email$/.exec(path)) && String(method).toUpperCase() === 'POST') {
      // Sending waits on the network, so like uploads it runs outside the write queue.
      try { return J({ report: await reportOut(await emailReport(cs[1], body || {}, (who || 'Someone').trim() || 'Someone')) }); }
      catch (e) { return E(e && e.message ? e.message : 'Could not send the email.', (e && e.status) || 502); }
    }
    if (path === '/api/clients' && String(method).toUpperCase() === 'POST') {
      try { return J(await newClient(body || {}, (who || 'Someone').trim() || 'Someone'), 201); }
      catch (e) { return E(e && e.message ? e.message : 'Could not add the customer.', (e && e.status) || 502); }
    }
    if (path === '/api/feedback' && String(method).toUpperCase() === 'POST') {
      try { return J(await sendFeedback(body || {}), 201); }
      catch (e) { return E(e && e.message ? e.message : 'Could not save the feedback.', 500); }
    }
    if (path === '/api/clients/refresh' && String(method).toUpperCase() === 'POST') {
      try { const r = await refreshClients(); return J({ refreshed: !!r, at: r ? r.at : '' }); }
      catch (e) { return E(e && e.message ? e.message : 'Could not refresh the customer list.', 502); }
    }
    const run = async () => {
      try { return await route(method, path, body, who); }
      catch (e) { return E(e && e.message ? e.message : 'Something went wrong.', 500); }
    };
    if (String(method).toUpperCase() === 'GET') { await tail; return run(); }
    const mine = tail.then(run, run);
    tail = mine.then(() => undefined, () => undefined);
    return mine;
  }

  window.AvrisLocal = { request, warm: () => boot(), purgeTrash, inMemory: () => memory, syncPending, hasPending, isSyncing: () => syncing, refreshClients, outbox };
})();
