import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, Download, Trash2, Check, Cpu, Square, Pause, Play, WifiOff, AlertCircle, CircleCheck, RefreshCw, HardDrive } from 'lucide-react';
import { localAiRequest, type LocalAiStatus, type LocalAiResult, type LocalModel } from '../../lib/localAi';
import { inShell, shellVersion, shellHaptic } from '../../lib/shell';
import { getAiMode, setAiMode, type AiMode } from '../../lib/aiRouting';

import { Segment, ChoiceList, CountBytes, bytesLabel as size, tapFeedback } from './MotionControls';
type ModelAction='download'|'select'|'remove'|'infer';
export function LocalAiModels({onBack}:{onBack?:()=>void}){
  const reduceMotion=useReducedMotion();
  const [status,setStatus]=useState<LocalAiStatus>();
  const [error,setError]=useState('');
  const [statusError,setStatusError]=useState('');
  const [operation,setOperation]=useState('');
  const [progress,setProgress]=useState<{received:number;total:number;speed?:number}>();
  const [phase,setPhase]=useState('');
  const [test,setTest]=useState<{id:string;text:string;backend?:string;complete?:boolean;stopped?:boolean}>();
  const [mode,setMode]=useState<AiMode>(getAiMode);
  const [filter,setFilter]=useState<'all'|'downloaded'>('all');
  const [pausing,setPausing]=useState(false);
  const [confirmRemove,setConfirmRemove]=useState<string|null>(null);
  const [readyNotice,setReadyNotice]=useState('');
  const current=useRef<(()=>void)|null>(null);
  const mounted=useRef(false);
  const refreshing=useRef(false);
  const pauseRequested=useRef(false);
  const [checking,setChecking]=useState(false);
  const refresh=async()=>{
    if(refreshing.current)return;
    refreshing.current=true;
    const req=localAiRequest<LocalAiStatus>('status');
    if(mounted.current)setChecking(true);
    try{const next=await req.promise;if(mounted.current){setStatus(next);setStatusError('');}}
    catch(e){if(mounted.current)setStatusError((e as Error).message);}
    finally{refreshing.current=false;if(mounted.current)setChecking(false);}
  };
  useEffect(()=>{
    mounted.current=true;
    if(inShell)void refresh();
    // Observe downloads across navigation, including native pause/resume state.
    const timer=setInterval(()=>{if(inShell)void refresh();},2500);
    return()=>{mounted.current=false;clearInterval(timer);};
  },[]);
  const run=async(action:ModelAction,model:LocalModel)=>{
    if(current.current||operation||status?.busy)return;
    if(action==='remove'&&confirmRemove!==model.id){setConfirmRemove(model.id);return;}
    setConfirmRemove(null);setReadyNotice('');
    pauseRequested.current=false;
    setOperation(action+':'+model.id);setError('');setTest(action==='infer'?{id:model.id,text:''}:undefined);
    setPhase(action==='infer'?'Loading model…':'');setProgress(undefined);
    const req=localAiRequest<LocalAiResult|LocalAiStatus>(action,action==='infer'?{task:'reader',input:'Selected passage: A triangle has three sides.',readerAction:'explain'}:{model:model.id},(kind,data)=>{
      if(!mounted.current)return;
      if(kind==='progress')setProgress(data as {received:number;total:number;speed?:number});
      if(kind==='phase')setPhase((data as {state:string;backend?:string}).state);
      if(kind==='chunk')setTest(t=>({id:model.id,text:(t?.text??'')+(data as {text:string}).text}));
    });
    current.current=req.cancel;
    try{
      const result=await req.promise;
      if(mounted.current){
        if(action==='infer'&&'text' in result)setTest({id:model.id,text:result.text,backend:result.backend,complete:true});
        else if('models' in result)setStatus(result);
        if(action==='download'){setReadyNotice(model.name+' is ready');shellHaptic('success');}
      }
    }
    catch(e){if(mounted.current&&!pauseRequested.current)setError((e as Error).message);}
    finally{current.current=null;if(mounted.current){setOperation('');setPhase('');setPausing(false);await refresh();}}
  };
  const pause=async(model:LocalModel)=>{
    if(pausing)return;
    setPausing(true);pauseRequested.current=true;setError('');
    // 1.7 introduced the native pause action; older shells use command cancel.
    if(Number(shellVersion)<1.7){current.current?.();setPausing(false);return;}
    try{await localAiRequest<LocalAiStatus>('pause',{model:model.id}).promise;}
    catch(e){pauseRequested.current=false;setError((e as Error).message);}
    finally{if(mounted.current){setPausing(false);await refresh();}}
  };
  const autoResume=useRef<string|null>(null);
  useEffect(()=>{
    // Never auto-restart after the user paused. Only native resume intent survives interruption.
    const model=status?.models.find(m=>m.resumeRequested&&!m.installed&&m.state!=='failed'&&m.supported);
    if(!status?.canDownload||status.busy||!model||operation||pausing||pauseRequested.current||autoResume.current===model.id)return;
    autoResume.current=model.id;void run('download',model);
  },[status,operation,pausing]);
  useEffect(()=>{if(status?.canDownload===false)autoResume.current=null;},[status?.canDownload]);

  const installed=status?.models.filter(m=>m.installed)??[];
  const selected=installed.find(m=>m.id===status?.selected);
  const stored=status?.modelStorageBytes??status?.models.reduce((n,m)=>n+(m.storedBytes??(m.installed?m.bytes:m.received??0)),0)??0;
  const unlisted=Math.max(0,stored-(status?.models.reduce((n,m)=>n+(m.storedBytes??(m.installed?m.bytes:m.received??0)),0)??0));
  const models=[...(status?.models??[])].filter(m=>filter==='all'||m.installed||m.hasFiles||(m.received??0)>0).sort((a,b)=>a.bytes-b.bytes);
  const busy=!!operation||!!status?.busy;
  const modeOptions=[{value:'auto' as const,label:'Auto'},{value:'device' as const,label:'On-device'},{value:'cloud' as const,label:'Cloud'}];
  const testing=selected&&operation==='infer:'+selected.id;
  const stopTest=()=>{pauseRequested.current=true;current.current?.();setTest(t=>t?{...t,stopped:true}:t);};
  return <div className="page-content foundation-view local-ai-page motion-settings" onClickCapture={tapFeedback}>
    <header className="page-heading"><div>{onBack&&<button className="settings-back-btn" onClick={onBack}><ArrowLeft size={18}/> Settings</button>}<h1>On-device AI</h1><p>Choose how Reader and Habit coaching answer.</p></div></header>
    <section className="ai-section motion-reveal"><h2>Answer mode</h2><Segment label="AI mode" value={mode} options={modeOptions} onChange={m=>{setMode(m);setAiMode(m);}}/><p className="muted">{mode==='auto'?'Cloud online, your downloaded model offline.':mode==='device'?'Your prompts stay on this device.':'Answers require an internet connection.'}</p></section>
    {!inShell||Number(shellVersion)<1.4?<div className="ai-empty"><Cpu size={24}/><strong>Download models in the Android app</strong><p>Cloud answers are still available here.</p></div>:<>
      {!status&&!statusError&&<div className="ai-empty" role="status"><span className="thinking-dots"><i/><i/><i/></span> Checking your models…</div>}
      {status&&<>
        <section className="ai-active-hero motion-reveal" data-model-id={selected?.id??""}>
          <div className="ai-hero-top"><span className="section-kicker">ACTIVE MODEL</span><span className="ai-status"><i className={selected?'ready':''}/>{selected?'Selected':'Not selected'}</span></div>
          <div className="ai-hero-name"><div className="ai-hero-icon"><Cpu size={24}/></div><div><h2>{selected?.name??'Choose your model'}</h2><p>{selected?(status.backend?'Running on '+status.backend:'Ready to load when you ask'):'Download a model below to use AI offline.'}</p></div></div>
          {selected&&<div className="ai-hero-actions"><button className="primary-button" disabled={!testing&&(busy||!selected.supported)} onClick={()=>testing?stopTest():void run('infer',selected)}>{testing?<Square size={16}/>:<Play size={16}/>} {testing?'Stop test':'Test model'}</button>{installed.length>1&&<ChoiceList label="Active model" value={selected.id} options={installed.map(m=>({value:m.id,label:m.name,disabled:!m.supported}))} disabled={busy} onChange={id=>{const model=installed.find(m=>m.id===id);if(model)void run('select',model);}}/>}</div>}
          {!selected&&installed.length>0&&<ChoiceList label="Active model" value="" options={installed.map(m=>({value:m.id,label:m.name,disabled:!m.supported}))} disabled={busy} onChange={id=>{const model=installed.find(m=>m.id===id);if(model)void run('select',model);}}/>}
          {test&&<div className="model-test-result" aria-live="polite"><small>{test.complete?<><CircleCheck size={15}/> On-device test complete · {test.backend}</>:test.stopped?'Test stopped':phase||'Testing…'}</small>{test.text&&<p>{test.text}</p>}</div>}
          <dl className="ai-hero-stats"><div><dt>Model storage</dt><dd><CountBytes value={stored}/></dd></div><div><dt>Free space</dt><dd><CountBytes value={status.freeBytes}/></dd></div>{status.deviceRamBytes!==undefined&&<div><dt>RAM</dt><dd>{size(status.deviceRamBytes)}</dd></div>}</dl>
          {unlisted>0&&<small>{size(unlisted)} in older model files is still stored.</small>}
          <small>Downloads keep 1.07 GB free for your other data.</small>
          {Number(shellVersion)<1.8&&<small>Update your Android app to see the full model list.</small>}
        </section>
        <div className="storage-list-head ai-catalog-head"><h2>Models <span>{status.models.length}</span></h2><small>{installed.length} downloaded</small></div>
        <Segment label="Filter models" value={filter} options={[{value:'all',label:'All models'},{value:'downloaded',label:'On this device'}]} onChange={setFilter}/>
        {readyNotice&&<div className="ai-ready-notice" role="status"><CircleCheck size={19}/>{readyNotice}</div>}
      </>}
      <div className="ai-model-list">{models.map((m,index)=>{
        const working=operation==='download:'+m.id;
        const testing=operation==='infer:'+m.id;
        const received=Math.min(m.bytes,working?progress?.received??m.received??0:m.received??(m.installed?m.bytes:0));
        const percent=Math.min(100,100*received/m.bytes);
        const state=working?(phase==='verifying'?'verifying':'downloading'):testing?'loading':m.state??(m.installed?(status?.selected===m.id?'active':'ready'):'not downloaded');
        const isSelected=selected?.id===m.id;
        const transferring=state==='downloading'||state==='verifying';
        const needsWifi=status?.canDownload===false&&received<m.bytes;
        const needsSpace=(status?.freeBytes??0)<Math.max(0,m.bytes-received)+1024*1024*1024&&received<m.bytes;
        return <section className={`local-model-row motion-reveal ${isSelected?'model-selected':''} ${!m.supported?'model-unsupported':''}`} style={{animationDelay:Math.min(index*25,100)+'ms'}} key={m.id} aria-label={m.name}>
          {isSelected&&<motion.span aria-hidden="true" className="model-selection-marker" layoutId={reduceMotion?undefined:"active-ai-model"} transition={{type:"spring",stiffness:380,damping:34}}/>}
          <div className="model-row-heading"><div><h2>{m.name}</h2><div className="model-chips"><span>{size(m.bytes)}</span>{m.recommendedRamGB&&<span>{m.recommendedRamGB} GB RAM</span>}<span>{m.license??'License unavailable'}</span></div></div><span className="model-state">{isSelected?<><Check size={15}/> Selected</>:!m.supported?'Unavailable':state}</span></div>
          {m.description&&<p className="model-description">{m.description}</p>}
          {m.experimental&&<small>Experimental · test before relying on it.</small>}
          {!m.supported&&<small className="model-reason"><AlertCircle size={15}/> Needs more RAM or a supported processor.</small>}
          {(received>0||working)&&!m.installed&&<div className="download-detail"><div className="download-label"><strong>{Math.round(percent)}%</strong><small>{size(received)} / {size(m.bytes)}</small></div><div className="model-progress" role="progressbar" aria-label={m.name+' download'} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}><i style={{transform:`scaleX(${percent/100})`}}/></div>{working&&progress?.speed? <small>{size(progress.speed)}/s · ~{Math.ceil((m.bytes-received)/progress.speed/60)} min left</small>:null}</div>}
          {!m.installed&&!transferring&&(needsWifi||needsSpace)&&m.supported&&<small className="model-reason">{needsSpace?<HardDrive size={15}/>:<WifiOff size={15}/>} {needsSpace?'Free up space before downloading.':'Connect to unmetered Wi-Fi to download.'}</small>}
          <div className="model-actions">
            {(working||transferring)?<button className="primary-button" disabled={pausing} onClick={()=>void pause(m)}><Pause size={16}/> {pausing?'Pausing…':'Pause'}</button>:!m.installed?<button className="primary-button" disabled={busy||!m.supported||needsWifi||needsSpace} onClick={()=>void run('download',m)}>{received>0?<Play size={16}/>:<Download size={16}/>} {received>0?'Resume / verify':'Download'}</button>:isSelected?<span className="model-selected-label"><Check size={16}/> Active model</span>:<button className="primary-button" disabled={busy||!m.supported} onClick={()=>void run('select',m)}>Use model</button>}
            {(m.installed||m.hasFiles||received>0||(m.storedBytes??0)>0)&&!working&&<button className="model-remove" disabled={busy} onClick={()=>setConfirmRemove(m.id)} aria-label={'Remove '+m.name}><Trash2 size={16}/> Remove</button>}
          </div>
          {confirmRemove===m.id&&<div className="model-confirm" role="group" aria-label={'Confirm removal of '+m.name}><p>Remove {m.name} and free {size(m.storedBytes??received)}? Your books and notes stay safe.</p><div><button onClick={()=>setConfirmRemove(null)}>Cancel</button><button disabled={busy} onClick={()=>void run('remove',m)}>Remove model</button></div></div>}
        </section>;
      })}</div>
      {status&&!models.length&&<div className="ai-empty"><Download size={24}/><strong>No downloaded models</strong><button onClick={()=>setFilter('all')}>Browse all models</button></div>}
      {statusError&&<p className="ai-error" role="alert">{statusError}</p>}{error&&<p className="ai-error" role="alert">{error}</p>}
      <button className="settings-inline-action ai-refresh" disabled={checking} onClick={()=>void refresh()}><RefreshCw size={16}/> {checking?'Checking…':'Refresh models'}</button>
    </>}
  </div>;
}
