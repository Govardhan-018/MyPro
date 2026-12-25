-- Pocket Tickets: optional due dates and atomic, owner-scoped reminder actions.
-- Keep the existing paise gateway, duplicate checks, RLS and linked-payment rules.
do $$
declare c text;
begin
  select conname into c from pg_constraint where conrelid='public.ledger_entries'::regclass
    and contype='c' and pg_get_constraintdef(oid) like '%due_on IS NOT NULL%' and pg_get_constraintdef(oid) like '%receivable%';
  if c is null then raise exception 'Expected 0041 due date constraint missing'; end if;
  execute format('alter table public.ledger_entries drop constraint %I',c);
end $$;
alter table public.ledger_entries add constraint ledger_due_only_for_iou check(due_on is null or kind in ('receivable','payable'));
alter table public.notification_jobs add column ledger_action text check(ledger_action in ('done','snooze'));
create or replace function public.ledger_sync_reminders(p_user uuid,p_id uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare e ledger_entries; paid bigint; phase integer; due timestamptz; label text; k text; today date;
begin
  if p_id is null then return; end if;
  select * into e from ledger_entries where user_id=p_user and id=p_id and kind in ('receivable','payable');
  select coalesce(sum(amount_paise),0) into paid from ledger_entries where user_id=p_user and iou_id=p_id and status='confirmed';
  update notification_jobs set status='cancelled',reason='Ledger: obligation changed or settled',updated_at=now()
    where user_id=p_user and ledger_iou_id=p_id and status='scheduled'
      and (e.id is null or e.status<>'confirmed' or e.due_on is null or paid>=e.amount_paise or ledger_due_on is distinct from e.due_on);
  if e.id is null or e.status<>'confirmed' or e.due_on is null or paid>=e.amount_paise then return; end if;
  today := (now() at time zone 'Asia/Kolkata')::date;
  for phase in -1..1 loop
    -- Missed pre-due / due-day reminders are not replayed. Overdue is one occurrence.
    if phase<1 and e.due_on+phase<today then continue; end if;
    due := greatest(now(), ((e.due_on+phase)+time '09:00') at time zone 'Asia/Kolkata');
    label := case phase when -1 then 'IOU due tomorrow' when 0 then 'IOU due today' else 'Overdue IOU' end;
    k := 'ledger:'||p_id::text||':'||e.due_on::text||':'||phase::text;
    insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at,ledger_iou_id,ledger_due_on)
      values(p_user,k,jsonb_build_object('title',label,'body',left(e.person,80)||case when e.kind='receivable' then ' · I’ll get' else ' · I’ll give' end,'kind','ledger_nudge','deeplink','/ledger'),
        'reminder',false,due,due,p_id,e.due_on)
    on conflict(user_id,occurrence_key) do update set status='scheduled',
      reason=case when notification_jobs.status='cancelled' then null else notification_jobs.reason end,
      payload=excluded.payload,
      due_at=case when notification_jobs.status='cancelled' then excluded.due_at else notification_jobs.due_at end,
      next_attempt_at=case when notification_jobs.status='cancelled' then excluded.next_attempt_at else notification_jobs.next_attempt_at end,updated_at=now()
      where (notification_jobs.status='scheduled' or (notification_jobs.status='cancelled' and notification_jobs.reason like 'Ledger:%')) and notification_jobs.ledger_action is null;
  end loop;
end $$;

-- Upgrade pending reminders without changing due times. Identify the IOU by person/direction, never amount.
update public.notification_jobs j set payload=j.payload||jsonb_build_object('kind','ledger_nudge','body',left(e.person,80)||case when e.kind='receivable' then ' · I’ll get' else ' · I’ll give' end)
from public.ledger_entries e where e.user_id=j.user_id and e.id=j.ledger_iou_id and j.status='scheduled';

create function public.ledger_reminder_action(p_job uuid,p_action text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid(); j notification_jobs; e ledger_entries; paid bigint; remaining bigint; snooze_at timestamptz;
begin
  if u is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if p_action is null or p_action not in ('done','snooze') then raise exception 'Invalid reminder action'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,0));
  select * into j from notification_jobs where id=p_job and user_id=u and ledger_iou_id is not null;
  if j.id is null or j.notification_id is null or j.due_at>now() or j.status='cancelled' or j.ledger_action is not null then
    return jsonb_build_object('status','obsolete');
  end if;
  select * into e from ledger_entries where user_id=u and id=j.ledger_iou_id and kind in ('receivable','payable') and status='confirmed';
  if e.id is null or e.due_on is null or e.due_on is distinct from j.ledger_due_on or (select body from notifications where id=j.notification_id and user_id=u) is distinct from (left(e.person,80)||case when e.kind='receivable' then ' · I’ll get' else ' · I’ll give' end) then return jsonb_build_object('status','obsolete'); end if;
  select coalesce(sum(amount_paise),0) into paid from ledger_entries where user_id=u and iou_id=e.id and status='confirmed';
  remaining:=e.amount_paise-paid;
  if remaining<=0 then return jsonb_build_object('status','obsolete'); end if;
  update notification_jobs set ledger_action=p_action,updated_at=now() where id=j.id;
  if p_action='done' then
    perform ledger_write('create',j.id,jsonb_build_object('kind',case when e.kind='receivable' then 'repayment_in' else 'repayment_out' end,
      'amount_paise',remaining,'occurred_at',greatest(now(),e.occurred_at),'person',e.person,'category','','note','',
      'iou_id',e.id,'source','manual','status','confirmed'));
    return jsonb_build_object('status','settled','repayment_id',j.id);
  end if;
  snooze_at:=now()+interval '10 minutes';
  insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at,ledger_iou_id,ledger_due_on)
  values(u,'ledger:snooze:'||j.id::text,j.payload,'reminder',false,snooze_at,snooze_at,e.id,e.due_on)
  on conflict(user_id,occurrence_key) do nothing;
  return jsonb_build_object('status','snoozed');
end $$;
revoke all on function public.ledger_reminder_action(uuid,text) from public,anon;
grant execute on function public.ledger_reminder_action(uuid,text) to authenticated;
