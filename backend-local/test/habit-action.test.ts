import { describe, it, expect } from 'vitest';
import { signHabitAction,verifyHabitAction,signReceipt,verifyReceipt } from '../src/notifications/habit-action';
const secret='a'.repeat(64), job='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', device='11111111-2222-3333-4444-555555555555', now=Date.now();
describe('notification capability security',()=>{
  it('restricts actions to signed job and expiry',()=>{
    const token=signHabitAction(job,now+60_000,secret);
    expect(verifyHabitAction(token,secret,now)).toBe(job);
    expect(verifyHabitAction(token,'b'.repeat(64),now)).toBeNull();
    expect(verifyHabitAction(token.replace(job,device),secret,now)).toBeNull();
    expect(verifyHabitAction(token,secret,now+60_000)).toBeNull();
  });
  it('binds receipt to specific device and cannot be used as action',()=>{
    const token=signReceipt(job,device,now+60_000,secret);
    expect(verifyReceipt(token,secret,now)).toEqual({job,device});
    expect(verifyReceipt(token.replace(device,job),secret,now)).toBeNull();
    expect(verifyHabitAction(token,secret,now)).toBeNull();
  });
});
