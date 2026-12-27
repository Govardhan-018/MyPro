"""Synthetic 390x844 Health regression exercise (no real account, all API intercepted).
Use MYPRO_TEST_URL, CHROMIUM_PATH and MYPRO_SCREENSHOTS. BASELINE=1 probes
the old implementation with the same fixture to demonstrate missing features.
"""
import copy, json, os, uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright, expect

ROOT=os.environ.get("MYPRO_TEST_URL","http://127.0.0.1:8453")
SN=os.environ.get("MYPRO_SCREENSHOTS","/tmp/mypro-health-shots")
os.makedirs(SN,exist_ok=True)
# Exactly after IST midnight at a year boundary. Device timezone deliberately UTC.
clock=datetime(2026,12,31,18,31,tzinfo=timezone.utc)
today=clock.astimezone(ZoneInfo("Asia/Kolkata")).date().isoformat()
days_ago=lambda n:(clock.astimezone(ZoneInfo("Asia/Kolkata")).date()-timedelta(days=n)).isoformat()
user="11111111-1111-4111-8111-111111111111"
session={"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_at":4102444800,"user":{"id":user,"email":"sample@example.invalid"}}
uid=lambda:str(uuid.uuid4())
episode_id=uid(); ended_id=uid(); heavy_id=uid()
def update(i,name,when,sev="moderate",meds=None,doctor=None,notes=None):
    return {"id":uid(),"name":name,"started_on":when,"update_on":when,"episode_position":i,
      "ended_on":None,"severity":sev,"created_at":when+"T09:00:00Z","doctor_visited":bool(doctor),
      "doctor":doctor,"health_medications":meds or [],"notes":notes}
meds=[{"id":uid(),"name":"Active medicine","form":"pills","quantity":4,"dosage":"10 units","frequency":"Daily","course_status":"active"},
      {"id":uid(),"name":"Stopped medicine","course_status":"stopped","ended_on":days_ago(4)}]
def episode(id,title,updates,end=None,revision=1,previous=None,note=None):
    updates=sorted(updates,key=lambda u:(u["update_on"],u["episode_position"]))
    return {**updates[-1],"id":id,"name":title,"started_on":updates[0]["update_on"],"ended_on":end,
      "updates":updates,"editable":not bool(end),"editable_until":None,"revision":revision,"previous_episode_id":previous,
      "recovery_note":note,"recovery_history":[]}
records={
    episode_id:episode(episode_id,"Throat infection",[update(1,"Throat infection",days_ago(20),meds=meds,doctor="Sample clinic"),
         update(2,"Cough",days_ago(10),meds=meds,doctor="Sample clinic"),
         update(3,"Throt infection",days_ago(2),"mild",meds,"Sample clinic","Improving.")]),
    ended_id:episode(ended_id,"Old fever",[update(1,"Fever",days_ago(50))],days_ago(45)),
    heavy_id:episode(heavy_id,"Many updates",[update(i,"Long symptom"+"x"*160,days_ago(60-i),meds=[{"id":uid(),"name":"Medicine "+str(j),"dosage":"Dose","frequency":"Frequency"} for j in range(25)] if i==51 else [],notes="longtext"*1250 if i==51 else None) for i in range(1,52)])
}
deleted={}; removed={}; requests={}; writes=[]; fail_next=False; maintenance=False
def refresh(r):
    r["updates"].sort(key=lambda u:(u["update_on"],u["episode_position"]))
    last=r["updates"][-1]
    for key in ("severity","health_medications","doctor","doctor_visited"):r[key]=last.get(key)
    r["revision"]+=1
    return r
