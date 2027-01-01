// @vitest-environment jsdom
import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {setOfflineOwner} from './offlineStore';
import {useProfile,type ProfileState} from './useProfile';
const {get,update}=vi.hoisted(()=>({get:vi.fn(),update:vi.fn()}));
vi.mock('./env',()=>({isApiConfigured:true}));
vi.mock('./api',async()=>({ApiError:(await import('@mypro/shared')).ApiError,api:{profile:{get,update}}}));
let root:Root;
let state:ProfileState;
function Probe({owner}:{owner:string|null}) {state=useProfile(Boolean(owner),owner);return null;}
const profile=(name:string)=>({display_name:name,timezone:'Asia/Kolkata',locale:'en',color_mode:false});
async function mount(owner:string|null) {setOfflineOwner(owner);await act(async()=>root.render(<Probe owner={owner}/>));}
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);get.mockReset();update.mockReset();root=createRoot(document.createElement('div'));});
afterEach(async()=>{await act(async()=>root.unmount());setOfflineOwner(null);vi.unstubAllGlobals();});
describe('profile owner and write acknowledgement',()=>{
  it('does not report a failed account save as successful',async()=>{
    get.mockResolvedValueOnce(profile('Alice'));await mount('alice');
    update.mockRejectedValueOnce(new Error('offline'));
    await act(async()=>{await expect(state.save({display_name:'Not saved'})).rejects.toThrow('offline');});
    expect(state.profile.display_name).toBe('Alice');expect(state.error).toBeTruthy();
  });
  it('accepts server acknowledgement and never shows previous account data on switch',async()=>{
    get.mockResolvedValueOnce(profile('Alice'));await mount('alice');
    update.mockResolvedValueOnce(profile('Changed'));
    await act(async()=>state.save({display_name:'Changed'}));
    expect(state.profile.display_name).toBe('Changed');
    let finish!:(v:unknown)=>void;
    get.mockReturnValueOnce(new Promise(r=>finish=r));
    await mount('bob');expect(state.profile.display_name).toBe('');expect(state.loaded).toBe(false);
    await act(async()=>finish(profile('Bob')));expect(state.profile.display_name).toBe('Bob');
    await mount(null);expect(state.profile.display_name).toBe('');expect(state.loaded).toBe(false);
  });
});
