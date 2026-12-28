import { createHmac, timingSafeEqual } from 'node:crypto';

export function signHabitAction(jobId:string, expiry:number, secret:string):string {
  const value=jobId+'.'+expiry;
  return value+'.'+createHmac('sha256',secret).update('mypro:habit-action:'+value).digest('hex');
}
export function verifyHabitAction(token:string, secret:string, now=Date.now()):string|null {
  const [id,expiry,signature,...rest]=token.split('.');
  if(rest.length || !/^[a-f0-9-]{36}$/i.test(id??'') || !/^\d{13}$/.test(expiry??'') || !/^[a-f0-9]{64}$/.test(signature??'') || Number(expiry)<=now)return null;
  const expected=signHabitAction(id,Number(expiry),secret).split('.')[2];
  return timingSafeEqual(Buffer.from(expected),Buffer.from(signature))?id:null;
}

export function signReceipt(job:string,device:string,expiry:number,secret:string):string {
  const value=[job,device,expiry].join('.');
  return value+'.'+createHmac('sha256',secret).update('mypro:receipt:'+value).digest('hex');
}
export function verifyReceipt(token:string,secret:string,now=Date.now()):{job:string;device:string}|null {
  const [job,device,expiry,sig,...rest]=token.split('.');
  if(rest.length||![job,device].every(v=>/^[a-f0-9-]{36}$/i.test(v??''))||!/^\d{13}$/.test(expiry??'')||Number(expiry)<=now||!(/^[a-f0-9]{64}$/.test(sig??'')))return null;
  const expected=signReceipt(job,device,Number(expiry),secret).split('.')[3];
  return timingSafeEqual(Buffer.from(expected),Buffer.from(sig))?{job,device}:null;
}

/** Separate scope: a ledger snooze token cannot log habits or record repayments. */
export function signLedgerSnooze(jobId:string,expiry:number,secret:string):string {
  const value=jobId+'.'+expiry;
  return value+'.'+createHmac('sha256',secret).update('mypro:ledger-snooze:'+value).digest('hex');
}
export function verifyLedgerSnooze(token:string,secret:string,now=Date.now()):string|null {
  const [id,expiry,signature,...rest]=token.split('.');
  if(rest.length||!(/^[a-f0-9-]{36}$/i.test(id??''))||!(/^\d{13}$/.test(expiry??''))||!(/^[a-f0-9]{64}$/.test(signature??''))||Number(expiry)<=now)return null;
  const expected=signLedgerSnooze(id,Number(expiry),secret).split('.')[2];
  return timingSafeEqual(Buffer.from(expected),Buffer.from(signature))?id:null;
}
