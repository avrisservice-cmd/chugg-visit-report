"""Browser test of failure alerts, the WhatsApp check, Sentry scrubbing and Feedback, with the fake script and made-up data only.
   python3 build.py && python3 cloud/test/browser_alerts.py"""
import io, json, os, re, subprocess, threading, time, http.server, functools, urllib.request
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW, SRV = "test-password", 8768
srv = subprocess.Popen(["node", str(ROOT / "cloud/test/server.js"), str(SRV)], env={**os.environ, "TEST_KEY": KEY, "TEST_PW": PW}, stdout=subprocess.PIPE)
srv.stdout.readline()
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "dist"))
handler.log_message = lambda *a: None
web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=web.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{web.server_address[1]}/AVRIS_Visit_Report.html"
state = lambda: json.loads(urllib.request.urlopen(f"http://127.0.0.1:{SRV}/state").read())
passed = 0
def ok(cond, msg):
    global passed
    print(("ok - " if cond else "NOT OK - ") + msg)
    if not cond: raise AssertionError(msg)
    passed += 1

HTML_PAGE = {"on": False}   # make 'files' answer with a Google sign-in page (status 200), as a broken deployment does
def forward(route):
    req = route.request
    if req.method == "GET": return route.fulfill(status=200, body=urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read())
    op = json.loads(req.post_data_buffer).get("op")
    if HTML_PAGE["on"] and op == "files":
        return route.fulfill(status=200, body="<!doctype html><html><title>Sign in - Google Accounts</title></html>", headers={"Content-Type": "text/html"})
    out = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=req.post_data_buffer, method="POST")).read()
    route.fulfill(status=200, body=out, headers={"Content-Type": "application/json"})

SENTRY = []
def sentry(route):
    SENTRY.append(route.request.post_data or "")
    route.fulfill(status=200, body="{}")

PUMP = [None]
def wait_for(fn, secs=60):
    t = time.time()
    while time.time() - t < secs:
        v = fn()
        if v: return v
        PUMP[0].wait_for_timeout(1000)
    return fn()

def ctx_for(b, master, name, dsn=""):
    ctx = b.new_context(viewport={"width": 420, "height": 860})
    ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
    ctx.route(re.compile(r"https://.*ingest\.sentry\.io/.*"), sentry)
    ctx.route(re.compile(r"https://(api\.)?wa\.me/.*|https://api\.whatsapp\.com/.*"), lambda r: r.fulfill(status=200, body="WhatsApp (test stand-in)"))
    init = f"localStorage.setItem('avris.name','{name}'); localStorage.setItem('avris.role','{'master' if master else 'employee'}');"
    if master: init += f" sessionStorage.setItem('avris.admin.pw','{PW}');"
    if dsn: init += f" window.AVRIS_SENTRY_DSN = '{dsn}';"
    ctx.add_init_script(init)
    pg = ctx.new_page(); pg.errs = []
    pg.on("pageerror", lambda e: pg.errs.append(str(e)))
    pg.goto(URL); pg.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=180000)
    pg.wait_for_timeout(4000)
    PUMP[0] = pg
    return ctx, pg

def req(pg, method, path, body=None):
    return pg.evaluate(f"window.AvrisLocal.request({json.dumps(method)}, {json.dumps(path)}, {json.dumps(body)}, 'Bharath V').then(async r => ({{status: r.status, json: await r.json().catch(() => null)}}))")

def make_report(pg, client="AVC-0001"):
    pg.goto(URL + "#/client/new/post"); pg.wait_for_selector(".cl-search")
    pg.fill(".cl-search", client); pg.click(f".cl-item:has-text('{client}')"); pg.wait_for_selector(".cl-prev")
    pg.click("footer .btn.primary"); pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
    rid = pg.evaluate("window.__avrisState().R.id")
    pg.click("button:has-text('Fill whole report')"); pg.wait_for_timeout(2500)
    pg.goto(URL + f"#/r/{rid}/preview"); pg.wait_for_timeout(4500)
    last = len(pg.evaluate("window.__avrisState().R.steps"))
    pg.goto(URL + f"#/r/{rid}/{last}"); pg.wait_for_selector("footer .btn.send"); pg.click("footer .btn.send")
    pg.wait_for_url(re.compile(r"#/lead/"), timeout=120000)
    pg.wait_for_selector(".modal h2:has-text('Report generated')", timeout=20000)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(600)
    return rid

