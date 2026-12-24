"""390px Playwright fixture: no real account, no requests outside local server."""
import json, os, statistics, math, sys
from pathlib import Path
from datetime import date, timedelta
from playwright.sync_api import sync_playwright, expect
ROOT=os.environ.get("MYPRO_TEST_URL","http://127.0.0.1:8453")
OUT=Path(os.environ.get("MYPRO_SCREENSHOTS","/tmp/mypro-overlays"))
OUT.mkdir(parents=True,exist_ok=True)
MODE=os.environ.get("MYPRO_TEST_PHASE","after")
user="11111111-1111-4111-8111-111111111111"
session={"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_at":4102444800,"user":{"id":user,"email":"sample@example.invalid"}}
bookid="22222222-2222-4222-8222-222222222222"
book={"id":bookid,"type":"book","title":"Sample reading journal","creator":"Test fixture","status":"in_progress","progress":20,"accessed_at":"2026-12-24T10:00:00Z","tone":"lavender","book_details":{"total_pages":5,"current_page":1,"pdf_filename":"sample.pdf","pdf_storage":"local","sync_status":"synced"}}
text="This is an original test passage. The reader reserves a clear viewport for every line. Scroll the page to read the next paragraph without a control covering the text."
doc={"version":1,"pageCount":5,"pages":{str(i):{"page":i,"paragraphs":[f"Page {i}, paragraph {j}. {text}" for j in range(1,13)],"heading":f"Chapter {i}"} for i in range(1,6)},"toc":[],"extractedAt":"2026-12-24T10:00:00Z","fileName":"sample.pdf"}
day=lambda n:(date.today()-timedelta(days=n)).isoformat()
def ep(count,med_count):
    items=[{"id":f"44444444-4444-4444-8444-{i+1:012d}","name":"Sample symptom","started_on":day(count-i),"update_on":day(count-i),"episode_position":i+1,"severity":"moderate","doctor":"Sample clinic","doctor_visited":True,"notes":"Original fixture note.","health_medications":[{"id":f"med-{i}-{j}","name":f"Sample medicine {j+1}","dosage":"Sample dose","frequency":"Sample frequency","observations":"Sample note"} for j in range(med_count)]} for i in range(count)]
    return {**items[-1],"id":"33333333-3333-4333-8333-333333333333","started_on":items[0]["update_on"],"ended_on":None,"updates":items,"editable":True,"editable_until":None}
episode=ep(18,12)
def mock(route):
    url=route.request.url
    if url==ROOT+"/fixture-book.json":
        return route.fulfill(status=200,content_type="application/json",body=json.dumps(doc))
    if "/api/v1/" not in url:
        return route.continue_() if url.startswith(ROOT) else route.abort()
    path=url.split("?")[0].split("/api/v1")[-1]
    data=[]
    if path=="/library":data=[book]
    elif path=="/library/"+bookid and route.request.method=="PATCH":
        # A continuous-mode page change saves progress; return a row like the real API.
        body=route.request.post_data_json or {}
        data={**book,**body,"book_details":{**book["book_details"],**(body.get("book_details") or {})}}
    elif path.endswith("/pdf-text/url"):data={"url":ROOT+"/fixture-book.json","path":"fixture.json"}
    elif path=="/me":data={"display_name":"Sample","timezone":"Asia/Kolkata","color_mode":True}
    elif path=="/health/records":data=[episode]
    elif path=="/habits":data={"habits":[],"today":day(0),"timezone":"Asia/Kolkata"}
    elif path=="/nodes/status":data={"agent":{"online":False},"render":{"online":True}}
    elif path=="/gmail/status":data={"connected":False}
    elif path.endswith("/unread-count"):data={"count":0}
    elif path.startswith("/push/"):data={"registered":True}
    route.fulfill(status=200,content_type="application/json",body=json.dumps(data))
