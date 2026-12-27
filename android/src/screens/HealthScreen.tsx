/** Legacy native shell uses the same episode API as the default WebView.
 * A record is an episode, not an individual snapshot; all corrections and
 * deletions follow the same transactional backend lifecycle. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { Text, TextInput } from '../components/Typography';
import type { HealthMedicationRow, HealthRecordRow, HealthSeverity, HealthTrashRow, HealthUpdateRow } from '@mypro/shared';
import { client } from '../lib/client';
import { Card, DataBanner, EmptyState, FilterChip, GhostButton, Loading, PageHeading, PrimaryButton, Sheet, useToast } from '../components/ui';
import { colors, shared, space, type } from '../theme';

const dateInZone = (zone:string) => {
  try {
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const part=(key:string)=>parts.find(p=>p.type===key)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch { return new Date().toISOString().slice(0,10); }
};
const validDate=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const days=(a:string,b:string)=>Math.max(1,Math.round((Date.parse(b)-Date.parse(a))/86400000)+1);
const dateLabel=(d:string|null|undefined)=>d||'Not recorded';
const history=(r:HealthRecordRow):HealthUpdateRow[]=>r.updates?.length?[...r.updates].sort((a,b)=>a.update_on.localeCompare(b.update_on)||a.episode_position-b.episode_position):[{...r,episode_position:1,update_on:r.started_on}];
const at=(r:HealthRecordRow,d:string)=>history(r).filter(u=>u.update_on<=d).at(-1)??history(r)[0];
const active=(m:HealthMedicationRow,d:string)=>(!m.course_status||m.course_status==='active')&&(!m.started_on||m.started_on<=d)&&(!m.ended_on||m.ended_on>=d);
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return (c==='x'?n:(n&3)|8).toString(16);}); // mutation token, not a credential
const msg=(e:unknown)=>e instanceof Error?e.message:'Could not save. Try again.';
type Draft={
 kind:'create'|'update'|'episode'|'recovery'; id?:string; updateId?:string; previousId?:string; baseId?:string; revision?:number;
 requestId:string; name:string; date:string; severity:HealthSeverity|''; visited:boolean|null; doctor:string; location:string; visit:string; notes:string;
 medicines:HealthMedicationRow[]; recoveryNote:string; first:boolean;
};
const draftFor=(kind:Draft['kind'],today:string,r?:HealthRecordRow,u?:HealthUpdateRow):Draft=>{
  const date=kind==='episode'?r?.started_on??today:kind==='recovery'?r?.ended_on??today:u?.update_on??(r?.ended_on&&r.ended_on<today?r.ended_on:today);
  const source=u??(r?at(r,date):undefined);
  return {kind,id:r?.id,updateId:u?.id,baseId:r?history(r).at(-1)?.id:undefined,revision:r?.revision,requestId:uuid(),
    name:kind==='episode'?r?.name??'':source?.name??'',date,severity:source?.severity??'',visited:source?.doctor_visited??null,doctor:source?.doctor??'',location:source?.hospital_location??'',visit:source?.consultation_on??'',
    notes:u?.notes??'',medicines:(u?source?.health_medications??[]:(source?.health_medications??[]).filter(m=>active(m,date))).map(m=>({...m})),
    recoveryNote:r?.recovery_note??'',first:u?.episode_position===1};
};
const medicineProblem=(m:HealthMedicationRow,today:string)=>{
  if(!m.name.trim())return 'Name each medicine.';
  if(m.quantity!=null&&(!Number.isInteger(m.quantity)||m.quantity<1||m.quantity>10000))return 'Enter a valid medicine quantity.';
  if((m.started_on&&(!validDate(m.started_on)||m.started_on>today))||(m.ended_on&&(!validDate(m.ended_on)||m.ended_on>today))||(m.started_on&&m.ended_on&&m.ended_on<m.started_on))return 'Check medicine dates.';
  if((m.course_status==='completed'||m.course_status==='stopped')&&!m.ended_on)return 'Choose the medicine end date.';
  return null;
};

export function HealthScreen() {
  const toast=useToast();
  const [records,setRecords]=useState<HealthRecordRow[]>([]);
  const [zone,setZone]=useState('UTC'),[now,setNow]=useState(()=>dateInZone('UTC'));
  const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[error,setError]=useState('');
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('All');
  const [selected,setSelected]=useState<string|null>(null),[draft,setDraft]=useState<Draft|null>(null);
  const [trash,setTrash]=useState<HealthTrashRow[]|null>(null),[options,setOptions]=useState<string|null>(null);
  const [busy,setBusy]=useState(false),[formError,setFormError]=useState('');
  const [undo,setUndo]=useState<{label:string;action:()=>Promise<unknown>}|null>(null);
  const lock=useRef(false),original=useRef('');
  const today=now,detail=records.find(r=>r.id===selected);
  const load=useCallback(async()=>{
    setError('');
    try {setRecords(await client.api.health.records());}
    catch(e){setError(msg(e));}
    finally{setLoading(false);setRefreshing(false);}
  },[]);
  useEffect(()=>{void load();void client.api.profile.get().then(p=>{if(typeof p.timezone==='string'){setZone(p.timezone);setNow(dateInZone(p.timezone));}}).catch(()=>{});},[load]);
  useEffect(()=>{const t=setInterval(()=>setNow(dateInZone(zone)),15000);return()=>clearInterval(t);},[zone]);
  const visible=useMemo(()=>{
    const q=query.trim().toLowerCase();
    return records.filter(r=>(filter==='All'||(filter==='Ongoing'?!r.ended_on:!!r.ended_on))&&(!q||[r.name,r.recovery_note,...history(r).flatMap(u=>[u.name,u.doctor,u.notes,...(u.health_medications??[]).map(m=>m.name)])].some(s=>s?.toLowerCase().includes(q))))
      .sort((a,b)=>Number(!b.ended_on)-Number(!a.ended_on)||b.started_on.localeCompare(a.started_on));
  },[records,query,filter]);
  const store=(row:HealthRecordRow)=>setRecords(list=>list.some(r=>r.id===row.id)?list.map(r=>r.id===row.id?row:r):[row,...list]);
  const open=(d:Draft)=>{original.current=JSON.stringify(d);setDraft(d);setOptions(null);setFormError('');};
  const close=()=>{
    if(lock.current)return;
    if(draft&&JSON.stringify(draft)!==original.current){
      Alert.alert('Discard unsaved changes?','Your health record has not been saved.',[{text:'Keep editing',style:'cancel'},{text:'Discard',style:'destructive',onPress:()=>setDraft(null)}]);return;
    }
    if(draft)setDraft(null);else if(trash)setTrash(null);else if(options)setOptions(null);else setSelected(null);
    setFormError('');
  };
  const run=async(action:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setFormError('');try{await action();}catch(e){setFormError(msg(e));}finally{lock.current=false;setBusy(false);}};
  const save=()=>{
    if(!draft||lock.current)return;
    const d=draft,r=records.find(e=>e.id===d.id);
    if(!validDate(d.date)||d.date>today)return setFormError('Enter a valid date no later than today (YYYY-MM-DD).');
    if(d.kind!=='recovery'&&!d.name.trim())return setFormError('Enter a name.');
    if(d.kind==='update'&&r&&(d.date<r.started_on||d.date>(r.ended_on??today)))return setFormError('Date must be within this episode.');
    if(d.kind==='recovery'&&r&&d.date<history(r).at(-1)!.update_on)return setFormError('Recovery cannot precede the latest update.');
    if(d.kind==='episode'&&r&&(d.date>(r.ended_on??today)||history(r).some(u=>u.episode_position>1&&u.update_on<d.date)))return setFormError('Start cannot follow any update or recovery.');
    if(d.visit&&(!validDate(d.visit)||d.visit>today))return setFormError('Check the doctor visit date.');
    if(d.kind==='create'||d.kind==='update'){const problem=d.medicines.map(m=>medicineProblem(m,today)).find(Boolean);if(problem)return setFormError(problem);}
    void run(async()=>{
      let row:HealthRecordRow;
      if(d.kind==='episode')row=await client.api.health.editEpisode(d.id!,{title:d.name.trim(),started_on:d.date,expected_revision:d.revision});
      else if(d.kind==='recovery'){
        row=await client.api.health.recover(d.id!,d.date,d.baseId!,d.recoveryNote.trim()||null,d.revision);
        const saved=row;setUndo({label:'Recovery saved',action:async()=>store(r?.ended_on?await client.api.health.recover(saved.id,r.ended_on,history(saved).at(-1)!.id,r.recovery_note,saved.revision):await client.api.health.reopen(saved.id,saved.revision))});
      } else {
        const body={name:d.name.trim(),severity:d.severity||null,doctor_visited:d.visited,doctor:d.doctor.trim()||null,hospital_location:d.location.trim()||null,consultation_on:d.visit||null,notes:d.notes.trim()||null,medications:d.medicines.map(m=>d.updateId?m:{...m,id:undefined})};
        if(d.kind==='create')row=await client.api.health.create({...body,started_on:d.date,previous_episode_id:d.previousId,request_id:d.requestId});
        else if(d.updateId)row=await client.api.health.update(d.id!,{...body,update_on:d.date,update_id:d.updateId,expected_update_id:d.baseId,expected_revision:d.revision});
        else row=await client.api.health.continue(d.id!,{...body,update_on:d.date,expected_update_id:d.baseId!,expected_revision:d.revision,request_id:d.requestId});
      }
      store(row);setSelected(row.id);setDraft(null);toast.show('Saved');
    });
  };
  const remove=(r:HealthRecordRow,u?:HealthUpdateRow)=>Alert.alert(u?'Delete update?':'Delete episode?','You can restore it from Recently deleted.',[{text:'Cancel',style:'cancel'},{text:'Delete',style:'destructive',onPress:()=>void run(async()=>{
    setOptions(null);
    if(u){store(await client.api.health.removeUpdate(r.id,u.id));setUndo({label:'Update deleted',action:async()=>store(await client.api.health.restoreUpdate(r.id,u.id))});}
    else {await client.api.health.remove(r.id);setRecords(list=>list.filter(e=>e.id!==r.id));setSelected(null);setUndo({label:'Episode deleted',action:async()=>store(await client.api.health.restore(r.id))});}
  })}]);
  const undoBar=undo?<View style={{flexDirection:'row',alignItems:'center',gap:10}}><Text style={[type.meta,{flex:1}]}>{undo.label}</Text><GhostButton label="Undo" disabled={busy} onPress={()=>void run(async()=>{await undo.action();setUndo(null);})}/></View>:null;
  const edit=<K extends keyof Draft>(key:K,value:Draft[K])=>{setDraft(d=>d?{...d,[key]:value}:null);setFormError('');};
  const editDate=(v:string)=>{
    if(draft?.kind==='update'&&!draft.updateId&&detail&&validDate(v)){
      const initial=JSON.parse(original.current) as Draft;
      if(JSON.stringify({...draft,date:initial.date})===original.current){
        const source=at(detail,v);setDraft({...draft,date:v,name:source.name,severity:source.severity??'',visited:source.doctor_visited??null,doctor:source.doctor??'',location:source.hospital_location??'',visit:source.consultation_on??'',medicines:(source.health_medications??[]).filter(m=>active(m,v))});return;
      }
    }
    edit('date',v);
  };
  const medEdit=(i:number,change:Partial<HealthMedicationRow>)=>draft&&edit('medicines',draft.medicines.map((m,j)=>j===i?{...m,...change}:m));
  const title=draft?(draft.kind==='episode'?'Edit episode':draft.kind==='recovery'?'Recovery':draft.kind==='create'?'Log a sickness':draft.updateId?'Edit update':'Add update'):trash?'Recently deleted':detail?.name;
  return <View style={{flex:1}}>
    <ScrollView contentContainerStyle={{padding:18,gap:12}} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={()=>{setRefreshing(true);void load();}}/>}>
      <PageHeading eyebrow="HEALTH" title="How you’ve been." lede={`${records.filter(r=>!r.ended_on).length} ongoing · ${records.length} logged`} actionIcon="add" actionLabel="Log a sickness" onAction={()=>open(draftFor('create',today))}/>
      {error&&<DataBanner message={error} error/>}{!detail&&!draft&&undoBar}
      <GhostButton label="Recently deleted" onPress={()=>void run(async()=>{setTrash(await client.api.health.trash());})}/>
      <TextInput style={shared.input} placeholder="Search health history" placeholderTextColor={colors.textSoft} value={query} onChangeText={setQuery} accessibilityLabel="Search health history"/>
      <View style={{flexDirection:'row',gap:6}}>{['All','Ongoing','Recovered'].map(f=><FilterChip key={f} label={f} active={filter===f} onPress={()=>setFilter(f)}/>)}</View>
      {loading?<Loading/>:visible.length?visible.map(r=><Pressable key={r.id} accessibilityRole="button" accessibilityLabel={`Open ${r.name}`} onPress={()=>{setSelected(r.id);setOptions(null);setFormError('');}}>
        <Card><Text style={type.h3}>{r.name}</Text><Text style={type.meta}>{r.started_on} · {r.ended_on?'Recovered':'Ongoing'} · {days(r.started_on,r.ended_on??today)} days</Text>
          <Text style={type.meta}>{history(r).length-1} updates{r.previous_episode_id?' · Linked recurrence':''}</Text></Card>
      </Pressable>):<EmptyState icon="heart-outline" title="No matching episodes" body="Log a sickness or try another search."/>}
      {!selected&&!draft&&!trash&&!!formError&&<DataBanner message={formError} error/>}
    </ScrollView>
    <Sheet visible={!!draft||!!detail||!!trash} onClose={close} title={title} kicker="Health episode">
      <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':'height'} style={{flexShrink:1}}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:12,paddingBottom:8}} style={{flexGrow:0}}>
        {formError&&<DataBanner message={formError} error/>}
        {trash&&!draft&&!detail&&(!trash.length?<Text style={type.meta}>No deleted entries.</Text>:trash.map(item=><Card key={item.id}><Text style={type.h3}>{item.name}</Text><GhostButton label="Restore" disabled={busy} onPress={()=>void run(async()=>{store(item.kind==='episode'?await client.api.health.restore(item.episode_id):await client.api.health.restoreUpdate(item.episode_id,item.id));setTrash(list=>list?.filter(t=>t.id!==item.id)??[]);setUndo(null);})}/></Card>))}
        {draft?<>
          {draft.kind!=='recovery'&&<Field label={draft.kind==='episode'?'Episode title':'Symptom'} value={draft.name} onChange={v=>edit('name',v)}/>}
          <Field label={draft.kind==='recovery'?'Recovery date':draft.kind==='update'?'Update date':'Start date'} value={draft.date} onChange={editDate} date disabled={draft.first}/>
          {draft.first&&<Text style={type.meta}>Edit the episode to change its first date.</Text>}
          {(draft.kind==='create'||draft.kind==='update')&&<>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(['','mild','moderate','severe'] as const).map(s=><FilterChip key={s} label={s||'Not recorded'} active={draft.severity===s} onPress={()=>edit('severity',s)}/>)}</View>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{([null,true,false] as const).map(v=><FilterChip key={String(v)} label={v===null?'Visit not recorded':v?'Doctor visited':'Not visited'} active={draft.visited===v} onPress={()=>edit('visited',v)}/>)}</View>
            <Field label="Doctor or hospital" value={draft.doctor} onChange={v=>edit('doctor',v)}/>
            <Field label="Location" value={draft.location} onChange={v=>edit('location',v)}/>
            <Field label="Visit date" value={draft.visit} onChange={v=>edit('visit',v)} date/>
            <Field label="Notes" value={draft.notes} onChange={v=>edit('notes',v)} multiline/>
            <Text style={type.h3}>Medicines</Text>
            {draft.medicines.map((m,i)=><Card key={m.id??i}>
              <Field label={`Medicine ${i+1}`} value={m.name} onChange={v=>medEdit(i,{name:v})}/>
              <Field label="Dose" value={m.dosage??''} onChange={v=>medEdit(i,{dosage:v||null})}/>
              <Field label="Frequency" value={m.frequency??''} onChange={v=>medEdit(i,{frequency:v||null})}/>
              <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(['pills','syrup','other'] as const).map(f=><FilterChip key={f} label={f} active={m.form===f} onPress={()=>medEdit(i,{form:f})}/>)}</View>
              <Field label="Quantity" value={m.quantity==null?'':String(m.quantity)} onChange={v=>medEdit(i,{quantity:v?Number(v):null})}/>
              <Field label="Started" value={m.started_on??''} date onChange={v=>medEdit(i,{started_on:v||null})}/>
              <Field label="Ended" value={m.ended_on??''} date onChange={v=>medEdit(i,{ended_on:v||null})}/>
              <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(['active','completed','stopped'] as const).map(s=><FilterChip key={s} label={s} active={m.course_status===s} onPress={()=>medEdit(i,{course_status:s})}/>)}</View>
              <GhostButton label="Remove medicine" onPress={()=>edit('medicines',draft.medicines.filter((_,j)=>j!==i))}/>
            </Card>)}
            <GhostButton label="Add medicine" disabled={draft.medicines.length>=30} onPress={()=>edit('medicines',[...draft.medicines,{name:'',course_status:'active'}])}/>
          </>}
          {draft.kind==='recovery'&&<Field label="Recovery note" value={draft.recoveryNote} multiline onChange={v=>edit('recoveryNote',v)}/>}
          <PrimaryButton label="Save" busy={busy} onPress={save}/><GhostButton label="Cancel" disabled={busy} onPress={close}/>
        </>:detail&&!trash?<>
          <Text style={type.meta}>{dateLabel(detail.started_on)} · {detail.ended_on?'Recovered':'Ongoing'} · {days(detail.started_on,detail.ended_on??today)} days</Text>
          <View style={{flexDirection:'row',gap:8}}><GhostButton label="Edit episode" style={{flex:1}} disabled={busy} onPress={()=>open(draftFor('episode',today,detail))}/><GhostButton label="⋯" disabled={busy} onPress={()=>setOptions(options==='episode'?null:'episode')}/></View>
          {options==='episode'&&<GhostButton label="Delete episode" disabled={busy} onPress={()=>remove(detail)}/>}
          <PrimaryButton label="Add update" disabled={busy} onPress={()=>open(draftFor('update',today,detail))}/>
          <GhostButton label={detail.ended_on?'Edit recovery':'Mark recovered'} disabled={busy} onPress={()=>open(draftFor('recovery',today,detail))}/>
          {detail.ended_on&&<View style={{flexDirection:'row',gap:8}}><GhostButton label="Reopen" style={{flex:1}} disabled={busy} onPress={()=>void run(async()=>{const old=detail,row=await client.api.health.reopen(detail.id,detail.revision);store(row);setUndo({label:'Episode reopened',action:async()=>store(await client.api.health.recover(row.id,old.ended_on!,history(row).at(-1)!.id,old.recovery_note,row.revision))});})}/><GhostButton label="It came back" style={{flex:1}} disabled={busy} onPress={()=>open({...draftFor('create',today),name:detail.name,previousId:detail.id})}/></View>}
          {undoBar}
          {records.filter(r=>r.previous_episode_id===detail.id||r.id===detail.previous_episode_id).map(r=><GhostButton key={r.id} label={`Linked: ${r.name} · ${r.started_on}`} onPress={()=>setSelected(r.id)}/>)}
          <Text style={type.h3}>Timeline</Text>
          {history(detail).map((u,i)=><Card key={u.id}>
            <Text style={type.meta}>{u.update_on} · {i===0?'Started':'Update '+i}</Text><Text style={type.h3}>{u.name}</Text>
            {!!u.severity&&<Text style={type.meta}>{u.severity}</Text>}{!!u.doctor&&<Text style={type.meta}>{u.doctor}</Text>}
            {!!u.notes&&<Text style={{color:colors.text}}>{u.notes}</Text>}
            {(u.health_medications??[]).map((m,j)=><View key={m.id??j}><Text style={type.h3}>{m.name}</Text><Text style={type.meta}>{[m.dosage,m.frequency,m.course_status,m.started_on,m.ended_on].filter(Boolean).join(' · ')}</Text></View>)}
            <View style={{flexDirection:'row',gap:8}}><GhostButton label="Edit" style={{flex:1}} disabled={busy} onPress={()=>open(draftFor('update',today,detail,u))}/>{u.episode_position!==1&&<GhostButton label="⋯" disabled={busy} onPress={()=>setOptions(options===u.id?null:u.id)}/>}</View>
            {options===u.id&&<GhostButton label="Delete update" disabled={busy} onPress={()=>remove(detail,u)}/>}
          </Card>)}
          {detail.ended_on&&<Card><Text style={type.h3}>Recovered · {detail.ended_on}</Text>{!!detail.recovery_note&&<Text style={{color:colors.text}}>{detail.recovery_note}</Text>}</Card>}
        </>:null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Sheet>
  </View>;
}

function Field({label,value,onChange,multiline,date,disabled}:{label:string;value:string;onChange:(v:string)=>void;multiline?:boolean;date?:boolean;disabled?:boolean}){
  return <View style={{gap:6,marginBottom:space.sm}}><Text style={type.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled} multiline={multiline}
      maxLength={multiline?10000:date?10:200} placeholder={date?'YYYY-MM-DD':undefined} placeholderTextColor={colors.textSoft}
      style={[shared.input,multiline&&{minHeight:90,textAlignVertical:'top'},disabled&&{opacity:.6}]}/>
  </View>;
}
