// @vitest-environment jsdom
import {act,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({connection:'offline'}));
vi.mock('../../lib/networkStatus',()=>({useConnectionStatus:()=>state.connection}));
vi.mock('../../lib/outbox',()=>({outbox:{status:()=>({pending:2,rejected:0}),subscribe:()=>()=>{},blocked:()=>[]}}));
import {OfflineIndicator} from './OfflineIndicator';
import {useTabSwipe} from '../../lib/useTabSwipe';
import {swipeTarget} from '../../lib/navigationRing';
describe('offline header',()=>{
 it('shows icon only, explains offline capability temporarily, and hides on reconnect',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();
  const host=document.createElement('div'),root=createRoot(host);
  await act(async()=>root.render(<OfflineIndicator/>));
  const button=host.querySelector('button')!;
  expect(button.textContent).toBe('');expect(button.querySelector('svg')).not.toBeNull();
  expect(button.getAttribute('aria-label')).toContain('Offline');
  await act(async()=>button.click());
  expect(host.querySelector('[role=dialog]')?.classList.contains('is-open')).toBe(true);
  expect(host.textContent).toContain('Downloaded books');
  await act(async()=>vi.advanceTimersByTime(5500));
  expect(button.getAttribute('aria-expanded')).toBe('false');
  state.connection='online';
  await act(async()=>root.render(<OfflineIndicator/>));
  expect(host.querySelector('.offline-indicator')?.classList.contains('is-visible')).toBe(false);
  await act(async()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals();
 });
});

it('allows both page-swipe directions online and offline except while sync status is open',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 vi.stubGlobal('matchMedia',()=>({matches:false}));
 const host=document.createElement('div');document.body.append(host);
 const root=createRoot(host);
 const navigate=vi.fn();
 function Harness(){
  const scroll=useRef<HTMLDivElement>(null),stage=useRef<HTMLDivElement>(null);
  useTabSwipe({rootRef:scroll,stageRef:stage,enabled:()=>true,
   onCommit:dir=>navigate(swipeTarget('today',dir))});
  return <><OfflineIndicator/><div ref={scroll}><div ref={stage} data-testid="swipe-stage">Page content</div></div></>;
 }
 const swipe=(dx:number)=>{
  const page=host.querySelector<HTMLElement>('[data-testid=swipe-stage]')!;
  Object.defineProperty(page.parentElement,'clientWidth',{value:360,configurable:true});
  const touch=(name:string,x:number)=>{const event=new Event(name,{bubbles:true});Object.defineProperty(event,'touches',{value:name==='touchend'?[]:[{clientX:x,clientY:100,identifier:1}]});page.dispatchEvent(event);};
  touch('touchstart',180);touch('touchmove',180+dx);touch('touchend',180+dx);
 };
 try{
  state.connection='offline';
  await act(async()=>root.render(<Harness/>));
  swipe(-125);swipe(125);
  expect(navigate.mock.calls).toEqual([['calendar'],['schedules']]);
  const button=host.querySelector('.offline-cloud-button') as HTMLButtonElement;
  await act(async()=>button.click());
  swipe(-125);expect(navigate).toHaveBeenCalledTimes(2);
  await act(async()=>button.click());
  swipe(-125);expect(navigate).toHaveBeenCalledTimes(3);
  state.connection='online';
  await act(async()=>root.render(<Harness/>));
  swipe(125);expect(navigate.mock.calls.at(-1)).toEqual(['schedules']);
  expect(navigate).toHaveBeenCalledTimes(4);
 }finally{
  await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();state.connection='offline';
 }
});
