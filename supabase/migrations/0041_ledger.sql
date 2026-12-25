-- Owner-only personal ledger. Apply after 0034 / 0039; no existing rows changed.
create table public.ledger_entries (
  id uuid primary key,
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  kind text not null check (kind in ('income','expense','receivable','payable','repayment_in','repayment_out')),
  amount_paise bigint not null check (amount_paise between 1 and 1000000000000),
  occurred_at timestamptz not null,
  person text not null check (length(trim(person)) between 1 and 200),
  category text not null default '' check (length(category)<=100),
  note text not null default '' check(length(note)<=2000),
  due_on date,
  iou_id uuid,
  source text not null default 'manual' check(length(trim(source)) between 1 and 60),
  reference_id text check(length(trim(reference_id)) between 1 and 200),
  status text not null default 'confirmed' check(status in ('confirmed','needs_review')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id,id),
  foreign key(user_id,iou_id) references public.ledger_entries(user_id,id) on delete no action,
  check ((kind in ('repayment_in','repayment_out')) = (iou_id is not null)),
  check ((kind in ('receivable','payable')) = (due_on is not null)),
  check (iou_id is distinct from id)
);
create index ledger_owner_time on public.ledger_entries(user_id,occurred_at desc,id);
create index ledger_iou_payments on public.ledger_entries(user_id,iou_id) where iou_id is not null;
create unique index ledger_reference_unique on public.ledger_entries(user_id,lower(trim(reference_id))) where reference_id is not null;
alter table public.ledger_entries enable row level security;
create policy ledger_owner_read on public.ledger_entries for select to authenticated using (auth.uid()=user_id);
revoke all on public.ledger_entries from anon,authenticated;
grant select on public.ledger_entries to authenticated;

-- The existing scheduler drains this durable queue; no second clock or payment integration.
-- Keep ledger metadata independent of payload retention and do not expose personal details in push.
alter table public.notification_jobs add column ledger_iou_id uuid;
alter table public.notification_jobs add column ledger_due_on date;
create index ledger_reminder_jobs on public.notification_jobs(user_id,ledger_iou_id) where ledger_iou_id is not null;

create function public.ledger_sync_reminders(p_user uuid,p_id uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare e ledger_entries; paid bigint; phase integer; due timestamptz; label text; k text; today date;
begin
  if p_id is null then return; end if;
  select * into e from ledger_entries where user_id=p_user and id=p_id and kind in ('receivable','payable');
  select coalesce(sum(amount_paise),0) into paid from ledger_entries where user_id=p_user and iou_id=p_id and status='confirmed';
  update notification_jobs set status='cancelled',reason='Ledger: obligation changed or settled',updated_at=now()
    where user_id=p_user and ledger_iou_id=p_id and status='scheduled'
      and (e.id is null or e.status<>'confirmed' or paid>=e.amount_paise or ledger_due_on is distinct from e.due_on);
  if e.id is null or e.status<>'confirmed' or paid>=e.amount_paise then return; end if;
  today := (now() at time zone 'Asia/Kolkata')::date;
  for phase in -1..1 loop
    -- Missed pre-due / due-day reminders are not replayed. Overdue is one occurrence.
    if phase<1 and e.due_on+phase<today then continue; end if;
    due := greatest(now(), ((e.due_on+phase)+time '09:00') at time zone 'Asia/Kolkata');
    label := case phase when -1 then 'IOU due tomorrow' when 0 then 'IOU due today' else 'Overdue IOU' end;
    k := 'ledger:'||p_id::text||':'||e.due_on::text||':'||phase::text;
    insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at,ledger_iou_id,ledger_due_on)
      values(p_user,k,jsonb_build_object('title',label,'body','Open Ledger to review your outstanding IOU.','kind','reminder','deeplink','/ledger'),
        'reminder',false,due,due,p_id,e.due_on)
    on conflict(user_id,occurrence_key) do update set status='scheduled',reason=null,due_at=excluded.due_at,
      next_attempt_at=excluded.next_attempt_at,updated_at=now()
      where notification_jobs.status='cancelled' and notification_jobs.reason like 'Ledger:%';
  end loop;
end $$;
revoke all on function public.ledger_sync_reminders(uuid,uuid) from public,anon,authenticated;

