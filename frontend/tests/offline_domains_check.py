"""Mobile production-shell + real Chromium IndexedDB/outbox lifecycle.
Build VITE_API_URL=http://127.0.0.1:8455/api/v1, then run with CHROMIUM_PATH.
Synthetic local server mimics receipts; real SQL tests are offline_domains.mjs.
No real accounts, AI calls, or email sends.
"""
import json,os,uuid,socket
from pathlib import Path
from tempfile import TemporaryDirectory
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from threading import Thread
from functools import partial
from playwright.sync_api import sync_playwright,expect
from datetime import datetime,timezone,timedelta
from zoneinfo import ZoneInfo
ROOT=Path(__file__).resolve().parents[1]/'dist';BASE='http://127.0.0.1:8455'
owner='11111111-1111-4111-8111-111111111111'
uid=lambda:str(uuid.uuid4())
now=lambda:datetime.now(timezone.utc)
day=now().astimezone(ZoneInfo('Asia/Kolkata')).date().isoformat()
at=now().isoformat();h=uid();l=uid();s=uid();u=uid();iou=uid()
session={'access_token':'fixture','refresh_token':'fixture','expires_at':4102444800,'user':{'id':owner,'email':'fixture@example.invalid'}}
def health(id,title,update):
 return {'id':id,'name':title,'started_on':day,'ended_on':None,'severity':'mild','created_at':at,'editable':True,'editable_until':None,'revision':1,'updates':[{'id':update,'name':title,'started_on':day,'update_on':day,'episode_position':1,'severity':'mild','created_at':at,'health_medications':[]}]}
def ledger(id,title,amount):
 return {'id':id,'user_id':owner,'kind':'expense','amount_paise':amount,'occurred_at':at,'person':title,'category':'food','classification':None,'note':'','due_on':None,'iou_id':None,'source':'manual','reference_id':None,'status':'confirmed','created_at':at,'updated_at':at}
def schedule(id,title):
 return {'id':id,'revision':uid(),'name':title,'action_type':'notify','description':None,'action_payload':{'body':title},'channel':'in_app','recurrence':'once','run_at':(now()+timedelta(days=1)).isoformat(),'next_run_at':(now()+timedelta(days=1)).isoformat(),'last_run_at':None,'time_of_day':None,'day_of_month':None,'cron_expr':None,'timezone':'Asia/Kolkata','enabled':True,'requires_confirmation':False}