def shot_file():
    p = Path("/tmp/fbshot.jpg"); Image.new("RGB", (900, 600), (240, 200, 60)).save(p, "JPEG"); return str(p)

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        # ---------------------------------------------------------------- Feedback from an employee, also offline
        print("\n# Feedback")
        ce, pe = ctx_for(b, False, "TEST Tech")
        pe.goto(URL + "#/client/new/pre"); pe.wait_for_selector(".cl-search")
        ok(pe.locator("#fbbtn").is_visible(), "Feedback button on the client screen")
        pe.goto(URL + "#/"); pe.wait_for_selector(".startcard")
        ok(pe.locator("#fbbtn").is_visible(), "Feedback button on Home")
        pe.click("#fbbtn"); pe.wait_for_selector(".modal h2:has-text('Feedback')")
        pe.click(".modal .chip:text-is('Wrong data')")
        pe.fill(".modal textarea", "TEST The waste figure on my last report saved as 0")
        pe.set_input_files(".modal input[type=file]", shot_file()); pe.wait_for_selector(".fb-shot img")
        pe.screenshot(path="/tmp/feedback_form.png")
        pe.click(".modal .btn.primary"); pe.wait_for_timeout(3000)
        fb = state()["sheets"]["Feedback"]
        ok(len(fb) == 1 and fb[0]["Type"] == "Wrong data" and fb[0]["Status"] == "New" and fb[0]["Submitted by"] == "TEST Tech", "saved in the Feedback tab: type Wrong data, status New, by TEST Tech")
        ok(re.match(r"\d{4}\.\d{2}\.\d{2}-", fb[0]["App version"]) and fb[0]["Device"] and fb[0]["Outbox"] == "0" and "nav" in fb[0]["Log"] and fb[0]["Screen"] == "#/", f"app version, device, outbox, screen and log lines attached: {[fb[0][k] for k in ('App version', 'Device', 'Outbox', 'Screen')]} log={fb[0]['Log'][:300]!r}")
        ok(fb[0]["Screenshot"].startswith("https://drive.google.com/file/"), "screenshot saved to Drive and linked")
        ok(any("feedback (Wrong data)" in m["subject"] for m in state()["mail"]), "admins emailed")
        ce.set_offline(True)
        pe.click("#fbbtn"); pe.wait_for_selector(".modal h2:has-text('Feedback')")
        pe.click(".modal .chip:text-is('Idea')"); pe.fill(".modal textarea", "TEST Add a dark mode"); pe.click(".modal .btn.primary"); pe.wait_for_timeout(2000)
        ok(len(state()["sheets"]["Feedback"]) == 1, "offline: kept on the phone")
        pe.wait_for_timeout(5500)
        ok(pe.inner_text("#outbox").startswith("Waiting to upload (1)"), "the badge counts it")
        ce.set_offline(False); pe.evaluate("window.dispatchEvent(new Event('online'))")
        ok(wait_for(lambda: len(state()["sheets"]["Feedback"]) == 2), "back online: sent, once")
        ce.close()

        # ---------------------------------------------------------------- Master marks it fixed
        print("\n# Feedback list in the master login")
        cm, pm = ctx_for(b, True, "Bharath V", dsn="https://testkey@o1.ingest.sentry.io/1")
        pm.goto(URL + "#/admin/feedback"); pm.wait_for_selector(".cl-item:has-text('waste figure')")
        ok(pm.locator(".cl-item").count() == 2, "both items listed under New")
        pm.click(".cl-item:has-text('waste figure')"); pm.wait_for_selector(".modal a:has-text('Open the screenshot')")
        pm.click(".modal .chip:text-is('Fixed')"); pm.fill(".modal textarea", "TEST Corrected in the register"); pm.click(".modal .btn.primary"); pm.wait_for_timeout(2000)
        row = [f for f in state()["sheets"]["Feedback"] if "waste figure" in f["Message"]][0]
        ok(row["Status"] == "Fixed" and row["Reply"] == "TEST Corrected in the register" and row["Replied at (IST)"], "marked Fixed with a reply")
        pm.screenshot(path="/tmp/feedback_admin.png")

        # ---------------------------------------------------------------- WhatsApp: No, then no answer in 10 minutes
        print("\n# WhatsApp confirmation")
        rid = make_report(pm, "AVC-0001")
        num = req(pm, "GET", f"/api/reports/{rid}")["json"]["report"]["cloud"]["number"]
        with pm.context.expect_page() as popup:
            pm.click("a.btn:has-text('Send on WhatsApp'), a.btn:has-text('Send both')")
        popup.value.close()
        pm.bring_to_front()
        pm.wait_for_selector(".modal h2:has-text('Did the WhatsApp message send?')", timeout=20000)
        pm.click(".modal button:has-text('No')"); pm.wait_for_timeout(3000)
        pm.evaluate("window.AvrisMonitor.flush()"); pm.wait_for_timeout(2500)
        st = state()
        e = [x for x in st["sheets"]["Errors"] if x["Operation"] == "WhatsApp not sent"]
        ok(len(e) == 1 and e[0]["Source"] == "app" and "said the WhatsApp message" in e[0]["Message"] and e[0]["Report number"] == num, "No: logged in Errors (source app, report number)")
        ok(e[0]["Alert"] == "emailed" and any("WhatsApp not sent" in m["subject"] for m in st["mail"]), "No: admins alerted")
        pm.evaluate("window.AvrisLocal.syncPending()"); pm.wait_for_timeout(3000)
        ws = [x for x in state()["sheets"]["Reports"] if x["Report number"] == num][0]["WhatsApp status"]
        ok(ws.startswith("Not sent (Bharath V said No)"), f"Reports tab WhatsApp status: {ws!r}")
        # try again, close the question without answering, and let 10 minutes pass
        pm.goto(URL + f"#/lead/{rid}"); pm.wait_for_selector("a.btn:has-text('Send on WhatsApp'), a.btn:has-text('Send both')")
        pm.wait_for_timeout(1500)
        while pm.locator(".modal-wrap").count(): pm.keyboard.press("Escape"); pm.wait_for_timeout(500)   # the "Email sent" note from Send both
        with pm.context.expect_page() as popup:
            pm.click("a.btn:has-text('Send on WhatsApp'), a.btn:has-text('Send both')")
        popup.value.close(); pm.bring_to_front()
        pm.wait_for_selector(".modal h2:has-text('Did the WhatsApp message send?')", timeout=20000)
        pm.keyboard.press("Escape"); pm.wait_for_timeout(1000)
        pm.evaluate("(() => { const real = Date.now; Date.now = () => real() + 11 * 60000; })()")
        pm.wait_for_timeout(32000)   # the 30-second check
        pm.evaluate("window.AvrisMonitor.flush()"); pm.wait_for_timeout(2500)
        e = [x for x in state()["sheets"]["Errors"] if x["Operation"] == "WhatsApp not sent"]
        ok(len(e) == 2 and "not confirmed within 10 minutes" in e[1]["Message"] and e[1]["Alert"] == "emailed", "no answer in 10 minutes: logged and alerted")
        pm.evaluate("window.AvrisLocal.syncPending()"); pm.wait_for_timeout(3000)
        ws = [x for x in state()["sheets"]["Reports"] if x["Report number"] == num][0]["WhatsApp status"]
        ok(ws.startswith("Not confirmed within 10 minutes"), f"Reports tab WhatsApp status: {ws!r}")
        pm.evaluate("(() => { location.reload(); })()"); pm.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=180000); pm.wait_for_timeout(3000)

        # ---------------------------------------------------------------- Upload failing online (a Google sign-in page instead of JSON)
        print("\n# Upload failure while online")
        HTML_PAGE["on"] = True
        rid2 = make_report(pm, "AVC-0002")
        for _ in range(3):
            pm.wait_for_timeout(2500); pm.evaluate("window.AvrisLocal.syncPending()")
        pm.wait_for_timeout(5000); pm.evaluate("window.AvrisMonitor.flush()"); pm.wait_for_timeout(3000)
        r2 = req(pm, "GET", f"/api/reports/{rid2}")["json"]["report"]
        ok(r2["cloud"]["pending"] == "full" and "cannot read" in r2["cloud"]["error"], "a sign-in page instead of JSON counts as a failure; the report stays waiting")
        e = [x for x in state()["sheets"]["Errors"] if x["Operation"] == "upload to the register"]
        ok(len(e) == 1 and e[0]["Report number"] == r2["cloud"]["number"] and "try 3" in e[0]["Details"] and e[0]["Alert"] == "emailed", "after the third failed try: logged and alerted, once")
        HTML_PAGE["on"] = False
        pm.evaluate("window.AvrisLocal.syncPending()"); pm.wait_for_timeout(8000)
        ok(not req(pm, "GET", f"/api/reports/{rid2}")["json"]["report"]["cloud"]["pending"], "fixed: it uploads by itself")

        # ---------------------------------------------------------------- Sentry: crashes and unhandled promises, scrubbed
        print("\n# Sentry")
        pm.goto(URL + f"#/lead/{rid2}"); pm.wait_for_timeout(2500)
        ok(pm.evaluate("window.AvrisMonitor.sentry()"), "Sentry started (test DSN)")
        SENTRY.clear()
        pm.evaluate("setTimeout(() => { throw new Error('TEST crash for TEST Beta Hotel, TEST Ravi, phone 9000000002, beta@example.com') }, 0)")
        pm.evaluate("setTimeout(() => { Promise.reject(new Error('TEST promise failed: call +91 90000 00002 or beta@example.com')); }, 0)")
        pm.wait_for_timeout(4000)
        events = [x for x in SENTRY if '"exception"' in x]
        ok(len(events) == 2, f"two error events reached Sentry (crash and unhandled promise): {len(events)}")
        blob = "\n".join(events)
        print("   sent:", re.findall(r'"value":"([^"]{0,160})', blob))
        ok("TEST crash for [customer]" in blob and "[phone]" in blob, "customer details replaced ([customer] for the open report's own values, [phone] and [email] for any others)")
        ok(not any(s in blob for s in ("TEST Beta Hotel", "TEST Ravi", "9000000002", "90000 00002", "beta@example.com")), "no customer name, phone number or email in what was sent")
        ok('"ip_address"' not in blob and '"username":"Bharath V"' in blob, "user: staff name only, no IP address")
        ok(re.search(r'"report_type":"Post-installation"', blob) and re.search(r'"report_number":"Avris/CHUGG/P\.I/', blob) and re.search(r'"release":"\d{4}\.\d{2}\.\d{2}-', blob), "tagged with app version, report type and report number")
        ok(all(s not in blob for s in ("cl-item", "ui.click")), "no click breadcrumbs (they can hold client names)")
        b.close()
finally:
    srv.terminate(); web.shutdown()
print(f"\n{passed} checks passed")