def summary(vals):
    return {"median_ms":round(statistics.median(vals),2),"p95_ms":round(sorted(vals)[math.ceil(len(vals)*.95)-1],2),"max_ms":round(max(vals),2),"over_33ms":sum(x>33.4 for x in vals),"samples":len(vals)}
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH","/usr/bin/chromium"),headless=True,args=["--no-sandbox","--disable-dev-shm-usage"])
    c=b.new_context(viewport={"width":390,"height":844},device_scale_factor=1,is_mobile=True,has_touch=True,timezone_id="Asia/Kolkata",service_workers="block")
    c.add_init_script(script="localStorage.setItem('mypro.session',"+json.dumps(json.dumps(session))+");")
    c.route("**/*",mock)
    page=c.new_page()
    page.on("pageerror",lambda e:print("PAGE ERROR",e,flush=True))
    page.set_default_timeout(12000)
    page.goto(ROOT+"/#health")
    card=page.locator(".hl-open").first
    card.wait_for()
    page.wait_for_timeout(1200)
    cdp=c.new_cdp_session(page)
    cdp.send("Emulation.setCPUThrottlingRate",{"rate":4})
    cdp.send("Performance.enable")
    def measure(action,window=550):
        # rAF before interaction, captures input-to-first-frame as well as
        # gaps; collect until fixed deadline (not screenshot in this run).
        return page.evaluate("""async ({action,windowMs}) => {
          const start=performance.now(); let previous=start, frames=[], first=null, timelineMounted=null, long=[];
          const observer=new PerformanceObserver(list=>{for(const e of list.getEntries())long.push({start:e.startTime-start,duration:e.duration})});
          observer.observe({type:'longtask',buffered:false});
          return await new Promise(resolve=>{
            const step=()=>{const t=performance.now(), sheet=document.querySelector('.hl-timeline-sheet');frames.push(t-previous);previous=t;
              if(sheet&&first===null)first=t-start;
              if(document.querySelector('.hl-timeline > li')&&timelineMounted===null)timelineMounted=t-start;
              if(t-start<windowMs)requestAnimationFrame(step);else{observer.disconnect();resolve({frames,first,timelineMounted,long,elapsed:t-start})}};
            requestAnimationFrame(step);
            if(action==='open')document.querySelector('.hl-open').click();else document.querySelector('.hl-timeline-sheet .hw-close').click();
          });
        }""",{"action":action,"windowMs":window})
    trials={"open":[],"close":[]}
    for i in range(int(os.environ.get("MYPRO_PROFILE_TRIALS","5"))):
        for action in ("open","close"):
            before={x["name"]:x["value"] for x in cdp.send("Performance.getMetrics")["metrics"]}
            result=measure(action)
            after={x["name"]:x["value"] for x in cdp.send("Performance.getMetrics")["metrics"]}
            result["layout_ms"]=round((after["LayoutDuration"]-before["LayoutDuration"])*1000,2)
            result["style_ms"]=round((after["RecalcStyleDuration"]-before["RecalcStyleDuration"])*1000,2)
            result["script_ms"]=round((after["ScriptDuration"]-before["ScriptDuration"])*1000,2)
            trials[action].append(result)
            if action == "open":
                expect(page.locator(".hl-timeline > li")).to_have_count(18, timeout=20000)
            else:
                page.locator(".hl-timeline-sheet").wait_for(state="detached")
            page.wait_for_timeout(200)
    report={}
    for action,results in trials.items():
        report[action]={**summary([x for run in results for x in run["frames"]]),"median_layout_ms":round(statistics.median(x["layout_ms"] for x in results),2),"median_script_ms":round(statistics.median(x["script_ms"] for x in results),2),"median_first_frame_ms":round(statistics.median(x["frames"][0] for x in results),2),"long_tasks":sum(len(x["long"]) for x in results),"trials":results}
    (OUT/(MODE+"-profile.json")).write_text(json.dumps(report,indent=2))
    print("PROFILE",json.dumps({k:{x:y for x,y in v.items() if x!="trials"} for k,v in report.items()}),flush=True)
    cdp.send("Emulation.setCPUThrottlingRate",{"rate":1})
    def shot(name):page.screenshot(path=str(OUT/(MODE+"-"+name+".png")))
    # Screenshot at a real intermediate presentation via pausing only the
    # chosen animation at 100ms. No impact on timed trials.
    def pause_at(selector,t=100):
        return page.evaluate("""({selector,t})=>{const el=document.querySelector(selector);if(!el)return [];
          return el.getAnimations().map(a=>{a.pause();a.currentTime=t;return {name:a.animationName||'WAAPI',time:a.currentTime}})}""",{"selector":selector,"t":t})
    def resume(selector):page.evaluate("(s)=>document.querySelector(s)?.getAnimations().forEach(a=>a.play())",selector)
    card.evaluate("(el)=>el.click()")
    sheet=page.locator(".hl-timeline-sheet");sheet.wait_for()
    print("health animations",pause_at(".hl-timeline-sheet"),flush=True)
    shot("health-opening");resume(".hl-timeline-sheet")
    page.wait_for_timeout(850)
    shot("health-open")
    if MODE=="after":
        expect(page.locator(".hl-timeline > li")).to_have_count(18)
        grip=page.get_by_role("button",name="Drag to close")
        r=grip.bounding_box(); assert r
        page.mouse.move(r["x"]+r["width"]/2,r["y"]+r["height"]/2);page.mouse.down();page.mouse.move(195,r["y"]+160,steps=8)
        shot("health-drag");page.mouse.up()
        sheet.wait_for(state="detached")
        card.click();sheet.wait_for();page.wait_for_timeout(700)
        page.get_by_role("button",name="Close",exact=True).click()
        pause_at(".hl-timeline-sheet",100);shot("health-closing");resume(".hl-timeline-sheet")
        sheet.wait_for(state="detached")
        # Emulated touch at 4x CPU: drag enough to dismiss and capture rAF gaps.
        cdp.send("Emulation.setCPUThrottlingRate",{"rate":4})
        card.click();sheet.wait_for()
        expect(page.locator(".hl-timeline > li")).to_have_count(18, timeout=20000)
        page.wait_for_timeout(200)
        r=page.get_by_role("button",name="Drag to close").bounding_box()
        x,y=r["x"]+r["width"]/2,r["y"]+r["height"]/2
        page.evaluate("""()=>{window.dragFrames=[];window.dragRunning=true;let previous=performance.now();function tick(t){window.dragFrames.push(t-previous);previous=t;if(window.dragRunning)requestAnimationFrame(tick)}requestAnimationFrame(tick)}""")
        cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":x,"y":y}]})
        for k in range(1,9):
            cdp.send("Input.dispatchTouchEvent",{"type":"touchMove","touchPoints":[{"x":x,"y":y+k*25}]})
            page.wait_for_timeout(16)
        cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
        sheet.wait_for(state="detached")
        drag=page.evaluate("()=>{window.dragRunning=false;return window.dragFrames.filter(x=>x>=0)}")
        report["touch_drag_close"]=summary(drag)
        (OUT/(MODE+"-profile.json")).write_text(json.dumps(report,indent=2))
        print("4x TOUCH DRAG",report["touch_drag_close"],flush=True)
        cdp.send("Emulation.setCPUThrottlingRate",{"rate":1})
        shot("health-closed")
    else:page.locator(".hl-timeline-sheet .hw-close").click()
    page.goto(ROOT+"/#today")
    page.locator(".book-row").first.wait_for()
    page.wait_for_timeout(600)
    page.locator(".quote-card").scroll_into_view_if_needed()
    shot("quote")
    quote=page.locator(".quote-card").evaluate("(el)=>({background:getComputedStyle(el).backgroundImage,label:getComputedStyle(el.querySelector('.quote-kicker')).color,border:getComputedStyle(el).borderColor})")
    print("QUOTE",quote,flush=True)
    for theme in ("dark","sepia","original"):
        page.evaluate("(theme)=>localStorage.setItem('mypro.reader.display',JSON.stringify({theme,readingMode:'paginated'}))",theme)
        page.locator(".book-row").first.click()
        reader=page.locator(".mypro-dark-reader:has(.reader-top-toolbar)").first
        reader.wait_for()
        page.locator(".book-opening-overlay").wait_for(state="detached",timeout=20000)
        if MODE=="after" and theme=="dark":
            page.locator(".reader-surface.reader-ready").wait_for()
            print("reader opening animations",pause_at(".reader-top-toolbar",80),pause_at(".reader-body",80),flush=True)
            shot("reader-opening");resume(".reader-top-toolbar");resume(".reader-body")
        page.wait_for_timeout(500)
        state=reader.evaluate("""el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect(),dock=el.querySelector('.reader-bottom-dock').getBoundingClientRect(),canvas=el.querySelector('.reader-main-canvas').getBoundingClientRect();return {background:s.backgroundColor,opacity:s.opacity,transform:s.transform,rect:[r.x,r.y,r.width,r.height],z:s.zIndex,header:getComputedStyle(document.querySelector('.mobile-header')).visibility,bottom:getComputedStyle(document.querySelector('.bottom-nav')).visibility,body:getComputedStyle(document.body).overflow,canvasBottom:canvas.bottom,dockTop:dock.top,topAtHeader:document.elementFromPoint(10,10)?.className,canvasBackground:getComputedStyle(el.querySelector('.reader-main-canvas')).backgroundColor,pageBackground:getComputedStyle(el.querySelector('.reader-page-sheet')).backgroundColor}}""")
        print("READER",theme,state,flush=True)
        shot("reader-"+theme)
        if MODE=="after":
            assert state["opacity"]=="1" and state["transform"]=="none" and state["rect"]==[0,0,390,844]
            assert state["header"]=="hidden" and state["bottom"]=="hidden" and state["body"]=="hidden"
            assert state["canvasBottom"]<=state["dockTop"]+1
            assert not state["background"].startswith("rgba")
            assert not state["pageBackground"].startswith("rgba")
            assert not state["canvasBackground"].startswith("rgba")
        if MODE=="after" and theme=="dark":
            reader.get_by_role("button",name="More options").click()
            reader.get_by_role("button",name="Reading settings",exact=True).click()
            settings=page.locator(".reading-settings-menu")
            settings.wait_for()
            page.wait_for_timeout(350)
            rect=settings.bounding_box()
            assert rect and rect["y"]>=0 and rect["y"]+rect["height"]<=845
            shot("reader-settings")
            settings.get_by_role("button",name="Continuous",exact=True).click()
            page.locator(".reader-settings-backdrop").click(position={"x":10,"y":10})
            settings.wait_for(state="detached")
            assert reader.evaluate("el=>el.classList.contains('mode-continuous')")
            assert reader.evaluate("el=>el.querySelector('.reader-main-canvas').getBoundingClientRect().bottom<=el.querySelector('.reader-bottom-dock').getBoundingClientRect().top+1")
            shot("reader-continuous")
        reader.get_by_role("button",name="Back to Library").click()
        reader.wait_for(state="detached")
        if MODE=="after":assert page.locator(".mobile-header").is_visible() and page.locator(".bottom-nav").is_visible()
    if MODE=="after":
        # Reopen and cancel quickly during initial load, then reopen to completion.
        clicked=page.evaluate("""async()=>{document.querySelector('.book-row').click();return await new Promise((resolve,reject)=>{const start=performance.now();function tick(){const b=document.querySelector('.book-opening-back')||document.querySelector('.reader-back-button');if(b){b.click();resolve(b.className)}else if(performance.now()-start>5000)reject(Error('No cancel control'));else requestAnimationFrame(tick)}requestAnimationFrame(tick)})}""")
        print("Rapid cancel via",clicked,flush=True)
        page.locator(".reader-surface").wait_for(state="detached")
        assert page.locator(".mobile-header").is_visible()
        assert page.evaluate("getComputedStyle(document.body).overflow")!="hidden"
        page.locator(".book-row").first.click();page.locator(".book-opening-overlay").wait_for(state="detached")
        reader=page.locator(".mypro-dark-reader:has(.reader-top-toolbar)").first
        reader.wait_for();assert reader.evaluate("el=>getComputedStyle(el).opacity")=="1"
        reader.get_by_role("button",name="Back to Library").click();reader.wait_for(state="detached")
        shot("reader-closed")
        page.get_by_role("button",name="Toggle Color Mode").click()
        page.emulate_media(reduced_motion="reduce")
        page.locator(".book-row").first.click()
        reader.wait_for()
        page.locator(".book-opening-overlay").wait_for(state="detached")
        assert reader.evaluate("el=>!el.classList.contains('color-mode') && getComputedStyle(el).opacity==='1'")
        assert reader.evaluate("el=>getComputedStyle(el.querySelector('.reader-top-toolbar')).animationName==='none'")
        reader.get_by_role("button",name="Back to Library").click()
        reader.wait_for(state="detached")
        assert page.locator(".mobile-header").is_visible()
        page.emulate_media(reduced_motion="no-preference")
        print("PASS all reader themes, fast close/reopen, opaque viewport, reserved controls",flush=True)
    b.close()
