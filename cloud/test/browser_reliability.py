"""Upload reliability tests in a real browser, against the fake script (cloud/test/server.js), with made-up data only.
   python3 build.py && python3 cloud/test/browser_reliability.py
Scenarios: airplane mode during Generate, a tab killed mid-upload, forced duplicates (answers lost after the
script had done the work), a 20-photo report, and two phones generating at the same moment."""
import io, json, os, random, re, subprocess, sys, time, threading, http.server, functools, urllib.request
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW, SRV = "test-password", 8766
srv = subprocess.Popen(["node", str(ROOT / "cloud/test/server.js"), str(SRV)], env={**os.environ, "TEST_KEY": KEY, "TEST_PW": PW}, stdout=subprocess.PIPE)
srv.stdout.readline()
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "dist"))
handler.log_message = lambda *a: None
web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=web.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{web.server_address[1]}/AVRIS_Visit_Report.html"
state = lambda: json.loads(urllib.request.urlopen(f"http://127.0.0.1:{SRV}/state").read())
RESULTS = []
def ok(cond, msg):
    RESULTS.append(("PASS" if cond else "FAIL", msg)); print(("ok - " if cond else "NOT OK - ") + msg)
    if not cond: raise AssertionError(msg)

# Fault injection. Each rule: (op, mode, count). mode 'lose-answer': the script does the work, the phone never hears back.
# mode 'kill-after': let `count` requests through, then fail every later one (a closed tab or a dead connection).
FAULTS, SEEN = [], {}
def forward(route):
    req = route.request
    if req.method == "GET":
        return route.fulfill(status=200, body=urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read(), headers={"Content-Type": "application/json"})
    body = req.post_data_buffer
    op = json.loads(body).get("op", "")
    SEEN[op] = SEEN.get(op, 0) + 1
    for f in FAULTS:
        if f["op"] == op and f["mode"] == "kill-after" and f["left"] <= 0:
            f["killed"] = True
            return route.abort("failed")
    out = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=body, method="POST")).read()
    for f in FAULTS:
        if f["op"] == op and f["left"] > 0:
            f["left"] -= 1
            if f["mode"] == "lose-answer": f["lost"] = f.get("lost", 0) + 1; return route.abort("failed")
    route.fulfill(status=200, body=out, headers={"Content-Type": "application/json"})

