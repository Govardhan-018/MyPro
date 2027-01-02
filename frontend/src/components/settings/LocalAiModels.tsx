import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Download, Trash2, Check, Cpu, Square } from 'lucide-react';
import { localAiRequest, type LocalAiStatus, type LocalAiResult, type LocalModel } from '../../lib/localAi';
import { inShell, shellVersion } from '../../lib/shell';
import { getAiMode, setAiMode, type AiMode } from '../../lib/aiRouting';

const gb=(n:number)=>(n/1e9).toFixed(2)+' GB';
const mb=(n:number)=>(n/1e6).toFixed(1)+' MB';
const size=(n:number)=>n<1e9?Math.round(n/1e6)+' MB':gb(n);
type ModelAction='download'|'select'|'remove'|'infer';
export function LocalAiModels({onBack}:{onBack?:()=>void}){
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
    if(action==='remove'&&!window.confirm(`Remove ${model.name} (${size(model.storedBytes??model.received??model.bytes)}) from this device?${status?.selected===model.id?' This will deselect the model.':''} Books, notes and other models stay unchanged.`))return;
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
  return <div className="page-content foundation-view local-ai-page">
    <header className="page-heading"><div>{onBack&&<button className="settings-back-btn" onClick={onBack}><ArrowLeft size={18}/> Settings</button>}<h1>On-device AI</h1><p>Choose where Reader and Habit coaching answers run.</p></div></header>
    <section className="storage-summary"><h2>Answer mode</h2><div className="ai-mode-options" role="group" aria-label="AI mode">{(['auto','device','cloud'] as const).map(m=><button key={m} className={mode===m?'active':''} aria-pressed={mode===m} onClick={()=>{setMode(m);setAiMode(m);}}>{m==='auto'?'Auto':m==='device'?'On-device':'Cloud'}</button>)}</div><p className="muted">{mode==='auto'?'Uses cloud online and an available local model offline.':mode==='device'?'Prompts never leave this device.':'Cloud requires an internet connection.'}</p></section>
    {!inShell||Number(shellVersion)<1.4?<p className="muted">Model downloads require the current Android app.</p>:<>
      {status&&<>
        <section className="storage-summary ai-device-summary">
          <div className="storage-list-head"><h2>Active model</h2><small>{installed.length} downloaded</small></div>
          <select aria-label="Active model" value={selected?.id??''} disabled={busy||!installed.some(m=>m.supported)} onChange={e=>{const m=installed.find(x=>x.id===e.target.value);if(m)void run('select',m);}}>
            <option value="" disabled>{installed.length?'Choose a downloaded model':'No model downloaded'}</option>
            {installed.map(m=><option key={m.id} value={m.id} disabled={!m.supported}>{m.name}</option>)}
          </select>
          {selected&&<small><Cpu size={14} aria-hidden="true"/> {status.backend?status.backend+' backend':'Backend selected when loaded'}</small>}
          <div className="storage-breakdown"><div><dt>Model storage</dt><dd>{size(stored)}</dd></div><div><dt>Free device space</dt><dd>{gb(status.freeBytes)}</dd></div>
          {status.deviceRamBytes!==undefined&&<div><dt>Detected device RAM</dt><dd>{(status.deviceRamBytes/2**30).toFixed(1)} GiB</dd></div>}</div>
          <small>Downloads leave 1 GiB free for other app data. RAM needs vary by device.</small>
          {unlisted>0&&<small>{size(unlisted)} in older model files is retained on this device.</small>}
          {Number(shellVersion)<1.8&&<small>Install the updated Android APK for the expanded model catalog.</small>}
        </section>
        <div className="storage-list-head"><h2>Models ({status.models.length})</h2><small>Smallest first</small></div>
        <div className="ai-model-filter" role="group" aria-label="Filter models"><button aria-pressed={filter==='all'} onClick={()=>setFilter('all')}>All models</button><button aria-pressed={filter==='downloaded'} onClick={()=>setFilter('downloaded')}>On this device</button></div>
      </>}
      {models.map(m=>{
        const working=operation==='download:'+m.id;
        const testing=operation==='infer:'+m.id;
        const received=Math.min(m.bytes,working?progress?.received??m.received??0:m.received??(m.installed?m.bytes:0));
        const percent=Math.min(100,100*received/m.bytes);
        const state=working?(phase==='verifying'?'verifying':'downloading'):testing?'loading':m.state??(m.installed?(status?.selected===m.id?'active':'ready'):'not downloaded');
        const isSelected=selected?.id===m.id;
        const transferring=state==='downloading'||state==='verifying';
        const needsWifi=status?.canDownload===false&&received<m.bytes;
        const needsSpace=(status?.freeBytes??0)<Math.max(0,m.bytes-received)+1024*1024*1024&&received<m.bytes;
        return <section className="local-model-row" key={m.id} aria-label={m.name}>
          <div className="storage-list-head"><h2>{m.name}</h2><span className="model-state">{isSelected&&!testing&&state==='active'?'Selected':state}</span></div>
          {m.description&&<p className="model-description">{m.description}</p>}
          <p className="muted">{size(m.bytes)} · {m.license??'License unavailable'}{m.recommendedRamGB? ` · ${m.recommendedRamGB} GB RAM suggested`:''}</p>
          {m.experimental&&<small>Experimental; test the model on your phone before relying on it.</small>}
          {!m.supported&&<small>Insufficient device RAM or unsupported CPU. Choose a lighter model.</small>}
          {(received>0||working)&&!m.installed&&<><div className="model-progress" role="progressbar" aria-label={m.name+' download'} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}><i style={{width:percent+'%'}}/></div><small>{mb(received)} / {mb(m.bytes)} · {Math.round(percent)}%{working&&progress?.speed? ` · ${mb(progress.speed)}/s · ~${Math.ceil((m.bytes-received)/progress.speed/60)} min left`:''}</small></>}
          {!m.installed&&!transferring&&(needsWifi||needsSpace)&&<small>{needsSpace?'Free up space before downloading (1 GiB reserved).':'Connect to unmetered Wi-Fi to download or resume.'}</small>}
          <div className="model-actions">
            {(working||transferring)?<button className="primary-button" disabled={pausing} onClick={()=>void pause(m)}>{pausing?'Pausing…':'Pause'}</button>:testing?<button className="primary-button" onClick={()=>{pauseRequested.current=true;current.current?.();setTest(t=>t?{...t,stopped:true}:t);}}><Square size={16}/> Stop test</button>:!m.installed?<button className="primary-button" disabled={busy||!m.supported||needsWifi||needsSpace} onClick={()=>void run('download',m)}><Download size={16}/> {received>0?'Resume / verify':'Download'}</button>:isSelected?<button className="primary-button" disabled={busy||!m.supported} onClick={()=>void run('infer',m)}><Check size={16}/> Test model</button>:<button className="primary-button" disabled={busy||!m.supported} onClick={()=>void run('select',m)}>Use model</button>}
            {(m.installed||m.hasFiles||received>0||(m.storedBytes??0)>0)&&!working&&<button className="settings-inline-action" disabled={busy} onClick={()=>void run('remove',m)} aria-label={'Remove '+m.name}><Trash2 size={16}/> Remove</button>}
          </div>
          {test?.id===m.id&&<div className="model-test-result" aria-live="polite"><small>{test.complete?`On-device test complete${test.backend?' · '+test.backend:''}`:(test.stopped?'Test stopped':phase||'Testing…')}</small>{test.text&&<p>{test.text}</p>}</div>}
        </section>;
      })}
      {status&&!models.length&&<p className="muted">No downloaded or partial models.</p>}
      {statusError&&<p role="alert">{statusError}</p>}{error&&<p role="alert">{error}</p>}
      <button className="settings-inline-action" disabled={checking} onClick={()=>void refresh()}>{checking?'Checking…':'Refresh models'}</button>
    </>}
  </div>;
}
