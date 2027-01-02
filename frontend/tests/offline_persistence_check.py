"""Real Chromium, synthetic owner/data only. Run against Vite dev with
VITE_API_URL=http://127.0.0.1:8454/api/v1. Set CHROMIUM_PATH if needed.
Never connects to production; all API traffic intercepted.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import os, json
from playwright.sync_api import sync_playwright
ROOT=os.environ.get('MYPRO_TEST_URL','http://127.0.0.1:8454')
A='fixture-owner-a'; B='fixture-owner-b'
DAY='2027-01-02'
session=lambda owner: {'access_token':'fixture-token','refresh_token':'fixture-refresh','expires_at':4102444800,'user':{'id':owner,'email':'fixture@example.invalid'}}
with TemporaryDirectory() as tmp,sync_playwright() as pw:
    rows={f'h{i}':{'id':f'h{i}','logs':[]} for i in range(1,5)}
    lost=True
    posts=0
    def handle(r):
        global lost,posts
        url=r.request.url
        if not url.startswith(ROOT+'/'):
            return r.abort()
        if '/api/v1/' not in url:
            return r.continue_()
        path=url.split('/api/v1/')[1].split('?')[0]
        if path=='habits':
            return r.fulfill(json={'today':DAY,'timezone':'Asia/Kolkata','habits':list(rows.values())})
        if path.startswith('habits/'):
            name=path.split('/')[1]
            if r.request.method=='POST':
                posts+=1
                body=r.request.post_data_json
                assert body['date']==DAY
                rows[name]['logs']=[DAY] if body['done'] else []
                if lost:
                    lost=False
                    return r.abort('failed') # server committed; response never arrived
            return r.fulfill(json={'today':DAY,'timezone':'Asia/Kolkata','habit':rows[name]})
        return r.fulfill(status=404,json={'message':'fixture route missing'})
    def launch():
        opts={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage'],'service_workers':'block'}
        if os.environ.get('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
        ctx=pw.chromium.launch_persistent_context(tmp,**opts)
        ctx.route('**/*',handle)
        return ctx
    def ready(page):
        page.goto(ROOT+'/tests/offline-persistence-fixture.html')
        page.wait_for_function('Boolean(window.fixture)')
    def owner(page,uid):
        page.evaluate('async (s)=>{await fixture.client.auth.setSession(s);fixture.store.setOfflineOwner(s?.user.id??null);await fixture.outbox.hydrate()}',session(uid) if uid else None)
    def push(page,id):
        assert page.evaluate('(id)=>fixture.outbox.push({kind:"habit.day",habitId:id,date:"2027-01-02",done:true,before:false})',id)
    ctx=launch(); p=ctx.pages[0]; ready(p); owner(p,A)
    second=ctx.new_page();ready(second);owner(second,A)
    ctx.set_offline(True)
    p.evaluate('()=>localStorage.setItem("mypro.outbox.fixture-owner-a",JSON.stringify([{id:"legacy",kind:"habit.day",habitId:"h1",date:"2027-01-02",done:true,before:false,at:"2027-01-02T00:00:00Z"}]))')
    push(p,'h2');push(second,'h3')
    p.evaluate('()=>fixture.outbox.flush()');second.evaluate('()=>fixture.outbox.flush()')
    assert p.evaluate('async()=> (await fixture.db.importQueue("fixture-owner-a",[])).length')==3
    assert p.evaluate('()=>Object.keys(localStorage).filter(k=>k==="mypro.outbox.fixture-owner-a"||k.startsWith("mypro.outbox.fixture-owner-a.op.")).length')==0
    print('PASS real IndexedDB journal import and two-tab appends')
    # Simulate kill between synchronous journal commit and IDB import.
    p.evaluate('()=>localStorage.setItem("mypro.outbox.fixture-owner-a.op.crash",JSON.stringify({id:"crash",kind:"habit.day",habitId:"h4",date:"2027-01-02",done:true,before:false,at:"2027-01-02T00:00:00Z"}))')
    p.evaluate('async()=>{let v=await fixture.vault.openLedgerVault("fixture-owner-a","synthetic passphrase 123",true);await v.update(d=>({...d,drafts:[{id:"draft",state:"pending",body:{kind:"expense",amount_paise:100,person:"fixture private"}}]}));v.close()}')
    p.evaluate('async()=>{const v=await fixture.health.openHealthVault("fixture-owner-a","health private passphrase",true);await v.update(d=>({...d,drafts:[{id:"health-draft",kind:"create",state:"pending",input:{name:"synthetic sensitive",started_on:"2027-01-02"}}]}));v.close()}')
    ctx.close()
    ctx=launch();p=ctx.pages[0];ready(p);ctx.set_offline(True);owner(p,A)
    p.evaluate('()=>fixture.outbox.flush()')
    assert p.evaluate('()=>fixture.outbox.status().pending')==4
    assert p.evaluate('async()=>{try{await fixture.vault.openLedgerVault("fixture-owner-a","wrong password",false);return false}catch{return true}}')
    assert p.evaluate('async()=>{const v=await fixture.vault.openLedgerVault("fixture-owner-a","synthetic passphrase 123",false);const n=(await v.data()).drafts.length;v.close();return n}')==1
    assert p.evaluate('async()=>{try{await fixture.health.openHealthVault("fixture-owner-a","incorrect pass",false);return false}catch{return true}}')
    assert p.evaluate('async()=>{const v=await fixture.health.openHealthVault("fixture-owner-a","health private passphrase",false);const n=(await v.data()).drafts.length;v.close();return n}')==1
    assert p.evaluate('''async()=>{const db=await new Promise(r=>{const q=indexedDB.open("mypro-health-private-v1");q.onsuccess=()=>r(q.result)});const row=await new Promise(r=>{const q=db.transaction("encrypted").objectStore("encrypted").get("fixture-owner-a");q.onsuccess=()=>r(q.result)});db.close();return !new TextDecoder().decode(row.cipher).includes("synthetic sensitive")&&!localStorage.getItem("mypro.health.fixture-owner-a")}''')
    owner(p,B)
    assert not p.evaluate('()=>fixture.health.healthVaultExists("fixture-owner-b")')
    assert p.evaluate('()=>fixture.outbox.status().pending')==0
    assert not p.evaluate('()=>fixture.vault.ledgerVaultExists("fixture-owner-b")')
    owner(p,A);p.evaluate('()=>fixture.outbox.flush()')
    assert p.evaluate('()=>fixture.outbox.status().pending')==4
    print('PASS restart, crash-window migration, account isolation, encrypted draft unlock')
    ctx.set_offline(False)
    p.evaluate('()=>fixture.outbox.flush()')
    assert p.evaluate('()=>fixture.outbox.status().pending')==4
    assert posts==1
    p.evaluate('()=>fixture.outbox.flush()')
    assert p.evaluate('()=>fixture.outbox.status().pending')==0
    assert posts==4
    assert all(row['logs']==[DAY] for row in rows.values())
    print('PASS reconnect and lost-response reconciliation; four writes applied exactly once')
    p.evaluate('()=>fixture.health.eraseHealthVault("fixture-owner-a")')
    assert not p.evaluate('()=>fixture.health.healthVaultExists("fixture-owner-a")')
    owner(p,None)
    assert p.evaluate('()=>fixture.outbox.status().pending')==0
    ctx.close()