def photos(n, w=4000, h=3000):
    out = []
    for i in range(n):
        im = Image.effect_noise((w // 8, h // 8), 60).convert("RGB").resize((w, h))
        d = Path("/tmp/relphotos"); d.mkdir(exist_ok=True)
        f = d / f"test-photo-{i + 1:02d}.jpg"; im.save(f, "JPEG", quality=92)
        out.append(str(f))
    return out

def new_ctx(b):
    ctx = b.new_context(viewport={"width": 420, "height": 860})
    ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
    ctx.add_init_script(f"localStorage.setItem('avris.name','Bharath V'); localStorage.setItem('avris.role','master'); sessionStorage.setItem('avris.admin.pw','{PW}');")
    return ctx

def open_app(ctx, hash_="#/"):
    pg = ctx.new_page()
    pg.errs = []
    pg.on("pageerror", lambda e: pg.errs.append(str(e)))
    pg.goto(URL + hash_)
    pg.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=180000)
    PUMP[0] = pg
    return pg

def fill_report(pg, client="AVC-0001", extra_photos=None):
    """A post-installation report for a made-up client, filled by the master test buttons and previewed. Returns its id."""
    pg.goto(URL + "#/client/new/post")
    pg.wait_for_selector(".cl-search")
    pg.fill(".cl-search", client)
    pg.click(f".cl-item:has-text('{client}')")
    pg.wait_for_selector(".cl-prev")
    pg.click("footer .btn.primary")
    pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
    rid = pg.evaluate("window.__avrisState().R.id")
    pg.click("button:has-text('Fill whole report')")
    pg.wait_for_timeout(2500)
    if extra_photos:
        pg.goto(URL + f"#/r/{rid}/7")
        pg.wait_for_selector("input[type=file][multiple]", state="attached")
        pg.set_input_files("input[type=file][multiple] >> nth=0", extra_photos)
        pg.wait_for_function(f"window.__avrisState().R.photos.length >= {3 + len(extra_photos)}", timeout=240000)
        pg.wait_for_timeout(1500)
    pg.goto(URL + f"#/r/{rid}/preview")
    pg.wait_for_timeout(4000 + (len(extra_photos or []) * 600))
    return rid

def generate(pg, rid):
    last = len(pg.evaluate("window.__avrisState().R.steps"))
    pg.goto(URL + f"#/r/{rid}/{last}")
    pg.wait_for_selector("footer .btn.send", timeout=60000)
    pg.click("footer .btn.send")
    pg.wait_for_url(re.compile(r"#/lead/"), timeout=120000)

def rec(pg, rid):
    return pg.evaluate(f"window.AvrisLocal.request('GET','/api/reports/{rid}').then(r=>r.json()).then(j=>j.report)")

def rows(st, number):
    return {t: [r for r in st["sheets"][t] if r.get("Report number") == number or r.get("Report no.") == number] for t in ("Reports", "P.I details", "Numbers")}

PUMP = [None]   # the page to wait on: Playwright only answers intercepted requests while we wait through it
def wait_for(fn, secs=120, step=1.0):
    t = time.time()
    while time.time() - t < secs:
        v = fn()
        if v: return v
        if PUMP[0] and not PUMP[0].is_closed(): PUMP[0].wait_for_timeout(step * 1000)
        else: time.sleep(step)
    return fn()

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        # ---------------------------------------------------------------- 1. airplane mode during Generate
        print("\n# 1. Airplane mode during Generate")
        ctx = new_ctx(b); pg = open_app(ctx); pg.wait_for_timeout(5000)
        rid = fill_report(pg, "AVC-0001")
        n_before = len(state()["sheets"]["Numbers"])
        ctx.set_offline(True)
        generate(pg, rid)
        r = rec(pg, rid)
        ok(r["status"] == "sent" and r["cloud"]["pending"] == "issue" and not r["cloud"]["number"], "offline Generate completes on the phone and waits for its number")
        pg.wait_for_timeout(6000)
        ok(pg.locator(".modal h2:has-text('Saved on this phone')").count() == 1 and pg.locator(".modal a:has-text('Send both')").count() == 0, "offline pop-up says Saved on this phone, no Send button without a number")
        pg.screenshot(path="/tmp/rel_offline.png")
        pg.keyboard.press("Escape"); pg.wait_for_timeout(500)
        badge = pg.inner_text("#outbox")
        ok(badge.startswith("Waiting to upload (1)"), f"badge shows: {badge!r}")
        ok(len(state()["sheets"]["Numbers"]) == n_before, "nothing reached the register while offline")
        pg.screenshot(path="/tmp/rel_badge.png")
        ctx.set_offline(False); pg.evaluate("window.dispatchEvent(new Event('online'))")
        r = wait_for(lambda: (lambda x: x if x["cloud"]["number"] and not x["cloud"]["pending"] else None)(rec(pg, rid)), 180)
        ok(r is not None, "back online: number issued and uploaded without anyone tapping anything")
        num1 = r["cloud"]["number"]; st = state(); rw = rows(st, num1)
        ok(len(rw["Reports"]) == 1 and rw["Reports"][0]["Status"] == "Completed" and rw["Reports"][0]["Customer ID"] == "AVC-0001", f"{num1}: one register row, Completed, client AVC-0001")
        ok(r["report_no"] == num1, "the report itself (PDF data) carries the issued number")
        pg.wait_for_timeout(6000)
        ok(pg.locator("#outbox").count() == 0, "badge gone once everything is uploaded")
        ctx.close()

        # ---------------------------------------------------------------- 2 + 4. 20-photo report, tab killed mid-upload
        print("\n# 2 and 4. A 20-photo report, with the tab killed in the middle of the upload")
        ctx = new_ctx(b); pg = open_app(ctx); pg.wait_for_timeout(5000)
        pics = photos(17)
        ok(all(os.path.getsize(x) > 1_000_000 for x in pics), f"17 camera-size photos made, 4000 x 3000, {min(os.path.getsize(x) for x in pics)//1024} to {max(os.path.getsize(x) for x in pics)//1024} KB each (plus 2 sample photos and the hour metre photo = 20)")
        rid = fill_report(pg, "AVC-0002", pics)
        info = pg.evaluate(f"""(async () => {{
          const R = (await (await window.AvrisLocal.request('GET', '/api/reports/{rid}')).json()).report; const out = [];
          for (const ph of R.photos) {{ const r = await window.AvrisLocal.request('GET', '/api/reports/{rid}/photos/' + ph.file); const bl = await r.blob(); const bm = await createImageBitmap(bl); out.push([bm.width, bm.height, bl.size]); }}
          return out; }})()""")
        ok(len(info) == 20, f"20 photos on the report (found {len(info)})")
        big = info
        ok(all(max(w, h) <= 1600 for w, h, _ in big), f"photos resized on the phone: longest side {max(max(w,h) for w,h,_ in big)} px, {min(s for *_, s in big)//1024} to {max(s for *_, s in big)//1024} KB each")
        files_before = SEEN.get("files", 0)
        FAULTS[:] = [{"op": "files", "mode": "kill-after", "left": 9}]
        generate(pg, rid)
        wait_for(lambda: FAULTS[0].get("killed"), 240)
        r = rec(pg, rid); num2 = r["cloud"]["number"]
        done_before_kill = len((r["cloud"] or {}).get("up") or []) if isinstance(r["cloud"], dict) else 0
        pg.close()   # the tab is closed mid-upload
        st = state(); d = [x for x in st["drive"] if x["number"] == num2][0]
        ok(len(rows(st, num2)["Reports"]) == 1, f"{num2}: the register row was saved before the files (data first)")
        ok(0 < len(d["files"]) + len(d["photos"]) < 24, f"tab closed after {len(d['files']) + len(d['photos'])} of 24 files had reached Drive")
        FAULTS[:] = []
        files_mark = SEEN.get("files", 0)
        pg = open_app(ctx, "#/")   # the person opens the app again later
        r = wait_for(lambda: (lambda x: x if not x["cloud"]["pending"] else None)(rec(pg, rid)), 300)
        ok(r is not None, "reopening the app resumed the upload by itself")
        st = state(); d = [x for x in st["drive"] if x["number"] == num2][0]
        resent = SEEN.get("files", 0) - files_mark
        ok(len(d["photos"]) == 20 and len({x["name"] for x in d["photos"]}) == 20, f"Drive has exactly 20 photos, no duplicates")
        ok(sorted(x["name"].rsplit(".", 1)[1] for x in d["files"]) == ["csv", "docx", "json", "pdf"], "PDF, Word, CSV and report data each once")
        ok(resent == 24 - 9, f"the resume sent only the {resent} files still missing (9 had gone before the tab closed)")
        sizes = [x["bytes"] for x in st["log"] if x["op"] == "files" and x["number"] == num2]
        ok(max(sizes) < 12 * 1024 * 1024, f"largest single request {max(sizes)//1024} KB; photo requests {min(sizes)//1024} to {sorted(sizes)[-3]//1024} KB (one file per request)")
        rw = rows(st, num2)
        ok(len(rw["Reports"]) == 1 and len(rw["P.I details"]) == 1 and rw["Reports"][0]["PDF link"], "one register row with its PDF link")
        ctx.close()

        # ---------------------------------------------------------------- 3. forced duplicates
        print("\n# 3. Forced duplicates: the script did the work but the phone never got the answer")
        ctx = new_ctx(b); pg = open_app(ctx); pg.wait_for_timeout(5000)
        rid = fill_report(pg, "AVC-0001")
        FAULTS[:] = [{"op": "issue", "mode": "lose-answer", "left": 1}, {"op": "row", "mode": "lose-answer", "left": 2}, {"op": "files", "mode": "lose-answer", "left": 2}]
        generate(pg, rid)
        r = wait_for(lambda: (lambda x: x if x["cloud"]["number"] and not x["cloud"]["pending"] else None)(rec(pg, rid)), 240, 2)
        if r is None: pg.evaluate("window.AvrisLocal.syncPending()"); r = wait_for(lambda: (lambda x: x if not x["cloud"]["pending"] else None)(rec(pg, rid)), 180, 2)
        lost = {f["op"]: f.get("lost", 0) for f in FAULTS}
        ok(r is not None and lost == {"issue": 1, "row": 2, "files": 2}, f"answers lost: {lost}; the phone retried until it was saved")
        num3 = r["cloud"]["number"]; st = state(); rw = rows(st, num3)
        ok(len(rw["Numbers"]) == 1, f"{num3}: one number issued (the retry got the same number back)")
        ok(len(rw["Reports"]) == 1 and len(rw["P.I details"]) == 1, "one register row and one detail row, not two")
        d = [x for x in st["drive"] if x["number"] == num3][0]
        ok(len(d["files"]) == 4 and len(d["photos"]) == 3, "each file once in Drive")
        FAULTS[:] = [{"op": "notify", "mode": "lose-answer", "left": 1}]
        mails = len(st["mail"])
        res1 = pg.evaluate(f"window.AvrisLocal.request('POST','/api/reports/{rid}/notify',{{to:['customer@example.com']}},'Bharath V').then(r=>r.status)")
        res2 = pg.evaluate(f"window.AvrisLocal.request('POST','/api/reports/{rid}/notify',{{to:['customer@example.com']}},'Bharath V').then(r=>r.status)")
        st = state()
        ok(res1 >= 500 and res2 == 200 and len(st["mail"]) == mails + 1, f"customer email: answer lost, the person tapped Send again: {len(st['mail']) - mails} email sent, not 2")
        FAULTS[:] = []
        ctx.close()

        # ---------------------------------------------------------------- 5. two phones at the same moment
        print("\n# 5. Two phones generating at the same moment")
        c1, c2 = new_ctx(b), new_ctx(b)
        p1, p2 = open_app(c1), open_app(c2); p1.wait_for_timeout(5000)
        r1, r2 = fill_report(p1, "AVC-0001"), fill_report(p2, "AVC-0002")
        for pg_, rid_ in ((p1, r1), (p2, r2)):
            last = len(pg_.evaluate("window.__avrisState().R.steps")); pg_.goto(URL + f"#/r/{rid_}/{last}"); pg_.wait_for_selector("footer .btn.send")
        p1.evaluate("document.querySelector('footer .btn.send').click()"); p2.evaluate("document.querySelector('footer .btn.send').click()")
        a = wait_for(lambda: (lambda x: x if x["cloud"] and x["cloud"]["number"] and not x["cloud"]["pending"] else None)(rec(p1, r1)), 180)
        bb = wait_for(lambda: (lambda x: x if x["cloud"] and x["cloud"]["number"] and not x["cloud"]["pending"] else None)(rec(p2, r2)), 180)
        n1, n2 = a["cloud"]["number"], bb["cloud"]["number"]
        st = state()
        ok(n1 != n2, f"two different numbers: {n1} and {n2}")
        ok(len(rows(st, n1)["Reports"]) == 1 and len(rows(st, n2)["Reports"]) == 1, "both reports in the register, one row each")
        ok({rows(st, n1)["Reports"][0]["Customer ID"], rows(st, n2)["Reports"][0]["Customer ID"]} == {"AVC-0001", "AVC-0002"}, "each row has its own client")
        seqs = sorted(int(x["Seq"]) for x in st["sheets"]["Numbers"] if str(x["Report no."]).startswith("Avris/CHUGG/P.I/"))
        ok(seqs == list(range(1, len(seqs) + 1)), f"post-installation numbers run 1 to {len(seqs)} with no gap or repeat")
        errs = p1.errs + p2.errs
        ok(not errs, "no script errors on the pages" + (": " + "; ".join(errs) if errs else ""))
        b.close()
finally:
    srv.terminate(); web.shutdown()
    Path("/tmp/reliability_results.json").write_text(json.dumps(RESULTS, indent=1))
print(f"\n{sum(1 for r in RESULTS if r[0] == 'PASS')} of {len(RESULTS)} checks passed")
