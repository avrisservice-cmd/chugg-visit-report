"""Badge-safe corner: on a netlify.app address nothing the user taps sits in the bottom-right 80 x 64 px, on every
screen, phone and laptop, portrait and landscape. Made-up data only, fake script.
   python3 build.py && python3 cloud/test/browser_badge.py      (screenshots in /tmp/badge/)"""
import json, os, re, subprocess, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
KEY = re.search(r"key: '([^']+)'", (ROOT / "src" / "cloud.js").read_text()).group(1)
PW, SRV = "test-password", 8771
OLD, NEW = "https://avris-reports.netlify.app", "https://avris-visit-report.pages.dev"
W, H = 80, 64
SIZES_ALL = {"360x640": (360, 640), "375x667": (375, 667), "390x844": (390, 844), "412x915": (412, 915), "430x932": (430, 932),
         "844x390 landscape": (844, 390), "laptop 1366x768": (1366, 768), "laptop 1024x640": (1024, 640)}
SIZES = {k: v for k, v in SIZES_ALL.items() if not os.environ.get("ONLY") or os.environ["ONLY"] in k}
OUT = Path("/tmp/badge"); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen(["node", str(ROOT / "cloud/test/server.js"), str(SRV)], env={**os.environ, "TEST_KEY": KEY, "TEST_PW": PW}, stdout=subprocess.PIPE)
srv.stdout.readline()
HTML = (ROOT / "dist" / "index.html").read_bytes()

def forward(route):
    req = route.request
    if req.method == "GET": return route.fulfill(status=200, body=urllib.request.urlopen(f"http://127.0.0.1:{SRV}/exec").read())
    out = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{SRV}/exec", data=req.post_data_buffer, method="POST")).read()
    route.fulfill(status=200, body=out, headers={"Content-Type": "application/json"})

# What sits in the corner. Fixed and sticky things (footers, bars, toasts, pop-ups, the signature pad) are checked
# where they are; page content is checked with the page scrolled to its end, where it comes to rest.
PROBE = """([W, H]) => {
  const vw = innerWidth, vh = innerHeight, zx = vw - W, zy = vh - H;
  const sel = 'button, a[href], input:not([type=hidden]), select, textarea, canvas, [role=button], .chip, .btn, #toast.show, .fb-btn, .outbox-badge, .cl-item, .startcard';
  const pinned = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const hits = [];
  for (const el of document.querySelectorAll(sel)) {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
    const r0 = el.getBoundingClientRect();
    if (r0.width < 2 || r0.height < 2) continue;
    // what is actually visible: clipped by every scrolling or clipping box it sits in
    const r = { left: r0.left, top: r0.top, right: r0.right, bottom: r0.bottom };
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const o = getComputedStyle(e); if (!/(auto|scroll|hidden|clip)/.test(o.overflow + o.overflowX + o.overflowY)) continue;
      const c = e.getBoundingClientRect();
      r.left = Math.max(r.left, c.left); r.top = Math.max(r.top, c.top); r.right = Math.min(r.right, c.right); r.bottom = Math.min(r.bottom, c.bottom);
    }
    if (r.right - r.left < 2 || r.bottom - r.top < 2) continue;
    if (r.right > zx + 0.5 && r.bottom > zy + 0.5 && r.left < vw && r.top < vh) {
      // something drawn on top (a pop-up's backdrop) means the element is not reachable here anyway
      const top = document.elementFromPoint((Math.max(zx, r.left) + Math.min(vw, r.right)) / 2, (Math.max(zy, r.top) + Math.min(vh, r.bottom)) / 2);
      // covered by something else there (the bottom bar, a pop-up's backdrop): not visible in the corner, so not in the way
      if (top && top !== el && !el.contains(top) && !top.contains(el)) continue;
      hits.push((pinned(el) ? 'pinned ' : '') + el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' "' + (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 30) + '"');
    }
  }
  return hits;
}"""
ZONE = """([W, H]) => { let z = document.getElementById('__zone'); if (!z) { z = document.createElement('div'); z.id = '__zone';
  z.style.cssText = 'position:fixed;right:0;bottom:0;width:' + W + 'px;height:' + H + 'px;outline:3px dashed #e11d48;outline-offset:-3px;background:rgba(225,29,72,.12);z-index:2147483647;pointer-events:none;font:700 10px sans-serif;color:#e11d48;display:flex;align-items:center;justify-content:center';
  z.textContent = 'badge'; document.body.append(z); } }"""

