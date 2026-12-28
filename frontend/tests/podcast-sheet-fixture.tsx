// Test-only entry point served by Vite dev. No live account or publisher audio.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MyProPodcastPlayer } from '../src/components/library/MyProPodcastPlayer';
import { downloadKey, startPodcastDownload } from '../src/lib/offlinePodcasts';
import { installFonts } from '../src/lib/fonts';
import type { LibraryItem } from '../src/types/library';
import '../src/index.css';
import '../src/styles/tokens.css';
import '../src/reading-listening.css';
import '../src/styles/experience.css';
import '../src/styles/sheet-tabs.css';
import '../src/styles/flat-sections.css';

const podcast:LibraryItem = {
  id:'visual-fixture',type:'Podcasts',title:'Communication with intention — listening and speaking with clarity',
  creator:'Sample Studio',podcastName:'Sample Studio',status:'In Progress',progress:0,accessed:'Now',tone:'neutral',
  image:'https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg',youtubeUrl:'https://youtu.be/AAAAAAAAAAA',durationSeconds:100,
};

function silentWav(seconds=100){
  const rate=8000, samples=rate*seconds, bytes=samples*2;
  const data=new ArrayBuffer(44+bytes), v=new DataView(data);
  const tag=(offset:number,value:string)=>Array.from(value).forEach((c,i)=>v.setUint8(offset+i,c.charCodeAt(0)));
  tag(0,'RIFF');v.setUint32(4,36+bytes,true);tag(8,'WAVE');tag(12,'fmt ');
  v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
  v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
  tag(36,'data');v.setUint32(40,bytes,true);
  return data;
}

async function run(){
  installFonts();
  const seconds=new URLSearchParams(location.search).get('large')==='1'?7200:100;
  const audio=silentWav(seconds);
  podcast.durationSeconds=seconds;
  await startPodcastDownload(downloadKey(podcast.id!),{
    feed:'https://publisher.example/feed.xml',guid:'visual-fixture',title:podcast.title,
    audioUrl:'https://publisher.example/fixture.wav',bytes:audio.byteLength,duration:seconds,
  },async()=>new Response(audio,{headers:{'Content-Type':'audio/wav','Content-Length':String(audio.byteLength)}}));
  const colorMode=new URLSearchParams(location.search).get('color')!=='0';
  createRoot(document.getElementById('root')!).render(
    <div className={`app-shell dark-app ${colorMode?'color-mode':''}`}>
      <MyProPodcastPlayer podcast={podcast} isOpen colorMode={colorMode} onClose={()=>{}} onUpdateProgress={()=>{}} onSavePodcastDetails={()=>{}}/>
    </div>);
}
void run().catch(error=>{document.getElementById('root')!.textContent=String(error);});
