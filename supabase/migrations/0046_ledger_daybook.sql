-- Daybook: back up every original ledger record before additive changes. No legacy reclassification.
begin;
set local timezone='UTC';
lock table public.ledger_entries in access exclusive mode;
create schema if not exists mypro_ledger_backup;
revoke all on schema mypro_ledger_backup from public,anon,authenticated,service_role;
create table mypro_ledger_backup.daybook_snapshot (
 id uuid primary key, payload jsonb not null, backed_up_at timestamptz not null default now()
);
alter table mypro_ledger_backup.daybook_snapshot enable row level security;
revoke all on mypro_ledger_backup.daybook_snapshot from public,anon,authenticated,service_role;
insert into mypro_ledger_backup.daybook_snapshot(id,payload) select id,to_jsonb(e) from public.ledger_entries e;
do $$begin
 if exists(select 1 from public.ledger_entries e full join mypro_ledger_backup.daybook_snapshot b using(id) where e.id is null or b.id is null or to_jsonb(e) is distinct from b.payload) then
  raise exception 'Ledger backup verification failed';
 end if;
end$$;
alter table public.ledger_entries add column classification text check(classification is null or length(trim(classification)) between 1 and 100);
alter table public.ledger_entries drop constraint ledger_entries_kind_check;
alter table public.ledger_entries add constraint ledger_entries_kind_check check(kind in ('income','expense','receivable','payable','repayment_in','repayment_out','transfer'));
create or replace function public.ledger_write(p_action text,p_id uuid,p_body jsonb default '{}'::jsonb)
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
  v.classification:=nullif(trim(v.classification),'');
  if p_action='edit' and not (p_body ? 'classification') then v.classification:=old.classification; end if;
  if v.kind not in ('expense','income') then v.classification:=null; end if;
  if p_action='create' and old.id is not null then
    if row(old.kind,old.amount_paise,old.occurred_at,old.person,old.category,old.note,old.due_on,old.iou_id,old.source,old.reference_id,old.status,old.classification)
      is not distinct from row(v.kind,v.amount_paise,v.occurred_at,v.person,v.category,v.note,v.due_on,v.iou_id,v.source,v.reference_id,v.status,v.classification) then return p_id; end if;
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
    insert into ledger_entries(id,user_id,kind,amount_paise,occurred_at,person,category,note,due_on,iou_id,source,reference_id,status,classification)
      values(p_id,u,v.kind,v.amount_paise,v.occurred_at,v.person,v.category,v.note,v.due_on,v.iou_id,v.source,v.reference_id,v.status,v.classification);
  else
    update ledger_entries set kind=v.kind,amount_paise=v.amount_paise,occurred_at=v.occurred_at,person=v.person,category=v.category,note=v.note,
      due_on=v.due_on,iou_id=v.iou_id,source=v.source,reference_id=v.reference_id,status=v.status,classification=v.classification,updated_at=now()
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

-- Confirm no preexisting entry changed, including amounts, original text, timestamps and linkage.
do $$begin
 if exists(select 1 from public.ledger_entries e full join mypro_ledger_backup.daybook_snapshot b using(id) where e.id is null or b.id is null or (to_jsonb(e)-'classification') is distinct from b.payload) then
  raise exception 'Ledger migration changed original entries';
 end if;
end$$;
commit;
