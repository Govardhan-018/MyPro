import {describe,it,expect,vi} from 'vitest';
vi.mock('./shell',()=>({inShell:false,shellVersion:null}));
import {chooseAiSource,routedAi} from './aiRouting';
describe('AI routing',()=>{
  it('uses local automatically when offline and a model is ready',()=>expect(chooseAiSource('auto',false,true)).toBe('On-device'));
  it('never chooses cloud for device mode',()=>{expect(chooseAiSource('device',true,true)).toBe('On-device');expect(()=>chooseAiSource('device',true,false)).toThrow('Download');});
  it('never silently switches explicit cloud mode to local',()=>expect(()=>chooseAiSource('cloud',false,true)).toThrow('internet'));
  it('does not make a cloud call in on-device mode without a model',async()=>{
    const cloud=vi.fn(async()=> 'cloud');
    await expect(routedAi({mode:'device',task:'reader',input:'passage',cloud,onSource:vi.fn()}).promise).rejects.toThrow('Download');
    expect(cloud).not.toHaveBeenCalled();
  });
});
