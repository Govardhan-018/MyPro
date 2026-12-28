const native = Boolean(window.ReactNativeWebView);
const samples = {
  iou: { name:'IOU', color:'#f4a6c9', glyph:'₹', title:'💸 Pay Harsha ₹500 tomorrow', body:'Ledger · Due tomorrow · Sample', privateTitle:'💸 Payment due tomorrow', privateBody:'Ledger · Open MyPro for details · Sample', hero:'₹500', sub:'Pay Harsha · Due tomorrow' },
  habit: { name:'Habit', color:'#8ed9b4', glyph:'✓', title:'🌱 Time for Typing', body:'Habit · 15 minutes · Sample', hero:'15 min', sub:'Typing · Today' },
  schedule: { name:'Scheduler', color:'#b69af5', glyph:'◷', title:'⏰ Review your notes at 5 PM', body:'Scheduler · Today · Sample', hero:'5:00 PM', sub:'Review your notes · Today' },
};
const modes = {A:['Clean','Clear title + category icon'],B:['Banner','Clean + information card'],C:['Maximum','Native accent, channels and expanded styles']};
const status = document.getElementById('status');
let waiting;
document.getElementById('runtime').textContent = native ? 'Android native shell detected. Requires the lab-enabled APK.' : 'Browser / PWA detected. Native option C requires the MyPro Android APK.';
function picture(s, banner, hide) {
  const c=document.createElement('canvas'); c.width=banner?720:128; c.height=banner?320:128;
  const x=c.getContext('2d'); x.fillStyle=s.color; x.fillRect(0,0,c.width,c.height);
  x.fillStyle='#17151c'; x.textBaseline='middle';
  if(!banner){x.font='bold 72px sans-serif';x.textAlign='center';x.fillText(s.glyph,64,64);}
  else {x.font='bold 88px sans-serif';x.fillText(hide?'Payment due':s.hero,34,133,650);x.font='32px sans-serif';x.fillText(hide?'Open MyPro for details':s.sub,34,224,650);}
  return c.toDataURL('image/png');
}
async function send(mode,key) {
  const hide=document.getElementById('private').checked&&key==='iou';const s=samples[key];
  status.textContent='Posting sample…';
  if(native){
    const request=crypto.randomUUID();clearTimeout(waiting);
    waiting=setTimeout(()=>status.textContent='No reply from the native shell. Install the lab-enabled APK; no notification confirmed.',8000);
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'notification-lab',request,mode,kind:key,hide}));
    window.labRequest=request;return;
  }
  try {
    if(!('serviceWorker' in navigator)||!('Notification' in window))throw Error('This browser does not support system notifications.');
    if(await Notification.requestPermission()!=='granted')throw Error('Notification permission not granted.');
    const reg=await navigator.serviceWorker.register('./worker.js',{scope:'./'});
    const worker=reg.installing||reg.waiting;
    if(!reg.active&&worker)await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Lab worker activation timed out')),8000);const check=()=>{if(worker.state==='activated'){clearTimeout(timer);resolve();}else if(worker.state==='redundant'){clearTimeout(timer);reject(Error('Lab worker failed'));}};worker.addEventListener('statechange',check);check();});
    const options={body:hide?s.privateBody:s.body,tag:'mypro-design-lab-'+crypto.randomUUID(),data:{lab:true},actions:[{action:'done',title:'Done · test'}]};
    // Art is optional, including rendering/decoding failures.
    try{options.icon=picture(s,false,false);if(mode==='B')options.image=picture(s,true,hide);}catch{}
    try{await reg.showNotification(hide?s.privateTitle:s.title,options);}catch{delete options.icon;delete options.image;await reg.showNotification(hide?s.privateTitle:s.title,options);}
    status.textContent='OS accepted the sample. Check your notification shade (actual display depends on Android settings).';
  }catch(e){status.textContent=String(e.message||e);}
}
window.addEventListener('mypro-shell',e=>{const d=e.detail;if(d?.type==='notification-lab'&&d.request===window.labRequest){clearTimeout(waiting);status.textContent=d.ok?'OS accepted the sample. Check your notification shade.':d.error||'Sample failed.';}});
for(const [mode,[name,detail]] of Object.entries(modes)){
  const section=document.createElement('section');const h=document.createElement('h2');h.textContent=mode+' · '+name;section.append(h);const p=document.createElement('p');p.textContent=detail;section.append(p);const grid=document.createElement('div');grid.className='samples';
  for(const [key,s] of Object.entries(samples)){const b=document.createElement('button');b.disabled=mode==='C'&&!native;b.innerHTML='<span class="dot"></span><span></span><span class="arrow">Send ↗</span>';b.firstElementChild.style.setProperty('--tint',s.color);b.firstElementChild.textContent=s.glyph;b.children[1].textContent=s.name;b.onclick=()=>void send(mode,key);grid.append(b);}section.append(grid);document.getElementById('options').append(section);
}
