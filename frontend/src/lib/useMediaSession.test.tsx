// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe,it,expect,vi } from 'vitest';
import { useMediaSession,type MediaSessionConfig } from './useMediaSession';
describe('RSS media session',()=>{
  it('registers transport, seek position and clears when the audio owner unmounts',async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.stubGlobal('MediaMetadata',class {constructor(public details:unknown){}});
    const handlers=new Map<string,Function|null>();
    const ms={metadata:null,playbackState:'none',setActionHandler:vi.fn((name:string,fn:Function|null)=>handlers.set(name,fn)),setPositionState:vi.fn()};
    Object.defineProperty(navigator,'mediaSession',{configurable:true,value:ms});
    const config:MediaSessionConfig={active:true,title:'RSS episode',artist:'Show',artwork:'https://publisher.example/cover.jpg',playing:true,duration:120,position:30,playbackRate:1.5,onPlay:vi.fn(),onPause:vi.fn(),onSeekBackward:vi.fn(),onSeekForward:vi.fn(),onSeekTo:vi.fn()};
    function Player(){useMediaSession(config);return null;}
    const host=document.createElement('div'),root=createRoot(host);
    await act(async()=>root.render(<Player/>));
    expect(ms.playbackState).toBe('playing');
    expect(ms.setPositionState).toHaveBeenCalledWith({duration:120,position:30,playbackRate:1.5});
    handlers.get('seekbackward')?.();handlers.get('seekforward')?.();handlers.get('seekto')?.({seekTime:40});
    expect(config.onSeekBackward).toHaveBeenCalled();expect(config.onSeekForward).toHaveBeenCalled();expect(config.onSeekTo).toHaveBeenCalledWith(40);
    await act(async()=>root.unmount());
    expect(ms.metadata).toBeNull();expect(ms.playbackState).toBe('none');expect(handlers.get('play')).toBeNull();
    vi.unstubAllGlobals();Reflect.deleteProperty(navigator,'mediaSession');
  });
});
