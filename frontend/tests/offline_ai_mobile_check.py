"""Browser integration fixture, NOT an Android or LiteRT execution test.
Run after VITE_API_URL=http://127.0.0.1:8455/api/v1 vite build.
Mocks the shell's message transport while exercising the actual web UI, IDB,
service worker, reduced motion, and model routing at phone widths.
"""
import os,json,re
from datetime import datetime,timezone
from zoneinfo import ZoneInfo
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from threading import Thread
from functools import partial
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]/'dist'; BASE='http://127.0.0.1:8455'
SN=Path(os.environ.get('MYPRO_SCREENSHOTS','/tmp/mypro-ai-screens'));SN.mkdir(parents=True,exist_ok=True)
catalog=json.loads((ROOT.parents[1]/'android/plugins/localai-models.json').read_text())
day=datetime.now(timezone.utc).astimezone(ZoneInfo('Asia/Kolkata')).date().isoformat()
habit={'id':'55555555-5555-4555-8555-555555555555','title':'Fixture Habit','icon':'sparkles','accent_color':'mint','frequency_type':'daily','interval_days':1,'custom_days':[],'weekly_target':None,'show_every_day':False,'start_date':day,'reminder_enabled':False,'reminder_time':None,'last_notified_date':None,'archived':False,'sort_order':0,'created_at':day+'T00:00:00Z','updated_at':day+'T00:00:00Z','logs':[]}
owner='11111111-1111-4111-8111-111111111111'
session={'access_token':'fixture','refresh_token':'fixture','expires_at':4102444800,'user':{'id':owner,'email':'fixture@example.invalid'}}
ids=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444']
titles=['A Study in Focus','Notes on Learning','Practice Journal']
books=[{'id':id,'type':'book','title':title,'creator':'Sample author','status':'in_progress','progress':5,'accessed_at':'2027-01-01T12:00:00Z','book_details':{'total_pages':30,'current_page':1,**({'pdf_filename':title+' — an unusually long document filename for layout verification.pdf','pdf_storage':'device','sync_status':'local'} if i!=2 else {})}} for i,(id,title) in enumerate(zip(ids,titles))]
class Handler(SimpleHTTPRequestHandler):
 def do_GET(self):
  if not self.path.startswith('/api/v1/'):return super().do_GET()
  p=self.path.split('?')[0][7:]
  val={'/library':books,'/me':{'display_name':'Sample','timezone':'Asia/Kolkata','color_mode':True},'/habits':{'today':day,'timezone':'Asia/Kolkata','habits':[habit]},'/nodes/status':{'agent':{'online':False},'render':{'online':True}},'/gmail/status':{'connected':False}}.get(p,[])
  if p.endswith('/unread-count'):val={'count':0}
  data=json.dumps(val).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',8455),partial(Handler,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
