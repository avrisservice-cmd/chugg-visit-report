"""Browser test of "Visit carried out by" and "Prepared by", with the fake script and made-up data only.
   python3 build.py && python3 cloud/test/browser_visited.py"""
import base64, io, json, os, re, subprocess, threading, http.server, functools, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
import docx

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW, SRV = "test-password", 8767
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

def forward(route):
    req = route.request
    if req.method == "GET": return route.fulfill(status=200, body=urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read())
    out = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=req.post_data_buffer, method="POST")).read()
    route.fulfill(status=200, body=out, headers={"Content-Type": "application/json"})

def ctx_for(b, master, name):
    ctx = b.new_context(viewport={"width": 420, "height": 860})
    ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
    init = f"localStorage.setItem('avris.name','{name}'); localStorage.setItem('avris.role','{'master' if master else 'employee'}');"
    if master: init += f" sessionStorage.setItem('avris.admin.pw','{PW}');"
    ctx.add_init_script(init)
    pg = ctx.new_page(); pg.errs = []
    pg.on("pageerror", lambda e: pg.errs.append(str(e)))
    pg.goto(URL); pg.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=180000)
    pg.wait_for_timeout(4000)
    return ctx, pg

def req(pg, method, path, body=None):
    return pg.evaluate(f"window.AvrisLocal.request({json.dumps(method)}, {json.dumps(path)}, {json.dumps(body)}, window.__avrisState().R ? undefined : undefined).then(async r => ({{status: r.status, json: await r.json().catch(() => null)}}))")

def export_text(pg, rid, kind):
    b64 = pg.evaluate(f"""window.AvrisLocal.request('GET', '/api/reports/{rid}/export/{kind}').then(r => r.arrayBuffer()).then(b => {{ let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }})""")
    data = base64.b64decode(b64)
    if kind == "pdf": return "\n".join(p.extract_text() for p in PdfReader(io.BytesIO(data)).pages)
    d = docx.Document(io.BytesIO(data))
    parts = [p.text for p in d.paragraphs] + [c.text for t in d.tables for row in t.rows for c in row.cells]
    for s in d.sections: parts += [p.text for p in s.footer.paragraphs]
    return "\n".join(parts)