-- Single create/edit/delete gateway. Lock shares the delivery-worker per-user lock
-- so settling cannot race a pending claim; a delivery already sending cannot be recalled.
create function public.ledger_write(p_action text,p_id uuid,p_body jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid(); old ledger_entries; v ledger_entries; parent ledger_entries; target uuid;
begin
  if u is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if p_id is null then raise exception 'Entry id required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,0));
  select * into old from ledger_entries where user_id=u and id=p_id;
  if p_action='delete' then
    if old.id is null then raise exception 'Entry not found' using errcode='P0002'; end if;
    if exists(select 1 from ledger_entries where user_id=u and iou_id=p_id) then
      raise exception 'Delete or unlink the repayments first' using errcode='23514';
    end if;
    delete from ledger_entries where user_id=u and id=p_id;
    perform ledger_sync_reminders(u,p_id);
    perform ledger_sync_reminders(u,old.iou_id);
    return p_id;
  end if;
  if p_action is null or p_action not in ('create','edit') then raise exception 'Invalid ledger action'; end if;
  if p_action='edit' and old.id is null then raise exception 'Entry not found' using errcode='P0002'; end if;
  if jsonb_typeof(p_body->'amount_paise') is distinct from 'number'
     or (p_body->>'amount_paise') !~ '^[0-9]+$' then raise exception 'Amount must be integer paise'; end if;
  v:=jsonb_populate_record(null::ledger_entries,p_body);
  v.person:=trim(v.person); v.category:=trim(coalesce(v.category,'')); v.note:=trim(coalesce(v.note,''));
  v.source:=trim(coalesce(v.source,'manual')); v.status:=coalesce(v.status,'confirmed');
  v.reference_id:=nullif(trim(v.reference_id),'');
  if p_action='create' and old.id is not null then
    if row(old.kind,old.amount_paise,old.occurred_at,old.person,old.category,old.note,old.due_on,old.iou_id,old.source,old.reference_id,old.status)
      is not distinct from row(v.kind,v.amount_paise,v.occurred_at,v.person,v.category,v.note,v.due_on,v.iou_id,v.source,v.reference_id,v.status) then return p_id; end if;
    raise exception 'Entry request already used' using errcode='23505';
  end if;
  if exists(select 1 from ledger_entries x where x.user_id=u and x.id<>p_id
    and x.kind=v.kind and x.amount_paise=v.amount_paise and x.occurred_at=v.occurred_at
    and lower(x.person)=lower(v.person) and lower(x.category)=lower(v.category) and x.note=v.note
    and x.due_on is not distinct from v.due_on and x.iou_id is not distinct from v.iou_id
    and (x.reference_id is null or v.reference_id is null))
  then raise exception 'This entry already exists' using errcode='23505'; end if;
  if v.iou_id is not null then
    select * into parent from ledger_entries where user_id=u and id=v.iou_id;
    if parent.id is null or parent.status<>'confirmed' or
      not ((parent.kind='receivable' and v.kind='repayment_in') or (parent.kind='payable' and v.kind='repayment_out'))
      or lower(parent.person)<>lower(v.person) or v.occurred_at<parent.occurred_at then
      raise exception 'Repayment must match a confirmed IOU, person, direction and date' using errcode='23514';
    end if;
  end if;
  if p_action='create' then
    insert into ledger_entries(id,user_id,kind,amount_paise,occurred_at,person,category,note,due_on,iou_id,source,reference_id,status)
      values(p_id,u,v.kind,v.amount_paise,v.occurred_at,v.person,v.category,v.note,v.due_on,v.iou_id,v.source,v.reference_id,v.status);
  else
    update ledger_entries set kind=v.kind,amount_paise=v.amount_paise,occurred_at=v.occurred_at,person=v.person,category=v.category,note=v.note,
      due_on=v.due_on,iou_id=v.iou_id,source=v.source,reference_id=v.reference_id,status=v.status,updated_at=now()
      where id=p_id and user_id=u;
  end if;
  -- Validate every touched parent after mutation. Any failure rolls back the entire write.
  for target in select distinct x from unnest(array[p_id,old.iou_id,v.iou_id]) x where x is not null loop
    select * into parent from ledger_entries where user_id=u and id=target;
    if exists(select 1 from ledger_entries r where r.user_id=u and r.iou_id=target and
      (parent.status<>'confirmed' or not ((parent.kind='receivable' and r.kind='repayment_in') or (parent.kind='payable' and r.kind='repayment_out'))
       or lower(r.person)<>lower(parent.person) or r.occurred_at<parent.occurred_at))
    then raise exception 'Existing repayments do not match this IOU' using errcode='23514'; end if;
    if (select coalesce(sum(amount_paise),0) from ledger_entries where user_id=u and iou_id=target and status='confirmed') > parent.amount_paise
    then raise exception 'Repayment exceeds the outstanding amount' using errcode='23514'; end if;
    perform ledger_sync_reminders(u,target);
  end loop;
  return p_id;
end $$;
revoke all on function public.ledger_write(text,uuid,jsonb) from public,anon;
grant execute on function public.ledger_write(text,uuid,jsonb) to authenticated;
