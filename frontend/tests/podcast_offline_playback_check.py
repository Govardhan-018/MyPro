"""Real Chromium audio decoder test using synthetic silence and the actual saved-file player.
Run with Vite dev at MYPRO_TEST_URL. No actual publisher media or live account.
"""
import os
from playwright.sync_api import sync_playwright, expect

ROOT = os.environ.get("MYPRO_TEST_URL", "http://127.0.0.1:8454")
with sync_playwright() as p:
    launch = {"headless":True,"args":["--no-sandbox","--disable-dev-shm-usage"]}
    if os.environ.get("CHROMIUM_PATH"):
        launch["executable_path"] = os.environ["CHROMIUM_PATH"]
    browser = p.chromium.launch(**launch)
    for shell, large in [(False, False), (True, True)]:
        ctx = browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True,service_workers="block")
        if shell:
            ctx.add_init_script("""window.__MYPRO_SHELL__='1.1';window.__podcastCommands=[];
                window.ReactNativeWebView={postMessage(data){const m=JSON.parse(data);if(m.type==='podcast-command')window.__podcastCommands.push(m.action);}};""")
        ctx.route("**/*",lambda route: route.continue_() if route.request.url.startswith(ROOT+"/") else route.abort())
        page=ctx.new_page()
        page.set_default_timeout(45000)
        page.goto(ROOT+"/tests/podcast-sheet-fixture.html?large="+("1" if large else "0"))
        expect(page.locator(".podcast-source-line")).to_contain_text("Downloaded")
        # Only local browser storage remains accessible.
        ctx.set_offline(True)
        page.locator(".master-play-btn").click()
        page.wait_for_function("document.querySelector('audio')?.currentTime > 0.2",timeout=15000)
        audio=page.locator("audio")
        assert audio.evaluate("(a)=>a.src.startsWith('blob:') && !a.paused && !a.error")
        if large:
            audio.evaluate("(a)=>{a.currentTime=3600;}")
            page.wait_for_function("document.querySelector('audio')?.currentTime > 3600.1",timeout=15000)
        page.locator(".master-play-btn").click()
        assert audio.evaluate("(a)=>a.paused")
        if shell:
            assert page.evaluate("window.__podcastCommands")==[], "Offline playback unexpectedly copied bytes through native bridge"
        print(f"PASS {'Android shell simulation' if shell else 'browser'}: offline play, pause, {'one-hour seek, 115 MB' if large else 'local Blob'}")
        ctx.close()
    browser.close()
