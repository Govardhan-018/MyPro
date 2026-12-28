/** Presentation only: never use these strings to validate or deduplicate jobs. */
export function formatPaise(paise: bigint): string {
  const whole = (paise / 100n).toLocaleString('en-IN');
  const fraction = paise % 100n;
  return '₹' + whole + (fraction ? '.' + fraction.toString().padStart(2,'0') : '');
}
export function ledgerPresentation(input: {person:string;kind:string;remaining:bigint;dueOn:string;today:string;tomorrow:string}) {
  const person=Array.from(input.person.replace(/\s+/g,' ').trim()).slice(0,60).join('') || 'your contact';
  const due=input.dueOn===input.today?'today':input.dueOn===input.tomorrow?'tomorrow':input.dueOn<input.today?'overdue':'on '+new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(input.dueOn+'T00:00:00Z'));
  const incoming=input.kind==='receivable';
  const amount=formatPaise(input.remaining);
  return {
    title: incoming ? 'Payment from '+person+(due==='overdue'?' is overdue':' due '+due) : (due==='overdue'?'Overdue payment to '+person:'Pay '+person+' '+due),
    body: incoming?'Money to receive':'Payment reminder',
    richTitle: incoming ? amount+' from '+person+(due==='overdue'?' overdue':' due '+due) : (due==='overdue'?'Overdue: pay '+person+' '+amount:'Pay '+person+' '+amount+' '+due),
    amount, person, due, incoming,
  };
}
