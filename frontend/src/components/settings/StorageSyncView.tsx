import { useState, useEffect } from "react";
import { ArrowLeft, FileText, Ellipsis, Download, Trash2, RefreshCw, HardDrive } from "lucide-react";
import type { LibraryItem } from "../../types/library";
import { getPdfLocally, deletePdfLocally } from "../../utils/pdfStorage";
import { localAiRequest, type LocalAiStatus } from "../../lib/localAi";
import { inShell } from "../../lib/shell";
import { offlineOwner } from "../../lib/offlineStore";
import { outbox } from "../../lib/outbox";
import { Segment, CountBytes, bytesLabel as formatBytes, tapFeedback } from "./MotionControls";
import { ownStorage } from "./storageAccounting";

interface StorageSyncViewProps {
  books: LibraryItem[];
  onUpdateBookStorage: (title:string, storage:"device"|"sync", status:"local"|"synced", time?:string)=>void;
  onBack: () => void;
  colorMode?: boolean;
}
type BookFile = {key:string; bytes:number; blob:Blob};
export function StorageSyncView({books,onBack,colorMode=false}:StorageSyncViewProps){
  const [files,setFiles]=useState<Record<string,BookFile>>({});
  const [usage,setUsage]=useState<{usage:number;quota:number}|null>(null);
  const [native,setNative]=useState<LocalAiStatus>();
  const [sync,setSync]=useState(()=>outbox.status());
  const [online,setOnline]=useState(navigator.onLine);
  useEffect(()=>{const change=()=>setOnline(navigator.onLine);window.addEventListener('online',change);window.addEventListener('offline',change);return()=>{window.removeEventListener('online',change);window.removeEventListener('offline',change);};},[]);
  const [sort,setSort]=useState('title');
  const [menu,setMenu]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [persistent,setPersistent]=useState<boolean|null>(null);
  const id=(book:LibraryItem)=>book.id??book.title;
  const pdfBooks=books.filter(b=>b.pdfFileName||b.pdfStorageOption);
  useEffect(()=>outbox.subscribe(setSync),[]);
  useEffect(()=>{
    let live=true;const owner=offlineOwner();
    setFiles({});
    void Promise.all(books.filter(b=>b.pdfFileName||b.pdfStorageOption).map(async book=>{
      // Resolve real blobs using exact ID first. A title-only legacy file is
      // not an account identifier and must never be offered for destructive action.
      const key=book.id??(!owner?book.indexedDbKey??book.title:undefined);
      if(!key)return;
      const record=await getPdfLocally(key);
      if(record?.blob)return [id(book),{key,bytes:record.blob.size,blob:record.blob}] as const;
    })).then(rows=>{if(live&&owner===offlineOwner())setFiles(Object.fromEntries(rows.filter((r):r is NonNullable<typeof r>=>!!r)));});
    void navigator.storage?.persisted?.().then(v=>{if(live)setPersistent(v);}).catch(()=>{});
    void navigator.storage?.estimate?.().then(v=>{if(live&&v.usage!==undefined&&v.quota!==undefined)setUsage({usage:v.usage,quota:v.quota});}).catch(()=>{});
    const request=inShell&&owner?localAiRequest<LocalAiStatus>('status'):null;
    void request?.promise.then(v=>{if(live)setNative(v);}).catch(()=>{});
    return()=>{live=false;request?.cancel();};
  },[books,refresh]);
  const bookBytes=Object.values(files).reduce((n,f)=>n+f.bytes,0);
  const modelBytes=native?.modelStorageBytes??native?.models.reduce((n,m)=>n+(m.installed?m.bytes:m.received??0),0);
  const webBytes=usage?.usage;
  // Web origin usage and native model bytes occupy separate stores. Use
  // estimates only for other web data; avoid counting the PDF bytes twice.
  const {appBytes,total:ownBytes,segments}=ownStorage(bookBytes,webBytes,modelBytes);
  const free=native?.freeBytes??(usage?Math.max(0,usage.quota-usage.usage):undefined);
  const sorted=[...pdfBooks].sort((a,b)=>sort==='size'?(files[id(b)]?.bytes??-1)-(files[id(a)]?.bytes??-1):a.title.localeCompare(b.title));
  const exportFile=async(book:LibraryItem)=>{
    const file=files[id(book)]; if(!file)return;
    const url=URL.createObjectURL(file.blob);const a=document.createElement('a');
    a.href=url;a.download=book.pdfFileName??book.title+'.pdf';document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000);setMenu(null);setNotice('Export requested. Check your downloads.');
  };
  const remove=async(book:LibraryItem)=>{
    const file=files[id(book)];if(!file||!window.confirm('Remove this local PDF? Keep the library record, reading progress, extracted text and notes. Export first if this is your only copy.'))return;
    const removed=await deletePdfLocally(file.key).catch(()=>false);
    setNotice(!removed?'Could not remove the PDF.':'Local PDF removed. Your book record and notes remain.');
    setMenu(null);setRefresh(n=>n+1);
  };
  return <div className={`page-content foundation-view storage-sync-view compact-storage motion-settings ${colorMode?'color-mode':''}`} onClickCapture={tapFeedback}>
    <header className="page-heading"><div><button className="settings-back-btn" onClick={onBack}><ArrowLeft size={18}/> Settings</button><h1>Storage &amp; sync</h1><p>PDF files and AI models stay on this device. Reading text, progress and supported records sync when connected.</p></div></header>
    <section className="storage-hero motion-reveal">
      <div className="ai-hero-top"><span className="section-kicker">MYPRO STORAGE</span><HardDrive size={18}/></div>
      <strong className="storage-total"><CountBytes value={ownBytes}/></strong>
      <small>{appBytes===undefined||inShell&&modelBytes===undefined?'Known local files · total may be higher':'Used by MyPro · includes AI models'}</small>
      <div className="storage-own-meter" aria-label="MyPro storage composition">{segments.map((n,i)=>n>0&&<i key={i} className={`storage-segment-${i}`} style={{flexGrow:n}}/>)}</div>
      <dl className="storage-breakdown">
        <div><dt><i className="storage-key storage-segment-0"/>PDF books</dt><dd>{formatBytes(bookBytes)}</dd></div>
        <div><dt><i className="storage-key storage-segment-1"/>AI models</dt><dd>{modelBytes===undefined?(inShell?'Checking…':'Not available here'):formatBytes(modelBytes)}</dd></div>
        <div><dt><i className="storage-key storage-segment-2"/>Other app data <small>(estimated)</small></dt><dd>{appBytes===undefined?'Unknown':formatBytes(appBytes)}</dd></div>
      </dl>
      <div className="storage-free"><span>{native?'Free on your device':'Available to this web app (estimate)'}</span><strong>{free===undefined?'Unknown':formatBytes(free)}</strong></div>
      {persistent!==null&&<div className="storage-sync-line"><small>{persistent?'Local storage is protected':'Your device may clear web data when space is low.'}</small>{!persistent&&<button className="settings-inline-action" onClick={()=>void navigator.storage.persist().then(v=>{setPersistent(v);setNotice(v?'Local storage protected.':'Protection not available. Export important PDFs.');}).catch(()=>setNotice('Storage protection unavailable.'))}>Protect storage</button>}</div>}
      {native&&native.freeBytes<1024*1024*1024&&<p role="status">Storage is low. Export important PDFs and free space before downloading models.</p>}
    </section>
    <section className="storage-summary storage-sync-card motion-reveal">
      <div className="storage-list-head"><h2>Sync</h2><span className="ai-status"><i className={sync.pending===0&&sync.rejected===0?'ready':''}/>{!online?'Offline':sync.syncing?'Syncing':sync.pending||sync.rejected?'Waiting':sync.lastSyncedAt?'Up to date':'No pending changes'}</span></div><div className="storage-sync-line"><div><strong>{sync.pending} waiting · {sync.rejected} to review</strong><small>{sync.lastSyncedAt?'Last sync '+new Date(sync.lastSyncedAt).toLocaleString():'No sync confirmed this session'}</small></div><button className="primary-button" disabled={sync.syncing||!online} onClick={()=>void outbox.flush()}><RefreshCw size={16}/> {sync.syncing?'Syncing…':'Sync now'}</button></div>
    </section>
    <section className="storage-summary">
      <div className="storage-list-head"><h2>PDF books ({pdfBooks.length})</h2></div><Segment label="Sort books" value={sort} options={[{value:"title",label:"Title"},{value:"size",label:"Size"}]} onChange={setSort}/>
      {sorted.map((book,index)=>{const k=id(book),file=files[k];return <div className="compact-book motion-reveal" style={{animationDelay:Math.min(index*25,100)+"ms"}} key={k}>
        <div className="compact-book-info"><FileText size={22}/><div><strong>{book.title}</strong><small title={book.pdfFileName}>{book.pdfFileName??book.title+'.pdf'}</small><small>{file?formatBytes(file.bytes)+' · On this device':book.fileSizeBytes!==undefined?formatBytes(book.fileSizeBytes)+' · Catalog size; local file not verified':'Local file not verified'}</small></div>
        <button aria-label={`Options for ${book.title}`} className="icon-button" onClick={()=>setMenu(menu===k?null:k)} aria-expanded={menu===k}><Ellipsis size={20}/></button></div>
        {menu===k&&<div className="compact-book-actions"><button className="settings-inline-action" disabled={!file} onClick={()=>void exportFile(book)}><Download size={16}/> Export PDF</button><button className="settings-inline-action" disabled={!file} onClick={()=>void remove(book)}><Trash2 size={16}/> Remove local PDF</button></div>}
      </div>;})}
      {!sorted.length&&<p className="muted">No PDF books in your library.</p>}
    </section>
    {notice&&<p role="status">{notice}</p>}
  </div>;
}