try:
 with TemporaryDirectory() as profile,sync_playwright() as pw:
  cloud_requests=[]
  def launch():
   context=pw.chromium.launch_persistent_context(profile,executable_path=os.environ.get('CHROMIUM_PATH','/tmp/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'],viewport={'width':360,'height':800},is_mobile=True,has_touch=True,reduced_motion=os.environ.get('MYPRO_MOTION','reduce'),**({'record_video_dir':os.environ['MYPRO_RECORD'],'record_video_size':{'width':360,'height':800}} if os.environ.get('MYPRO_RECORD') else {}))
   tab=context.pages[0]
   tab.add_init_script('localStorage.setItem("mypro.colorMode",'+json.dumps(os.environ.get('MYPRO_COLOR_MODE','1'))+');')
   if os.environ.get('MYPRO_READER_EXPERIENCE'):tab.add_init_script('localStorage.setItem("mypro.reader.display",'+json.dumps(json.dumps({'experience':os.environ['MYPRO_READER_EXPERIENCE']}))+');')
   tab.add_init_script('localStorage.setItem("mypro.session",'+json.dumps(json.dumps(session))+');')
   tab.add_init_script('window.catalog='+json.dumps(catalog)+';'+(Path(__file__).parent/'native_model_fixture.js').read_text())
   context.route('**/*',lambda r:r.continue_() if r.request.url.startswith(BASE+'/') else r.abort())
   tab.on('request',lambda request:cloud_requests.append(request.url) if '/assistant/' in request.url or '/insight' in request.url else None)
   return context,tab
  c,page=launch()
  page.goto(BASE+'/#habits',wait_until='domcontentloaded')
  page.get_by_role('button',name='Fixture Habit. Open').wait_for(timeout=30000)
  page.wait_for_function('''async()=>{const db=await new Promise(r=>{const q=indexedDB.open('mypro-offline-v1');q.onsuccess=()=>r(q.result)});return await new Promise(r=>{const q=db.transaction('snapshots').objectStore('snapshots').get(['11111111-1111-4111-8111-111111111111','habits']);q.onsuccess=()=>{db.close();r(!!q.result)}})}''',timeout=30000)
  page.goto(BASE+'/#library',wait_until='domcontentloaded')
  page.get_by_text(titles[0],exact=True).first.wait_for(timeout=30000)
  page.wait_for_function('!!navigator.serviceWorker.controller',timeout=90000)
  # Seed unequal actual Blob sizes into the existing persistent vault.
  page.evaluate('''async (ids)=>{const db=await new Promise((res,rej)=>{const r=indexedDB.open('mypro_storage_vault',4);r.onupgradeneeded=()=>{for(const n of ['pdf_documents','pdf_text','offline_books'])if(!r.result.objectStoreNames.contains(n))r.result.createObjectStore(n,{keyPath:'id'});if(!r.result.objectStoreNames.contains('pdf_ocr_pages')){const s=r.result.createObjectStore('pdf_ocr_pages',{keyPath:['bookKey','page']});s.createIndex('bookKey','bookKey')}};r.onsuccess=()=>res(r.result);r.onerror=rej});await new Promise((res,rej)=>{const t=db.transaction('pdf_documents','readwrite');for(let i=0;i<2;i++){const blob=new Blob([new Uint8Array((i+1)*1048576)],{type:'application/pdf'});t.objectStore('pdf_documents').put({id:ids[i],owner:'11111111-1111-4111-8111-111111111111',fileName:'fixture.pdf',blob,sizeBytes:blob.size,storageType:'device'});}t.oncomplete=res;t.onerror=rej});db.close()}''',ids)
  page.evaluate('''async id=>{const db=await new Promise((res,rej)=>{const r=indexedDB.open('mypro_storage_vault',4);r.onsuccess=()=>res(r.result);r.onerror=rej});await new Promise((res,rej)=>{const t=db.transaction('pdf_text','readwrite');t.objectStore('pdf_text').put({id,doc:{version:1,extractionRevision:5,pageCount:1,pages:{'1':{page:1,heading:'Attention and focus',paragraphs:['The practice of focus begins with noticing what matters. Small decisions shape the way we spend our time.','Quiet reflection can reveal what we overlook.']}},toc:[],extractedAt:new Date().toISOString()}});t.oncomplete=res;t.onerror=rej});db.close()}''',ids[0])
  def shot(name):
   page.wait_for_timeout(650)
   assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),name
   page.screenshot(path=str(SN/f'{name}.png'))
  hero=page.locator('.ai-active-hero')
  def active(id):expect(hero).to_have_attribute('data-model-id',id)
  def choose(name):
   page.get_by_role('button',name='Active model',exact=True).click()
   page.get_by_role('group',name='Active model choices').get_by_role('button',name=name,exact=True).click()
  def remove(card,name,cancel=False):
   card.get_by_role('button',name='Remove '+name).click()
   card.get_by_role('button',name='Cancel' if cancel else 'Remove model',exact=True).click()
  page.get_by_role('button',name='Open settings').click()
  expect(page.get_by_text('On-device AI',exact=True)).to_be_visible()
  shot('settings-360')
  assert page.locator('.app-shell').evaluate('(el)=>el.classList.contains("color-mode")')==(os.environ.get('MYPRO_COLOR_MODE','1')=='1')
  assert page.locator('.settings-account-card').bounding_box()['y']>page.locator('.settings-card').first.bounding_box()['y']+page.locator('.settings-card').first.bounding_box()['height']
  page.get_by_role('button',name='On-device AI').click()
  expect(hero.get_by_role('heading',name='Gemma 4 E2B IT',exact=True)).to_be_visible()
  page.get_by_role('button',name='On-device',exact=True).click()
  page.locator('.view-scroll').evaluate('(el)=>el.scrollTop=0')
  shot('ai-models-360')
  assert page.locator('.local-model-row').count()==len(catalog)==5
  assert page.locator('.motion-settings select').count()==0
  assert page.locator('.mypro-segment i').first.evaluate('(el)=>getComputedStyle(el).transitionProperty')=='transform' if os.environ.get('MYPRO_MOTION')=='no-preference' else True
  light=page.get_by_role('region',name='Qwen3 0.6B INT4',exact=True)
  heavy=page.get_by_role('region',name='Gemma 4 E4B IT',exact=True)
  middle=page.get_by_role('region',name='Qwen 2.5 1.5B Instruct',exact=True)
  assert light.get_by_role('button',name='Download').is_enabled()
  assert heavy.get_by_role('button',name='Download').is_disabled()
  page.evaluate('window.forceFree=100000000')
  page.get_by_role('button',name='Refresh models').click()
  expect(middle.get_by_role('button',name='Download')).to_be_disabled()
  page.evaluate('window.forceFree=null')
  page.get_by_role('button',name='Refresh models').click()
  expect(light.get_by_role('button',name='Download')).to_be_enabled()
  light.get_by_role('button',name='Download').click()
  expect(light.get_by_role('progressbar')).to_have_attribute('aria-valuenow','25')
  light.get_by_role('button',name='Pause',exact=True).click()
  expect(light.get_by_role('button',name='Resume / verify')).to_be_enabled(timeout=10000)
  expect(light.get_by_role('progressbar')).to_have_attribute('aria-valuenow','25')
  shot('model-paused-360')
  if os.environ.get('MYPRO_RESTART')=='1':
   c.close()
   c,page=launch()
   page.goto(BASE+'/#library',wait_until='domcontentloaded')
   hero=page.locator('.ai-active-hero')
   light=page.get_by_role('region',name='Qwen3 0.6B INT4',exact=True)
   heavy=page.get_by_role('region',name='Gemma 4 E4B IT',exact=True)
   middle=page.get_by_role('region',name='Qwen 2.5 1.5B Instruct',exact=True)
  else:
   page.reload(wait_until='domcontentloaded')
  page.get_by_role('button',name='Open settings').wait_for(timeout=20000)
  if not hero.is_visible():
   page.get_by_role('button',name='Open settings').click()
   if not hero.is_visible():page.get_by_role('button',name='On-device AI').click()
  expect(light.get_by_role('progressbar')).to_have_attribute('aria-valuenow','25')
  expect(light.get_by_role('button',name='Resume / verify')).to_be_enabled()
  print('PASS paused transfer retained after '+('browser process restart' if os.environ.get('MYPRO_RESTART')=='1' else 'full page reload'),flush=True)
  light.get_by_role('button',name='Resume / verify').click()
  expect(light.get_by_role('button',name='Use model')).to_be_enabled(timeout=10000)
  light.get_by_role('button',name='Use model').click()
  active('qwen3-06b-int4')
  hero.get_by_role('button',name='Test model').click()
  expect(hero.get_by_text('On-device test complete · GPU')).to_be_visible(timeout=10000)
  choose('Gemma 4 E2B IT')
  active('gemma-4-e2b')
  choose('Qwen3 0.6B INT4')
  active('qwen3-06b-int4')
  page.get_by_role('button',name='On this device').click()
  expect(page.locator('.local-model-row')).to_have_count(2)
  shot('models-installed-360')
  page.reload(wait_until='domcontentloaded')
  page.get_by_role('button',name='Open settings').wait_for(timeout=20000)
  if not hero.is_visible():
   page.get_by_role('button',name='Open settings').click()
   if not hero.is_visible():page.get_by_role('button',name='On-device AI').click()
  active('qwen3-06b-int4')
  e2b=page.get_by_role('region',name='Gemma 4 E2B IT',exact=True)
  remove(e2b,'Gemma 4 E2B IT',True)
  expect(e2b.get_by_role('button',name='Use model')).to_be_enabled()
  remove(e2b,'Gemma 4 E2B IT')
  expect(e2b.get_by_role('button',name='Download')).to_be_enabled()
  active('qwen3-06b-int4')
  page.get_by_role('button',name='All models').click()
  light.scroll_into_view_if_needed();shot('catalog-light-models-360')
  heavy.scroll_into_view_if_needed();shot('catalog-large-models-360')
  page.evaluate('window.forceRAM=12;window.fastFixture=true')
  page.get_by_role('button',name='Refresh models').click()
  expect(heavy.get_by_role('button',name='Download')).to_be_enabled()
  for model in catalog:
   if model['id']=='qwen3-06b-int4':continue
   card=page.get_by_role('region',name=model['name'],exact=True)
   card.get_by_role('button',name='Download',exact=True).click()
   expect(card.get_by_role('button',name='Use model')).to_be_enabled(timeout=10000)
   card.get_by_role('button',name='Use model').click()
   active(model['id'])
   hero.get_by_role('button',name='Test model').click()
   expect(hero.get_by_text('On-device test complete · GPU')).to_be_visible(timeout=10000)
   choose('Qwen3 0.6B INT4')
   remove(card,model['name'])
   expect(card.get_by_role('button',name='Download')).to_be_enabled()
   print('PASS model lifecycle fixture:',model['name'],flush=True)
  hero.get_by_role('button',name='Test model').click()
  hero.get_by_role('button',name='Stop test').click()
  expect(hero.get_by_text('Test stopped',exact=True)).to_be_visible()
  print('PASS all five catalog models, RAM and storage gating, download progress, pause/resume, selection, test, quick switch, reload selection, cancel/confirm deletion (native fixture)')
  page.locator('.settings-back-btn').click()
  page.get_by_role('button',name='Storage & sync').click()
  expect(page.get_by_text('1 MB · On this device',exact=True)).to_be_visible()
  expect(page.get_by_text('2.1 MB · On this device',exact=True)).to_be_visible()
  expect(page.locator('.storage-total span[aria-label]')).to_have_attribute('aria-label',re.compile(r'^[3-9][0-9]{2}(?:\.\d)? MB|^[1-9]\d*\.?(?:\d)? GB$'))
  page.locator('.view-scroll').evaluate('(el)=>el.scrollTop=0')
  shot('storage-360')
  assert page.evaluate('''()=>{const rows=[...document.querySelectorAll('.storage-breakdown dd')];const mb=x=>parseFloat(x)*(x.includes('GB')?1000:x.includes('KB')?.001:1);return Math.abs(mb(document.querySelector('.storage-total span').textContent)-rows.reduce((n,r)=>n+mb(r.textContent),0))<1}'''), 'storage total must include native models'
  page.locator('.compact-book').last.scroll_into_view_if_needed();shot('storage-books-360')
  page.evaluate('document.documentElement.style.fontSize="125%"')
  shot('storage-large-text-360')
  page.evaluate('document.documentElement.style.fontSize=""')
  page.locator('.settings-back-btn').click()
  page.goto(BASE+'/#library',wait_until='domcontentloaded')
  row=page.locator('article').filter(has_text=titles[0]).first
  c.set_offline(True)
  row.get_by_role('button',name='Continue').click()
  try:page.locator('.sheet-body-text').first.wait_for(timeout=15000)
  except Exception:
   print(page.locator('body').inner_text()[:3000]);page.screenshot(path='/tmp/mypro-ai-failure.png');raise
  c.set_offline(True)
  page.wait_for_timeout(1000)
  print('Selection:',page.evaluate('''()=>{const p=document.querySelector('.reader-main-canvas .sheet-body-text[data-para]');const r=document.createRange();r.selectNodeContents(p);const s=window.getSelection();s.removeAllRanges();s.addRange(r);document.dispatchEvent(new Event('selectionchange'));return s.toString()}'''))
  try:page.locator('.selection-toolbar button[title="Ask AI about this passage"]').click(timeout=7000)
  except Exception:
   print(page.locator('body').inner_text()[-2000:]);page.screenshot(path='/tmp/mypro-ai-failure.png');raise
  shot('reader-ai-initial-360')
  assert page.locator('.reader-ask select').count()==0
  if os.environ.get('MYPRO_READER_EXPERIENCE'):assert page.locator('.mypro-dark-reader.experience-'+os.environ['MYPRO_READER_EXPERIENCE']).count()>0
  page.get_by_role('button',name='Explain',exact=True).click()
  expect(page.locator('.reader-ask-kicker')).to_contain_text('On-device')
  expect(page.get_by_text('The passage invites you to pay attention to what matters.',exact=True)).to_be_visible(timeout=10000)
  assert page.evaluate('window.calls.some(m=>m.action==="infer"&&m.task==="reader"&&m.readerAction==="explain")')
  shot('reader-ai-half-360')
  assert page.locator('.reader-ask-answer').bounding_box()['y']<page.locator('.reader-ask-input').bounding_box()['y']
  page.get_by_role('button',name='Expand AI sheet').click();shot('reader-ai-full-360')
  expect(page.get_by_role('button',name='History (1)')).to_be_visible()
  print('PASS 360px Settings, native fixture model status, real per-PDF size, large root font, offline reader routing, streamed fixture chunks, saved history, half/full sheet')
  page.get_by_role('button',name='Close',exact=True).click()
  page.go_back(wait_until='domcontentloaded')
  page.goto(BASE+'/#habits',wait_until='domcontentloaded')
  page.get_by_role('button',name='Fixture Habit. Open').click()
  expect(page.get_by_text('Coach · On-device',exact=True)).to_be_visible()
  expect(page.get_by_text('Take one small step today.',exact=True)).to_be_visible(timeout=10000)
  assert page.evaluate('window.calls.some(m=>m.action==="infer"&&m.task==="habit")')
  assert not cloud_requests,cloud_requests
  print('PASS offline Habit coaching and Reader Explain use native fixture, no cloud prompts')
  page.go_back(wait_until='domcontentloaded')
  page.goto(BASE+'/#library',wait_until='domcontentloaded')
  page.get_by_role('button',name='Open settings').click()
  page.get_by_role('button',name='On-device AI').click()
  active('qwen3-06b-int4')
  remove(light,'Qwen3 0.6B INT4')
  active('')
  expect(light.get_by_role('button',name='Download')).to_be_disabled()
  assert not cloud_requests,cloud_requests
  if os.environ.get('MYPRO_MOTION')=='no-preference':assert page.evaluate('window.calls.some(m=>m.type==="haptic")')
  print('PASS active model deletion while offline clears selection and prevents download',flush=True)
  c.close()
finally:server.shutdown()
