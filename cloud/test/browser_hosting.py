"""The built app served at a pages.dev address and at the old netlify.app address (two origins, so two separate
phone storages, as in real life), against the fake script, with made-up data only.
   python3 build.py && python3 cloud/test/browser_hosting.py"""
import json, os, re, subprocess, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW, SRV = "test-password", 8769
NEW, OLD = "https://avris-visit-report.pages.dev", "https://avris-reports.netlify.app"
srv = subprocess.Popen(["node", str(ROOT / "cloud/test/server.js"), str(SRV)], env={**os.environ, "TEST_KEY": KEY, "TEST_PW": PW}, stdout=subprocess.PIPE)
srv.stdout.readline()
HTML = (ROOT / "dist" / "index.html").read_bytes()
HEADERS = (ROOT / "dist" / "_headers").read_text()
state = lambda: json.loads(urllib.request.urlopen(f"http://127.0.0.1:{SRV}/state").read())
passed = 0
def ok(cond, msg):
    global passed
    print(("ok - " if cond else "NOT OK - ") + msg)
    if not cond: raise AssertionError(msg)
    passed += 1

def site(route):   # what Cloudflare Pages (or Netlify) serves: the one HTML file at the root, with the _headers rules
    route.fulfill(status=200, body=HTML, headers={"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Robots-Tag": "noindex, nofollow"})
def forward(route):
    req = route.request
    if req.method == "GET": return route.fulfill(status=200, body=urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read())
    out = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=req.post_data_buffer, method="POST")).read()
    route.fulfill(status=200, body=out, headers={"Content-Type": "application/json"})

def ctx_for(b, init=""):
    ctx = b.new_context(viewport={"width": 420, "height": 860}, accept_downloads=True)
    ctx.route(re.compile(r"https://avris-visit-report\.pages\.dev/.*"), site)
    ctx.route(re.compile(r"https://avris-reports\.netlify\.app/.*"), site)
    ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
    ctx.route(re.compile(r"https://(api\.)?wa\.me/.*"), lambda r: r.fulfill(status=200, body="WhatsApp (test stand-in)"))
    if init: ctx.add_init_script(init)
    return ctx

def ready(pg):
    pg.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=180000); pg.wait_for_timeout(3500)

