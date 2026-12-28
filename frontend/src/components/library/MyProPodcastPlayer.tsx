import { useRowSwipe } from "../../lib/useRowSwipe";
import { useSheetTabs } from "../../lib/useSheetTabs";
import { animateChange, MOTION, reducedMotion } from "../../lib/experienceMotion";
import { useState, useEffect, useRef, useLayoutEffect, type Ref } from "react";
import { DeliberateSeekBar } from './DeliberateSeekBar';
import { formatPlaybackTime } from './seekGesture';
import { EMPTY_DRAFT, episodeNotesKey, overlayEpisodeNotes, readEpisodeValue, updateEpisodeDraft, writeEpisodeValue, type EpisodeDraft } from './podcastNotes';
import { outbox, uuid, isUuid } from '../../lib/outbox';
import './podcast-player.css';
import {
  Headphones,
  Maximize2,
  Mic,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Download, Moon, StickyNote, Trash2, Wifi,
  Volume2,
  VolumeX,
  X,
  Clock,
  Check,
  CheckCircle2,
  Pencil,
  Save,
  Info,
  Video,
  ChevronDown,
  Search,
  Undo2,
} from "lucide-react";
import type { LibraryItem, NoteItem } from "../../types/library";
import { extractVideoId } from "../../lib/youtube";
import { useLocalAudio } from "../../lib/useLocalAudio";
import { resolvePodcastRss, type PodcastSource } from "../../lib/podcastRss";
import { usePodcastDownload, startPodcastDownload, cancelPodcastDownload, deletePodcastDownload, openPodcastAudio } from "../../lib/offlinePodcasts";
import { discoverPodcastSource, PodcastDiscoveryError, podcastDownloadTransport } from "../../lib/podcastDownloadTransport";
import { useYouTubePlayer } from "../../lib/useYouTubePlayer";
import { nativePodcastAvailable, useNativePodcastAudio } from "../../lib/useNativePodcastAudio";
import { useMediaSession } from "../../lib/useMediaSession";
import { useListeningLog } from "../../lib/listeningLog";
import { api } from "../../lib/api";
import { isApiConfigured } from "../../lib/env";

function YoutubeIcon({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17" />
      <polygon points="10 15 15 12 10 9 10 15" fill="currentColor" />
    </svg>
  );
}

/** Preserve the episode's own cover; offline/missing artwork has a quiet
 * fallback rather than a broken image. A changed URL gets a new attempt. */
