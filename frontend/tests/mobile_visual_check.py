import json, time, os
from playwright.sync_api import sync_playwright
ROOT=os.environ.get("MYPRO_TEST_URL","http://127.0.0.1:8451")
SN=os.environ.get("MYPRO_SCREENSHOTS","/mnt/data/MyPro-preview")
os.makedirs(SN,exist_ok=True)
session={"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_at":4102444800,"user":{"id":"11111111-1111-4111-8111-111111111111","email":"sample@example.invalid"}}
episode={"id":"22222222-2222-4222-8222-222222222222","type":"podcast","title":"Communication with intention","creator":"Sample Studio","status":"in_progress","progress":42,"accessed_at":"2026-12-24T10:00:00Z","tone":"lavender","cover_url":"","podcast_details":{"youtube_url":"https://www.youtube.com/watch?v=AAAAAAAAAAA","channel":"Sample Studio","episode_title":"Communication with intention — listening and speaking with clarity","duration_seconds":3600,"current_time_seconds":1512,"playback_speed":1}}
notes=[{"id":"33333333-3333-4333-8333-333333333333","kind":"note","page":812,"body":"Pause and listen before responding.","created_at":"2026-12-24T10:00:00Z"},{"id":"44444444-4444-4444-8444-444444444444","kind":"note","page":1450,"body":"Keep explanations clear and concrete.","created_at":"2026-12-24T10:00:00Z"}]
def mock(route):
 u=route.request.url.split("?")[0]
 path=u.split("/api/v1")[-1]
 data=[]
 if path=="/library": data=[episode]
 elif path.endswith("/annotations"): data=notes
 elif path=="/me": data={"display_name":"Sample","timezone":"Asia/Calcutta","color_mode":True}
 elif path=="/health/records": data=[{"id":"sample-health-1","name":"Sample symptom A","started_on":"2026-12-24","ended_on":None,"severity":"mild","created_at":"2026-12-24T09:00:00Z","editable":True,"editable_until":"2027-01-03T09:00:00Z"},{"id":"sample-health-2","name":"Sample symptom B","started_on":"2026-12-19","ended_on":"2026-12-21","severity":"moderate","created_at":"2026-12-19T09:00:00Z","editable":True,"editable_until":"2027-01-01T09:00:00Z"}]
 elif path=="/habits": data={"habits":[],"today":"2026-12-24","timezone":"Asia/Calcutta"}
 elif path=="/nodes/status": data={"agent":{"online":False},"render":{"online":True}}
 elif path=="/gmail/status": data={"connected":False}
 elif path.endswith("/unread-count"): data={"count":0}
 elif path.startswith("/push/"): data={"registered":True}
 route.fulfill(status=200,content_type="application/json",body=json.dumps(data))
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH","/tmp/chromium"),headless=True,args=["--no-sandbox","--disable-dev-shm-usage"])
 c=b.new_context(viewport={"width":390,"height":844},device_scale_factor=1,is_mobile=True,has_touch=True,timezone_id="Asia/Kolkata",permissions=["notifications"], service_workers="block")
 c.add_init_script(script="""window.YT={PlayerState:{ENDED:0,PLAYING:1,PAUSED:2,BUFFERING:3},Player:class {
 constructor(el,opts){this.t=1512;this.opts=opts;setTimeout(()=>opts.events.onReady({target:this}),20)}
 playVideo(){this.opts.events.onStateChange({data:1})} pauseVideo(){this.opts.events.onStateChange({data:2})}
 seekTo(t){this.t=t} getCurrentTime(){return this.t} getDuration(){return 3600}
 setPlaybackRate(){} setVolume(){} mute(){} unMute(){} destroy(){}
 }};""")
 c.add_init_script(script="localStorage.setItem('mypro.session', "+json.dumps(json.dumps(session))+");")
 c.route("**/*",lambda r: mock(r) if "/api/v1/" in r.request.url else (r.continue_() if r.request.url.startswith(ROOT) else r.abort()))
 page=c.new_page(); page.set_default_timeout(6000)
 page.on("pageerror",lambda e:print("PAGE ERROR",e))
 page.goto(ROOT+"/#schedules")
 page.wait_for_timeout(1200)
 print("BODY",page.locator("body").inner_text()[:650])
 def shot(name):
  page.wait_for_timeout(400); page.screenshot(path=f"{SN}/{name}.png"); assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
  print(name,page.evaluate("({w:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth})"))
 shot("01-schedules")
 page.get_by_role("button",name="New",exact=True).click()
 page.wait_for_timeout(500)
 print("FORM",page.locator(".sched-form").inner_text()[:500])
 page.locator(".sched-form").get_by_text("AI message",exact=True).click()
 page.locator(".sched-form textarea").fill("Review tomorrow’s study plan")
 page.locator(".sched-form .sched-form-actions").count()
 page.locator(".sched-form").get_by_role("button",name="Schedule",exact=True).evaluate("(el)=>el.scrollIntoView({block:\"center\"})")
 shot("02-schedule-form")
 print("SCROLL",page.locator(".view-scroll").bounding_box()); button=page.locator(".sched-form").get_by_role("button",name="Schedule",exact=True).bounding_box(); nav=page.locator(".bottom-nav").bounding_box()
 print("BUTTON",button,"NAV",nav); assert button["y"]+button["height"]<=nav["y"],"Schedule overlaps navigation"
 assert page.locator(".sched-form").get_by_text("AI message",exact=True).bounding_box()["height"]<24,"AI message wrapped"
 for name in ["Today","Calendar","Habits","Library","Knowledge","Health","AI Assistant","Settings"]:
  if name=="Settings":
   page.get_by_role("button",name="Open settings").click();page.wait_for_timeout(400);shot("03-settings");continue
  page.get_by_role("button",name="More sections").click()
  # drawer exact card label sometimes different
  print("NAV TO",name)
  selector=page.locator(".mobile-nav-grid button").filter(has_text=name)
  if selector.count()==0:
   print("SKIP",name);page.get_by_role("button",name="Close navigation").click();continue
  selector.first.click()
  page.wait_for_timeout(420)
  shot("03-"+name.lower().replace(" ","-"))
  if name=="Library":
   print("LIB",page.locator("body").inner_text()[:1000])
   loc=page.get_by_role("button",name="Continue",exact=True)
   if loc.count():
    loc.first.click();page.wait_for_timeout(500)
    shot("04-player")
    assert page.locator(".master-play-btn").bounding_box()["y"]+page.locator(".master-play-btn").bounding_box()["height"]<844
    print("PLAYER",page.locator(".mypro-podcast-modal").count(),page.locator(".master-play-btn").bounding_box() if page.locator(".master-play-btn").count() else None)
    if page.get_by_role("tab",name="Notes",exact=False).count():
     page.get_by_role("tab",name="Notes",exact=False).click()
     page.wait_for_timeout(350);shot("05-notes")
     assert page.locator(".notes-mini-player").is_visible()
     grip=page.locator(".podcast-grip").bounding_box()
     page.mouse.move(grip["x"]+grip["width"]/2,grip["y"]+8);page.mouse.down();page.mouse.move(grip["x"]+grip["width"]/2,grip["y"]+110,steps=8);page.mouse.up()
     page.wait_for_timeout(350);assert page.locator(".mypro-podcast-modal.collapsed").count()==1,"grip did not minimize"
     page.get_by_role("button",name="Open podcast player").click();page.wait_for_timeout(350);assert page.locator(".mypro-podcast-modal:not(.collapsed)").count()==1
     print("GRIP PASS")
    if page.locator(".close-btn").count(): page.locator(".close-btn").click()
    elif page.get_by_role("button",name="Close player",exact=True).count(): page.get_by_role("button",name="Close player",exact=True).last.click()

 page.emulate_media(reduced_motion="reduce")
 assert page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
 page.get_by_role("button",name="Toggle Color Mode").click();page.wait_for_timeout(200);shot("06-monochrome")
 print("REDUCED MOTION preference recognized")
 b.close()
