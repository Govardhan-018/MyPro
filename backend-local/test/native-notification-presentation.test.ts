import {describe, expect, it} from 'vitest';
import {formatPaise, ledgerPresentation} from '../src/notifications/presentation';
import {signHabitAction, verifyHabitAction, signLedgerSnooze, verifyLedgerSnooze} from '../src/notifications/habit-action';
const base={person:'Harsha',kind:'payable',remaining:50000n,dueOn:'2026-12-29',today:'2026-12-28',tomorrow:'2026-12-29'};
describe('notification formatting',()=>{
  it('uses exact remaining paise without rounding',()=>{
    expect(formatPaise(123456789n)).toBe('₹12,34,567.89');
    expect(formatPaise(50000n)).toBe('₹500');
    expect(formatPaise(501n)).toBe('₹5.01');
  });
  it('keeps the redacted title separate from the rich title',()=>{
    const p=ledgerPresentation(base);
    expect(p.title).toBe('Pay Harsha tomorrow');
    expect(p.richTitle).toBe('Pay Harsha ₹500 tomorrow');
    expect(p.title).not.toContain('₹');
  });
  it('uses current due date and direction',()=>{
    expect(ledgerPresentation({...base,kind:'receivable',dueOn:base.today}).richTitle).toBe('₹500 from Harsha due today');
    expect(ledgerPresentation({...base,dueOn:'2026-12-27'}).richTitle).toBe('Overdue: pay Harsha ₹500');
  });
  it('scopes tokens to snooze, never habit or repayment',()=>{
    const secret='a'.repeat(40),id='12345678-1234-1234-1234-123456789012',now=1700000000000;
    const token=signLedgerSnooze(id,now+1000,secret);
    expect(verifyLedgerSnooze(token,secret,now)).toBe(id);
    expect(verifyHabitAction(token,secret,now)).toBeNull();
    expect(verifyLedgerSnooze(signHabitAction(id,now+1000,secret),secret,now)).toBeNull();
    expect(verifyLedgerSnooze(token,secret,now+1001)).toBeNull();
    expect(verifyLedgerSnooze(token+'x',secret,now)).toBeNull();
  });
});
