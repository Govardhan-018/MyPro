import { describe, it, expect } from 'vitest';
import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { composeRevisionEssay, type RevisionModelRequest } from '../src/assistant/revision-composer';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const fixture = (pages: number, from = 1) => Array.from({length: pages - from + 1}, (_, i) => ({
  label: 'PARAGRAPH — page ' + (from + i),
  text: ('The fictional reading exercise describes a gardener recording the changes in the soil. A careful observer compares the new observation with the earlier record. ').repeat(15),
  priority: 2,
}));
describe('revision latency benchmark (synthetic source, 30ms provider and 4ms checkpoint latency)', () => {
  it.each([10,77,300])('records stage timings for %s pages', async pages => {
    let modelMs=0, saveMs=0, calls=0, parallel=0, maxParallel=0;
    const start = performance.now();
    const fetchStart = performance.now();
    await sleep(4); // synthetic storage delay; not live storage
    const units = fixture(pages);
    const fetchMs = performance.now() - fetchStart;
    const result = await composeRevisionEssay({
      source:{title:'Synthetic reading exercise',creator:null,type:'book',position:pages},
      units, fingerprint:'baseline-'+pages,
      call: async (request: RevisionModelRequest) => {
        const at=performance.now(); calls++; parallel++; maxParallel=Math.max(maxParallel,parallel);
        await sleep(30); modelMs+=performance.now()-at; parallel--;
        return request.kind==='bridge' ? 'The next observation develops the same idea.' :
          '<section>The fictional gardener records careful observations. Looking at the record reveals how small changes become visible over time. The source illustrates why attention to details matters.</section><continuity>The reading is about observing changes.</continuity>';
      },
      saveCheckpoint: async () => { const at=performance.now(); await sleep(4); saveMs+=performance.now()-at; },
    });
    const record = JSON.stringify({pages,parts:result.partCount,calls,maxParallel,fetchMs:Math.round(fetchMs),modelMs:Math.round(modelMs),saveMs:Math.round(saveMs),wallMs:Math.round(performance.now()-start)});
    console.log(record);
    if (process.env.REVISION_BENCH_LOG) appendFileSync(process.env.REVISION_BENCH_LOG, record+"\n");
    expect(result.content.length).toBeGreaterThan(80);
    expect(result.requestTokenCounts.every(n=>n<=7000)).toBe(true);
  }, 20000);
  it('incremental refresh: saved 59-page note plus pages 60–77',async()=>{
    const source={title:'Synthetic reading exercise',creator:null,type:'book' as const,position:77};
    const previous={label:'Previous saved revision',text:'The fictional gardener compares observations across days. '.repeat(50),priority:10};
    const start=performance.now(); let calls=0, modelMs=0, saveMs=0;
    const timing: Record<string,number>={};
    const result=await composeRevisionEssay({
      source, units:[previous,...fixture(77,60)], priorCoverage:59, fingerprint:'incremental-77', concurrency:2,
      call: async request=>{
        const at=performance.now(); calls++; await sleep(30); modelMs+=performance.now()-at;
        return '<section>The fictional gardener records observations and learns from past entries. The changing conditions provide an example of why careful comparison matters.</section><continuity>The gardener checks the record.</continuity>';
      },
      saveCheckpoint:async()=>{const at=performance.now(); await sleep(4);saveMs+=performance.now()-at;},
      timing:(stage,fields)=>{timing[stage]=fields.ms;},
    });
    const record=JSON.stringify({scenario:'incremental-59-to-77',parts:result.partCount,calls,modelMs:Math.round(modelMs),saveMs:Math.round(saveMs),wallMs:Math.round(performance.now()-start),...timing});
    if(process.env.REVISION_BENCH_LOG) appendFileSync(process.env.REVISION_BENCH_LOG,record+"\n");
    expect(calls).toBeLessThan(10);
    expect(result.requestTokenCounts.every(n=>n<=7000)).toBe(true);
  });
});
