// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { DeliberateSeekBar } from './DeliberateSeekBar';

describe('deliberate seek gesture',()=>{
  let host:HTMLDivElement,root:ReturnType<typeof createRoot>,bar:HTMLElement,onSeek:ReturnType<typeof vi.fn<(value:number)=>void>>;
  beforeEach(async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);onSeek=vi.fn();
    await act(async()=>root.render(<DeliberateSeekBar current={20} duration={100} onSeek={onSeek}/>));
    bar=host.querySelector('[role=slider]')!;
    vi.spyOn(bar,'getBoundingClientRect').mockReturnValue({left:0,width:100,right:100,top:0,bottom:44,height:44,x:0,y:0,toJSON:()=>({})});
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
  const event=async(type:string,x:number,y=0)=>act(async()=>{
    const e=new MouseEvent(type,{clientX:x,clientY:y,bubbles:true,button:0});
    Object.defineProperties(e,{pointerId:{value:1},isPrimary:{value:true}});
    bar.dispatchEvent(e);
  });
  it('tap does not seek', async()=>{await event('pointerdown',80);await event('pointerup',80);expect(onSeek).not.toHaveBeenCalled();});
  it('7px drag does not seek',async()=>{await event('pointerdown',60);await event('pointermove',67);await event('pointerup',67);expect(onSeek).not.toHaveBeenCalled();});
  it('vertical page scroll never seeks even if horizontal movement follows',async()=>{await event('pointerdown',60);await event('pointermove',62,12);await event('pointermove',90,13);await event('pointerup',90,13);expect(onSeek).not.toHaveBeenCalled();});
  it('8px horizontal drag previews and commits only on release',async()=>{await event('pointerdown',60);await event('pointermove',68);expect(host.querySelector('.seek-preview')?.textContent).toBe('1:08');expect(onSeek).not.toHaveBeenCalled();await event('pointerup',80);expect(onSeek).toHaveBeenCalledExactlyOnceWith(80);expect(host.querySelector('.seek-preview')).toBeNull();});
  it('pointer cancel removes preview without seeking',async()=>{await event('pointerdown',60);await event('pointermove',80);await event('pointercancel',80);await event('pointerup',80);expect(onSeek).not.toHaveBeenCalled();});
});
