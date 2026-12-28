// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {useLocalAudio} from './useLocalAudio';

describe('saved Blob audio playback',()=>{
  let node:HTMLDivElement,root:ReturnType<typeof createRoot>,state:ReturnType<typeof useLocalAudio>;
  function Player(){state=useLocalAudio('blob:local-test',3600,1);return null;}
  const audio=()=>document.querySelector('audio')!;
  beforeEach(async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype,'load').mockImplementation(()=>{});
    vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(function(this:HTMLMediaElement){this.dispatchEvent(new Event('pause'));});
    node=document.createElement('div');document.body.append(node);root=createRoot(node);
    await act(async()=>root.render(<Player/>));
  });
  afterEach(async()=>{await act(async()=>root.unmount());node.remove();vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();});
  it('opens the local Blob, restores the saved position and confirms playing only when audio starts',async()=>{
    Object.defineProperty(audio(),'duration',{value:7200});
    await act(async()=>audio().dispatchEvent(new Event('loadedmetadata')));
    expect(state.ready).toBe(true);expect(audio().currentTime).toBe(3600);
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockImplementation(function(this:HTMLMediaElement){
      this.dispatchEvent(new Event('play'));return Promise.resolve();
    });
    await act(async()=>state.play());
    expect(play).toHaveBeenCalled();expect(state.playing).toBe(false);
    await act(async()=>audio().dispatchEvent(new Event('playing')));
    expect(state.playing).toBe(true);
    await act(async()=>{audio().currentTime=3601;audio().dispatchEvent(new Event('timeupdate'));});
    expect(state.currentTime).toBe(3601);
    await act(async()=>state.pause());expect(state.playing).toBe(false);
  });
  it('reports a stalled play attempt instead of waiting forever and permits retry',async()=>{
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockImplementation(()=>new Promise(()=>{}));
    await act(async()=>state.play());
    await act(async()=>vi.advanceTimersByTime(20000));
    expect(state.error).toContain('Audio did not start');expect(state.playing).toBe(false);
    play.mockImplementation(function(this:HTMLMediaElement){this.dispatchEvent(new Event('playing'));return Promise.resolve();});
    await act(async()=>state.play());
    expect(state.error).toBeNull();expect(state.playing).toBe(true);
  });
});