def req(pg, method, path, body=None):
    return pg.evaluate(f"window.AvrisLocal.request({json.dumps(method)}, {json.dumps(path)}, {json.dumps(body)}, 'Bharath V').then(async r => ({{status: r.status, json: await r.json().catch(() => null)}}))")

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        print("\n# The new address (pages.dev)")
        ctx = ctx_for(b, f"window.AVRIS_HOME_URL = '{NEW}';")
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        resp = pg.goto(NEW + "/")
        ok(resp.status == 200 and "noindex" in resp.headers.get("x-robots-tag", ""), "app loads at the site root")
        pg.wait_for_selector("text=Sign in", timeout=180000)
        ok("/*\n  Cache-Control: no-cache" in HEADERS, "_headers: phones check for a new version on every open")
        # sign in as an employee, through the screen
        pg.click("button.seg-b:has-text('Employee')"); pg.fill("input[placeholder='e.g. Priya Nair']", "TEST Tech"); pg.click("footer .btn.primary")
        pg.wait_for_selector(".startcard"); ready(pg)
        ok(pg.locator("#moved").count() == 0, "employee signed in; no 'moved' banner at the new address")
        pg.click(".startcard[data-type='Post-installation']"); pg.wait_for_selector(".cl-search"); pg.fill(".cl-search", "beta")
        pg.wait_for_selector(".cl-item:has-text('AVC-0002')")
        ok(True, "client search works (list loaded from the script at the new address)")
        # master sign-in, through the screen
        pg.goto(NEW + "/#/me"); pg.wait_for_timeout(1500)
        pg.evaluate("localStorage.removeItem('avris.role')"); pg.goto(NEW + "/#/"); pg.wait_for_selector("text=Sign in")
        pg.click("button.seg-b:has-text('Bharath V')"); pg.fill("input[type=password]", PW); pg.click("footer .btn.primary")
        pg.wait_for_selector("text=MASTER", timeout=60000); ready(pg)
        ok(pg.evaluate("window.AvrisAuth.isAdmin()"), "master signed in (password checked by the script)")
        # a report generated offline, uploaded when back online, emailed and sent on WhatsApp
        pg.goto(NEW + "/#/client/new/post"); pg.wait_for_selector(".cl-search"); pg.fill(".cl-search", "AVC-0001"); pg.click(".cl-item:has-text('AVC-0001')")
        pg.wait_for_selector(".cl-prev"); pg.click("footer .btn.primary"); pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
        rid = pg.evaluate("window.__avrisState().R.id")
        pg.click("button:has-text('Fill whole report')"); pg.wait_for_timeout(2500)
        pg.goto(NEW + f"/#/r/{rid}/preview"); pg.wait_for_timeout(4500)
        last = len(pg.evaluate("window.__avrisState().R.steps"))
        ctx.set_offline(True)
        pg.goto(NEW + f"/#/r/{rid}/{last}"); pg.wait_for_selector("footer .btn.send"); pg.click("footer .btn.send"); pg.wait_for_url(re.compile(r"#/lead/"))
        pg.wait_for_timeout(6000)
        ok(pg.inner_text("#outbox").startswith("Waiting to upload (1)"), "offline: Generate works and the outbox badge shows 1")
        ctx.set_offline(False); pg.evaluate("window.dispatchEvent(new Event('online'))")
        t = time.time()
        while time.time() - t < 120:
            r = req(pg, "GET", f"/api/reports/{rid}")["json"]["report"]
            if r["cloud"]["number"] and not r["cloud"]["pending"]: break
            pg.wait_for_timeout(1500)
        no = r["cloud"]["number"]; st = state()
        d = [x for x in st["drive"] if x["number"] == no][0]
        ok(len(d["files"]) == 4 and len(d["photos"]) == 3 and [x for x in st["sheets"]["Reports"] if x["Report number"] == no][0]["Status"] == "Completed", f"back online: {no} uploaded to Drive (4 files, 3 photos) and the register")
        m0 = len(st["mail"])
        ok(req(pg, "POST", f"/api/reports/{rid}/notify", {"to": ["customer@example.com"]})["status"] == 200 and len(state()["mail"]) == m0 + 1, "customer email sent through the script")
        pg.goto(NEW + f"/#/lead/{rid}"); pg.wait_for_timeout(1500)
        while pg.locator(".modal-wrap").count(): pg.keyboard.press("Escape"); pg.wait_for_timeout(400)
        with ctx.expect_page() as pop: pg.click("a.btn:has-text('Send on WhatsApp'), a.btn:has-text('Send both')")
        href = pop.value.url; pop.value.close(); pg.bring_to_front()
        pg.wait_for_selector(".modal h2:has-text('Did the WhatsApp message send?')", timeout=20000); pg.click(".modal button:has-text('Yes, it sent')"); pg.wait_for_timeout(1500)
        ok(href.startswith("https://wa.me/919000000001?text="), f"WhatsApp opens with the customer's number and the message ({href[:40]}…)")
        pg.evaluate("window.AvrisLocal.syncPending()"); pg.wait_for_timeout(3000)
        ok([x for x in state()["sheets"]["Reports"] if x["Report number"] == no][0]["WhatsApp status"].startswith("Sent (confirmed by Bharath V)"), "WhatsApp confirmed and recorded in the Reports tab")
        ok(not errs, "no script errors at the new address")
        ctx.close()

        print("\n# The old address (netlify.app) during the two weeks")
        ctx = ctx_for(b, f"window.AVRIS_HOME_URL = '{NEW}'; localStorage.setItem('avris.name','TEST Tech'); localStorage.setItem('avris.role','employee');")
        pg = ctx.new_page(); pg.goto(OLD + "/"); ready(pg)
        pg.wait_for_selector("#moved")
        ok("new address" in pg.inner_text("#moved") and pg.locator("#moved a:has-text('Open the new address')").get_attribute("href") == NEW + "/", "banner with a link to the new address")
        ok("30 Dec 2026" in pg.inner_text("#moved"), "banner says when the old address stops")
        r = req(pg, "POST", "/api/reports", {"report_type": "Pre-installation", "client_id": "AVC-0001"})
        draft = r["json"]["report"]["id"]
        pg.goto(OLD + "/#/"); pg.wait_for_timeout(3500)
        txt = pg.inner_text("#moved")
        ok("1 report(s) in progress" in txt and pg.locator("#moved button:has-text('Download backup')").count() == 1, "with a draft on the phone: says to finish it or move it with a backup")
        pg.screenshot(path="/tmp/moved_banner.png")
        with pg.expect_download() as dl: pg.click("#moved button:has-text('Download backup')")
        path = "/tmp/avris_backup_test.json"; dl.value.save_as(path)
        # the same phone opens the new address: its storage there is empty until the backup is restored
        pg2 = ctx.new_page(); pg2.goto(NEW + "/"); ready(pg2)
        ok(req(pg2, "GET", "/api/reports?tab=drafts")["json"]["reports"] == [], "new address starts empty (storage is per address)")
        pg2.goto(NEW + "/#/me"); pg2.wait_for_selector("input[type=file][accept*='json']", state="attached")
        pg2.set_input_files("input[type=file][accept*='json']", path); pg2.wait_for_timeout(4000)
        while pg2.locator(".modal-wrap").count():
            if pg2.locator(".modal .btn.primary").count(): pg2.click(".modal .btn.primary")
            else: pg2.keyboard.press("Escape")
            pg2.wait_for_timeout(1200)
        moved = req(pg2, "GET", "/api/reports?tab=drafts")["json"]["reports"]
        ok(any(x["id"] == draft for x in moved), "backup restored at the new address: the draft is there")
        ctx.close()
        b.close()
finally:
    srv.terminate()
print(f"\n{passed} checks passed")