def mock(route):
    global fail_next
    req=route.request; path=req.url.split("?")[0].split("/api/v1")[-1]; method=req.method
    body=req.post_data_json if req.post_data else {}
    data=[]
    if path=="/me":data={"display_name":"Sample","timezone":"Asia/Kolkata","color_mode":True}
    elif path=="/health/trash":
        data=[{"id":eid,"episode_id":eid,"name":r["name"],"kind":"episode","deleted_at":today} for eid,r in deleted.items()]
        data+=[{"id":u,"episode_id":eid,"name":r["name"],"kind":"update","deleted_at":today} for (eid,u),r in removed.items() if eid in records]
    elif path.startswith("/health/records"):
        if method!="GET":
            writes.append((method,path,copy.deepcopy(body)))
            if fail_next:
                fail_next=False
                return route.abort()
        if path=="/health/records":
            if method=="GET":
                if maintenance:return route.fulfill(status=503,content_type="application/json",body=json.dumps({"message":"Health is upgrading. Apply migration 0044, then retry."}))
                data=list(records.values())
            else:
                request=body["request_id"]
                if request in requests:data=records[requests[request]]
                else:
                    eid=uid(); requests[request]=eid
                    u=update(1,body["name"],body["started_on"],body.get("severity"),body.get("medications"),body.get("doctor"),body.get("notes"))
                    data=records[eid]=episode(eid,body["name"],[u],body.get("ended_on"),previous=body.get("previous_episode_id"),note=body.get("recovery_note"))
        else:
            parts=path.split("/"); eid=parts[3]; action=parts[4] if len(parts)>4 else ""; r=records.get(eid)
            if action=="restore":
                data=records[eid]=deleted.pop(eid)
            elif method=="DELETE" and not action:
                deleted[eid]=records.pop(eid);data={"ok":True}
            elif action=="episode":
                r["name"]=body["title"];r["started_on"]=body["started_on"];r["updates"][0]["update_on"]=body["started_on"];data=refresh(r)
            elif action=="recover":
                r["ended_on"]=body["ended_on"];r["recovery_note"]=body.get("recovery_note");data=refresh(r)
            elif action=="reopen":
                if r["ended_on"]:r["recovery_history"].append({"ended_on":r["ended_on"],"note":r["recovery_note"]})
                r["ended_on"]=None;r["recovery_note"]=None;data=refresh(r)
            elif action=="updates" and len(parts)>5:
                update_id=parts[5]
                if method=="DELETE":
                    u=next(u for u in r["updates"] if u["id"]==update_id);removed[(eid,update_id)]=u;r["updates"].remove(u)
                else:r["updates"].append(removed.pop((eid,update_id)))
                data=refresh(r)
            elif action=="updates":
                assert "started_on" not in body and "ended_on" not in body
                if body["request_id"] not in requests:
                    requests[body["request_id"]]=eid
                    n=update(max(u["episode_position"] for u in r["updates"])+1,body["name"],body["update_on"],body.get("severity"),body.get("medications"),body.get("doctor"),body.get("notes"))
                    r["updates"].append(n)
                data=refresh(r)
            elif method=="PATCH":
                u=next(u for u in r["updates"] if u["id"]==body["update_id"])
                for k in ("name","notes","severity","doctor","doctor_visited","update_on","hospital_location","consultation_on"):
                    if k in body:u[k]=body[k]
                if "medications" in body:u["health_medications"]=body["medications"]
                data=refresh(r)
            else:data=r
    elif path=="/habits":data={"habits":[],"today":today,"timezone":"Asia/Kolkata"}
    elif path=="/nodes/status":data={"agent":{"online":False},"render":{"online":True}}
    elif path=="/gmail/status":data={"connected":False}
    elif path.endswith("/unread-count"):data={"count":0}
    elif path.startswith("/push/"):data={"registered":True}
    route.fulfill(status=200,content_type="application/json",body=json.dumps(data))

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH","/usr/bin/chromium"),headless=True,args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
    c=b.new_context(viewport={"width":390,"height":844},device_scale_factor=1,is_mobile=True,has_touch=True,timezone_id="UTC",permissions=["notifications"],service_workers="block")
    c.add_init_script(script="localStorage.setItem('mypro.session',"+json.dumps(json.dumps(session))+");")
    c.route("**/*",lambda r:mock(r) if "/api/v1/" in r.request.url else (r.continue_() if r.request.url.startswith(ROOT) else r.abort()))
    page=c.new_page();page.set_default_timeout(5000);page.clock.set_fixed_time(clock)
    errors=[]; page.on("pageerror",lambda e:errors.append(str(e)))
    dialog_decisions=[]; dialogs=[]
    def dialog(d):
        dialogs.append(d.message)
        (d.accept if not dialog_decisions or dialog_decisions.pop(0) else d.dismiss)()
    page.on("dialog",dialog)
    page.goto(ROOT+"/#health",wait_until="domcontentloaded",timeout=60000);page.locator(".hl-card").first.wait_for(timeout=60000)
    btn=lambda name:page.get_by_role("button",name=name,exact=True)
    label=lambda name:page.get_by_label(name,exact=True)
    sheet=lambda:page.get_by_role("dialog").last
    passed=0
    def check(name,condition=True):
        global passed
        assert condition,name
        passed+=1;print("PASS",name,flush=True)
    def shot(name):
        page.wait_for_timeout(320)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        for sel in [".hw-sheet",".hw-foot"]:
            if page.locator(sel).count():
                box=page.locator(sel).last.bounding_box()
                assert box and box["x"]>=-1 and box["x"]+box["width"]<=391 and box["y"]+box["height"]<=page.viewport_size["height"]+1,(sel,box)
        page.screenshot(path=f"{SN}/{name}.png")
    def open_record(name):btn(name+": timeline").first.click();expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible()
    def close():btn("Close").click();expect(page.get_by_role("dialog")).to_have_count(0)
    if os.environ.get("BASELINE"):
        def probe(name,fn):
            try: result=fn();print(("PASS " if result else "FAIL ")+name,flush=True)
            except Exception as exc:print("FAIL "+name+": "+str(exc).splitlines()[0],flush=True)
        probe("searchable history",lambda:label("Search health history").count()==1)
        probe("old recovered episode has edit action",lambda:btn("Edit Old fever").count()==1)
        open_record("Throat infection")
        probe("independent episode edit",lambda:btn("Edit episode").count()==1)
        probe("no destructive fixed footer",lambda:page.locator(".hw-foot .hl-delete-episode").count()==0)
        probe("episode overflow",lambda:btn("Episode options").count()==1)
        page.locator(".hl-timeline > li").nth(1).get_by_role("button",name="Edit").click()
        probe("edit update date",lambda:label("Update date").count()==1)
        probe("unsaved refresh guard",lambda:page.evaluate("()=>{document.querySelector('.hl-update-form input').value='x';return !window.dispatchEvent(new Event('beforeunload',{cancelable:true}));}"))
        btn("Cancel").click()
        btn("Add update").click()
        probe("account IST midnight default",lambda:label("Update date").input_value()==today)
        probe("backdate input minimum is episode start",lambda:label("Update date").get_attribute("min")==days_ago(20))
        probe("medication dose input",lambda:page.get_by_text("Medicines",exact=False).count()>0 and label("Dose").count()>0)
        btn("Cancel").click()
        btn("Mark recovered").click()
        probe("recovery note",lambda:label("Recovery note (optional)").count()==1)
        b.close()
        raise SystemExit(0)

    if os.environ.get("ONLY_BACK"):
        open_record("Old fever");close();page.reload();page.locator(".hl-card").first.wait_for(timeout=30000)
        open_record("Old fever");btn("Add update").click();label("What changed? (optional)").fill("Unsaved input")
        print("before",page.evaluate("({state:history.state,length:history.length,url:location.href})"),flush=True)
        dialog_decisions.append(False);page.evaluate("history.back()");page.wait_for_timeout(700)
        print("after",page.evaluate("({state:history.state,length:history.length,url:location.href})"),dialogs, page.get_by_role("dialog").count(),flush=True)
        expect(page.get_by_role("dialog",name="Add update")).to_be_visible();expect(label("What changed? (optional)")).to_have_value("Unsaved input")
        dialog_decisions.append(True);page.evaluate("history.back()");expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible()
        b.close();raise SystemExit(0)
    check("history and linked cards present",page.locator(".hl-card").count()==3)
    label("Search health history").fill("Cough");expect(page.locator(".hl-card")).to_have_count(1)
    label("Search health history").fill("");expect(page.locator(".hl-card")).to_have_count(3)
    check("search historical symptom")
    btn("Edit Old fever").click();expect(label("Episode title")).to_have_value("Old fever")
    label("Episode title").fill("Old fever corrected");btn("Save changes").click()
    expect(sheet().get_by_role("heading",name="Old fever corrected",exact=True)).to_be_visible()
    check("old recovered episode editable and title corrected");close()
    open_record("Throat infection");shot("01-timeline")
    check("independent title and no sticky destructive footer",btn("Edit episode").count()==1 and not page.locator(".hl-detail-layer .hw-foot").count())
    page.locator(".hl-timeline > li").nth(1).get_by_role("button",name="Edit",exact=True).click()
    expect(label("Update date")).to_have_value(days_ago(10))
    label("Update date").fill(days_ago(12));btn("Save changes").click()
    expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible()
    check("edit update date persisted",records[episode_id]["updates"][1]["update_on"]==days_ago(12))
    btn("Add update").click()
    expect(label("Update date")).to_have_value(today)
    expect(label("Update date")).to_have_attribute("min",days_ago(20))
    check("IST midnight default, backdate to episode start, no start-date reentry",label("Start date").count()==0)
    expect(page.locator(".hl-change-group").first).to_contain_text("Sample clinic")
    page.locator(".hl-change-group").last.locator("summary").click()
    expect(label("Medicine 1")).to_have_value("Active medicine")
    check("doctor and only active medicine prefilled",label("Medicine 2").count()==0)
    label("Dose").fill("20 units");label("Frequency").fill("Morning");label("Status").select_option("completed");label("Ended").fill(today)
    label("Update date").fill(days_ago(5));label("What changed? (optional)").fill("Backdated note")
    shot("02-medicine-edit")
    btn("Save update").click()
    expect(page.get_by_text("Backdated note",exact=True)).to_be_visible()
    check("backdated update and medication metadata persisted",any(u["notes"]=="Backdated note" and u["health_medications"][0]["dosage"]=="20 units" for u in records[episode_id]["updates"]))
    # Recover separately and undo, reopen, and link recurrence.
    btn("Mark recovered").click();label("Recovery note (optional)").fill("Recovered well")
    label("Recovery date").fill(days_ago(5));btn("Save recovery").click();expect(page.get_by_role("alert")).to_contain_text("last update")
    label("Recovery date").fill(today);btn("Save recovery").click()
    expect(page.get_by_text("Recovered well",exact=True)).to_be_visible();check("recovery date guard and saved recovery note")
    btn("Undo").click();expect(btn("Mark recovered")).to_be_visible();check("undo recovery")
    btn("Mark recovered").click();btn("Save recovery").click();expect(btn("Reopen")).to_be_visible()
    btn("Reopen").click();expect(btn("Mark recovered")).to_be_visible();check("explicit reopen without adding an update")
    btn("Mark recovered").click();btn("Save recovery").click();expect(btn("It came back")).to_be_visible()
    btn("It came back").click();expect(label("Symptom required")).to_have_value("Throat infection")
    btn("Save now").click();expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible()
    check("recurrence creates distinct linked episode",any(r["previous_episode_id"]==episode_id for r in records.values()))
    shot("03-recurrence");close()
    # Create blank/date guard, duplicate click, same-day recovery.
    btn("Log a sickness").click();btn("Next").click();expect(page.get_by_role("alert")).to_contain_text("Name the symptom")
    label("Symptom required").fill("Same-day episode");expect(label("Started required")).to_have_value(today)
    n=len(writes)
    btn("Save now").evaluate("(el)=>{el.click();el.click()}")
    expect(sheet().get_by_role("heading",name="Same-day episode",exact=True,level=2)).to_be_visible()
    check("create double tap yields exactly one request",len(writes)==n+1)
    btn("Mark recovered").click();expect(label("Recovery date")).to_have_value(today)
    btn("Save recovery").click();expect(sheet().locator(".hw-kicker")).to_contain_text("1 day")
    check("same-day recovery uses inclusive calendar day");close()
    open_record("Throat infection")
    # Deletion under overflow and undo.
    page.locator(".hl-timeline > li").nth(1).get_by_role("button",name="Update options 1").click()
    btn("Delete update").click();expect(page.get_by_text("Update deleted",exact=True)).to_be_visible()
    btn("Undo").click();expect(page.get_by_text("Update deleted",exact=True)).to_have_count(0)
    check("update delete confirmation and undo")
    btn("Episode options").click();btn("Delete episode").click();expect(page.get_by_text("Episode deleted",exact=True)).to_be_visible()
    btn("Undo").click();expect(btn("Throat infection: timeline").first).to_be_visible()
    check("episode delete confirmation and undo")
    # Restore a deletion even after refresh (durable trash).
    open_record("Old fever corrected");btn("Episode options").click();btn("Delete episode").click()
    expect(page.get_by_text("Episode deleted",exact=True)).to_be_visible()
    page.reload();btn("Recently deleted").click();expect(page.get_by_text("Old fever corrected",exact=False)).to_be_visible()
    btn("Restore").click();expect(page.get_by_text("No deleted entries.",exact=True)).to_be_visible();close()
    check("durable restore after refresh")
    # Hardware Back equivalent uses actual browser history; dirty cancel remains on top.
    open_record("Old fever corrected");btn("Add update").click()
    label("What changed? (optional)").fill("Unsaved input")
    dialog_decisions.append(False);page.evaluate("history.back()");page.wait_for_timeout(300);expect(page.get_by_role("dialog",name="Add update")).to_be_visible()
    check("Back warns and leaves dirty form intact",label("What changed? (optional)").input_value()=="Unsaved input" and "Discard unsaved" in dialogs[-1])
    check("refresh guard registered",page.evaluate("()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))"))
    dialog_decisions.append(True);page.evaluate("history.back()");expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible()
    check("Back closes only top form");close()
    # Offline save keeps draft, retry same request.
    open_record("Old fever corrected");btn("Add update").click();label("What changed? (optional)").fill("Offline draft")
    fail_next=True;btn("Save update").click();expect(page.get_by_role("alert")).to_be_visible()
    check("offline retains form and typed draft",label("What changed? (optional)").input_value()=="Offline draft")
    btn("Save update").click();expect(page.get_by_text("Offline draft",exact=True)).to_be_visible()
    check("retry uses same mutation key",writes[-1][2]["request_id"]==writes[-2][2]["request_id"]);close()
    # 51 updates, long text and >20 medicines. Resize simulates keyboard viewport.
    open_record("Many updates");expect(page.locator(".hl-timeline > li")).to_have_count(51)
    check("50+ updates rendered without incremental loading",page.locator(".hl-loading-timeline").count()==0)
    page.locator(".hl-timeline > li").last.scroll_into_view_if_needed();shot("04-heavy-timeline")
    page.locator(".hl-timeline > li").last.get_by_role("button",name="Edit",exact=True).click()
    page.locator(".hl-change-group").last.locator("summary").click();expect(label("Medicine 25")).to_have_value("Medicine 24")
    check("25 medicines and 10k-character note editable",len(label("Notes").input_value())==10000)
    page.set_viewport_size({"width":390,"height":460});label("Medicine 25").focus();shot("05-keyboard-height")
    check("Save remains inside shrunk viewport",btn("Save changes").bounding_box()["y"]+btn("Save changes").bounding_box()["height"]<=460)
    page.set_viewport_size({"width":390,"height":844});btn("Cancel").click();expect(page.get_by_role("dialog",name="Episode timeline")).to_be_visible();close()
    maintenance=True;page.reload();expect(page.get_by_role("alert")).to_contain_text("Health is upgrading")
    check("maintenance never displays misleading empty state",page.get_by_role("heading",name="Nothing logged").count()==0)
    maintenance=False;btn("Retry loading episodes").click();expect(page.locator(".hl-card").first).to_be_visible()
    check("retry restores history");check("no uncaught browser errors",not errors)
    print(f"{passed} mobile 390px regression checks passed",flush=True);b.close()
