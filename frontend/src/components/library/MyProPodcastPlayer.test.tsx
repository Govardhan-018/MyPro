// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { MyProPodcastPlayer } from './MyProPodcastPlayer';
import { sheetPointer, setSheetTestWidth } from '../../lib/sheetSwipeTest';
import { modalBlocked } from '../../lib/useTabSwipe';
import type { LibraryItem } from '../../types/library';
const player=vi.hoisted(()=>({currentTime:42,duration:100,playing:false,ready:true,ended:false,error:null,containerRef:vi.fn(),seekTo:vi.fn(),skip:vi.fn(),play:vi.fn(),pause:vi.fn(),toggle:vi.fn(),setRate:vi.fn(),setVolume:vi.fn()}));
vi.mock('../../lib/useYouTubePlayer',()=>({useYouTubePlayer:()=>player}));
vi.mock('../../lib/useMediaSession',()=>({useMediaSession:()=>{}}));
vi.mock('../../lib/listeningLog',()=>({useListeningLog:()=>{}}));
vi.mock('../../lib/env',()=>({isApiConfigured:false}));
vi.mock('../../lib/api',()=>({ApiError:Error,api:{}}));
const item:LibraryItem={id:'episode-test',type:'Podcasts',title:'A very long episode title for a useful conversation',creator:'Host',podcastName:'Show',status:'In Progress',progress:42,accessed:'Now',tone:'neutral',image:'',youtubeUrl:'https://www.youtube.com/watch?v=abcdefghijk',durationSeconds:100};
describe('podcast player and notes',()=>{
  let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
  const changed=vi.fn(),closed=vi.fn(),expanded=vi.fn();
  const render=(colorMode=false)=>act(async()=>root.render(<MyProPodcastPlayer podcast={item} colorMode={colorMode} isOpen onClose={closed} onExpandedChange={expanded} onUpdateProgress={()=>{}} onSavePodcastDetails={changed}/>));
  const q=(selector:string)=>host.querySelector<HTMLElement>(selector)!;
  const click=(el:HTMLElement)=>act(async()=>el.click());
  const noteTab=()=>click(q('#podcast-tab-notes'));
  const setText=(selector:string,text:string)=>act(async()=>{
    const node=q(selector) as HTMLTextAreaElement|HTMLInputElement;
    Object.getOwnPropertyDescriptor(node.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value')!.set!.call(node,text);
    node.dispatchEvent(new Event('input',{bubbles:true}));
  });
  beforeEach(async()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));localStorage.clear();vi.clearAllMocks();player.currentTime=42;player.ended=false;host=document.createElement('div');document.body.append(host);root=createRoot(host);await render();});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();});
  it('preserves iframe mount across tabs; stamps note at first character, then supports jump, undo and search',async()=>{
    const iframeMount=q('.yt-player-mount');
    await noteTab();expect(q('#podcast-panel-notes').getAttribute('aria-hidden')).toBe('false');expect(q('.notes-mini-player')).toBeTruthy();expect(q('.yt-player-mount')).toBe(iframeMount);
    await setText('[aria-label="New episode note"]','Hello');
    await click(q('#podcast-tab-player'));expect(q('#podcast-panel-notes').getAttribute('aria-hidden')).toBe('true');
    await noteTab();expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Hello');
    player.currentTime=68;await render();expect(q('.note-at').textContent).toContain('0:42');
    await setText('[aria-label="New episode note"]','Hello Kannada ಕನ್ನಡ');
    await click(q('.add-note-btn'));expect(q('.podcast-note-stamp').textContent).toContain('0:42');
    await setText('[aria-label="Search notes"]','nothing');expect(host.querySelector('.podcast-note-card')).toBeNull();
    await setText('[aria-label="Search notes"]','ಕನ್ನಡ');expect(q('.podcast-note-card')).toBeTruthy();
    await click(q('.podcast-note-stamp'));expect(player.seekTo).toHaveBeenCalledWith(42);
    await click(q('.seek-undo'));expect(player.seekTo).toHaveBeenLastCalledWith(68);
    expect(q('.yt-player-mount')).toBe(iframeMount);
  });
  it('restores new draft after remount and preserves note on delete Undo',async()=>{
    await noteTab();await setText('[aria-label="New episode note"]','draft');
    await act(async()=>root.unmount());root=createRoot(host);player.currentTime=90;await render();await noteTab();
    expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('draft');
    expect(q('.note-at').textContent).toContain('0:42');await click(q('.add-note-btn'));
    await click(q('[aria-label="Edit note"]'));await setText('[aria-label="Edit note text"]','edited');
    await click(q('.notes-edit-actions .primary-button'));expect(q('.podcast-note-text').textContent).toBe('edited');
    await click(q('[aria-label="Delete note"]'));expect(host.querySelector('.podcast-note-card')).toBeNull();
    await click(q('.note-undo button'));expect(q('.podcast-note-text').textContent).toBe('edited');
  });
  it.each([false,true])('swipes the player and notes at 390px but yields to seek and vertical scrolling (color=%s)',async(colorMode)=>{
    await render(colorMode);
    const viewport=q('.podcast-tab-viewport');setSheetTestWidth(viewport);
    const iframe=q('.yt-player-mount');
    const swipe=async(target:HTMLElement,x:number,dx:number,dy:number)=>act(async()=>{
      sheetPointer(target,'pointerdown',x,100);sheetPointer(target,'pointermove',x+dx,100+dy);sheetPointer(target,'pointerup',x+dx,100+dy);
    });
    await swipe(q('.deliberate-seek'),300,-150,0);expect(q('#podcast-tab-player').getAttribute('aria-selected')).toBe('true');
    await swipe(viewport,300,-10,150);expect(q('#podcast-tab-player').getAttribute('aria-selected')).toBe('true');
    await swipe(viewport,300,-145,0);expect(q('#podcast-tab-notes').getAttribute('aria-selected')).toBe('true');expect(modalBlocked()).toBe(true);
    await setText('[aria-label="New episode note"]','Draft');
    await swipe(viewport,85,145,0);expect(q('#podcast-tab-player').getAttribute('aria-selected')).toBe('true');
    expect(q('.yt-player-mount')).toBe(iframe);expect(player.pause).not.toHaveBeenCalled();
    await noteTab();expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Draft');
    q('[aria-label="New episode note"]').focus();
    Object.defineProperty(window,'innerHeight',{configurable:true,value:490});
    await act(async()=>window.dispatchEvent(new Event('resize')));
    expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Draft');
    Object.defineProperty(window,'innerHeight',{configurable:true,value:844});
    await act(async()=>window.dispatchEvent(new Event('resize')));
    const grip=q('.podcast-grip');
    await swipe(grip,195,0,120);
    expect(expanded).toHaveBeenCalledWith(false);
    expect(q('#podcast-tab-notes').getAttribute('aria-selected')).toBe('true');
  });
  it('finished episode offers replay and backdrop interaction never closes the player',async()=>{
    player.currentTime=100;player.ended=true;await render();await click(q('.master-play-btn'));
    expect(player.seekTo).toHaveBeenCalledWith(0);expect(player.play).toHaveBeenCalled();
    await click(q('.podcast-backdrop'));expect(closed).not.toHaveBeenCalled();expect(expanded).not.toHaveBeenCalled();
  });
});
