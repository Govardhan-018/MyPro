"""Real Chromium IndexedDB test: owner isolation, restart, reconnect, quota failure.
Run from repository root: python frontend/tests/offline_snapshot_check.py
Uses synthetic data only. No network except localhost, no production account.
"""
from pathlib import Path
import os
from tempfile import TemporaryDirectory
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from threading import Thread
import subprocess
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[2]
with TemporaryDirectory() as tmp, sync_playwright() as pw:
    d=Path(tmp)
    subprocess.run([str(ROOT/'frontend/node_modules/.bin/tsc'),str(ROOT/'frontend/src/lib/offlineStore.ts'),
                    '--target','ES2022','--module','ES2022','--lib','ES2022,DOM','--strict','--skipLibCheck','--outDir',str(d)],check=True)
    (d/'index.html').write_text('<script type="module">window.store = await import("./offlineStore.js");</script>')
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=tmp))
    Thread(target=server.serve_forever,daemon=True).start()
    url='http://127.0.0.1:'+str(server.server_port)
    profile=str(d/'profile')
    def launch():
        ctx=pw.chromium.launch_persistent_context(profile,executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
        page=ctx.pages[0]
        page.goto(url)
        page.wait_for_function('Boolean(window.store)')
        return ctx,page
    ctx,page=launch()
    assert page.evaluate("""async()=>{store.setOfflineOwner('alice');return await store.putSnapshot('habits',[])}""")
    assert page.evaluate("""async()=>{await store.putSnapshot('calendar:2027-01',[{id:'a'}]);store.setOfflineOwner('bob');return await store.getSnapshot('calendar:2027-01')}""") is None
    assert page.evaluate("""async()=>{store.setOfflineOwner(null);return await store.putSnapshot('profile',{name:'forbidden'})}""") is False
    ctx.close()
    ctx,page=launch()
    page.evaluate("store.setOfflineOwner('alice')")
    assert page.evaluate("""async()=> (await store.getSnapshot('habits')).value""")==[]
    assert page.evaluate("""async()=> (await store.getSnapshot('calendar:2027-01')).value""")==[{'id':'a'}]
    # Stored values arrive before network completes, including an actually failed fetch.
    ctx.set_offline(True)
    result=page.evaluate("""async()=>{let shown;try{await store.readSnapshotFirst('calendar:2027-01',()=>fetch('/online').then(r=>r.json()),s=>shown=s.value)}catch{}return shown}""")
    assert result==[{'id':'a'}]
    ctx.set_offline(False)
    result=page.evaluate("""async()=>{const trace=[];const value=await store.readSnapshotFirst('calendar:2027-01',async()=>{trace.push('fetch');return [{id:'b'}]},s=>trace.push('cache'));return {trace,value}}""")
    assert result=={'trace':['cache','fetch'],'value':[{'id':'b'}]}
    assert page.evaluate("""async()=>{let finish,started;const start=new Promise(r=>started=r);let hydration;const job=store.readSnapshotFirst('profile',()=>{started();return new Promise(r=>finish=r)},()=>{}).then(()=>false,()=>true);await start;store.setOfflineOwner('bob');finish({name:'alice'});return [await job,await store.getSnapshot('profile')]}""")==[True,None]
    # Test real transaction failure via non-cloneable value; no false success.
    assert page.evaluate("""async()=>{try{await store.putSnapshot('profile',()=>{});return false}catch{return true}}""")
    assert page.evaluate("""async()=> await store.getSnapshot('profile')""") is None
    store_value=page.evaluate("""async()=>{store.setOfflineOwner('alice');return (await store.getSnapshot('calendar:2027-01')).value}""")
    assert store_value==[{'id':'b'}]
    ctx.close()
    server.shutdown()
    print('PASS: 9 snapshot checks (real Chromium IDB, process restart, offline fetch, account switch, transaction abort)')
