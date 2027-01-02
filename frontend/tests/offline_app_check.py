"""Production app-shell cold start with a synthetic account and actual SW/IDB.
Build with VITE_API_URL=http://127.0.0.1:8455/api/v1 before running.
No production requests, real browser profile restart, network disabled.
"""
from datetime import datetime,timezone
from zoneinfo import ZoneInfo
from pathlib import Path
from tempfile import TemporaryDirectory
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from threading import Thread
from functools import partial
import os,json
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
BASE='http://127.0.0.1:8455'
owner='11111111-1111-4111-8111-111111111111'
day=datetime.now(timezone.utc).astimezone(ZoneInfo('Asia/Kolkata')).date().isoformat()
session={'access_token':'fixture','refresh_token':'fixture','expires_at':4102444800,'user':{'id':owner,'email':'fixture@example.invalid'}}
habit={'id':'22222222-2222-4222-8222-222222222222','title':'Fixture Habit','icon':'sparkles','accent_color':'mint','frequency_type':'daily','interval_days':1,'custom_days':[],'weekly_target':None,'show_every_day':False,'start_date':day,'reminder_enabled':False,'reminder_time':None,'last_notified_date':None,'archived':False,'sort_order':0,'created_at':day+'T00:00:00Z','updated_at':day+'T00:00:00Z','logs':[]}
class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith('/api/v1/'):
            return super().do_GET()
        path=self.path.split('?')[0][7:]
        value={'/me':{'display_name':'Fixture','timezone':'Asia/Kolkata','color_mode':True},'/habits':{'today':day,'timezone':'Asia/Kolkata','habits':[habit]},'/nodes/status':{'agent':{'online':False},'render':{'online':True}},'/gmail/status':{'connected':False}}.get(path,[])
        if path.endswith('/unread-count'):value={'count':0}
        payload=json.dumps(value).encode()
        self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
    def log_message(self,*args): pass
server=ThreadingHTTPServer(('127.0.0.1',8455),partial(Handler,directory=str(ROOT/'dist')))
Thread(target=server.serve_forever,daemon=True).start()
try:
    with TemporaryDirectory() as profile,sync_playwright() as pw:
        opts={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage'],'viewport':{'width':390,'height':844},'is_mobile':True,'has_touch':True}
        if os.environ.get('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
        def launch():
            ctx=pw.chromium.launch_persistent_context(profile,**opts)
            ctx.route('**/*',lambda route:route.continue_() if route.request.url.startswith(BASE+'/') else route.abort())
            return ctx
        ctx=launch();page=ctx.pages[0]
        page.add_init_script('localStorage.setItem("mypro.session",'+json.dumps(json.dumps(session))+');')
        page.goto(BASE+'/#habits',wait_until='domcontentloaded')
        page.get_by_text('Fixture Habit',exact=True).first.wait_for(timeout=60000)
        page.wait_for_function('!!navigator.serviceWorker.controller',timeout=90000)
        page.wait_for_function("""async()=>{let db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mypro-offline-v1');r.onsuccess=()=>resolve(r.result);r.onerror=reject});return await new Promise(resolve=>{const r=db.transaction('snapshots').objectStore('snapshots').get(['11111111-1111-4111-8111-111111111111','habits']);r.onsuccess=()=>{db.close();resolve(!!r.result)}})}""",timeout=30000)
        ctx.close()
        ctx=launch();ctx.set_offline(True);page=ctx.pages[0]
        page.goto(BASE+'/#habits',wait_until='domcontentloaded')
        page.get_by_text('Fixture Habit',exact=True).first.wait_for(timeout=60000)
        # navigator.onLine is advisory; assert an uncached API fetch really fails instead.
        assert page.evaluate("""async()=>{try{await fetch('/api/v1/offline-network-probe?nonce='+Date.now(),{cache:'no-store'});return false}catch{return true}}"""), 'request should fail while offline'
        print('PASS production service-worker cold start after browser restart, offline authenticated cached habit at 390px')
        ctx.close()
finally:server.shutdown()
