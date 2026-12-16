'use strict';
/* Monitoring: the last log lines (attached to feedback), crash reporting to Sentry, and failures seen on the phone
   (an upload that keeps failing, a WhatsApp message not sent) queued for the Google script, which logs them in the
   Errors tab and alerts the admins.
   Sentry never receives customer names, phone numbers or emails: sendDefaultPii is off, clicks are not recorded,
   and every event is scrubbed in beforeSend. The DSN is set in src/cloud.js (AVRIS_SENTRY_DSN); empty = off. */
(() => {
  const VERSION = window.AVRIS_APP_VERSION || 'dev';
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
  };

  // ---------------------------------------------------------------- scrubbing
  const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const PHONE = /(?:\+?91[\s-]?)?(?:\d[\s-]?){9}\d\b/g;   // 10-digit Indian mobiles, with or without +91 and spaces
  /** Customer details of the report open now, and every client name on the phone, to blank out of text. */
  function secrets() {
    const out = new Set();
    const add = (v) => { v = String(v || '').trim(); if (v.length >= 3) out.add(v); };
    try {
      const st = window.__avrisState && window.__avrisState();
      const R = st && st.R;
      if (R) {
        ['customer', 'cust_name', 'cust_email', 'cust_mobile', 'cust_designation', 'address', 'complaint_by'].forEach((k) => add(R[k]));
        (R.people || []).forEach((p) => { add(p.name); add(p.contact); add(p.email); });
        if (R.client) add(R.client.name);
      }
    } catch { /* no screen state yet */ }
    (window.__avrisClientNames || []).forEach(add);
    return [...out].sort((a, b) => b.length - a.length);
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function scrub(text, list) {
    let s = String(text == null ? '' : text);
    for (const v of list || secrets()) if (s.includes(v)) s = s.replace(new RegExp(esc(v), 'g'), '[customer]');
    return s.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
  }
  function scrubDeep(x, list, depth = 0) {
    if (depth > 8 || x == null) return x;
    if (typeof x === 'string') return scrub(x, list);
    if (Array.isArray(x)) return x.map((v) => scrubDeep(v, list, depth + 1));
    if (typeof x === 'object') { for (const k of Object.keys(x)) x[k] = scrubDeep(x[k], list, depth + 1); return x; }
    return x;
  }

  // ---------------------------------------------------------------- last log lines (for feedback)
  const ring = [];
  const fmt = (a) => { if (a instanceof Error) return a.message; if (typeof a === 'object') { try { return JSON.stringify(a).slice(0, 200); } catch { return String(a); } } return String(a); };
  function line(level, parts) {
    const t = new Date();
    ring.push(`${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')} ${level} ${parts.map(fmt).join(' ')}`.slice(0, 300));
    if (ring.length > 60) ring.shift();
  }
  ['log', 'info', 'warn', 'error'].forEach((lvl) => {
    const orig = console[lvl] ? console[lvl].bind(console) : () => {};
    console[lvl] = (...a) => { try { line(lvl, a); } catch { /* never break logging */ } orig(...a); };
  });
  window.addEventListener('error', (e) => line('error', [e.message || 'script error']));
  window.addEventListener('unhandledrejection', (e) => line('error', ['unhandled: ' + ((e.reason && e.reason.message) || e.reason)]));
  window.addEventListener('hashchange', () => line('nav', [location.hash || '#/']));
  window.addEventListener('online', () => line('net', ['online']));
  window.addEventListener('offline', () => line('net', ['offline']));

  function device() {
    const ua = navigator.userAgent || '';
    const os = /iPhone|iPad/.test(ua) ? 'iOS ' + ((/OS (\d+[_\d]*)/.exec(ua) || [])[1] || '').replace(/_/g, '.') : /Android/.test(ua) ? 'Android ' + ((/Android ([\d.]+)/.exec(ua) || [])[1] || '') : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Other';
    const br = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome ' + ((/(?:CriOS|Chrome)\/(\d+)/.exec(ua) || [])[1] || '') : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const app = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? ', home-screen app' : '';
    return `${os}, ${br}${app}, ${screen.width}x${screen.height}`;
  }

  // ---------------------------------------------------------------- Sentry
  let sentryOn = false;
  if (window.Sentry && window.AVRIS_SENTRY_DSN) {
    try {
      const S = window.Sentry;
      S.init({
        dsn: window.AVRIS_SENTRY_DSN, release: VERSION, environment: /localhost|127\.0\.0\.1/.test(location.host) ? 'test' : 'production',
        sendDefaultPii: false, defaultIntegrations: false,
        integrations: [S.inboundFiltersIntegration(), S.functionToStringIntegration(), S.globalHandlersIntegration(),
          S.linkedErrorsIntegration(), S.dedupeIntegration(), S.httpContextIntegration(),
          S.breadcrumbsIntegration({ dom: false, console: true, fetch: true, xhr: true, history: true })],   // no click text: it can hold client names
        beforeBreadcrumb(b) { return scrubDeep(b, secrets()); },
        beforeSend(ev) {
          const list = secrets();
          if (ev.request) { delete ev.request.cookies; delete ev.request.data; if (ev.request.headers) delete ev.request.headers.Referer; }
          const u = ev.user || {};
          ev.user = u.username ? { username: u.username } : undefined;   // the staff name only: no IP, no email
          return scrubDeep(ev, list);
        },
      });
      sentryOn = true;
    } catch (e) { line('warn', ['Sentry did not start: ' + e.message]); }
  }
  /** Tags for crash reports: app version, signed-in user, report type and number. */
  function tag(t) {
    if (!sentryOn) return;
    try {
      window.Sentry.setUser(t.user ? { username: t.user } : null);
      window.Sentry.setTag('role', t.role || '');
      window.Sentry.setTag('report_type', t.report_type || 'none');
      window.Sentry.setTag('report_number', t.report_number || 'none');
    } catch { /* optional */ }
  }

  // ---------------------------------------------------------------- failures for the Google script (Errors tab + alert)
  const QK = 'avris.failq';
  const queue = () => { try { return JSON.parse(ls.get(QK) || '[]'); } catch { return []; } };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
  /** Records a failure seen on this phone. It is queued and sent when online; the script alerts the admins. */
  function report(action, message, extra = {}) {
    const st = (() => { try { return window.__avrisState && window.__avrisState(); } catch { return null; } })();
    const entry = { id: uid(), at: new Date().toISOString(), action: String(action).slice(0, 80), message: String(message).slice(0, 500),
      number: extra.number || '', client: extra.client || '', by: extra.by || (localStorage.getItem('avris.name') || ''), details: String(extra.details || '').slice(0, 1500) };
    line('error', [`${entry.action}: ${entry.message}`]);
    const q = queue(); q.push(entry); ls.set(QK, JSON.stringify(q.slice(-100)));
    if (sentryOn && extra.sentry !== false) { try { window.Sentry.captureMessage(`${entry.action}: ${scrub(entry.message)}`, 'error'); } catch { /* optional */ } }
    flush();
    return entry.id;
  }
  let flushing = false;
  async function flush() {
    const C = window.AvrisCloud;
    if (flushing || !C || !C.enabled() || navigator.onLine === false) return;
    flushing = true;
    try {
      for (const e of queue()) {
        try { await C.call('log', { entry: e }, 20000); }
        catch (err) { if (C.isNetwork(err) || err.code === 'HTTP' || err.code === 'BADREPLY') break; }   // try again later; a refusal is dropped
        ls.set(QK, JSON.stringify(queue().filter((x) => x.id !== e.id)));
      }
    } finally { flushing = false; }
  }
  window.addEventListener('online', () => setTimeout(flush, 2000));
  setInterval(() => { if (!document.hidden) flush(); }, 60000);
  setTimeout(flush, 5000);

  window.AvrisMonitor = { version: VERSION, device, lines: (n = 20) => ring.slice(-n).map((l) => scrub(l)), report, flush, pending: () => queue().length, tag, scrub, sentry: () => sentryOn };
})();