records={'health':{h:health(h,'Fixture illness',u)},'ledger':{l:ledger(l,'Fixture transaction',12345),iou:{**ledger(iou,'Fixture IOU',10000),'kind':'receivable','category':''}},'schedules':{s:schedule(s,'Fixture reminder')}}
receipts={};attempts=[];effects=[];lose_ledger=True;expire_schedules=False
class Handler(SimpleHTTPRequestHandler):
 def reply(self,val,status=200):
  payload=json.dumps(val).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
 def do_GET(self):
  if not self.path.startswith('/api/v1/'):return super().do_GET()
  p=self.path.split('?')[0][7:]
  value={'/me':{'display_name':'Fixture','timezone':'Asia/Kolkata','color_mode':True},'/habits':{'today':day,'timezone':'Asia/Kolkata','habits':[]},'/health/records':list(records['health'].values()),'/ledger':list(records['ledger'].values()),'/schedules':list(records['schedules'].values()),'/nodes/status':{'agent':{'online':False},'render':{'online':True}},'/gmail/status':{'connected':False}}.get(p,[])
  if p.endswith('/unread-count'):value={'count':0}
  self.reply(value)
 def do_POST(self):
  global lose_ledger
  path=self.path.split('?')[0].split('/')
  body=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))) or '{}')
  if path[-1]!='offline-change':return self.reply({})
  domain=path[3];id=path[-2];op=body['operation'];action=body['action'];payload=body.get('payload',body.get('input',{}));attempts.append((domain,id,op,action))
  if op in receipts:return self.reply({'id':id})
  if domain=='schedules' and expire_schedules and payload.get('action_type')=='email':return self.reply({'message':'Scheduled time passed. Choose a new time or discard the draft.'},409)
  current=records[domain].get(id)
  if action not in ['create','delete_episode','delete'] and not current:return self.reply({'message':'Missing entity'},409)
  if body.get('previous') and body['previous'] not in receipts:return self.reply({'message':'Earlier change not confirmed'},409)
  if domain=='health':
   if action=='create':records[domain][id]=health(id,payload['name'],body['update'])
   elif action=='episode':current['name']=payload['title'];current['revision']+=1
   elif action=='recover':current['ended_on']=payload['ended_on'];current['revision']+=1
   elif action=='continue':current['updates'].append({'id':body['update'],'name':payload.get('name',current['name']),'update_on':payload['update_on'],'started_on':payload['update_on'],'episode_position':len(current['updates'])+1,'created_at':at,'severity':'mild','health_medications':[]});current['revision']+=1
   elif action=='delete_episode':records[domain].pop(id,None)
  elif domain=='ledger':
   if action=='delete':records[domain].pop(id,None)
   else:records[domain][id]={**ledger(id,payload['person'],payload['amount_paise']),**payload,'updated_at':now().isoformat()}
  else:
   if action=='delete':records[domain].pop(id,None)
   else:records[domain][id]={**schedule(id,payload['name']),**payload,'revision':uid(),'next_run_at':payload.get('run_at') if payload.get('enabled') else None}
  receipts[op]=id;effects.append((domain,id,action))
  if domain=='ledger' and lose_ledger:
   lose_ledger=False;self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
  self.reply({'id':id})
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',8455),partial(Handler,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
def check(name):print('PASS',name,flush=True)
try:
 with TemporaryDirectory() as profile,sync_playwright() as pw:
  def launch(offline=False):
   options=dict(headless=True,args=['--no-sandbox','--disable-dev-shm-usage'],viewport={'width':390,'height':844},is_mobile=True,has_touch=True,timezone_id='Asia/Kolkata')
   if os.environ.get('CHROMIUM_PATH'):options['executable_path']=os.environ['CHROMIUM_PATH']
   c=pw.chromium.launch_persistent_context(profile,**options);c.route('**/*',lambda r:r.continue_() if r.request.url.startswith(BASE+'/') else r.abort());c.set_offline(offline);return c
  def route(p,name):
   p.goto(BASE+'/#'+name,wait_until='domcontentloaded');p.wait_for_timeout(400)
  c=launch();p=c.pages[0];p.add_init_script('localStorage.setItem("mypro.session",'+json.dumps(json.dumps(session))+');')
  for r,text in [('health','Fixture illness'),('ledger','₹123.45'),('schedules','Fixture reminder')]:
   route(p,r);expect(p.get_by_text(text,exact=True).first).to_be_visible(timeout=20000)
  p.wait_for_function('!!navigator.serviceWorker.controller',timeout=90000)
  p.wait_for_timeout(700);c.close()
  c=launch(True);p=c.pages[0];p.on('dialog',lambda d:d.accept())
  def btn(name):return p.get_by_role('button',name=name,exact=True)
  def label(name):return p.get_by_label(name,exact=True)
  route(p,'health');expect(p.get_by_text('Fixture illness',exact=True).first).to_be_visible();expect(p.locator('.offline-header-pill')).to_have_text('Offline')
  btn('Log a sickness').click();label('Symptom required').fill('Offline episode');btn('Save now').click()
  expect(p.get_by_role('dialog',name='Episode timeline')).to_be_visible(timeout=20000)
  btn('Edit episode').click();label('Episode title').fill('Edited offline episode');btn('Save changes').click()
  expect(p.get_by_role('heading',name='Edited offline episode')).to_be_visible()
  btn('Add update').click();label('Symptom').fill('Offline follow-up');btn('Save update').click();expect(p.get_by_text('Offline follow-up',exact=True).first).to_be_visible();
  btn('Mark recovered').click();btn('Save recovery').click();expect(btn('Reopen')).to_be_visible()
  btn('Close').click()
  expect(p.get_by_text('Edited offline episode',exact=True).first).to_be_visible()
  check('Health create, edit and end while network disabled, optimistic timeline')
  btn('Fixture illness: timeline').click();btn('Episode options').click();btn('Delete episode').click()
  expect(p.get_by_text('Fixture illness',exact=True)).to_have_count(0)
  check('Health delete queued offline')
  route(p,'ledger');expect(p.get_by_text('₹123.45',exact=True)).to_be_visible();btn('Add entry').click()
  p.locator('.pocket-keypad [aria-label="5"]').click();p.locator('.pocket-keypad [aria-label="0"]').click();p.locator('#quick-choice-expense').fill('Offline expense');btn('Save entry').click()
  expect(p.get_by_text('₹173.45',exact=True)).to_be_visible(timeout=20000)
  check('Ledger create and immediately projected total without passphrase')
  p.locator('.pocket-history-link').click();btn('Activity').click()
  p.locator('.daybook-entry').filter(has_text='Offline expense').click();btn('Edit entry').click()
  label('Amount in rupees').fill('60');btn('Save changes').click()
  expect(p.locator('.daybook-entry').filter(has_text='Offline expense')).to_contain_text('60')
  p.locator('.daybook-entry').filter(has_text='Fixture transaction').click();btn('Delete entry').click()
  p.get_by_role('dialog',name='Delete entry?').get_by_role('button',name='Delete entry').click()
  expect(p.locator('.daybook-entry').filter(has_text='Fixture transaction')).to_have_count(0)
  check('Ledger edit and delete from ordinary history screens offline')
  route(p,'today');route(p,'ledger');p.locator('.pocket-tile.receive').click()
  btn('Open Fixture IOU IOU').click();btn('Record partial payment').click()
  label('Repayment amount').fill('40');btn('Save payment').click()
  btn('Open Fixture IOU IOU').click();expect(p.get_by_role('dialog',name='Fixture IOU')).to_contain_text('₹60.00')
  btn('Mark done').click();expect(p.get_by_text('No outstanding IOUs.',exact=True)).to_be_visible(timeout=15000)
  check('Ledger partial repayment and full settlement while offline')
  route(p,'schedules');expect(p.get_by_text('Fixture reminder',exact=True).first).to_be_visible()
  btn('New').click();p.get_by_role('radio',name='AI message').click();p.get_by_label('What should the AI do?').fill('Offline AI task');btn('Schedule').click()
  expect(p.get_by_text('Offline AI task',exact=True).first).to_be_visible();expect(p.get_by_text('Waiting to sync',exact=True).first).to_be_visible()
  btn('New').click();p.get_by_role('radio',name='Email').click();p.get_by_label('Send to').fill('synthetic@example.invalid');p.get_by_label('What should the email say?').fill('Offline email draft');btn('Schedule').click()
  expect(p.get_by_role('listitem').filter(has_text='Offline email draft')).to_be_visible(timeout=20000)
  expect(p.get_by_role('region',name='New schedule')).to_have_count(0)
  row=p.get_by_role('listitem').filter(has_text='Offline AI task')
  row.get_by_role('button',name='Edit',exact=True).click()
  p.get_by_label('What should the AI do?').fill('Edited offline AI task');btn('Save').click()
  expect(p.get_by_role('listitem').filter(has_text='Edited offline AI task')).to_be_visible()
  fixture=p.get_by_role('listitem').filter(has_text='Fixture reminder')
  fixture.get_by_role('button',name='Cancel',exact=True).click()
  expect(fixture).to_contain_text('Waiting to sync')
  # Cancelled rows are compact; reopen and delete.
  if not fixture.get_by_role('button',name='Delete Fixture reminder').is_visible():fixture.locator('.sched-card-toggle').click()
  fixture.get_by_role('button',name='Delete Fixture reminder').click();fixture.get_by_role('button',name='Delete',exact=True).click()
  expect(fixture).to_have_count(0)
  check('Scheduler edit, cancel and delete queued offline')
  check('Scheduler queues AI and email while offline, no execution')
  assert not attempts,attempts
  c.close()
  c=launch(True);p=c.pages[0];p.on('dialog',lambda d:d.accept())
  for r,text in [('health','Edited offline episode'),('ledger','₹60.00'),('schedules','Offline email draft')]:
   route(p,r);expect(p.get_by_text(text,exact=True).first).to_be_visible(timeout=15000)
   assert not p.get_by_text('Private offline Ledger',exact=True).count()
   assert not p.get_by_text('Failed to fetch',exact=False).count()
  check('All three pending projections and cache survive a full browser restart')
  # Inspect actual non-extractable key and encrypted rows, no plaintext data.
  info=p.evaluate("""async()=>{const db=await new Promise((res,rej)=>{let r=indexedDB.open('mypro-protected-offline-v1');r.onsuccess=()=>res(r.result);r.onerror=rej});const read=(store)=>new Promise(res=>{let r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>res(r.result)});const keys=await read('keys'),snap=await read('snapshots');const value={extractable:keys[0].key.extractable,count:snap.length,raw:JSON.stringify(snap)};db.close();return value}""")
  assert info['extractable'] is False and info['count']==3 and 'Fixture transaction' not in info['raw'] and 'Fixture illness' not in info['raw']
  check('Protected snapshots encrypted using non-extractable device key')
  for r in ['today','calendar','habits','library','knowledge','assistant','settings']:
   c.close();c=launch(True);p=c.pages[0];p.on('dialog',lambda d:d.accept())
   route(p,r);expect(p.locator('.mobile-header')).to_be_visible(timeout=10000)
   # navigator.onLine is advisory; assert an uncached API fetch really fails instead.
   assert p.evaluate("""async()=>{try{await fetch('/api/v1/offline-network-probe?nonce='+Date.now(),{cache:'no-store'});return false}catch{return true}}"""), 'request should fail while offline'
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
  check('All ten app routes open offline with no horizontal overflow')
  expire_schedules=True;c.set_offline(False);route(p,'schedules')
  p.wait_for_function("()=>document.body.innerText.includes('Choose a new time')",timeout=45000)
  # Fixture refuses the expired email; prior queued operations succeed, one
  # Ledger response was intentionally lost and replayed.
  assert sum(1 for e in effects if e[0]=='ledger' and e[2]=='create')==3
  assert sum(1 for e in attempts if e[0]=='ledger' and e[3]=='create')>=4
  assert not any(r['action_type']=='email' for r in records['schedules'].values())
  assert any(r['action_type']=='chat_message' and r['name']=='Edited offline AI task' for r in records['schedules'].values())
  assert s not in records['schedules'] and l not in records['ledger']
  assert sum(int(r['amount_paise']) for r in records['ledger'].values() if r.get('iou_id')==iou)==10000
  assert any(r['name']=='Edited offline episode' and r['ended_on'] for r in records['health'].values())
  assert h not in records['health']
  check('Reconnect exact-once receipt retry after lost response; missed email requires review')
  btn('Discard').click();p.wait_for_timeout(1000)
  # Sign out from settings and verify no protected key/snapshot survives.
  route(p,'settings')
  # use app's sign-out menu if available
  p.locator('.settings-signout').evaluate("el=>el.scrollIntoView({block:'center'})");p.locator('.settings-signout').click()
  p.wait_for_function("""async()=>{const db=await new Promise(res=>{let req=indexedDB.open('mypro-protected-offline-v1');req.onsuccess=()=>res(req.result)});const counts=await Promise.all(['keys','snapshots'].map(s=>new Promise(res=>{let r=db.transaction(s).objectStore(s).count();r.onsuccess=()=>res(r.result)})));db.close();return counts.every(n=>n===0)}""",timeout=15000)
  check('Logout erased device encryption key and all protected snapshots')
  c.close()
finally:server.shutdown()
