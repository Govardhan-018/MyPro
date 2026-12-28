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
const localPlayer=vi.hoisted(()=>({currentTime:0,duration:7129,playing:false,ready:true,ended:false,error:null as string|null,seekTo:vi.fn(),skip:vi.fn(),play:vi.fn(),pause:vi.fn(),toggle:vi.fn(),setRate:vi.fn(),setVolume:vi.fn()}));
const localHook=vi.hoisted(()=>vi.fn());
vi.mock('../../lib/useLocalAudio',()=>({useLocalAudio:(...args:unknown[])=>{localHook(...args);return localPlayer;}}));
const nativeFixture=vi.hoisted(()=>({available:false,hook:vi.fn(),player:{currentTime:0,duration:100,playing:false,ready:true,ended:false,error:null,seekTo:vi.fn(),skip:vi.fn(),play:vi.fn(),pause:vi.fn(),toggle:vi.fn(),setRate:vi.fn(),setVolume:vi.fn()}}));
vi.mock('../../lib/useNativePodcastAudio',()=>({get nativePodcastAvailable(){return nativeFixture.available;},useNativePodcastAudio:(...args:unknown[])=>{nativeFixture.hook(...args);return nativeFixture.player;}}));
const downloadFixture=vi.hoisted(()=>({
  stored:false,
  openError:null as string|null,
  failed:false,
  api:false,
  start:vi.fn(async(..._args:unknown[])=>{}),
  discover:vi.fn(),
  source:{feed:'https://publisher.example/rss',guid:'sample-rss',title:'Fixture episode',audioUrl:'https://publisher.example/audio.mp3',bytes:100,duration:100},
  remove:vi.fn(async(_key:string)=>{}),
}));
vi.mock('../../lib/offlinePodcasts',async importOriginal=>{
  const real=await importOriginal<typeof import('../../lib/offlinePodcasts')>();
  return {...real,
    usePodcastDownload:()=>{
      const stored=downloadFixture.stored?{key:'test-download',owner:'guest',source:downloadFixture.source,bytes:100,createdAt:0,file:'fixture',backend:'idb' as const}:null;
      return {key:'test-download',stored,used:stored?100:0,all:stored?[stored]:[],state:{phase:stored?'ready':downloadFixture.failed?'error':'idle',bytes:stored?100:0,total:stored?100:null,error:downloadFixture.failed?'Publisher timeout':undefined}};
    },
    openPodcastAudio:async()=>{if(downloadFixture.openError)throw new Error(downloadFixture.openError);return downloadFixture.stored?{blob:new Blob(['fixture'],{type:'audio/mpeg'}),source:downloadFixture.source}:null;},
    deletePodcastDownload:downloadFixture.remove,
    startPodcastDownload:downloadFixture.start,
  };
});
vi.mock('../../lib/useMediaSession',()=>({useMediaSession:()=>{}}));
vi.mock('../../lib/listeningLog',()=>({useListeningLog:()=>{}}));
vi.mock('../../lib/env',()=>({get isApiConfigured(){return downloadFixture.api;}}));
vi.mock('../../lib/podcastDownloadTransport',async original=>({...await original<object>(),discoverPodcastSource:downloadFixture.discover}));
vi.mock('../../lib/api',()=>({ApiError:Error,api:{reader:{annotations:async()=>[]}}}));
const item:LibraryItem={id:'episode-test',type:'Podcasts',title:'A very long episode title for a useful conversation',creator:'Host',podcastName:'Show',status:'In Progress',progress:42,accessed:'Now',tone:'neutral',image:'',youtubeUrl:'https://www.youtube.com/watch?v=abcdefghijk',durationSeconds:100};
describe('podcast player and notes',()=>{
  let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
  const changed=vi.fn(),closed=vi.fn(),expanded=vi.fn();
  const render=(colorMode=false,isExpanded=true,podcast=item)=>act(async()=>root.render(<MyProPodcastPlayer podcast={podcast} colorMode={colorMode} expanded={isExpanded} isOpen onClose={closed} onExpandedChange={expanded} onUpdateProgress={()=>{}} onSavePodcastDetails={changed}/>));
  const q=(selector:string)=>host.querySelector<HTMLElement>(selector)!;
  const click=(el:HTMLElement)=>act(async()=>el.click());
  const noteTab=()=>click(q('#podcast-tab-notes'));
  const setText=(selector:string,text:string)=>act(async()=>{
    const node=q(selector) as HTMLTextAreaElement|HTMLInputElement;
    Object.getOwnPropertyDescriptor(node.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value')!.set!.call(node,text);
    node.dispatchEvent(new Event('input',{bubbles:true}));
  });
  beforeEach(async()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));localStorage.clear();vi.clearAllMocks();downloadFixture.stored=false;downloadFixture.openError=null;nativeFixture.available=false;downloadFixture.failed=false;downloadFixture.api=false;localPlayer.error=null;localPlayer.currentTime=0;player.currentTime=42;player.ended=false;host=document.createElement('div');document.body.append(host);root=createRoot(host);await render();});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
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
  it('follows both app themes in place, keeping the transport, timestamped draft and media mount',async()=>{
    const mount=q('.yt-player-mount');
    expect(q('.adaptive-aura').classList.contains('color-mode')).toBe(false);
    await click(q('.podcast-capture-note'));
    expect(q('.note-at').textContent).toContain('0:42 · YouTube');
    await setText('[aria-label="New episode note"]','Keep this draft');
    player.currentTime=80;
    await render(true);
    expect(q('.adaptive-aura').classList.contains('color-mode')).toBe(true);
    expect(q('.yt-player-mount')).toBe(mount);
    await click(q('#podcast-tab-player'));
    expect(q('.podcast-capture-note').textContent).toContain('Continue note');
    expect(q('.podcast-capture-note').textContent).toContain('0:42');
    await click(q('.podcast-capture-note'));
    expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Keep this draft');
    await render(false,false);
    expect(q('.adaptive-aura').classList.contains('color-mode')).toBe(false);
    expect(q('.yt-player-mount')).toBe(mount);
    expect(player.pause).not.toHaveBeenCalled();
    expect(q('.podcast-mini-bar').textContent).toContain('YouTube');
  });
  it('shares the labelled mini transport and keeps skip controls independent from expand',async()=>{
    await noteTab();
    const controlNames=(selector:string)=>Array.from(q(selector).querySelectorAll('.mini-skip, .mini-play')).map(el=>el.getAttribute('aria-label'));
    expect(controlNames('.notes-mini-player')).toEqual(['Back 15 seconds','Play','Forward 15 seconds']);
    expect(controlNames('.podcast-mini-bar')).toEqual(controlNames('.notes-mini-player'));
    await click(q('.notes-mini-player [aria-label="Back 15 seconds"]'));
    expect(player.skip).toHaveBeenLastCalledWith(-15);
    await render(true,false);
    await click(q('.podcast-mini-bar [aria-label="Forward 15 seconds"]'));
    expect(player.skip).toHaveBeenLastCalledWith(15);
    expect(expanded).not.toHaveBeenCalled();
    await click(q('.podcast-mini-bar [aria-label="Open podcast player"]'));
    expect(expanded).toHaveBeenCalledWith(true);
    expect(q('.podcast-mini-bar').querySelector('button button')).toBeNull();
  });
  it.each([360,412])('tracks keyboard visual viewport changes without moving or remounting the tab structure at %ipx',async(width)=>{
    const visualViewport=Object.assign(new EventTarget(),{height:844,offsetTop:0,width});
    vi.stubGlobal('visualViewport',visualViewport);
    await render(false,false);await render();
    const sheet=q('.podcast-backdrop'), mount=q('.yt-player-mount'), tabs=q('.podcast-tabs');
    expect(sheet.style.getPropertyValue('--podcast-viewport-height')).toBe('844px');
    await noteTab();
    await setText('[aria-label="New episode note"]','Unfinished note');
    const field=q('[aria-label="New episode note"]'),notesPane=q('#podcast-panel-notes');
    field.focus();
    // Model a textarea that extends below the newly shrunken pane.
    vi.spyOn(field,'getBoundingClientRect').mockReturnValue(new DOMRect(14,380,width-28,110));
    vi.spyOn(notesPane,'getBoundingClientRect').mockReturnValue(new DOMRect(0,100,width,310));
    notesPane.scrollTop=0;
    visualViewport.height=410;visualViewport.offsetTop=20;
    await act(async()=>visualViewport.dispatchEvent(new Event('resize')));
    expect(sheet.style.getPropertyValue('--podcast-viewport-height')).toBe('410px');
    expect(sheet.style.getPropertyValue('--podcast-viewport-top')).toBe('20px');
    expect(notesPane.scrollTop).toBe(92);
    expect(q('.podcast-tabs')).toBe(tabs);
    expect(q('.yt-player-mount')).toBe(mount);
    expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Unfinished note');
    await click(q('#podcast-tab-player'));
    expect(sheet.style.getPropertyValue('--podcast-viewport-height')).toBe('410px');
    await render(false,false);
    expect(sheet.style.getPropertyValue('--podcast-viewport-height')).toBe('');
  });
  it('crops known padded YouTube thumbnails only on the mini-player',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    await render(false,true,{...item,image:'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'});
    expect(q('.notes-mini-player img').classList.contains('mini-thumb-letterboxed')).toBe(true);
    expect(q('.podcast-mini-bar img').classList.contains('mini-thumb-letterboxed')).toBe(true);
    expect(q('.artwork-container img').classList.contains('mini-thumb-letterboxed')).toBe(false);
    await act(async()=>root.unmount());root=createRoot(host);
    await render(false,true,{...item,image:'https://publisher.example/cover.jpg'});
    expect(q('.notes-mini-player img').classList.contains('mini-thumb-letterboxed')).toBe(false);
  });
  it('keeps one Downloaded status and requires confirmation before removing local audio',async()=>{
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL=()=> 'blob:fixture';
      static revokeObjectURL=()=>{};
    });
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    downloadFixture.stored=true;
    await render();
    expect(q('.podcast-source-line').textContent).toContain('Downloaded · RSS audio');
    const remove=q('[aria-label="Remove download"]');
    expect(remove.textContent).toBe('Remove download');
    expect(remove.querySelector('svg.lucide-trash-2')).toBeTruthy();
    expect(q('.player-options-row').textContent).not.toContain('Downloaded');
    await noteTab();await setText('[aria-label="New episode note"]','Keep this note');
    await click(q('#podcast-tab-player'));
    await click(remove);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('notes and playback position'));
    expect(downloadFixture.remove).not.toHaveBeenCalled();
    expect(q('.podcast-source-line').textContent).toContain('Downloaded');
    confirm.mockReturnValue(true);
    await click(remove);
    expect(downloadFixture.remove).toHaveBeenCalledExactlyOnceWith('test-download');
    expect(q('.podcast-storage-message').textContent).toContain('Notes and position kept');
    downloadFixture.stored=false;
    await render();expect(q('[aria-label="Download audio"]')).toBeTruthy();
    await noteTab();expect((q('[aria-label="New episode note"]') as HTMLTextAreaElement).value).toBe('Keep this note');
  });
  it('shows the image fallback if the original episode cover cannot load offline',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    await render(true,true,{...item,image:'https://publisher.example/cover.jpg'});
    const image=q('.artwork-container img');
    expect(image.getAttribute('alt')).toBe(item.title);
    await act(async()=>image.dispatchEvent(new Event('error',{bubbles:true})));
    expect(q('.artwork-container .artwork-placeholder')).toBeTruthy();
    expect(host.querySelector('.artwork-container img')).toBeNull();
  });
  it('prefers saved publisher RSS on the main Play button and falls back visibly on media failure',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    localStorage.setItem('mypro.podcast.guest.'+encodeURIComponent(item.id!)+'.rss',JSON.stringify(downloadFixture.source));
    await render();
    expect(q('.podcast-source-line').textContent).toContain('Streaming · RSS audio');
    await click(q('.master-play-btn'));
    expect(localPlayer.toggle).toHaveBeenCalled();expect(player.toggle).not.toHaveBeenCalled();
    localPlayer.error='RSS media error 2: publisher connection failed.';
    await render();
    expect(q('.player-error').textContent).toContain('Switching to YouTube');
    expect(q('.podcast-source-line').textContent).toContain('YouTube');
    expect(player.play).toHaveBeenCalled();
  });

  it('retries a failed download using the already matched RSS instead of discovery',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    downloadFixture.failed=true;downloadFixture.api=true;
    const saved={...downloadFixture.source,approval:'signed-proof'};
    localStorage.setItem('mypro.podcast.guest.'+encodeURIComponent(item.id!)+'.rss',JSON.stringify(saved));
    await render();await click(q('[aria-label="Download audio"]'));
    expect(downloadFixture.start).toHaveBeenCalledWith('test-download',saved,expect.any(Function));
    expect(downloadFixture.discover).not.toHaveBeenCalled();
  });

  it('uses persisted manual RSS instead of automatic discovery when Download is pressed',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    downloadFixture.api=true;
    const feed=downloadFixture.source.feed;
    localStorage.setItem('mypro.podcast.guest.'+encodeURIComponent('feed:Show'),JSON.stringify(feed));
    downloadFixture.discover.mockResolvedValue({...downloadFixture.source,manualFeed:feed});
    await render();
    await click(q('[aria-label="Download audio"]'));
    expect(downloadFixture.discover).toHaveBeenCalledWith(item.id,expect.any(AbortSignal),feed);
    expect(downloadFixture.start).toHaveBeenCalledWith('test-download',expect.objectContaining({manualFeed:feed}),expect.any(Function));
  });

  it('plays downloaded audio directly in an Android shell instead of copying it through the native bridge',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    vi.stubGlobal('URL',class extends URL {static createObjectURL=()=> 'blob:offline-test';static revokeObjectURL=()=>{};});
    nativeFixture.available=true;downloadFixture.stored=true;
    await render();
    expect(localHook).toHaveBeenLastCalledWith('blob:offline-test',expect.any(Number),expect.any(Number));
    expect(nativeFixture.hook.mock.lastCall?.[0]).toBeNull();
    await click(q('.master-play-btn'));
    expect(localPlayer.toggle).toHaveBeenCalled();
    expect(nativeFixture.player.toggle).not.toHaveBeenCalled();
    expect(player.toggle).not.toHaveBeenCalled();
    expect(q('.podcast-source-line').textContent).toContain('Downloaded');
  });
  it('shows a retry when saved audio cannot be opened and restores playback without redownloading',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    vi.stubGlobal('URL',class extends URL {static createObjectURL=()=> 'blob:offline-test';static revokeObjectURL=()=>{};});
    downloadFixture.stored=true;downloadFixture.openError='Device could not read audio.';
    await render();
    expect(q('.player-error').textContent).toContain('Device could not read audio.');
    expect(q('.master-play-btn').hasAttribute('disabled')).toBe(false);
    downloadFixture.openError=null;
    await click(q('.master-play-btn'));
    expect(localHook).toHaveBeenLastCalledWith('blob:offline-test',expect.any(Number),expect.any(Number));
    expect(localPlayer.play).toHaveBeenCalled();
    expect(downloadFixture.start).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });
  it('retains native online RSS streaming on Android',async()=>{
    await act(async()=>root.unmount());root=createRoot(host);
    nativeFixture.available=true;
    localStorage.setItem('mypro.podcast.guest.'+encodeURIComponent(item.id!)+'.rss',JSON.stringify(downloadFixture.source));
    await render();
    expect(nativeFixture.hook.mock.lastCall?.[0]).toBe(downloadFixture.source.audioUrl);
    expect(localHook.mock.lastCall?.[0]).toBeNull();
    await click(q('.master-play-btn'));
    expect(nativeFixture.player.toggle).toHaveBeenCalled();
  });

});
