-- Background ledger snooze: service-role only, idempotent, validates the durable
-- original body and current IOU under the same owner lock used by ledger writes.
-- This function cannot settle an IOU or create a repayment.
create or replace function public.ledger_background_snooze(p_job uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j notification_jobs; e ledger_entries; paid bigint; u uuid; retry_at timestamptz;
begin
  select user_id into u from notification_jobs where id=p_job and ledger_iou_id is not null;
  if u is null then return jsonb_build_object('status','obsolete'); end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,0));
  select * into j from notification_jobs where id=p_job and user_id=u and ledger_iou_id is not null for update;
  if j.id is null or j.notification_id is null or j.due_at>now() or j.due_at<now()-interval '24 hours' or j.status in ('cancelled','suppressed','failed') or j.payload->>'kind' is distinct from 'ledger_nudge' then
    return jsonb_build_object('status','obsolete');
  end if;
  if j.ledger_action='snooze' then
    select due_at into retry_at from notification_jobs where user_id=u and occurrence_key='ledger:snooze:'||j.id::text and status not in ('cancelled','failed','suppressed');
    if retry_at is not null then return jsonb_build_object('status','snoozed','due_at',retry_at); end if;
    return jsonb_build_object('status','obsolete');
  end if;
  if j.ledger_action is not null then return jsonb_build_object('status','obsolete'); end if;
  select * into e from ledger_entries where user_id=u and id=j.ledger_iou_id and kind in ('receivable','payable') and status='confirmed';
  if e.id is null or e.due_on is null or e.due_on is distinct from j.ledger_due_on or (select body from notifications where id=j.notification_id and user_id=u) is distinct from (left(e.person,80)||case when e.kind='receivable' then ' · I’ll get' else ' · I’ll give' end) then
    return jsonb_build_object('status','obsolete');
  end if;
  select coalesce(sum(amount_paise),0) into paid from ledger_entries where user_id=u and iou_id=e.id and status='confirmed';
  if paid>=e.amount_paise then return jsonb_build_object('status','obsolete'); end if;
  retry_at:=now()+interval '10 minutes';
  update notification_jobs set ledger_action='snooze',updated_at=now() where id=j.id and user_id=u;
  insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at,ledger_iou_id,ledger_due_on)
    values(u,'ledger:snooze:'||j.id::text,j.payload,'reminder',false,retry_at,retry_at,e.id,e.due_on)
    on conflict(user_id,occurrence_key) do nothing;
  return jsonb_build_object('status','snoozed','due_at',retry_at);
end $$;
revoke all on function public.ledger_background_snooze(uuid) from public,anon,authenticated;
grant execute on function public.ledger_background_snooze(uuid) to service_role;
