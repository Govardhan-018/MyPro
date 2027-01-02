// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,it,expect,vi} from 'vitest';
import {useSettingsNavigation,type SettingsPage} from './useSettingsNavigation';
describe('settings history',()=>{
 it('opens and closes each panel once, handles fast taps and restores scroll',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  history.replaceState(null,'','#settings');
  document.body.innerHTML='<div class="view-scroll"><div id="host"></div></div>';
  const root=createRoot(document.getElementById('host')!);
  let nav!:ReturnType<typeof useSettingsNavigation>;
  function View(){nav=useSettingsNavigation(()=>null);return <span>{nav.page??'settings'}</span>}
  await act(async()=>root.render(<View/>));
  const scroll=document.querySelector<HTMLElement>('.view-scroll')!;
  for(const page of ['ai','storage','profile','mail','notifications','privacy'] as SettingsPage[]){
   scroll.scrollTop=135;
   const count=history.length;
   await act(async()=>{nav.open(page);nav.open(page);});
   expect(nav.page).toBe(page);
   expect(history.length).toBeLessThanOrEqual(count+1);
   expect(location.hash).toBe('#settings?panel='+page);
   if(page==='ai'||page==='storage')expect(scroll.scrollTop).toBe(0);
   const popped=new Promise<void>(resolve=>window.addEventListener('popstate',()=>resolve(),{once:true}));
   await act(async()=>{if(page==='storage')history.back();else {nav.close();nav.close();}await popped;});
   expect(nav.page).toBe(null);expect(scroll.scrollTop).toBe(135);
   expect(location.hash).toBe('#settings');
  }
  await act(async()=>nav.open('profile'));
  scroll.scrollTop=202;
  await act(async()=>nav.open('ai'));
  const popped=new Promise<void>(resolve=>window.addEventListener('popstate',()=>resolve(),{once:true}));
  await act(async()=>{window.dispatchEvent(new CustomEvent('mypro-shell',{detail:{type:'settings-back'}}));await popped;});
  expect(nav.page).toBe('profile');expect(scroll.scrollTop).toBe(202);
  const finalPop=new Promise<void>(resolve=>window.addEventListener('popstate',()=>resolve(),{once:true}));
  await act(async()=>{nav.close();await finalPop;});expect(nav.page).toBe(null);
  await act(async()=>root.unmount());vi.unstubAllGlobals();
 });
});