bad, checked, shots = [], 0, {}
def look(pg, size, name, scroll=True):
    global checked
    pg.wait_for_timeout(700)
    pg.wait_for_function("() => !document.querySelector('.screen.enter, .screen.enter-back, .modal-wrap:not(.in) .modal')", timeout=5000) if False else pg.wait_for_timeout(900)
    pg.evaluate(ZONE, [W, H])
    pins = [h for h in pg.evaluate(PROBE, [W, H]) if h.startswith("pinned")]
    if scroll:
        pg.evaluate("() => { const m = document.scrollingElement; m.scrollTop = m.scrollHeight; document.querySelectorAll('.modal').forEach((x) => x.scrollTop = x.scrollHeight); }")
        pg.wait_for_timeout(300)
    rest = pg.evaluate(PROBE, [W, H])
    hits = sorted(set(pins + rest))
    checked += 1
    f = OUT / f"{size}--{name}.png"
    pg.screenshot(path=str(f))
    shots.setdefault(size, []).append((name, f, hits))
    if hits: bad.append(f"{size} / {name}: {hits}")
    pg.evaluate("() => document.scrollingElement.scrollTop = 0")

def esc(pg):
    while pg.locator(".modal-wrap").count(): pg.keyboard.press("Escape"); pg.wait_for_timeout(350)

