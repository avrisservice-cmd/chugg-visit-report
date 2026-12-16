"""Browser test of the client step, with the fake script (cloud/test/server.js) and made-up data only.
   python3 cloud/test/browser_clients.py      (needs: python3 build.py, playwright, Chrome)"""
import json, os, re, subprocess, sys, time, threading, http.server, functools, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW = "test-password"
SRV = 8765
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
    if not cond: raise AssertionError(msg)
    passed += 1; print("ok -", msg)

def forward(route):
    req = route.request
    if req.method == "GET":
        body = urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read()
    else:
        body = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=req.post_data_buffer, method="POST")).read()
    route.fulfill(status=200, body=body, headers={"Content-Type": "application/json", "Access-Control-Allow-Origin": "*"})

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 420, "height": 860})
        ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
        ctx.add_init_script("localStorage.setItem('avris.name','TEST Tech'); localStorage.setItem('avris.role','employee');")
        pg = ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL)
        pg.wait_for_selector(".startcard", timeout=120000)
        pg.wait_for_timeout(5000)   # the client list loads in the background

        # 1. search by name, pick, see previous visits (including a merged client's report), start a post-installation report
        pg.click(".startcard[data-type='Post-installation']")
        pg.wait_for_selector(".cl-search")
        pg.fill(".cl-search", "beta")
        pg.wait_for_selector(".cl-item:has-text('AVC-0002')")
        ok(pg.locator(".cl-item:has-text('AVC-0003')").count() == 0, "merged client not offered in search")
        pg.fill(".cl-search", "90000 00001")
        pg.wait_for_selector(".cl-item:has-text('AVC-0001')")
        pg.wait_for_timeout(500)
        items = pg.locator(".cl-item").all_inner_texts()
        ok(len(items) == 1, "search by mobile number finds the client: " + repr(items))
        pg.fill(".cl-search", "avc-0002")
        pg.click(".cl-item:has-text('AVC-0002')")
        pg.wait_for_selector(".cl-prev")
        txt = pg.inner_text(".cl-prev")
        pg.wait_for_timeout(1500); pg.screenshot(path="/tmp/pick.png", full_page=True)
        ok("Avris/CHUGG/I.R/001/26-27" in txt and "Avris/CHUGG/P.I/001/26-27" in txt, "Previous visits lists the INST and the merged client's P.I report")
        pg.click("footer .btn.primary")
        pg.wait_for_url(re.compile(r"#/r/[a-f0-9]+/1$"))
        pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
        pg.wait_for_selector(".cl-card")
        R = pg.evaluate("window.__avrisState().R")
        ok(R["client"]["id"] == "AVC-0002", "the report carries the client ID")
        ok(R["customer"] == "TEST Beta Hotel", "customer filled from the client")
        ok(R["people"][0]["name"] == "TEST Ravi" and R["people"][0]["contact"] == "9000000002", "contact filled from the client")
        ok(R["plant_model"] == "CHUGG 150" and R["serial_no"] == "TEST-C-150-0002", "plant size and serial filled from the installation report")
        ok(R["install_date"] == "01/12/2026" and R["commission_date"] == "05/12/2026", "installation and commissioning dates filled from earlier reports")
        ok(R["prev_reading"] == "0012345" and R["prev_reading_date"] == "10/12/2026", "previous hour metre reading filled from the last P.I report")
        first = R["id"]
        pg.wait_for_timeout(1500); pg.screenshot(path="/tmp/step1.png")

        # 2. offline: search still works from the phone's copy; add a provisional client; the report starts at once
        ctx.set_offline(True)
        pg.goto(URL + "#/")
        pg.wait_for_selector(".startcard", timeout=120000)
        pg.click(".startcard[data-type='Pre-installation']")
        pg.wait_for_selector(".cl-search")
        pg.fill(".cl-search", "alpha")
        pg.wait_for_selector(".cl-item:has-text('AVC-0001')")
        ok(True, "offline search works from the cached client list")
        pg.fill(".cl-search", "TEST Delta Foods")
        pg.wait_for_selector("p.empty")
        pg.click("button:has-text('+ Add a new customer')")
        pg.fill(".modal input >> nth=0", "TEST Delta Foods")
        pg.fill(".modal input[type='tel']", "9555555555")
        pg.click(".modal .btn.primary")
        pg.wait_for_selector(".cl-card:has-text('NEW-')")
        pg.click("footer .btn.primary")
        pg.wait_for_url(re.compile(r"#/r/[a-f0-9]+/1$"))
        pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
        R = pg.evaluate("window.__avrisState().R")
        ok(R["client"]["id"].startswith("NEW-") and R["customer"] == "TEST Delta Foods", "offline provisional client used straight away")
        delta = R["id"]
        ok(not any(c["Customer name"] == "TEST Delta Foods" for c in state()["sheets"]["Customers"]), "nothing sent while offline")

        # 3. back online: the client is sent once, the report gets the real AVC ID, Bharath is emailed
        ctx.set_offline(False)
        pg.evaluate("window.dispatchEvent(new Event('online'))")
        pg.wait_for_timeout(4000)
        st = state()
        rows = [c for c in st["sheets"]["Customers"] if c["Customer name"] == "TEST Delta Foods"]
        ok(len(rows) == 1 and rows[0]["Status"] == "Provisional" and rows[0]["Created by"] == "TEST Tech", "queued client sent once, as Provisional")
        ok(any(m["to"] == "avrisservice@gmail.com" and rows[0]["Customer ID"] in m["subject"] for m in st["mail"]), "admins emailed to approve it (ADMIN_ALERT_EMAILS; the owner while it is empty)")
        rec = pg.evaluate(f"window.AvrisLocal.request('GET','/api/reports/{delta}').then(r=>r.json())")
        ok(rec["report"]["client"]["id"] == rows[0]["Customer ID"], "the report now carries the real client ID")
        new_id = rows[0]["Customer ID"]

        # 4. a draft without a client cannot be generated; the app sends the person to pick one
        r = pg.evaluate("window.AvrisLocal.request('POST','/api/reports',{report_type:'Pre-installation'},'TEST Tech').then(r=>r.json())")
        ok(r["report"]["client"] is None, "an old-style draft has no client")
        pg.goto(URL + f"#/r/{r['report']['id']}/1")
        pg.wait_for_selector("text=This report has no customer yet")
        ok(True, "step 1 asks for the client")

        # 5. master login: the Clients screen approves the provisional client and edits it
        pg.evaluate(f"sessionStorage.setItem('avris.admin.pw','{PW}'); localStorage.setItem('avris.role','master'); localStorage.setItem('avris.name','Bharath V')")
        pg.goto(URL + f"#/admin/clients/{new_id}")
        pg.wait_for_selector(f".modal h2:has-text('{new_id}')", timeout=60000)
        pg.fill(".modal label:has(span.label:text-is('CITY')) input", "Erode")
        pg.click(".modal button:has-text('Save and approve')")
        pg.wait_for_timeout(2500)
        c = [x for x in state()["sheets"]["Customers"] if x["Customer ID"] == new_id][0]
        ok(c["Status"] == "Active" and c["City"] == "Erode" and c["Approved by"] == "Bharath V", "master approved and edited the client: " + repr(c))
        pg.click("button:has-text('+ Add a customer')")
        pg.fill(".modal input >> nth=0", "TEST Epsilon Foods")
        pg.click(".modal button:has-text('Add customer')")
        pg.wait_for_timeout(2500)
        c = [x for x in state()["sheets"]["Customers"] if x["Customer name"] == "TEST Epsilon Foods"][0]
        ok(c["Status"] == "Active", "master adds an Active client directly")
        pg.screenshot(path="/tmp/admin_clients.png")

        # 6. generate the first report end to end (master test buttons fill it): the register row carries the client
        pg.goto(URL + f"#/r/{first}/1")
        pg.wait_for_selector("button:has-text('Fill whole report')", timeout=60000)
        pg.click("button:has-text('Fill whole report')")
        pg.wait_for_timeout(2500)
        pg.goto(URL + f"#/r/{first}/preview")
        pg.wait_for_timeout(6000)
        pg.goto(URL + f"#/r/{first}/" + str(len(pg.evaluate("window.__avrisState().R.steps"))))
        pg.wait_for_selector("footer .btn.send", timeout=60000)
        pg.click("footer .btn.send")
        pg.wait_for_url(re.compile(r"#/lead/"), timeout=60000)
        pg.wait_for_timeout(8000)
        st = state()
        rep = [x for x in st["sheets"]["Reports"] if x["Report number"] == "Avris/CHUGG/P.I/002/26-27"]
        ok(len(rep) == 1 and rep[0]["Customer ID"] == "AVC-0002" and rep[0]["Status"] == "Completed", "generated report saved with its client ID")
        pg.screenshot(path="/tmp/lead.png", full_page=True)
        ok(not errs, "no script errors on the page: " + "; ".join(errs))
        b.close()
finally:
    srv.terminate(); web.shutdown()
print(f"\n{passed} checks passed")
