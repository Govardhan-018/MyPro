"""Capture and check the actual podcast sheet on two mobile viewport widths.

Start Vite dev (e.g. PORT=8454 ./node_modules/.bin/vite --host 127.0.0.1).
Run against the baseline with MYPRO_TEST_PHASE=before (copy the two fixture
files to its tests/ folder), then the patched branch with phase=after.
CHROMIUM_PATH is optional when Playwright's bundled browser is installed.
Keyboard coverage here is focus + a smaller viewport, not an Android IME.
"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = os.environ.get("MYPRO_TEST_URL", "http://127.0.0.1:8454")
PHASE = os.environ.get("MYPRO_TEST_PHASE", "after")
OUT = Path(os.environ.get("MYPRO_SCREENSHOTS", "/tmp/mypro-podcast-sheet"))
OUT.mkdir(parents=True, exist_ok=True)
# Original deterministic artwork simulating the padded 4:3 thumbnail.
ART = """<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
<rect width="480" height="360" fill="#000"/>
<rect y="45" width="480" height="270" fill="#9f7d69"/>
<rect x="24" y="65" width="432" height="230" rx="16" fill="#d6b6a0"/>
<circle cx="240" cy="180" r="77" fill="#794f45"/>
<rect x="227" y="130" width="26" height="70" rx="13" fill="#e9ddc9"/>
<path d="M214 175v10a26 26 0 0 0 52 0v-10M240 211v23m-20 0h40" fill="none" stroke="#e9ddc9" stroke-width="6"/>
</svg>"""

def mock(route):
    url = route.request.url
    if "i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg" in url:
        route.fulfill(status=200, content_type="image/svg+xml", body=ART)
    elif "/api/v1/" in url:
        route.fulfill(status=200, content_type="application/json", body="[]")
    elif url.startswith(ROOT + "/"):
        route.continue_()
    else:
        route.abort()

def close_enough(a, b, tolerance=1.5):
    assert abs(a-b) <= tolerance, (a,b)

def rect(locator):
    result = locator.bounding_box()
    assert result is not None
    return result

with sync_playwright() as p:
    launch = {"headless": True, "args": ["--no-sandbox", "--disable-dev-shm-usage"]}
    if os.environ.get("CHROMIUM_PATH"):
        launch["executable_path"] = os.environ["CHROMIUM_PATH"]
    browser = p.chromium.launch(**launch)
    for width, height in [(360, 740), (412, 800)]:
        for color in [1, 0]:
            context = browser.new_context(viewport={"width":width,"height":height},
                device_scale_factor=1,is_mobile=True,has_touch=True,
                service_workers="block",reduced_motion="reduce")
            context.route("**/*", mock)
            page = context.new_page()
            page.set_default_timeout(12000)
            page.goto(f"{ROOT}/tests/podcast-sheet-fixture.html?color={color}")
            expect(page.locator(".podcast-source-line")).to_contain_text("Downloaded")
            page.evaluate("document.fonts.ready")
            expect(page.locator(".master-play-btn")).to_be_enabled()
            suffix=f"{width}px-{'color' if color else 'mono'}"
            sheet=page.locator(".mypro-podcast-modal")
            header=page.locator(".podcast-modal-header")
            tabs=page.locator(".podcast-tabs")
            player=page.locator("#podcast-panel-player")
            notes=page.locator("#podcast-panel-notes")
            mini=page.locator(".notes-mini-player")
            textarea=notes.get_by_role("textbox",name="New episode note")
            def shot(name):
                page.screenshot(path=str(OUT / f"{PHASE}-{suffix}-{name}.png"))
            def geometry():
                return [rect(el) for el in [sheet,header,tabs]]
            baseline=geometry()
            shot("player")
            # Reach the very last controls by scrolling the content pane only.
            player.evaluate("(el)=>{el.scrollTop=el.scrollHeight}")
            shot("player-bottom")
            if PHASE=="after":
                expect(player.get_by_role("button",name="Remove download")).to_be_visible()
                assert player.get_by_role("button",name="Remove download").locator("svg.lucide-trash-2").count()==1
                assert "Downloaded" not in player.locator(".player-options-row").inner_text()
                bottom=rect(player.locator(".podcast-secondary-actions"))
                assert bottom["y"]+bottom["height"] < rect(player)["y"]+rect(player)["height"]
                assert float(player.evaluate("(el)=>parseFloat(getComputedStyle(el).paddingBottom)"))>=18
                for old,new in zip(baseline,geometry()):
                    close_enough(old["y"],new["y"])
                player.get_by_role("button",name="Remove download").scroll_into_view_if_needed()
                page.once("dialog",lambda dialog: dialog.dismiss())
                player.get_by_role("button",name="Remove download").click()
                expect(page.locator(".podcast-source-line")).to_contain_text("Downloaded")
            player.evaluate("(el)=>{el.scrollTop=0}")
            page.locator("#podcast-tab-notes").click()
            shot("notes")
            if PHASE=="after":
                for old,new in zip(baseline,geometry()):
                    close_enough(old["y"],new["y"])
                    close_enough(old["height"],new["height"])
                close_enough(rect(mini)["x"],rect(notes)["x"])
                close_enough(rect(mini)["width"],rect(notes)["width"])
                close_enough(rect(mini.locator(".mini-thumb"))["x"],rect(notes.locator(".podcast-notes-head"))["x"])
                close_enough(rect(textarea)["x"],rect(notes.locator(".podcast-notes-head"))["x"])
                title=mini.locator(".mini-meta strong")
                assert title.evaluate("(el)=>getComputedStyle(el).webkitLineClamp")=="2"
                assert mini.locator(".mini-thumb img").evaluate("(el)=>getComputedStyle(el).transform")!="none"
                assert notes.evaluate("(el)=>el.scrollWidth<=el.clientWidth")
            textarea.fill("Keyboard viewport test — draft must remain intact.")
            textarea.focus()
            page.set_viewport_size({"width":width,"height":420})
            textarea.scroll_into_view_if_needed()
            shot("notes-keyboard-viewport")
            if PHASE=="after":
                assert rect(sheet)["y"]+rect(sheet)["height"]<=421
                assert rect(textarea)["y"]>=rect(tabs)["y"]+rect(tabs)["height"]-1
                assert rect(textarea)["y"]+rect(textarea)["height"]<=421
                expect(textarea).to_have_value("Keyboard viewport test — draft must remain intact.")
            page.set_viewport_size({"width":width,"height":height})
            page.locator("#podcast-tab-player").click()
            if PHASE=="after":
                for old,new in zip(baseline,geometry()):
                    close_enough(old["y"],new["y"])
                player.get_by_role("button",name="Remove download").scroll_into_view_if_needed()
                page.once("dialog",lambda dialog: dialog.accept())
                player.get_by_role("button",name="Remove download").click()
                expect(player.get_by_role("button",name="Download audio")).to_be_visible()
                page.locator("#podcast-tab-notes").click()
                expect(textarea).to_have_value("Keyboard viewport test — draft must remain intact.")
            print(PHASE,suffix,"captured",flush=True)
            context.close()
    browser.close()
