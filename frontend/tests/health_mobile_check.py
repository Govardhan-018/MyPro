"""Playwright 390px fixture test. No network calls to a real account or API."""
import json, os
from datetime import date, timedelta
from playwright.sync_api import sync_playwright, expect

ROOT=os.environ.get("MYPRO_TEST_URL","http://127.0.0.1:8453")
SN=os.environ.get("MYPRO_SCREENSHOTS","/mnt/data/MyPro-health")
os.makedirs(SN,exist_ok=True)
today=date.today().isoformat()
days_ago=lambda n:(date.today()-timedelta(days=n)).isoformat()
user="11111111-1111-4111-8111-111111111111"
session={"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_at":4102444800,"user":{"id":user,"email":"sample@example.invalid"}}
episode_id="22222222-2222-4222-8222-222222222222"
ended_id="33333333-3333-4333-8333-333333333333"
def update(i,name,when,sev,meds=[],doctor=None,notes=None):
    return {"id":f"44444444-4444-4444-8444-{i:012d}","name":name,"started_on":when,"update_on":when,
      "episode_position":i,"ended_on":None,"severity":sev,"created_at":when+"T09:00:00Z",
      "doctor_visited":bool(doctor),"doctor":doctor,"health_medications":meds,"notes":notes}
med=[{"id":"55555555-5555-4555-8555-555555555555","name":"Sample medicine","form":"pills","quantity":4}]
updates=[update(1,"Throat infection",days_ago(17),"moderate",med,"Sample clinic"),
         update(2,"Cough and cold",days_ago(7),"moderate",med,"Sample clinic"),
         update(3,"Throt infection",days_ago(1),"mild",med,"Sample clinic","Symptoms improving.")]
def episode(id,updates,end=None):
    return {**updates[-1],"id":id,"started_on":updates[0]["update_on"],"ended_on":end,"updates":updates,
      "editable":True,"editable_until":None if end is None else (date.today()+timedelta(days=7)).isoformat()+"T00:00:00Z"}