def new_report(pg, client):
    pg.goto(URL + "#/client/new/post"); pg.wait_for_selector(".cl-search")
    pg.fill(".cl-search", client); pg.click(f".cl-item:has-text('{client}')"); pg.wait_for_selector(".cl-prev")
    pg.click("footer .btn.primary")
    pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
    return pg.evaluate("window.__avrisState().R.id")

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        # Bharath adds staff from the master login
        cm, pm = ctx_for(b, True, "Bharath V")
        pm.goto(URL + "#/admin/staff"); pm.wait_for_selector("button:has-text('+ Add a person')")
        for name, role in (("TEST Tech A", "Technician"), ("TEST Tech B", "Both"), ("TEST Writer C", "Report writer")):
            pm.click("button:has-text('+ Add a person')")
            pm.fill(".modal label:has(span.label:text-is('NAME *')) input", name)
            pm.click(f".modal .chip:text-is('{role}')")
            pm.click(".modal .btn.primary"); pm.wait_for_timeout(1500)
        staff = state()["sheets"]["Staff"]
        ok([(s["Name"], s["Role"], s["Active"]) for s in staff] == [("TEST Tech A", "Technician", "Yes"), ("TEST Tech B", "Both", "Yes"), ("TEST Writer C", "Report writer", "Yes")], "master added three people to Staff")
        pm.click(".cl-item:has-text('TEST Tech B')"); pm.fill(".modal label:has(span.label:text-is('MOBILE')) input", "9000022222")
        pm.click(".modal .btn.primary"); pm.wait_for_timeout(1500)
        ok([s for s in state()["sheets"]["Staff"] if s["Name"] == "TEST Tech B"][0]["Mobile"] == "9000022222", "master edited a person's mobile")
        pm.screenshot(path="/tmp/staff.png")
        cm.close()

        # An employee writes a report for a visit a technician did
        ce, pe = ctx_for(b, False, "TEST Writer C")
        rid = new_report(pe, "AVC-0001")
        R = pe.evaluate("window.__avrisState().R")
        ok(R["prepared_by"] == "TEST Writer C", "Prepared by is the signed-in name, filled automatically")
        ok(R["visit_self"] == "Yes" and pe.is_checked("label.tickrow input"), '"I did this visit myself" is ticked by default')
        r = req(pe, "PUT", f"/api/reports/{rid}", {"fields": {"prepared_by": "Someone Else"}})
        ok(r["json"]["report"]["prepared_by"] == "TEST Writer C", "Prepared by cannot be changed (a typed-over value is ignored)")
        last = len(R["steps"])
        pe.goto(URL + f"#/r/{rid}/{last}"); pe.wait_for_selector("text=PREPARED BY")
        pe.wait_for_timeout(1500)
        ro = pe.evaluate("[...document.querySelectorAll('input[readonly]')].map(i => [i.closest('label') && i.closest('label').querySelector('.label').textContent, i.value])")
        ok(any(l == "PREPARED BY" and v == "TEST Writer C" for l, v in ro), f"the Prepared by box on the last step is read-only: {ro}")
        lay = json.dumps(req(pe, "GET", f"/api/reports/{rid}/layout")["json"])
        ok("VISITED AND PREPARED BY (AVRIS)" in lay, "same person: the PDF signature block says Visited and prepared by")
        pe.goto(URL + f"#/r/{rid}/1"); pe.wait_for_selector("label.tickrow")
        pe.click("label.tickrow input"); pe.wait_for_selector(".chip:text-is('TEST Tech A')")
        pe.wait_for_timeout(1500)   # edits are saved a moment after the tap
        chips = pe.locator(".group:has(span.label:text-is('VISIT CARRIED OUT BY *')) .chip").all_inner_texts()
        ok([c.upper() for c in chips] == ["TEST TECH A", "TEST TECH B", "OTHER"], f"unticked: technicians from Staff plus Other ({chips}); the report writer is not offered")
        R = req(pe, "GET", f"/api/reports/{rid}")["json"]["report"]
        ok(any("Visit carried out by" in m[0] for m in R["missing"]), "unticked with nobody picked: the report cannot be generated yet")
        pe.click(".chip:text-is('TEST Tech A')"); pe.wait_for_timeout(400)
        pe.click(".chip:text-is('Other')"); pe.wait_for_selector("label:has-text('OTHER: TYPE THE NAMES') input")
        pe.fill("label:has-text('OTHER: TYPE THE NAMES') input", "TEST Helper")
        pe.wait_for_timeout(1500)
        pe.screenshot(path="/tmp/visited_step1.png")
        R = req(pe, "GET", f"/api/reports/{rid}")["json"]["report"]
        ok(R["visited_by"] == ["TEST Tech A"] and R["visited_other"] == "TEST Helper", "picked TEST Tech A and typed TEST Helper under Other")
        ce.close()

        # Finish and generate it as the master (test buttons fill the rest; Prepared by stays the employee's)
        cm, pm = ctx_for(b, True, "Bharath V")
        # the report is on the employee's phone, so make the same kind of report on the master phone
        rid = new_report(pm, "AVC-0002")
        pm.click("button:has-text('Fill whole report')"); pm.wait_for_timeout(2500)
        pm.goto(URL + f"#/r/{rid}/1"); pm.wait_for_selector("label.tickrow"); pm.click("label.tickrow input")
        pm.wait_for_selector(".chip:text-is('TEST Tech B')"); pm.click(".chip:text-is('TEST Tech A')"); pm.wait_for_timeout(300); pm.click(".chip:text-is('TEST Tech B')"); pm.wait_for_timeout(1200)
        R = req(pm, "GET", f"/api/reports/{rid}")["json"]["report"]
        wa = R["wa_text"]
        i_v, i_p, i_a = wa.find("Visited by: TEST Tech A, TEST Tech B"), wa.find("Prepared by: Bharath V"), wa.find("Approved by:")
        ok(-1 < i_v < i_p < i_a, "WhatsApp message: Visited by, then Prepared by, then Approved by")
        pdf = export_text(pm, rid, "pdf")
        ok("PREPARED BY (AVRIS)" in pdf and "Visited by: TEST Tech A, TEST Tech B" in pdf and "VISITED AND PREPARED" not in pdf, "PDF: Prepared by block with a Visited by line")
        ok("Name: TEST Tech A, TEST Tech B" in pdf, "PDF header (paper form Name): the technicians who visited")
        wd = export_text(pm, rid, "docx")
        ok("Visited by: TEST Tech A, TEST Tech B" in wd and "PREPARED BY (AVRIS)" in wd, "Word file: the same lines")
        pm.goto(URL + f"#/r/{rid}/preview"); pm.wait_for_timeout(5000)
        pm.goto(URL + f"#/r/{rid}/{len(R['steps'])}"); pm.wait_for_selector("footer .btn.send"); pm.click("footer .btn.send")
        pm.wait_for_url(re.compile(r"#/lead/"), timeout=120000); pm.wait_for_timeout(8000)
        R = req(pm, "GET", f"/api/reports/{rid}")["json"]["report"]
        st = state(); no = R["cloud"]["number"]
        row = [x for x in st["sheets"]["Reports"] if x["Report number"] == no][0]
        ok(row["Visited by"] == "TEST Tech A, TEST Tech B" and row["Prepared by"] == "Bharath V", f"Reports tab: Visited by {row['Visited by']!r}, Prepared by {row['Prepared by']!r}")
        ok([x for x in st["sheets"]["P.I details"] if x["Report no."] == no][0]["Visited by"] == "TEST Tech A, TEST Tech B", "P.I details tab: Visited by")
        r = req(pm, "POST", f"/api/reports/{rid}/notify", {"to": ["customer@example.com"]})
        ok(r["status"] == 200, "customer email sent")

        # Same person: one line everywhere
        pm.keyboard.press("Escape"); pm.wait_for_timeout(500)   # close the "Report generated" pop-up
        rid2 = new_report(pm, "AVC-0001")
        pm.click("button:has-text('Fill whole report')"); pm.wait_for_timeout(2500)
        R2 = req(pm, "GET", f"/api/reports/{rid2}")["json"]["report"]
        ok("Visited and prepared by: Bharath V" in R2["wa_text"] and "Prepared by:" not in R2["wa_text"].replace("Visited and prepared by:", ""), "same person: WhatsApp has one line, Visited and prepared by")
        pdf2 = export_text(pm, rid2, "pdf")
        ok("VISITED AND PREPARED BY (AVRIS)" in pdf2 and "Visited by:" not in pdf2, "same person: PDF shows one Visited and prepared by block")
        ok(not pm.errs, "no script errors on the page")
        b.close()
finally:
    srv.terminate(); web.shutdown()
print(f"\n{passed} checks passed")
