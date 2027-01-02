// A stateful bridge double for browser integration, not a model runtime.
window.__MYPRO_SHELL__='1.8'; window.calls=[]; window.forceFree=null; window.forceRAM=null; window.fastFixture=false;
window.fixtureState=JSON.parse(localStorage.getItem("fixture.native")||'null')||{selected:"gemma-4-e2b",files:{"gemma-4-e2b":catalog.find(m=>m.id==="gemma-4-e2b").bytes}};
const save=()=>localStorage.setItem("fixture.native",JSON.stringify(window.fixtureState));
let active=null,timers=[];
const event=(id,kind,data,error)=>window.dispatchEvent(new CustomEvent("mypro-shell",{detail:{type:"local-ai-event",id,kind,data,error}}));
const status=()=>{
  const f=window.fixtureState,stored=Object.values(f.files).reduce((a,b)=>a+b,0);
  return {selected:f.selected,freeBytes:window.forceFree??(28600000000-stored),totalBytes:128000000000,modelStorageBytes:stored,deviceRamBytes:(window.forceRAM??7.5)*2**30,canDownload:navigator.onLine,busy:!!active,backend:"",models:catalog.map(m=>{
    const received=f.files[m.id]||0,installed=received===m.bytes;
    return {...m,version:m.revision,installed,supported:m.minimumRamGiB<=(window.forceRAM??7.5),state:active?.model===m.id?(active.task?"loading":"downloading"):installed?(m.id===f.selected?"active":"ready"):received?"paused":"not downloaded",received,storedBytes:received,hasFiles:received>0};
  })};
};
window.ReactNativeWebView={postMessage(raw){
  const m=JSON.parse(raw);window.calls.push(m);if(m.type!=="local-ai")return;
  const emit=(kind,data,error)=>event(m.id,kind,data,error);
  const f=window.fixtureState,model=catalog.find(x=>x.id===m.model);
  if(m.action==="status"){setTimeout(()=>emit("result",status()),15);return;}
  if(m.action==="pause"||m.action==="cancel"){
    if(active&&(active.model===m.model||active.id===m.target)){timers.forEach(clearTimeout);event(active.id,"error",{},"Canceled.");active=null;save();}
    setTimeout(()=>emit("result",status()),15);return;
  }
  if(active){emit("error",{},"Busy");return;}
  if(m.action==="select"){if(!model||f.files[model.id]!==model.bytes){emit("error",{},"Not ready");return;}f.selected=model.id;save();setTimeout(()=>emit("result",status()),30);return;}
  if(m.action==="remove"){delete f.files[model.id];if(f.selected===model.id)f.selected="";save();setTimeout(()=>emit("result",status()),30);return;}
  if(m.action==="download"){
    if(!navigator.onLine||!model||!status().models.find(x=>x.id===model.id).supported){emit("error",{},"Unavailable");return;}
    active={id:m.id,model:m.model};
    const progress=part=>{f.files[model.id]=Math.max(f.files[model.id]||0,Math.floor(part*model.bytes));save();emit("progress",{received:f.files[model.id],total:model.bytes,speed:20000000});};
    const t=window.fastFixture?0.15:1;
    timers=[setTimeout(()=>progress(.25),200*t),setTimeout(()=>progress(.75),1800*t),setTimeout(()=>{f.files[model.id]=model.bytes;save();emit("phase",{state:"verifying"});},2600*t),setTimeout(()=>{active=null;emit("result",{});},2900*t)];return;
  }
  if(m.action==="infer"){
    const chosen=catalog.find(x=>x.id===f.selected);
    if(!chosen||f.files[chosen.id]!==chosen.bytes){emit("error",{},"Select a model");return;}
    active={id:m.id,model:chosen.id,task:m.task};
    const text=m.task==="habit"?"Take one small step today.":m.input.includes("triangle")?"A triangle has three sides.":"The passage invites you to pay attention to what matters.";
    timers=[setTimeout(()=>emit("phase",{state:"active",backend:"GPU"}),50),setTimeout(()=>emit("chunk",{text:text.slice(0,18)}),250),setTimeout(()=>emit("chunk",{text:text.slice(18)}),650),setTimeout(()=>{active=null;emit("result",{text,model:chosen.name,version:chosen.revision,backend:"GPU"});},1000)];
  }
}};