function EpisodeArtwork({ src, title, compact = false }: { src: string; title: string; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  // YouTube's 4:3 hq/sd thumbnails contain a 16:9 image surrounded by bars.
  // Crop only these known padded formats when displaying a square mini cover.
  const paddedThumbnail = compact && /^https?:\/\/(?:i\.ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/[^/]+\/(?:hqdefault|sddefault)\.(?:jpg|webp)(?:[?#]|$)/i.test(src);
  return src && !failed ? (
    <img src={src} alt={compact ? "" : title} className={compact ? (paddedThumbnail ? "mini-thumb-letterboxed" : undefined) : "artwork-img"} onError={() => setFailed(true)} />
  ) : (
    <span className={compact ? "mini-artwork-placeholder" : "artwork-placeholder"} aria-hidden="true">
      <Headphones size={compact ? 17 : 48} />
    </span>
  );
}

/** The Notes tab and collapsed bar share the same visual order and transport.
 * Only the collapsed bar has expand and close actions. */
function PodcastMiniPlayer({
  title, artwork, detail, progress, ready, canPlay, playing, finished, onPlay,
  onBack, onForward, onExpand, onClose, elementRef,
}: {
  title: string; artwork: string; detail: string; progress: number;
  ready: boolean; canPlay: boolean; playing: boolean; finished: boolean;
  onPlay: () => void; onBack: () => void; onForward: () => void;
  onExpand?: () => void; onClose?: () => void; elementRef?: Ref<HTMLDivElement>;
}) {
  const episode = <><span className="mini-thumb"><EpisodeArtwork key={artwork} src={artwork} title={title} compact /></span>
    <span className="mini-meta"><strong>{title}</strong><span>{detail}</span></span></>;
  return (
    <div className={`podcast-transport-mini ${onExpand ? "podcast-mini-bar" : "notes-mini-player"}`} ref={elementRef} aria-label="Episode playback">
      {onExpand ? <button type="button" className="mini-episode" onClick={onExpand} aria-label="Open podcast player">{episode}</button> : <div className="mini-episode">{episode}</div>}
      <button type="button" className="mini-skip" aria-label="Back 15 seconds" disabled={!ready} onClick={onBack}><RotateCcw size={18}/><span>15s</span></button>
      <button type="button" className="mini-play" aria-label={finished ? "Replay" : playing ? "Pause" : "Play"} disabled={!canPlay} onClick={onPlay}>
        {finished ? <RotateCcw size={19}/> : playing ? <Pause size={19} fill="currentColor"/> : <Play size={19} fill="currentColor"/>}
      </button>
      <button type="button" className="mini-skip" aria-label="Forward 15 seconds" disabled={!ready} onClick={onForward}><RotateCw size={18}/><span>15s</span></button>
      {onClose && <button type="button" className="mini-close" aria-label="Close player" onClick={onClose}><X size={16}/></button>}
      <span className="mini-progress" aria-hidden="true" style={{ width: `${progress}%` }} />
    </div>
  );
}

interface MyProPodcastPlayerProps {
  podcast: LibraryItem;
  isOpen: boolean;
  onClose: () => void;
  onUpdateProgress: (
    title: string,
    currentTimeSeconds: number,
    durationSeconds: number,
  ) => void;
  onSavePodcastDetails: (updatedPodcast: LibraryItem) => void;
  onNotesChange?: (notes:NoteItem[])=>void;
  colorMode?: boolean;
  /** When false the player is minimised to the persistent mini bar. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Every podcast in the library, for the previous/next controls. */
  queue?: LibraryItem[];
  /** Open another episode in this same player. */
  onSelectEpisode?: (item: LibraryItem) => void;
}

export function MyProPodcastPlayer({
  podcast,
  isOpen,
  onClose,
  onUpdateProgress,
  onSavePodcastDetails,
  onNotesChange,
  colorMode = false,
  expanded = true,
  onExpandedChange,
  queue = [],
  onSelectEpisode,
}: MyProPodcastPlayerProps) {
  // No invented length or position: a placeholder here was written straight
  // back to the library, so an episode you had never played claimed to be 38%
  // through a 64-minute show. 0 means "not known yet"; YouTube fills it in.
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(
    podcast.playbackSpeed || 1.0,
  );
  const [playMode, setPlayMode] = useState<"embedded" | "audio">("audio");
  const [volume, setVolume] = useState<number>(85);
  const [isMuted, setIsMuted] = useState(false);

  // Episode notes (sticky-note style). Stored as annotations against this
  // library item — the same table the reader writes to — so they survive a
  // reload and show up in Knowledge, with `page` holding the timestamp in
  // seconds rather than a page number.
  const itemId = podcast.id;
  const canSync = isApiConfigured && !!itemId;
  const notesKey = useRef(episodeNotesKey(itemId ?? podcast.title)).current;
  const [notes, setNotes] = useState<NoteItem[]>(()=>readEpisodeValue(notesKey+'.notes',podcast.notes??[]));
  const notesRef=useRef(notes);
  const [draft, setDraft] = useState<EpisodeDraft>(()=>readEpisodeValue(notesKey+'.draft',EMPTY_DRAFT));
  const draftRef=useRef(draft);
  const [draftSaved,setDraftSaved]=useState(true);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState("");
  const [tab,setTab] = useState<'player'|'notes'>('player');
  const [query,setQuery] = useState('');
  const noteSwipe=useRowSwipe((el)=>el.querySelector<HTMLButtonElement>('[aria-label="Edit note"]')?.click());
  const [undoSeek,setUndoSeek] = useState<number|null>(null);
  const [deleted,setDeleted] = useState<{note:NoteItem;index:number}|null>(null);
  const deletion=useRef<{note:NoteItem;index:number}|null>(null);
  const deleteTimer=useRef<number|undefined>(undefined);
  const mutationVersion=useRef(0);
  const [syncStatus,setSyncStatus]=useState(()=>outbox.status());
  useEffect(()=>outbox.subscribe(setSyncStatus),[]);
  const persistDraft=(next:EpisodeDraft)=>{
    draftRef.current=next;setDraft(next);
    const saved=writeEpisodeValue(notesKey+'.draft',next);setDraftSaved(saved);
    if(!saved)setNotesError('Draft could not be stored on this device. Keep the player open until you save.');
  };

  // Edit Metadata state
  // Every field here is the episode's own. The old placeholders meant an
  // episode added without a link played an unrelated video, and saving the
  // details filed someone else's show name and host under your item.
  const [isEditingMeta, setIsEditingMeta] = useState(false);
  const [youtubeUrl, setYoutubeUrl] = useState(podcast.youtubeUrl || "");
  const [episodeTitle, setEpisodeTitle] = useState(
    podcast.episodeTitle || podcast.title || "",
  );
  const [podcastName, setPodcastName] = useState(podcast.podcastName || "");
  const [creator, setCreator] = useState(podcast.creator || "");
  const [artworkUrl, setArtworkUrl] = useState(podcast.image || "");
  const [description, setDescription] = useState(podcast.description || "");

  const formatTime = formatPlaybackTime;

  const videoId = extractVideoId(youtubeUrl);
  const download = usePodcastDownload(itemId ?? podcast.title);
  const [rssSource,setRssSource]=useState<PodcastSource|null>(()=>readEpisodeValue(notesKey+'.rss',null));
  const [feed,setFeed]=useState(()=>readEpisodeValue(notesKey+'.feed',readEpisodeValue(episodeNotesKey('feed:'+(podcastName||creator||itemId||podcast.title)),'')));
  const [sourceOpen,setSourceOpen]=useState(false),[resolving,setResolving]=useState(false);
  const [sourceError,setSourceError]=useState<string|null>(null);
  const [noPublisherMatch,setNoPublisherMatch]=useState(false);
  const discoveryAbort=useRef<AbortController|null>(null);
  useEffect(()=>()=>discoveryAbort.current?.abort(),[]);
  const [offlineUrl,setOfflineUrl]=useState<string|null>(null);
  const [offlineOpenError,setOfflineOpenError]=useState<string|null>(null);
  const [offlineOpenAttempt,setOfflineOpenAttempt]=useState(0);
  const [nativeOfflineFallback,setNativeOfflineFallback]=useState(false);
  const [preferLocal,setPreferLocal]=useState(true);
  const [streamRss,setStreamRss]=useState(true);
  const [pendingPlay,setPendingPlay]=useState(false);
  const playbackRequested=useRef(false);
  const [discoveringForPlay,setDiscoveringForPlay]=useState(false);
  const [fallbackReason,setFallbackReason]=useState<string|null>(null);
  const [sleepDeadline,setSleepDeadline]=useState<number|null>(null);
  const [sleepAtEnd,setSleepAtEnd]=useState(false);
  const [sleepMenu,setSleepMenu]=useState(false);
  const [storageMessage,setStorageMessage]=useState<string|null>(null);
  const verifiedSource=download.stored?.source??rssSource;
  const localIdentity=verifiedSource?.guid;
  const rssPositionKey=notesKey+'.position.rss.'+encodeURIComponent(localIdentity??'');
  const selectedOffline=Boolean(preferLocal&&download.stored);
  const openingOffline=Boolean(selectedOffline && !offlineUrl && !offlineOpenError);
  const rssUrl=preferLocal?(download.stored?offlineUrl:(streamRss?verifiedSource?.audioUrl??null:null)):null;
  const usingRss=Boolean(rssUrl);
  const useNativeAudio=usingRss&&nativePodcastAvailable&&(!offlineUrl||nativeOfflineFallback);
  const sourceKind=usingRss?'rss' as const:'youtube' as const;
  const sourceId=usingRss?localIdentity:videoId??undefined;
  useEffect(()=>{
    setOfflineOpenError(null);setNativeOfflineFallback(false);
    if(!download.stored){setOfflineUrl(null);return;}
    let active=true;let objectUrl:string|undefined;
    const timer=window.setTimeout(()=>{if(active&&!objectUrl){active=false;setOfflineOpenError('Reading the saved audio timed out. Retry opening it.');}},20000);
    void openPodcastAudio(download.key).then(result=>{
      if(!active)return;
      if(!result)throw new Error('Saved audio could not be found.');
      objectUrl=URL.createObjectURL(result.blob);setOfflineUrl(objectUrl);
    }).catch(e=>{if(active)setOfflineOpenError(e instanceof Error?e.message:'Could not read offline audio.');})
      .finally(()=>window.clearTimeout(timer));
    return()=>{active=false;window.clearTimeout(timer);if(objectUrl)URL.revokeObjectURL(objectUrl);setOfflineUrl(null);};
  },[download.key,download.stored?.file,offlineOpenAttempt]);
  // Search saved episode metadata automatically. A manually supplied official
  // feed is resolved directly (server-side when signed in), never through the directory.
  const findRss=async(mode:'preferred'|'manual'|'auto'='preferred')=>{
    const manual=mode==='manual'||(mode==='preferred'&&Boolean(feed.trim()));
    if(discoveryAbort.current)return;
    if(manual&&!feed.trim()){setSourceOpen(true);return;}
    if(!manual&&!canSync){setSourceOpen(true);setSourceError('Enter the official RSS feed, or sign in for automatic discovery.');return;}
    const ctrl=new AbortController();discoveryAbort.current=ctrl;
    setResolving(true);setSourceError(null);setNoPublisherMatch(false);
    try{
      const direct=async()=>({...await resolvePodcastRss(feed.trim(),episodeTitle,AbortSignal.any([ctrl.signal,AbortSignal.timeout(25000)]),podcast.durationSeconds??0),manualFeed:feed.trim()});
      let found:PodcastSource;
      try { found=canSync ? await discoverPodcastSource(itemId!,ctrl.signal,manual?feed.trim():undefined) : await direct(); }
      catch(e){
        // The browser can still read a public CORS-enabled feed if Render's
        // outbound network is temporarily unavailable. Do not bypass a known
        // mismatch/validation/authorization failure or invoke discovery.
        if(!manual||ctrl.signal.aborted||!(e instanceof TypeError||e instanceof PodcastDiscoveryError&&(e.status??0)>=500))throw e;
        try{found=await direct();}catch{throw e;}
      }
      if(ctrl.signal.aborted)return;
      if(!writeEpisodeValue(notesKey+'.rss',found))throw new Error('Could not save the RSS source on this device.');
      writeEpisodeValue(notesKey+'.feed',found.feed);
      writeEpisodeValue(episodeNotesKey('feed:'+(podcastName||creator||itemId||podcast.title)),found.feed);
      setFeed(found.feed);setRssSource(found);setSourceOpen(false);setFallbackReason(null);setPreferLocal(true);setStreamRss(true);
      return found;
    }catch(e){
      if(!ctrl.signal.aborted){setNoPublisherMatch(e instanceof PodcastDiscoveryError&&e.noMatch);setSourceError(e instanceof Error?e.message:'RSS not available.');setSourceOpen(true);}
    }finally{discoveryAbort.current=null;setResolving(false);}
  };
  const prettyBytes=(bytes:number)=>bytes>=1e6?`${(bytes/1e6).toFixed(1)} MB`:`${Math.round(bytes/1000)} KB`;
  const downloadAudio=async()=>{
    if(discoveryAbort.current){discoveryAbort.current.abort();return;}
    if(download.state.phase==='downloading'){cancelPodcastDownload(download.key);return;}
    if(download.stored){setSourceOpen(v=>!v);return;}
    const found=rssSource&&(!feed.trim()||rssSource.feed===feed.trim()||rssSource.manualFeed===feed.trim())?rssSource:await findRss();
    if(!found)return;
    setSourceError(null);setStorageMessage(null);setPreferLocal(true);
    await startPodcastDownload(download.key,found,podcastDownloadTransport(itemId,updated=>{writeEpisodeValue(notesKey+'.rss',updated);setRssSource(updated);})).catch(e=>setSourceError(e instanceof Error?e.message:'Download failed.'));
  };
  const removeDownload=async()=>{
    if(!window.confirm('Remove the downloaded audio from this device? Your notes and playback position will be kept.'))return;
    try{await deletePodcastDownload(download.key);setPreferLocal(false);setStorageMessage('Audio removed. Notes and position kept.');}
    catch(e){setSourceError(e instanceof Error?e.message:'Could not remove download.');}
  };

  /**
   * The one playback state.
   *
   * The clock, scrubber and speed control all describe what the YouTube
   * player is actually doing. There used to be a second copy of `playing`
   * and `currentTime` mirrored into this component's state by two effects;
   * they could — and did — drift out of step with the player, so they are
   * gone and everything below reads the hook directly.
   */
  const youtubePlayback = useYouTubePlayer({
    videoId: usingRss || (preferLocal&&download.stored) ? null : videoId,
    startAt: podcast.currentTimeSeconds || 0,
    rate: playbackSpeed,
  });
  // A completed download is already a seekable local Blob. Playing it directly
  // avoids copying a 100+ MB file across the WebView/native bridge on every play.
  // Native still owns online RSS and is an explicit fallback for local decoding.
  const browserAudio=useLocalAudio(usingRss&&!useNativeAudio?rssUrl:null,readEpisodeValue(rssPositionKey,0),playbackSpeed);
  const nativeAudio=useNativePodcastAudio(useNativeAudio?rssUrl:null,readEpisodeValue(rssPositionKey,0),playbackSpeed,{title:episodeTitle||podcast.title,artist:creator||podcastName,artwork:podcast.image,duration:verifiedSource?.duration??0});
  const localPlayback=useNativeAudio?nativeAudio:browserAudio;
  const playback=usingRss||selectedOffline?localPlayback:youtubePlayback;
  const isPlaying = playback.playing;
  const hasMedia=usingRss||selectedOffline||Boolean(videoId);


  // YouTube knows the real length; the stored one is a guess until it loads.
  const totalDuration = playback.duration || (usingRss||preferLocal&&download.stored?verifiedSource?.duration:podcast.durationSeconds) || 0;
  // A stored position past the real length (the link changed, or the duration
  // was only ever an estimate) would read as "100% listened" with the scrubber
  // stuck at the end, so it is clamped for display.
  const currentTime = totalDuration
    ? Math.min(playback.currentTime, totalDuration)
    : playback.currentTime;
  const finished = playback.ended || (!isPlaying && totalDuration>0 && currentTime>=totalDuration-0.5);
  const togglePlayback=()=>{
    if(openingOffline)return;
    playbackRequested.current=true;
    if(preferLocal&&download.stored&&offlineOpenError){setOfflineOpenError(null);setOfflineOpenAttempt(v=>v+1);setPendingPlay(true);return;}
    if (!usingRss && !selectedOffline && !fallbackReason && !verifiedSource && (canSync||Boolean(feed.trim())) && !noPublisherMatch && !resolving) {
      setDiscoveringForPlay(true);
      setPendingPlay(true);
      void findRss().then(found=>{
        if(found){setPreferLocal(true);setStreamRss(true);}
        else {setFallbackReason('No playable RSS source found. Using YouTube.');setPlayMode('embedded');}
      }).finally(()=>setDiscoveringForPlay(false));
      return;
    }
    if(finished){playback.seekTo(0);playback.play();}
    else if(!playback.ready&&!usingRss){setPendingPlay(true);}
    else playback.toggle();
  };
  // A discovered source or fallback may need to initialise asynchronously.
  useEffect(()=>{
    if(!pendingPlay || resolving || discoveringForPlay || openingOffline)return;
    if(preferLocal&&download.stored&&offlineOpenError){setPendingPlay(false);return;}
    if(playback.error){setPendingPlay(false);return;}
    if(playback.ready){setPendingPlay(false);playback.play();}
  },[pendingPlay,resolving,discoveringForPlay,usingRss,openingOffline,offlineOpenError,preferLocal,download.stored,playback.ready,playback.error,playback.play]);
  useEffect(()=>{
    if(!usingRss || offlineUrl || !videoId || !localPlayback.error || localPlayback.error.startsWith('Tap play again'))return;
    localPlayback.pause();
    setFallbackReason(`${localPlayback.error} Switching to YouTube.`);
    setPreferLocal(false);setStreamRss(false);setPlayMode('embedded');setPendingPlay(playbackRequested.current);
  },[usingRss,offlineUrl,videoId,localPlayback.error,localPlayback.pause]);
  const seekWithUndo=(seconds:number)=>{
    setUndoSeek(Math.round(currentTime));
    playback.seekTo(seconds);
  };
  const revertSeek=()=>{
    if(undoSeek===null)return;
    playback.seekTo(undoSeek);setUndoSeek(null);
  };
  const undoSeekTimer=useRef<number|undefined>(undefined);
  useEffect(()=>{
    if(undoSeek===null)return;
    undoSeekTimer.current=window.setTimeout(()=>setUndoSeek(null),7000);
    return ()=>window.clearTimeout(undoSeekTimer.current);
  },[undoSeek]);
  // Each stretch of playback becomes a listening session (week/month stats).
  useListeningLog(podcast.id, !usingRss&&youtubePlayback.playing, youtubePlayback.currentTime,"youtube",videoId??undefined);
  useListeningLog(podcast.id, usingRss&&localPlayback.playing, localPlayback.currentTime,"rss",localIdentity);

  // Depend on the callbacks, not on `playback`: that object changes identity
  // every time the position ticks, which re-applied the rate and re-ran
  // `unMute()` twice a second for the whole episode.
  const { setRate: setPlayerRate, setVolume: setPlayerVolume, ready: transportReady } = playback;
  const playerReady=transportReady&&(!selectedOffline||usingRss);
  useEffect(() => {
    if (playerReady) setPlayerRate(playbackSpeed);
  }, [playbackSpeed, playerReady, setPlayerRate]);

  useEffect(() => {
    if (playerReady) setPlayerVolume(volume, isMuted);
  }, [volume, isMuted, playerReady, setPlayerVolume]);

  // Synchronize progress to parent on time change. The parent's write-back is
  // debounced, so this stays a cheap in-memory update.
  useEffect(() => {
    if (!isOpen || !totalDuration || !playerReady) return;
    if(usingRss){writeEpisodeValue(rssPositionKey,Math.round(currentTime));return;}
    onUpdateProgress(podcast.title, Math.round(currentTime), totalDuration);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime, totalDuration, isOpen, playerReady, usingRss, rssPositionKey]);

  const toastTimer = useRef<number | undefined>(undefined);
  const triggerToast = (msg: string) => {
    setToastMessage(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(""), 2400);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Skip handlers
  const handleSkipBackward = () => {
    playback.skip(-15);
    triggerToast("Skipped back 15s");
  };

  const handleSkipForward = () => {
    playback.skip(15);
    triggerToast("Skipped forward 15s");
  };

  useEffect(()=>{
    if(!sleepDeadline&&!sleepAtEnd)return;
    const check=()=>{if((sleepDeadline&&Date.now()>=sleepDeadline)||(sleepAtEnd&&finished)){playback.pause();setSleepDeadline(null);setSleepAtEnd(false);}};
    check();const interval=window.setInterval(check,1000);document.addEventListener('visibilitychange',check);
    return()=>{window.clearInterval(interval);document.removeEventListener('visibilitychange',check);};
  },[sleepDeadline,sleepAtEnd,finished,playback.pause]);
  // Speed cycle
  const speeds = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  const cycleSpeed = () => {
    const idx = speeds.indexOf(playbackSpeed);
    const nextSpeed = speeds[(idx + 1) % speeds.length];
    setPlaybackSpeed(nextSpeed);
    triggerToast(`${nextSpeed}x playback speed`);
  };

  // Generate Timestamped YouTube Link
  const getTimestampedYoutubeUrl = () => {
    const cleanUrl = youtubeUrl.trim();
    const roundSeconds = Math.round(usingRss ? (podcast.currentTimeSeconds??0) : currentTime);
    if (!cleanUrl) return `https://www.youtube.com?t=${roundSeconds}s`;
    
    // Check if URL already has query parameters
    const separator = cleanUrl.includes("?") ? "&" : "?";
    // Strip existing &t= parameter if present
    const base = cleanUrl.replace(/[?&]t=[0-9smh]+/g, "");
    const baseSep = base.includes("?") ? "&" : "?";
    return `${base}${baseSep}t=${roundSeconds}s`;
  };

  // Open the episode on YouTube at the current timestamp.
  const handleOpenInYouTube = () => {
    const ytUrl = getTimestampedYoutubeUrl();
    window.open(ytUrl, "_blank", "noopener,noreferrer");
  };

  /* ----- Episode queue --------------------------------------------------
   * The library's podcasts in order. Selecting one replaces this player's
   * item, which remounts it (App keys the player by item) — so the previous
   * episode's YouTube player is destroyed rather than left playing.
   * -------------------------------------------------------------------- */
  const queueIndex = queue.findIndex(
    (item) => (item.id ?? item.title) === (podcast.id ?? podcast.title),
  );
  const previousEpisode = queueIndex > 0 ? queue[queueIndex - 1] : null;
  const nextEpisode =
    queueIndex !== -1 && queueIndex < queue.length - 1 ? queue[queueIndex + 1] : null;
  const goToEpisode = (item: LibraryItem | null) => {
    if (!item || !onSelectEpisode) return;
    onSelectEpisode(item);
  };

  // Hand playback to the OS media controls (lock screen, notification shade,
  // headset keys) while an episode is open — the Spotify-style control surface.
  useMediaSession({
    active: isOpen && usingRss && !useNativeAudio,
    title: episodeTitle || podcast.title || "Podcast",
    artist: creator || podcastName,
    album: podcastName,
    artwork: podcast.image,
    playing: isPlaying,
    duration: totalDuration,
    position: currentTime,
    playbackRate: playbackSpeed,
    onPlay: () => {if(finished)playback.seekTo(0);playback.play();},
    onPause: () => playback.pause(),
    onSeekBackward: () => playback.skip(-15),
    onSeekForward: () => playback.skip(15),
    onSeekTo: (seconds) => playback.seekTo(seconds),
  });

  /* Notes use the same durable per-user outbox as the reader. The local
     snapshot is never overwritten by a response that predates a local edit. */
  const mirrorToItem=(updated:NoteItem[])=>{
    mutationVersion.current++;
    notesRef.current=updated;setNotes(updated);
    if(!writeEpisodeValue(notesKey+'.notes',updated))setNotesError('Local note cache could not be saved.');
    if(onNotesChange)onNotesChange(updated);
    else onSavePodcastDetails({...podcast,notes:updated,currentTimeSeconds:usingRss?podcast.currentTimeSeconds:Math.round(currentTime),durationSeconds:usingRss?podcast.durationSeconds:totalDuration,playbackSpeed});
  };
  useEffect(()=>{
    if(!canSync||!itemId)return;
    let active=true;const version=mutationVersion.current;
    api.reader.annotations(itemId).then(rows=>{
      if(!active||version!==mutationVersion.current)return;
      const server=rows.filter(row=>row.kind==='note').map(row=>({id:row.id,page:row.page??0,text:row.body??row.anchor_text??'',createdAt:row.created_at,playbackSource:row.playback_source??undefined,playbackSourceId:row.playback_source_id??undefined}));
      const merged=overlayEpisodeNotes(server,outbox.pendingFor(itemId));
      notesRef.current=merged;setNotes(merged);writeEpisodeValue(notesKey+'.notes',merged);
    }).catch(()=>{if(active)setNotesError('Saved notes could not be refreshed. Showing the device copy.');});
    return ()=>{active=false;};
  },[canSync,itemId,notesKey]);

  const addNote=()=>{
    const text=draftRef.current.text.trim();
    if(!text)return;
    if(text.length>50000){setNotesError('Keep notes within 50,000 characters.');return;}
    const note:NoteItem={id:uuid(),page:draftRef.current.at??Math.round(currentTime),text,createdAt:new Date().toISOString(),playbackSource:draftRef.current.source??sourceKind,playbackSourceId:draftRef.current.sourceId??sourceId};
    if(canSync&&itemId&&!outbox.push({kind:'annotation.create',itemId,body:{id:note.id,kind:'note',page:note.page,paragraph:0,body:text,playback_source:note.playbackSource,playback_source_id:note.playbackSourceId}})){
      setNotesError('Could not queue note for sync. Your draft is still here.');return;
    }
    mirrorToItem([note,...notesRef.current]);
    persistDraft({...draftRef.current,text:'',at:null,source:undefined,sourceId:undefined});
    setNotesError(null);triggerToast(canSync?'Note queued for Knowledge':'Note saved on this device');
  };
  const saveNoteEdit=(id:string)=>{
    const text=draftRef.current.editText?.trim()??'';
    if(!text||text.length>50000){setNotesError('Enter a note of 1–50,000 characters.');return;}
    if(canSync&&itemId&&isUuid(id)&&!outbox.push({kind:'annotation.update',itemId,annotationId:id,body:{body:text}})){
      setNotesError('Could not queue edit; draft retained.');return;
    }
    mirrorToItem(notesRef.current.map(n=>n.id===id?{...n,text}:n));
    persistDraft({...draftRef.current,editId:null,editText:''});setNotesError(null);
  };
  // Wait out the Undo window before deleting the actual annotation, so Undo
  // preserves the original row id, timestamp, tags and creation date.
  const commitDeletion=()=>{
    const entry=deletion.current;if(!entry)return;
    deletion.current=null;window.clearTimeout(deleteTimer.current);
    if(canSync&&itemId&&isUuid(entry.note.id)&&!outbox.push({kind:'annotation.delete',itemId,annotationId:entry.note.id})){
      const restored=[...notesRef.current];restored.splice(entry.index,0,entry.note);mirrorToItem(restored);
      setNotesError('Delete could not be queued; the note was restored.');
    }
    setDeleted(null);
  };
  const deleteNote=(id:string)=>{
    if(deletion.current)commitDeletion();
    const index=notesRef.current.findIndex(n=>n.id===id);if(index<0)return;
    const entry={note:notesRef.current[index],index};
    deletion.current=entry;setDeleted(entry);
    mirrorToItem(notesRef.current.filter(n=>n.id!==id));
    if(draftRef.current.editId===id)persistDraft({...draftRef.current,editId:null,editText:''});
    deleteTimer.current=window.setTimeout(commitDeletion,7000);
  };
  const undoDelete=()=>{
    const entry=deletion.current;if(!entry)return;
    window.clearTimeout(deleteTimer.current);deletion.current=null;setDeleted(null);
    const restored=[...notesRef.current];restored.splice(entry.index,0,entry.note);mirrorToItem(restored);
  };
  useEffect(()=>()=>{window.clearTimeout(deleteTimer.current);
    const entry=deletion.current;
    if(entry&&canSync&&itemId&&isUuid(entry.note.id))outbox.push({kind:'annotation.delete',itemId,annotationId:entry.note.id});
  },[canSync,itemId]);

  // Save Metadata Changes
  const handleSaveMetadata = () => {
    if(extractVideoId(youtubeUrl)!==extractVideoId(podcast.youtubeUrl||"")){
      if(download.stored||download.state.phase==='downloading'){setSourceError('Remove or cancel this download before changing its YouTube episode.');return;}
      setRssSource(null);setFallbackReason(null);setStreamRss(true);setPreferLocal(true);writeEpisodeValue(notesKey+'.rss',null);
    }
    const updated: LibraryItem = {
      ...podcast,
      notes:notesRef.current,
      title: episodeTitle,
      episodeTitle,
      podcastName,
      creator,
      youtubeUrl,
      image: artworkUrl || podcast.image,
      description,
      currentTimeSeconds: usingRss?podcast.currentTimeSeconds:Math.round(currentTime),
      durationSeconds: usingRss?podcast.durationSeconds:totalDuration,
      playbackSpeed,
      progress: usingRss?podcast.progress:progressPercent,
      accessed: "Just now",
    };
    onSavePodcastDetails(updated);
    setIsEditingMeta(false);
    triggerToast("Podcast details updated");
  };


  // `totalDuration` is 0 until YouTube reports it, so every derived number
  // has to survive that — `0/0` rendered as "NaN% listened".
  const progressPercent = totalDuration
    ? Math.min(100, Math.max(0, Math.round((currentTime / totalDuration) * 100)))
    : 0;
  const remainingSeconds = Math.max(0, totalDuration - currentTime);

  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  // Android Chrome may resize only the visual viewport when the keyboard
  // opens. Fit the entire sheet to that visible area without remounting tabs
  // or changing its height on tab selection.
  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    const viewport = window.visualViewport;
    if (!isOpen || !expanded || !backdrop || !viewport) return;
    let previousHeight = viewport.height;
    const update = () => {
      const shrinking = viewport.height < previousHeight;
      previousHeight = viewport.height;
      backdrop.style.setProperty('--podcast-viewport-height', `${viewport.height}px`);
      backdrop.style.setProperty('--podcast-viewport-top', `${viewport.offsetTop}px`);
      // If the keyboard covers a focused Notes field, scroll only that pane
      // after the new viewport height takes effect, not the sheet or page.
      if (!shrinking) return;
      const focused = document.activeElement;
      const notes = backdrop.querySelector<HTMLElement>('.podcast-notes-panel[data-active="true"]');
      if (!notes || !(focused instanceof HTMLElement) ||
          !notes.contains(focused) || !focused.matches('textarea,input')) return;
      const field = focused.getBoundingClientRect();
      const pane = notes.getBoundingClientRect();
      const stickyBottom = notes.querySelector('.notes-mini-player')?.getBoundingClientRect().bottom ?? pane.top;
      if (field.bottom > pane.bottom - 12) notes.scrollTop += field.bottom - pane.bottom + 12;
      else if (field.top < stickyBottom + 8) notes.scrollTop -= stickyBottom + 8 - field.top;
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      backdrop.style.removeProperty('--podcast-viewport-height');
      backdrop.style.removeProperty('--podcast-viewport-top');
    };
  }, [isOpen, expanded]);
  const swipe = useSheetTabs(panelRef, tab === "player" ? 0 : 1, 2, (i) => setTab(i === 0 ? "player" : "notes"), expanded && !isEditingMeta);
  const miniRef = useRef<HTMLDivElement>(null);
  const expandFrom = useRef<DOMRect|null>(null);
  const drag = useRef<{x:number;y:number;id:number;locked:boolean;offset:number}|null>(null);
  const [dragOffset,setDragOffset] = useState(0);
  const collapse = () => onExpandedChange?.(false);
  const expand = () => { expandFrom.current=miniRef.current?.getBoundingClientRect()??null; onExpandedChange?.(true); };
  useLayoutEffect(()=>{
    const el=panelRef.current, from=expandFrom.current;
    if(!expanded||!el||!from)return;
    expandFrom.current=null;
    const to=el.getBoundingClientRect();
    if(to.width&&to.height)animateChange(el,[{opacity:.6,transformOrigin:"top left",transform:`translate(${from.left-to.left}px,${from.top-to.top}px) scale(${from.width/to.width},${Math.max(.12,from.height/to.height)})`},{opacity:1,transformOrigin:"top left",transform:"none"}],MOTION.panel);
  },[expanded]);
  const finishDrag=(cancel:boolean)=>{
    if(!drag.current)return;
    const offset=drag.current.offset;
    const close=!cancel&&drag.current.locked&&offset>=80;
    drag.current=null;setDragOffset(0);
    if(close)collapse();
    else if(offset&&panelRef.current)animateChange(panelRef.current,[{transform:`translateY(${offset}px)`},{transform:"none"}],MOTION.panel);
  };

  if (!isOpen) return null;

  /*
   * One wrapper, always rendered, expanded or not.
   *
   * It cannot be conditional: changing the shape of the tree around the
   * modal makes React unmount and remount it, which destroys the YouTube
   * iframe inside — so minimising killed the audio outright.
   *
   * Collapsed, the wrapper is `display: contents` (see the stylesheet), so
   * it generates no box at all. That matters because `.modal-backdrop`
   * carries `backdrop-filter`, and a filtered element becomes the containing
   * block for `position: fixed` descendants: the mini bar was being placed
   * against that empty shell instead of the viewport, which put it off the
   * top of the screen. No box, no containing block, no remount.
   */
  return (
    <div
      className={`modal-backdrop podcast-backdrop ${expanded ? "" : "collapsed"}`}
      ref={backdropRef}
      data-no-tab-swipe
    >
      <div
        className={`mypro-podcast-modal adaptive-aura glass-card ${colorMode ? "color-mode" : ""} ${
          expanded ? "" : "collapsed"
        }`}
        ref={panelRef}
        style={{ ...swipe.style, ...(expanded&&dragOffset&&!reducedMotion()?{transform:`translateY(${dragOffset}px)`}:{}) }}
        data-no-tab-swipe
        onPointerDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal={expanded}
        aria-label={episodeTitle||"Podcast player"}
      >
        {/* Same transport as the Notes tab; minimising never remounts the media. */}
        <PodcastMiniPlayer
          title={episodeTitle || podcast.title} artwork={artworkUrl || podcast.image || ""}
          detail={`${usingRss ? "RSS audio" : hasMedia ? "YouTube" : "No source"} · ${formatTime(currentTime)}`}
          progress={progressPercent} ready={hasMedia && playerReady} canPlay={hasMedia && !resolving && !pendingPlay && !openingOffline} playing={isPlaying} finished={finished}
          onPlay={togglePlayback} onBack={handleSkipBackward} onForward={handleSkipForward}
          onExpand={expand} onClose={onClose} elementRef={miniRef}
        />

        {/* Modal Top Header */}
        <div className="podcast-grip" aria-hidden="true"
          onPointerDown={e=>{if(e.button!==0)return;drag.current={x:e.clientX,y:e.clientY,id:e.pointerId,locked:false,offset:0};e.currentTarget.setPointerCapture?.(e.pointerId);}}
          onPointerMove={e=>{const d=drag.current;if(!d||d.id!==e.pointerId)return;const dy=e.clientY-d.y,dx=e.clientX-d.x;if(!d.locked&&Math.abs(dx)>10&&Math.abs(dx)>Math.abs(dy)){drag.current=null;return;}if(!d.locked&&dy>10&&dy>Math.abs(dx))d.locked=true;if(d.locked){d.offset=Math.max(0,dy);setDragOffset(d.offset);}}}
          onPointerUp={()=>finishDrag(false)} onPointerCancel={()=>finishDrag(true)} onLostPointerCapture={()=>finishDrag(true)}><i/></div>
        <div className="podcast-modal-header">
          <div className="header-meta">
            <h2 className="podcast-title-header"><Headphones size={17}/> Listening</h2>
          </div>

          <div className="header-actions">
            <button
              type="button"
              className={`icon-button edit-toggle ${isEditingMeta ? "active" : ""}`}
              onClick={() => setIsEditingMeta((v) => !v)}
              title="Edit Episode & YouTube details"
              aria-label="Edit episode"
            >
              <Pencil size={15} />
            </button>
            <button
              type="button"
              className="icon-button minimize-btn"
              onClick={collapse}
              aria-label="Minimize player"
              title="Minimize"
            >
              <ChevronDown size={18} />
            </button>
            <button
              type="button"
              className="icon-button close-btn"
              onClick={onClose}
              aria-label="Close Player"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {expanded&&!isEditingMeta&&(
          <div className="podcast-tabs" role="tablist" aria-label="Episode sections">
            <button type="button" role="tab" id="podcast-tab-player" aria-selected={tab==='player'} aria-controls="podcast-panel-player" onClick={()=>setTab('player')}>Player</button>
            <button type="button" role="tab" id="podcast-tab-notes" aria-selected={tab==='notes'} aria-controls="podcast-panel-notes" onClick={()=>setTab('notes')}>Notes <span>{notes.length}</span></button>
            <span className="podcast-tab-indicator sheet-tab-indicator" aria-hidden="true"/>
          </div>
        )}

        {/* ================= METADATA EDITOR VIEW ================= */}
        {isEditingMeta && (
          <div className="podcast-editor-pane">
            <div className="editor-heading">
              <h3>Edit Episode & YouTube Link</h3>
              <p>Artwork, link and show details.</p>
            </div>

            <div className="editor-form-grid">
              <label className="editor-field">
                <span>YOUTUBE VIDEO LINK</span>
                <div className="input-with-icon">
                  <YoutubeIcon size={16} />
                  <input
                    value={youtubeUrl}
                    onChange={(e) => setYoutubeUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                  />
                </div>
              </label>

              <label className="editor-field">
                <span>EPISODE TITLE</span>
                <input
                  value={episodeTitle}
                  onChange={(e) => setEpisodeTitle(e.target.value)}
                  placeholder="Episode Title"
                />
              </label>

              <div className="editor-row">
                <label className="editor-field half">
                  <span>PODCAST SHOW</span>
                  <input
                    value={podcastName}
                    onChange={(e) => setPodcastName(e.target.value)}
                    placeholder="e.g. Design Better"
                  />
                </label>
                <label className="editor-field half">
                  <span>HOST / CREATOR</span>
                  <input
                    value={creator}
                    onChange={(e) => setCreator(e.target.value)}
                    placeholder="e.g. Aarron Walter & Eli Woolery"
                  />
                </label>
              </div>

              <label className="editor-field">
                <span>ARTWORK IMAGE URL</span>
                <input
                  value={artworkUrl}
                  onChange={(e) => setArtworkUrl(e.target.value)}
                  placeholder="https://images.unsplash.com/..."
                />
              </label>

              <label className="editor-field">
                <span>PERSONAL NOTES / DESCRIPTION</span>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Key takeaways, references, and notes..."
                />
              </label>
            </div>

            {sourceError&&<p className="composer-error" role="alert">{sourceError}</p>}
            <div className="editor-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setIsEditingMeta(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={handleSaveMetadata}
              >
                <Save size={15} /> Save Details
              </button>
            </div>
          </div>
        )}

        {/*
          ================= PLAYER VIEW =================
          Always mounted, never `display: none`.

          The YouTube iframe lives in here. Unmounting it (the edit pane used
          to replace this whole block) destroys the player, and hiding it with
          `display: none` (which is what minimising did) takes it out of the
          render tree, which the browser treats as a reason to suspend it — so
          the audio stopped the moment you minimised, and the mini bar's play
          button then had nothing left to control. Inactive tabs remain rendered offscreen; minimizing/editing shrinks the viewport to a 1px sliver.
        */}
        <div className={`sheet-tab-viewport podcast-tab-viewport ${isEditingMeta || !expanded ? "stowed" : ""}`} {...swipe.handlers}>
          <div className="sheet-tab-track podcast-tab-track">
        <div
          className="podcast-player-content sheet-tab-panel"
          data-active={tab === "player"}
          style={{ "--panel-index": 0 } as React.CSSProperties}
          id="podcast-panel-player" role="tabpanel" aria-labelledby="podcast-tab-player"
          inert={isEditingMeta || !expanded || tab==='notes'}
          aria-hidden={isEditingMeta || !expanded || tab==='notes'}
        >
            {/* Main Stage: Artwork / Embedded Player.
                One player instance serves both modes — "Audio Only" shrinks it
                rather than unmounting it, so switching never interrupts what
                you are listening to. */}
            <div className="player-stage">
              <div
                className={`yt-player-mount ${playMode === "embedded" && !usingRss ? "visible" : "audio-only"}`}
                ref={youtubePlayback.containerRef}
                aria-hidden={playMode !== "embedded" || usingRss}
              />
              {(pendingPlay||resolving||openingOffline||usingRss&&!playerReady) && !playback.error && <p role="status">Preparing podcast audio…</p>}
              {fallbackReason && !usingRss && <p className="player-error" role="status">{fallbackReason}</p>}
              {preferLocal&&offlineOpenError&&<p className="player-error" role="alert">{offlineOpenError} <button type="button" onClick={()=>{setOfflineOpenAttempt(n=>n+1);setOfflineOpenError(null);}}>Retry opening</button></p>}
              {playback.error && (
                <p className="player-error" role="alert">
                  {playback.error}
                  {offlineUrl&&nativePodcastAvailable&&<button type="button" onClick={()=>{playback.pause();setNativeOfflineFallback(!useNativeAudio);setPendingPlay(true);}}>{useNativeAudio?"Try direct saved audio":"Try Android audio player"}</button>}
                </p>
              )}
              {/* Without a link there is nothing to play, and the transport
                  used to sit there looking functional. */}
              {!hasMedia && (
                <p className="player-error" role="status">
                  No link yet — add one with the pencil above.
                </p>
              )}
              {playMode === "embedded" && !usingRss ? null : (
                <div className="vinyl-artwork-display">
                  <div
                    className={`artwork-container ${isPlaying ? "playing" : ""}`}
                  >
                    <EpisodeArtwork key={artworkUrl || podcast.image} src={artworkUrl || podcast.image || ""} title={episodeTitle || podcast.title}/>

                  </div>
                </div>
              )}

              {/* Title & Show Meta */}
              <div className="player-meta-info">
                {podcastName && <span className="podcast-show-pill">{podcastName}</span>}
                <h3 id="podcast-player-title" className="podcast-episode-title">
                  {episodeTitle || podcast.title}
                </h3>
                {creator && creator !== podcastName && <span className="podcast-creator-name">{creator}</span>}
                <div className="podcast-source-line">
                  {usingRss?<span className="offline-ready"><CheckCircle2 size={14}/> {offlineUrl?"Downloaded · RSS audio":"Streaming · RSS audio"}</span>:selectedOffline?<span className="offline-ready"><CheckCircle2 size={14}/> Downloaded · {offlineOpenError?"Cannot open audio":"Opening audio"}</span>:hasMedia?<span><Wifi size={14}/> YouTube · {noPublisherMatch?'Stream only':verifiedSource?'RSS available':'Streaming'}</span>:<span><Info size={14}/> No audio source</span>}
                  {download.stored&&<button type="button" onClick={()=>{playback.pause();setNativeOfflineFallback(false);setPreferLocal(!selectedOffline);setStreamRss(!selectedOffline);playbackRequested.current=!selectedOffline;setPendingPlay(!selectedOffline);setFallbackReason(selectedOffline?'YouTube selected.':null);setUndoSeek(null);}}>{selectedOffline?'Switch to YouTube':'Play downloaded audio'}</button>}
                  {!download.stored&&verifiedSource&&<button type="button" onClick={()=>{playback.pause();setPreferLocal(!usingRss);setStreamRss(!usingRss);playbackRequested.current=!usingRss;setPendingPlay(!usingRss);setFallbackReason(usingRss?'YouTube selected.':null);}}>{usingRss?'Switch to YouTube':'Play RSS audio'}</button>}
                  {!usingRss&&!selectedOffline&&hasMedia&&<span>Lock-screen playback is available with RSS audio, not YouTube.</span>}
                </div>
              </div>
            </div>

            {/* ================= TIMELINE & PROGRESS ================= */}
            <div className="playback-timeline-section">
              <DeliberateSeekBar current={currentTime} duration={totalDuration} disabled={!playerReady} onSeek={seekWithUndo}/>
              <div className="timeline-labels">
                <span className="time-current">{formatTime(currentTime)}</span>
                <span className="time-progress-stat">
                  {totalDuration ? `${progressPercent}% listened` : "Length unknown"}
                </span>
                <span className="time-remaining">
                  {totalDuration ? `-${formatTime(remainingSeconds)}` : "--:--"}
                </span>
              </div>
              {undoSeek!==null&&<button type="button" className="seek-undo" onClick={revertSeek}><Undo2 size={14}/> Undo seek to {formatTime(undoSeek)}</button>}
            </div>

            {/*
              ================= PLAYBACK CONTROLS =================
              Two rows on purpose. Seven controls in one centred row did not
              fit a phone: the speed and mode pills were clipped off either
              edge and the play button, being the only flexible item, was
              squashed from a 64px circle into a narrow oval. Transport
              (which you reach for constantly) is its own row; speed and
              output mode sit under it.
            */}
            <div className="player-controls-row">
              {/* Previous episode */}
              <button
                type="button"
                className="control-icon-btn episode-step-btn"
                onClick={() => goToEpisode(previousEpisode)}
                disabled={!previousEpisode}
                title={
                  previousEpisode
                    ? `Previous: ${previousEpisode.episodeTitle || previousEpisode.title}`
                    : "No earlier episode"
                }
                aria-label="Previous episode"
              >
                <SkipBack size={18} />
              </button>

              {/* Skip Back 15s */}
              <button
                type="button"
                className="control-icon-btn skip-btn"
                onClick={e=>{const svg=e.currentTarget.querySelector("svg");if(svg)animateChange(svg,[{transform:"rotate(0deg)"},{transform:"rotate(-360deg)"}],MOTION.panel);handleSkipBackward();}}
                title="Rewind 15 seconds" aria-label="Back 15 seconds" disabled={!playerReady}
              >
                <RotateCcw size={20} />
                <span className="skip-number">15s</span>
              </button>

              {/* Master Play / Pause */}
              <button
                type="button"
                className="master-play-btn"
                onClick={togglePlayback}
                disabled={!hasMedia||resolving||pendingPlay||openingOffline}
                aria-label={finished?"Replay":isPlaying?"Pause":"Play"}
                title={finished?"Replay":isPlaying?"Pause":"Play inside MyPro"}
              >
                {finished ? <RotateCcw size={24}/> : isPlaying ? (
                  <Pause key="pause" size={24} fill="currentColor" className="transport-morph" />
                ) : (
                  <Play size={24} fill="currentColor" key="play" className="play-triangle transport-morph" />
                )}
              </button>

              {/* Skip Forward 15s */}
              <button
                type="button"
                className="control-icon-btn skip-btn"
                onClick={e=>{const svg=e.currentTarget.querySelector("svg");if(svg)animateChange(svg,[{transform:"rotate(0deg)"},{transform:"rotate(360deg)"}],MOTION.panel);handleSkipForward();}}
                title="Fast-forward 15 seconds" aria-label="Forward 15 seconds" disabled={!playerReady}
              >
                <RotateCw size={20} />
                <span className="skip-number">15s</span>
              </button>

              {/* Next episode */}
              <button
                type="button"
                className="control-icon-btn episode-step-btn"
                onClick={() => goToEpisode(nextEpisode)}
                disabled={!nextEpisode}
                title={
                  nextEpisode
                    ? `Next: ${nextEpisode.episodeTitle || nextEpisode.title}`
                    : "No later episode"
                }
                aria-label="Next episode"
              >
                <SkipForward size={18} />
              </button>

            </div>

            {finished&&<p className="player-finished-label">Episode complete · Replay</p>}
            <div className="player-options-row">
              {/* Speed selector */}
              <button
                type="button"
                className="control-pill-btn speed-btn"
                onClick={cycleSpeed}
                title="Change Playback Speed" aria-label={`Playback speed ${playbackSpeed} times; change speed`}
              >
                <strong>{playbackSpeed}×</strong><span>Speed</span>
              </button>

              <button type="button" className="control-pill-btn" onClick={()=>setSleepMenu(v=>!v)} aria-expanded={sleepMenu}><Moon size={19}/><span>{sleepDeadline||sleepAtEnd?'Timer set':'Sleep timer'}</span></button>
              <button type="button" className="control-pill-btn" onClick={()=>void (download.stored&&!resolving&&download.state.phase!=='downloading'?removeDownload():downloadAudio())} aria-label={resolving?'Cancel RSS search':download.state.phase==='downloading'?'Cancel download':download.stored?'Remove download':'Download audio'}>{resolving||download.state.phase==='downloading'?<X size={19}/>:download.stored?<Trash2 size={19}/>:<Download size={19}/>}<span>{resolving?'Cancel search':download.state.phase==='downloading'?'Cancel':download.stored?'Remove download':'Download'}</span></button>
            </div>
            {sleepMenu&&<div className="podcast-action-panel" aria-label="Sleep timer options">
              {[15,30,60].map(min=><button key={min} type="button" onClick={()=>{setSleepDeadline(Date.now()+min*60000);setSleepAtEnd(false);setSleepMenu(false);}}>{min} min</button>)}
              <button type="button" onClick={()=>{setSleepDeadline(null);setSleepAtEnd(true);setSleepMenu(false);}}>End of episode</button>
              <button type="button" onClick={()=>{setSleepDeadline(null);setSleepAtEnd(false);setSleepMenu(false);}}>Off</button>
            </div>}
            {download.state.phase==='downloading'&&<div className="podcast-download-status" role="status">
              <progress aria-label="Audio download progress" max={download.state.total??undefined} value={download.state.total?download.state.bytes:undefined}/>
              <span>{prettyBytes(download.state.bytes)}{download.state.total?' / '+prettyBytes(download.state.total):''}</span>
            </div>}
            {(sourceError||download.state.phase==='error')&&<p className="composer-error" role="alert">{sourceError||download.state.error} <button type="button" onClick={()=>void downloadAudio()}>Retry</button></p>}
            {sourceOpen&&<div className="podcast-action-panel podcast-source-panel">
              {download.stored?<><span>{prettyBytes(download.stored.bytes)} on this device</span><button type="button" onClick={()=>void removeDownload()}><Trash2 size={15}/> Remove audio</button></>:<>
                <label>Publisher RSS feed<input type="url" value={feed} placeholder="https://…/podcast/rss" onChange={e=>{setFeed(e.target.value);setRssSource(null);setNoPublisherMatch(false);setFallbackReason(null);setPreferLocal(true);setStreamRss(true);writeEpisodeValue(notesKey+'.rss',null);writeEpisodeValue(notesKey+'.feed',e.target.value);}}/></label>
                <button type="button" disabled={resolving} onClick={()=>void findRss('auto')}>Discover automatically</button>
                <button type="button" disabled={resolving||!feed.trim()} onClick={()=>void findRss('manual')}>Check official RSS</button>
              </>}
              <small>Total podcast storage: {prettyBytes(download.used)}</small>
              {download.all.filter(r=>r.key!==download.key).map(r=><div className="podcast-stored-row" key={r.key}><span>{r.source.title}<small>{prettyBytes(r.bytes)}</small></span><button type="button" aria-label={`Remove ${r.source.title}`} onClick={()=>void deletePodcastDownload(r.key).catch(e=>setSourceError(e instanceof Error?e.message:'Could not remove audio.'))}><Trash2 size={14}/></button></div>)}
              {verifiedSource&&!download.stored&&<small>Matched: {verifiedSource.title}</small>}
              <button type="button" onClick={()=>setSourceOpen(false)}>Close</button>
            </div>}
            {storageMessage&&<p role="status" className="podcast-storage-message">{storageMessage}</p>}
            <button type="button" className="podcast-capture-note" disabled={!playerReady && !draft.text.trim()} onClick={()=>{
              if(!draftRef.current.text.trim())persistDraft({...draftRef.current,at:Math.round(currentTime),source:sourceKind,sourceId});
              setTab('notes');
            }}><StickyNote size={20}/><strong>{draft.text.trim() ? "Continue note" : "Note at this moment"}</strong><span>{formatTime(draft.text.trim() ? draft.at??currentTime : currentTime)}</span></button>
            <div className="podcast-secondary-actions">
              {!usingRss&&<button type="button" onClick={()=>setPlayMode(m=>m==='embedded'?'audio':'embedded')}><Video size={15}/>{playMode==='embedded'?'Artwork':'Video'}</button>}
              {videoId&&<button type="button" onClick={handleOpenInYouTube}><YoutubeIcon size={15}/> YouTube</button>}
              <button type="button" onClick={()=>setSourceOpen(v=>!v)} aria-expanded={sourceOpen}>{download.stored?'Storage':'RSS / Storage'}</button>
            </div>

        </div>

                  <div className="podcast-notes-panel sheet-tab-panel" id="podcast-panel-notes" role="tabpanel" aria-labelledby="podcast-tab-notes"
            data-active={tab === "notes"} style={{ "--panel-index": 1 } as React.CSSProperties}
            inert={isEditingMeta || !expanded || tab !== "notes"} aria-hidden={isEditingMeta || !expanded || tab !== "notes"} data-no-tab-swipe>
            <PodcastMiniPlayer
              title={episodeTitle || podcast.title} artwork={artworkUrl || podcast.image || ""}
              detail={`${usingRss ? "RSS audio" : hasMedia ? "YouTube" : "No source"} · ${formatTime(currentTime)}`}
              progress={progressPercent} ready={hasMedia && playerReady} canPlay={hasMedia && !resolving && !pendingPlay && !openingOffline} playing={isPlaying} finished={finished}
              onPlay={togglePlayback} onBack={handleSkipBackward} onForward={handleSkipForward}
            />
            <div className="podcast-notes-section">
              <div className="podcast-notes-head"><strong>{notes.length} {notes.length===1?'note':'notes'}</strong>
                <span className="podcast-notes-count">{canSync&&syncStatus.pending?'Sync pending':'Knowledge'}</span></div>
              {notesError&&<p className="composer-error" role="alert">{notesError}</p>}
              {canSync&&syncStatus.lastError&&<p className="composer-error" role="status">Sync pending: {syncStatus.lastError}</p>}
              <div className="podcast-note-composer">
                <label className="note-at"><Clock size={14}/> {draft.at===null?'Current position': 'Timestamp locked'} · {formatTime(draft.at??currentTime)} · {(draft.source??sourceKind)==='rss'?'RSS audio':'YouTube'}</label>
                <textarea rows={3} value={draft.text} aria-label="New episode note" onChange={e=>persistDraft(updateEpisodeDraft(draftRef.current,e.target.value,currentTime,sourceKind,sourceId))} placeholder="Write a note…"/>
                <div className="notes-composer-actions"><small>{draft.text?(draftSaved?'Draft autosaved on this device':'Draft not saved') : ''}</small><button type="button" className="primary-button add-note-btn" onClick={addNote} disabled={!draft.text.trim()}><Save size={14}/> Add note</button></div>
              </div>
              <label className="podcast-note-search"><Search size={16}/><input aria-label="Search notes" placeholder="Search notes or timestamp" value={query} onChange={e=>setQuery(e.target.value)}/></label>
              {deleted&&<div className="note-undo" role="status"><span>Note deleted</span><button type="button" onClick={undoDelete}><Undo2 size={14}/> Undo</button></div>}
              <div className="podcast-notes-list">
                {notes.length===0&&<p className="podcast-notes-empty">Notes appear here and in your Knowledge.</p>}
                {notes.length>0&&!notes.some(n=>(n.text+' '+formatTime(n.page)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))&&<p className="podcast-notes-empty">No matching notes.</p>}
                {notes.filter(n=>(n.text+' '+formatTime(n.page)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(note=>(
                  <article className="podcast-note-card" key={note.id} {...noteSwipe} data-no-sheet-swipe>
                    {draft.editId===note.id?<><textarea className="podcast-note-edit" aria-label="Edit note text" autoFocus value={draft.editText??''} onChange={e=>persistDraft({...draftRef.current,editText:e.target.value})}/>
                      <div className="notes-edit-actions"><button type="button" className="secondary-button" onClick={()=>persistDraft({...draftRef.current,editId:null,editText:''})}>Cancel</button><button type="button" className="primary-button" onClick={()=>saveNoteEdit(note.id)}>Save</button></div></>:<p className="podcast-note-text">{note.text}</p>}
                    <div className="podcast-note-foot">
                      <button type="button" className="podcast-note-stamp" disabled={!playerReady||(note.playbackSource??'youtube')!==sourceKind||Boolean(note.playbackSourceId&&note.playbackSourceId!==sourceId)} onClick={()=>{seekWithUndo(note.page);setTab('player');}} aria-label={`Jump to ${formatTime(note.page)}`}><Clock size={13}/> {formatTime(note.page)} · {note.playbackSource==='rss'?'RSS':note.playbackSource==='youtube'?'YouTube':'Legacy'}</button>
                      <div className="podcast-note-actions">
                        <button type="button" aria-label="Edit note" onClick={()=>persistDraft({...draftRef.current,editId:note.id,editText:note.text})}><Pencil size={15}/></button>
                        <button type="button" aria-label="Delete note" onClick={()=>deleteNote(note.id)}><X size={16}/></button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </div>
          </div>
        </div>

        {/* Toast */}
        {toastMessage && (
          <div className="podcast-toast" role="status">
            <CheckCircle2 size={15} />
            <span>{toastMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
}