def run(b, size, host, master=True):
    w, h = SIZES[size]
    ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=w < 900, has_touch=w < 900)
    ctx.route(re.compile(r"https://avris-(reports\.netlify\.app|visit-report\.pages\.dev)/.*"), lambda r: r.fulfill(status=200, body=HTML, headers={"Content-Type": "text/html; charset=utf-8"}))
    ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
    ctx.route(re.compile(r"https://(api\.)?wa\.me/.*"), lambda r: r.fulfill(status=200, body="WhatsApp (test stand-in)"))
    pg = ctx.new_page()
    pg.goto(host + "/"); pg.wait_for_selector("text=Sign in", timeout=180000)
    look(pg, size, "01 sign in", scroll=False)
    pg.click("button.seg-b:has-text('Bharath V')"); pg.fill("input[type=password]", PW); pg.click("footer .btn.primary")
    pg.wait_for_selector("text=MASTER", timeout=60000)
    pg.wait_for_function("window.__avrisState && window.__avrisState().S.meta", timeout=120000); pg.wait_for_timeout(3000)
    look(pg, size, "02 home")
    # one report of each type, every step, then preview and the send screen
    for key, label in (("pre", "pre-installation"), ("inst", "installation"), ("post", "post-installation")):
        pg.goto(host + f"/#/client/new/{key}"); pg.wait_for_selector(".cl-search")
        look(pg, size, f"10 {label} - which customer")
        pg.fill(".cl-search", "AVC-0001"); pg.locator(".cl-item:has-text('AVC-0001')").first.dispatch_event("click"); pg.wait_for_selector(".cl-prev")
        look(pg, size, f"11 {label} - customer picked")
        pg.locator("footer .btn.primary").dispatch_event("click"); pg.wait_for_function("window.__avrisState().R && window.__avrisState().S.screen === 'step'")
        rid = pg.evaluate("window.__avrisState().R.id")
        pg.locator("button:has-text('Fill whole report')").first.dispatch_event("click"); pg.wait_for_timeout(2500)
        n = len(pg.evaluate("window.__avrisState().R.steps"))
        for i in range(1, n + 1):
            pg.goto(host + f"/#/r/{rid}/{i}"); pg.wait_for_timeout(600); esc(pg)
            look(pg, size, f"12 {label} - step {i:02d}")
            if pg.locator(".sigbox, canvas.sig").count() and key == "post" and SIZES[size][0] < 900:
                pg.locator(".sigbox, canvas.sig").first.click(); pg.wait_for_timeout(800)
                if pg.locator(".sigfs").count(): look(pg, size, f"13 {label} - signature pad full screen", scroll=False); pg.keyboard.press("Escape"); pg.wait_for_timeout(400)
                if pg.locator(".sigfs").count(): pg.locator(".sigfs button").first.click(); pg.wait_for_timeout(400)
        pg.goto(host + f"/#/r/{rid}/preview"); pg.wait_for_timeout(4000); esc(pg)
        look(pg, size, f"14 {label} - preview")
        if key == "post":
            pg.goto(host + f"/#/r/{rid}/{n}"); pg.wait_for_selector("footer .btn.send"); pg.click("footer .btn.send"); pg.wait_for_url(re.compile(r"#/lead/"))
            pg.wait_for_timeout(5000); esc(pg)
            look(pg, size, "15 send screen (email, WhatsApp)")
            pg.evaluate("document.getElementById('toast').textContent = 'Report saved to Drive and the register.'; document.getElementById('toast').className = 'show ok';")
            look(pg, size, "16 toast")
            pg.evaluate("document.getElementById('toast').className = ''")
    for route, name in (("/#/me", "20 profile"), ("/#/admin", "21 master tools"), ("/#/admin/clients", "22 customers"), ("/#/admin/clients/AVC-0002", "23 one customer"),
                        ("/#/admin/staff", "24 staff"), ("/#/admin/feedback", "25 feedback list")):
        pg.goto(host + route); pg.wait_for_timeout(2500); esc(pg); look(pg, size, name)
    pg.goto(host + "/#/"); pg.wait_for_timeout(1500); esc(pg)
    pg.locator("#fbbtn").dispatch_event("click"); pg.wait_for_selector(".modal"); look(pg, size, "30 feedback pop-up"); esc(pg)
    pg.evaluate("window.AvrisLocal && 0");
    if pg.locator("#outbox").count() and pg.locator("#outbox").is_visible():
        pg.click("#outbox"); pg.wait_for_timeout(800); look(pg, size, "31 outbox pop-up"); esc(pg)
    ctx.close()

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        for size in SIZES:
            print(f"# {size} {SIZES[size]}")
            run(b, size, OLD)
        # On Cloudflare (no badge) the corner is not reserved: the layout is exactly as before
        ctx = b.new_context(viewport={"width": 390, "height": 844})
        ctx.route(re.compile(r"https://avris-visit-report\.pages\.dev/.*"), lambda r: r.fulfill(status=200, body=HTML, headers={"Content-Type": "text/html"}))
        ctx.route(re.compile(r"https://script\.google\.com/.*"), forward)
        pg = ctx.new_page(); pg.goto(NEW + "/"); pg.wait_for_selector("text=Sign in", timeout=180000)
        off = pg.evaluate("[document.documentElement.classList.contains('badge-safe'), getComputedStyle(document.documentElement).getPropertyValue('--badge-safe-w').trim()]")
        print(("ok - " if off == [False, "0px"] else "NOT OK - ") + f"pages.dev: corner not reserved {off}")
        if off != [False, "0px"]: bad.append("pages.dev reserves the corner")
        b.close()
finally:
    srv.terminate()
json.dump({s: [(n, str(f), h) for n, f, h in v] for s, v in shots.items()}, open(OUT / "index.json", "w"), indent=1)
print(f"\n{checked} screens checked across {len(SIZES)} window sizes; {len(bad)} with something in the corner")
for x in bad: print("  " + x)