episodes=[episode(episode_id,updates),episode(ended_id,[update(1,"Fever and cold",days_ago(5),"moderate")],days_ago(3))]
maintenance=False
def mock(route):
    req=route.request
    path=req.url.split("?")[0].split("/api/v1")[-1]
    data=[]
    if path=="/me":data={"display_name":"Sample","timezone":"Asia/Calcutta","color_mode":True}
    elif path=="/health/records":
        if maintenance:
            return route.fulfill(status=503,content_type="application/json",body=json.dumps({"message":"Health is upgrading. Apply database migration 0040, then retry."}))
        data=episodes
    elif path.startswith("/health/records/"):
        parts=path.split("/"); eid=parts[3];i=next(i for i,r in enumerate(episodes) if r["id"]==eid);r=episodes[i]; history=r["updates"]
        body=req.post_data_json if req.post_data else {}
        if path.endswith("/updates") and req.method=="POST":
            assert body["expected_update_id"]==history[-1]["id"]
            assert "started_on" not in body and "ended_on" not in body
            assert body["update_on"]==today
            if r["ended_on"]:assert body["confirm_reopen"]
            n={**history[-1],**{k:v for k,v in body.items() if k in ["name","severity","doctor","doctor_visited","notes"]}}
            n.update({"id":"66666666-6666-4666-8666-"+f"{len(history)+1:012d}","update_on":body["update_on"],"episode_position":len(history)+1})
            if "medications" in body:n["health_medications"]=body["medications"]
            r=episode(eid,[*history,n])
        elif path.endswith("/recover"):
            assert body["ended_on"]==today
            r=episode(eid,history,body["ended_on"])
        elif req.method=="PATCH":
            assert body["update_id"]
            r=episode(eid,[{**x,**{k:v for k,v in body.items() if k in ["name","severity","notes","doctor","doctor_visited"]}} if x["id"]==body["update_id"] else x for x in history],r["ended_on"])
        elif "/updates/" in path and req.method=="DELETE":
            r=episode(eid,[x for x in history if x["id"]!=parts[-1]],r["ended_on"])
        episodes[i]=r;data=r
    elif path=="/habits":data={"habits":[],"today":today,"timezone":"Asia/Calcutta"}
    elif path=="/nodes/status":data={"agent":{"online":False},"render":{"online":True}}
    elif path=="/gmail/status":data={"connected":False}
    elif path.endswith("/unread-count"):data={"count":0}
    elif path.startswith("/push/"):data={"registered":True}
    route.fulfill(status=200,content_type="application/json",body=json.dumps(data))
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH","/usr/bin/chromium"),headless=True,args=["--no-sandbox","--disable-dev-shm-usage"])
    c=b.new_context(viewport={"width":390,"height":844},device_scale_factor=1,is_mobile=True,has_touch=True,timezone_id="Asia/Kolkata",permissions=["notifications"],service_workers="block")
    c.add_init_script(script="localStorage.setItem('mypro.session',"+json.dumps(json.dumps(session))+");")
    c.route("**/*",lambda r:mock(r) if "/api/v1/" in r.request.url else (r.continue_() if r.request.url.startswith(ROOT) else r.abort()))
    page=c.new_page();page.set_default_timeout(8000)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(ROOT+"/#health");page.locator(".hl-card").first.wait_for()
    def shot(name):
        page.wait_for_timeout(500)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        for sel in [".hw-sheet",".hw-foot"]:
            if page.locator(sel).count():
                box=page.locator(sel).bounding_box();assert box and box["x"]>=-1 and box["x"]+box["width"]<=391 and box["y"]+box["height"]<=845
        page.screenshot(path=f"{SN}/{name}.png");print("PASS screenshot",name)
    assert page.locator(".hl-card").count()==2
    assert "1 ongoing · 2 logged" in page.locator(".page-meta").inner_text()
    shot("01-health-episodes-390px")
    page.get_by_role("button",name="Throt infection: timeline").click()
    expect(page.locator(".hl-timeline > li")).to_have_count(3)
    shot("02-episode-timeline-390px")
    page.get_by_role("button",name="Close",exact=True).click()
    page.get_by_role("button",name="Log a sickness").click()
    page.get_by_role("radio",name="Continuation").click()
    page.get_by_label("Episode",exact=True).select_option(episode_id)
    assert page.get_by_label("Symptom",exact=True).input_value()=="Throt infection"
    assert page.get_by_label("Severity",exact=True).input_value()=="mild"
    assert page.get_by_label("Update date",exact=True).input_value()==today
    assert page.locator("input[type=date]").count()==2  # update + optional visit; no new start
    assert "Sample clinic" in page.locator(".hl-change-group").first.inner_text()
    assert "1 recorded" in page.locator(".hl-change-group").last.inner_text()
    shot("03-prefilled-continuation-390px")
    page.get_by_label("Symptom",exact=True).fill("Throat infection")
    page.get_by_label("What changed? (optional)",exact=True).fill("Feeling better today.")
    page.get_by_role("button",name="Save update").click()
    page.locator(".hl-timeline-new").wait_for()
    expect(page.locator(".hl-timeline > li")).to_have_count(4)
    assert page.locator(".hl-timeline-new").inner_text().find("Feeling better today.")>=0
    shot("04-new-update-390px")
    page.get_by_role("button",name="Mark recovered").click()
    page.get_by_label("End date",exact=True).wait_for()
    shot("05-mark-recovered-390px")
    page.get_by_role("button",name="Confirm recovery").click()
    page.locator(".hl-timeline-sheet .hw-kicker").get_by_text("Recovered",exact=False).wait_for()
    page.get_by_role("button",name="Add update").click()
    assert page.locator(".hl-reopen").is_visible()
    page.get_by_role("button",name="Save update").click()
    assert "Confirm" in page.get_by_role("alert").inner_text()
    shot("06-confirm-reopening-390px")
    page.locator(".hl-reopen input").check()
    page.get_by_role("button",name="Save update").click()
    page.locator(".hl-timeline-new").wait_for()
    expect(page.locator(".hl-timeline > li")).to_have_count(5)
    page.emulate_media(reduced_motion="reduce")
    assert page.locator(".hl-timeline-new").evaluate("(el)=>getComputedStyle(el).animationName")=="none"
    page.get_by_role("button",name="Close",exact=True).click()
    assert page.locator(".hl-card").count()==2
    assert "1 ongoing · 2 logged" in page.locator(".page-meta").inner_text()
    maintenance=True
    page.reload()
    page.get_by_role("alert").get_by_text("Health is upgrading.",exact=False).wait_for()
    assert page.locator(".hl-card").count()==0
    assert page.get_by_role("heading",name="Nothing logged").count()==0
    assert page.get_by_role("button",name="Log a sickness").is_disabled()
    maintenance=False
    page.get_by_role("button",name="Retry loading episodes").click()
    page.locator(".hl-card").first.wait_for()
    assert page.locator(".hl-card").count()==2
    print("PASS: maintenance error, no misleading empty state, retry restores records")
    assert not errors,errors
    print("PASS: continuation, recovery, confirmation, reopen, reduced motion, episode count and 390px layout")
    b.close()
