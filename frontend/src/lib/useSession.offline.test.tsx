// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import type {AuthSession} from '@mypro/shared';
import {setOfflineOwner,offlineOwner} from './offlineStore';
const mocks=vi.hoisted(()=>({clear:vi.fn(async()=>{}),clearQueue:vi.fn(async()=>{}),hydrate:vi.fn(async()=>{}),onAuth:undefined as undefined|((s:AuthSession|null)=>void)}));
vi.mock('./env',()=>({isApiConfigured:true}));
vi.mock('./supabase',()=>({getSession:async()=>null,getAccessToken:async()=>null,adoptSession:async()=>{},onAuthChange:(cb:typeof mocks.onAuth)=>{mocks.onAuth=cb;return()=>{};},onSessionExpired:()=>()=>{}}));
vi.mock('./outbox',()=>({outbox:{hydrate:mocks.hydrate,clearProtectedQueue:mocks.clearQueue}}));
vi.mock('./protectedOffline',()=>({clearProtected:mocks.clear,prewarmProtected:async()=>{}}));
vi.mock('./ownerApi',()=>({apiForOwner:()=>({})}));
import {useSession} from './useSession';
const session={user:{id:'alice'}} as AuthSession;
it('locks an expired account without erasing unsent encrypted operations, and restores it on reauthentication',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 setOfflineOwner(null);const root=createRoot(document.createElement('div'));
 function Probe(){useSession();return null;}
 try{
  await act(async()=>root.render(<Probe/>));
  await act(async()=>mocks.onAuth!(session));expect(offlineOwner()).toBe('alice');
  await act(async()=>mocks.onAuth!(null));expect(offlineOwner()).toBeNull();
  expect(mocks.clear).not.toHaveBeenCalled();expect(mocks.clearQueue).not.toHaveBeenCalled();
  await act(async()=>mocks.onAuth!(session));expect(offlineOwner()).toBe('alice');expect(mocks.hydrate).toHaveBeenCalled();
 }finally{await act(async()=>root.unmount());setOfflineOwner(null);vi.unstubAllGlobals();}
});
