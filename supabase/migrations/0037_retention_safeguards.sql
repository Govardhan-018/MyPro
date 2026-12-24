-- Existing scheduled retention must not delete raw personal content merely
-- because it is old. Preserve current content and security/audit records.
-- This migration creates an admin-only PREVIEW routine for additional
-- technical retention. It does not run the routine or schedule new cleanup.

create or replace function public.prune_old_history()
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  -- These were already bounded by 0019. They are generated diagnostics/cache,
  -- not the user's actual schedules, interests, messages or notifications.
  delete from public.schedule_runs where ran_at < now()-interval '120 days';
  delete from public.interventions where created_at < now()-interval '180 days';
  delete from public.research_usage where created_at < now()-interval '90 days';
  delete from public.interest_findings where created_at < now()-interval '120 days';
  perform public.sweep_research_cache();
  -- Intentionally preserve chats, notifications (including read items),
  -- email metadata, receipts and security audit rather than deleting by age.
end $$;
revoke all on function public.prune_old_history() from public,anon,authenticated,service_role;

-- Read-only eligibility view functions use the same criteria for the dry-run
-- and application, so reviewers can see exactly which row counts could change.
create or replace function public.mypro_technical_retention_candidates()
returns table(kind text,id uuid) language sql stable security invoker set search_path=pg_catalog,public as $$
  select 'terminal_job'::text,j.id from public.notification_jobs j
    where j.status in ('sent','failed','cancelled','suppressed')
      and j.updated_at < now()-interval '180 days'
      and j.payload is distinct from '{"retired":true}'::jsonb
      and not exists(select 1 from public.notification_deliveries d where d.job_id=j.id and d.status in ('sending','uncertain'))
  union all
  select 'resolved_plan',p.id from public.agent_plans p
    where p.status in ('completed','failed') and p.completed_at < now()-interval '180 days'
      and not exists(select 1 from public.agent_plan_steps s where s.plan_id=p.id and (
        s.status in ('pending','queued') or exists(select 1 from public.pending_actions a
          where a.invocation_id=s.invocation_id and a.state in ('pending','approved'))))
  union all
  select 'rejected_or_expired_action',a.id from public.pending_actions a
    where a.state in ('rejected','expired') and coalesce(a.resolved_at,a.expires_at) < now()-interval '90 days'
      and (a.args is distinct from '{}'::jsonb or a.result is not null)
  union all
  select 'old_read_receipt',r.id from public.skill_invocations r
    where r.side_effect='read' and r.status in ('success','failed','denied')
      and r.created_at < now()-interval '180 days'
      and (r.args is distinct from '{}'::jsonb or r.result is not null)
      and not exists(select 1 from public.pending_actions a where a.invocation_id=r.id)
      and not exists(select 1 from public.agent_plan_steps s where s.invocation_id=r.id);
$$;
revoke all on function public.mypro_technical_retention_candidates() from public,anon,authenticated,service_role;

create or replace function public.mypro_technical_retention_preview()
returns jsonb language sql stable security invoker set search_path=pg_catalog,public as $$
  with candidates as (select * from public.mypro_technical_retention_candidates())
  select jsonb_build_object(
    'mode','preview',
    'terminal_job_payloads',(select count(*) from candidates where kind='terminal_job'),
    'terminal_delivery_rows',(select count(*) from public.notification_deliveries d join candidates c on c.kind='terminal_job' and c.id=d.job_id),
    'resolved_plans',(select count(*) from candidates where kind='resolved_plan'),
    'resolved_plan_steps',(select count(*) from public.agent_plan_steps s join candidates c on c.kind='resolved_plan' and c.id=s.plan_id),
    'rejected_or_expired_action_payloads',(select count(*) from candidates where kind='rejected_or_expired_action'),
    'old_read_receipt_payloads',(select count(*) from candidates where kind='old_read_receipt')
  )
$$;
revoke all on function public.mypro_technical_retention_preview() from public,anon,authenticated,service_role;

-- Explicit opt-in execution only. Batch sizes keep locks bounded. The job row
-- (dedupe key, state, due time, notification link and reason) is preserved
-- forever, without a large payload. Do not touch uncertain deliveries.
-- All writes and reported counts occur in the same transaction.
create or replace function public.mypro_compact_technical_history(p_apply boolean default false,p_batch integer default 500)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare lim integer; jobs uuid[]; compacted_jobs integer; deliveries_removed integer;
  plans_removed integer; actions_compacted integer; receipts_compacted integer;
begin
  if p_apply is distinct from true then return public.mypro_technical_retention_preview(); end if;
  if not pg_try_advisory_xact_lock(hashtextextended('mypro:technical-retention',0)) then
    return jsonb_build_object('mode','busy');
  end if;
  lim := greatest(1,least(coalesce(p_batch,500),1000));
  select coalesce(array_agg(id),'{}'::uuid[]) into jobs from (
    select j.id from public.notification_jobs j join public.mypro_technical_retention_candidates() c on c.kind='terminal_job' and c.id=j.id
    order by j.updated_at,j.id limit lim for update of j skip locked
  ) locked;
  -- Do not rewrite updated_at: old jobs must never consume today's daily limit.
  with compacted as (
    update public.notification_jobs j set payload='{"retired":true}'::jsonb where j.id=any(jobs)
      and j.status in ('sent','failed','cancelled','suppressed')
      and not exists(select 1 from public.notification_deliveries d where d.job_id=j.id and d.status in ('sending','uncertain'))
    returning j.id
  ) select coalesce(array_agg(id),'{}'::uuid[]),count(*) into jobs,compacted_jobs from compacted;
  delete from public.notification_deliveries where job_id=any(jobs) and status not in ('sending','uncertain');
  get diagnostics deliveries_removed=row_count;
  delete from public.agent_plans where id in (
    select p.id from public.agent_plans p join public.mypro_technical_retention_candidates() c on c.kind='resolved_plan' and c.id=p.id
    order by p.completed_at,p.id limit lim for update of p skip locked
  );
  get diagnostics plans_removed=row_count;
  update public.pending_actions set args='{}'::jsonb,result=null where id in (
    select a.id from public.pending_actions a join public.mypro_technical_retention_candidates() c on c.kind='rejected_or_expired_action' and c.id=a.id
    order by coalesce(a.resolved_at,a.expires_at),a.id limit lim for update of a skip locked
  );
  get diagnostics actions_compacted=row_count;
  update public.skill_invocations set args='{}'::jsonb,result=null where id in (
    select r.id from public.skill_invocations r join public.mypro_technical_retention_candidates() c on c.kind='old_read_receipt' and c.id=r.id
    order by r.created_at,r.id limit lim for update of r skip locked
  );
  get diagnostics receipts_compacted=row_count;
  return jsonb_build_object('mode','applied','terminal_job_payloads',compacted_jobs,
    'terminal_delivery_rows',deliveries_removed,'resolved_plans',plans_removed,
    'rejected_or_expired_action_payloads',actions_compacted,'old_read_receipt_payloads',receipts_compacted);
end $$;
revoke all on function public.mypro_compact_technical_history(boolean,integer) from public,anon,authenticated,service_role;


-- Preview in SQL editor as database owner (no mutations):
-- select public.mypro_technical_retention_preview();
-- Only after owner approval of the policy and preview, run a bounded batch:
-- select public.mypro_compact_technical_history(true,500);
-- Scheduling this function additionally requires explicit approval.
