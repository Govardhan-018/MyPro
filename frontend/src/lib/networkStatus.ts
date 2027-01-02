import {useSyncExternalStore} from 'react';
type State='online'|'offline'|'syncing';
let failed=false, pending=false;let snapshot:State='online';const listeners=new Set<()=>void>();
function emit(){const next=failed?'offline':pending?'syncing':'online';if(next!==snapshot){snapshot=next;listeners.forEach(l=>l());}}
export const connectionStatus={failed(){failed=true;emit();},succeeded(){failed=false;emit();},syncing(value:boolean){pending=value;emit();},get:()=>snapshot,subscribe(fn:()=>void){listeners.add(fn);return()=>{listeners.delete(fn);};}};
export function useConnectionStatus(){return useSyncExternalStore(connectionStatus.subscribe,connectionStatus.get,connectionStatus.get);}
export const isNetworkError=(error:unknown)=>error instanceof TypeError||error instanceof Error&&(/network request failed|failed to fetch|load failed|networkerror|^offline$/i.test(error.message));
