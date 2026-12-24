-- Database integrity hardening. Additive; no existing record is deleted or
-- reassigned. The owner is duplicated only to make RLS and owner-filtered
-- queries efficient. Verify it against the referenced record on every new
-- relation, without creating redundant composite indexes on large tables.
-- Existing mismatches remain for explicit owner-reviewed remediation.

create or replace function public.mypro_check_reference_owner()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $$
declare parent_id uuid; parent_owner uuid;
begin
  parent_id := (to_jsonb(new)->>tg_argv[0])::uuid;
  if parent_id is null then return new; end if;
  -- Trigger arguments are static identifiers from this migration, never user SQL.
  execute format('select user_id from public.%I where id=$1 for key share',tg_argv[1])
    into parent_owner using parent_id;
  if parent_owner is null or parent_owner is distinct from new.user_id then
    raise exception 'Related record is unavailable for this owner' using errcode='23503';
  end if;
  return new;
end $$;
revoke all on function public.mypro_check_reference_owner() from public,anon,authenticated,service_role;

-- Since child ownership is checked at creation/change, the owner of referenced
-- data must not be mutable behind that child's back. Ordinary edits, cascade
-- deletes and SET NULL relationships are unchanged.
create or replace function public.mypro_owner_immutable()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership transfer requires a reviewed data migration' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.mypro_owner_immutable() from public,anon,authenticated,service_role;

-- The plan-step receipt column previously had no FK. NOT VALID retains any
-- old dangling references while enforcing all new ones.
alter table public.agent_plan_steps add constraint agent_plan_steps_receipt_fk
  foreign key(invocation_id) references public.skill_invocations(id) on delete set null not valid;
create index if not exists agent_plan_steps_receipt_idx on public.agent_plan_steps(invocation_id) where invocation_id is not null;

do $$
declare r record; t text;
begin
  for r in select * from (values
    ('agent_plan_steps','plan_id','agent_plans'),
    ('agent_plans','conversation_id','assistant_conversations'),
    ('annotations','library_item_id','library_items'),
    ('assistant_messages','conversation_id','assistant_conversations'),
    ('bookmarks','library_item_id','library_items'),
    ('calendar_events','category_id','event_categories'),
    ('email_insights','email_message_id','email_messages'),
    ('email_labels','gmail_account_id','gmail_accounts'),
    ('email_messages','gmail_account_id','gmail_accounts'),
    ('habit_insights','habit_id','habits'),
    ('habit_logs','habit_id','habits'),
    ('interest_findings','interest_id','interests'),
    ('library_revisions','library_item_id','library_items'),
    ('listening_sessions','library_item_id','library_items'),
    ('notification_jobs','notification_id','notifications'),
    ('notifications','schedule_id','assistant_schedules'),
    ('pending_actions','invocation_id','skill_invocations'),
    ('reading_sessions','library_item_id','library_items'),
    ('schedule_runs','schedule_id','assistant_schedules'),
    ('skill_invocations','conversation_id','assistant_conversations'),
    ('skill_invocations','message_id','assistant_messages'),
    ('agent_plan_steps','invocation_id','skill_invocations')
  ) as refs(child,foreign_col,parent)
  loop
    execute format('create trigger %I before insert or update of user_id,%I on public.%I for each row execute function public.mypro_check_reference_owner(%L,%L)',
      'mypro_owner_'||r.foreign_col,r.foreign_col,r.child,r.foreign_col,r.parent);
  end loop;
  foreach t in array array[
    'agent_plans',
    'annotations',
    'assistant_conversations',
    'assistant_messages',
    'assistant_schedules',
    'collections',
    'email_labels',
    'email_messages',
    'event_categories',
    'gmail_accounts',
    'habits',
    'interests',
    'library_items',
    'notifications',
    'skill_invocations',
    'tags',
    'tasks'
  ] loop
    execute format('create trigger mypro_owner_immutable before update of user_id on public.%I for each row execute function public.mypro_owner_immutable()',t);
  end loop;
end $$;

-- Junction tables without user_id are normalized; ensure both ends belong
-- to the same account, including two mailboxes belonging to the same user.
create or replace function public.mypro_check_junction_owner()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare a_owner uuid; b_owner uuid; a_account uuid; b_account uuid;
begin
  if tg_table_name='email_message_labels' then
    select user_id,gmail_account_id into a_owner,a_account from public.email_messages where id=new.email_message_id for key share;
    select user_id,gmail_account_id into b_owner,b_account from public.email_labels where id=new.email_label_id for key share;
    if a_account is null or a_account is distinct from b_account then
      raise exception 'Related record is unavailable for this owner' using errcode='23503';
    end if;
  else
    execute format('select user_id from public.%I where id=$1 for key share',tg_argv[0])
      into a_owner using (to_jsonb(new)->>tg_argv[1])::uuid;
    execute format('select user_id from public.%I where id=$1 for key share',tg_argv[2])
      into b_owner using (to_jsonb(new)->>tg_argv[3])::uuid;
  end if;
  if a_owner is null or a_owner is distinct from b_owner then
    raise exception 'Related record is unavailable for this owner' using errcode='23503';
  end if;
  return new;
end $$;
revoke all on function public.mypro_check_junction_owner() from public,anon,authenticated,service_role;
create trigger mypro_junction_owner before insert or update on public.annotation_tags
  for each row execute function public.mypro_check_junction_owner('annotations','annotation_id','tags','tag_id');
create trigger mypro_junction_owner before insert or update on public.task_tags
  for each row execute function public.mypro_check_junction_owner('tasks','task_id','tags','tag_id');
create trigger mypro_junction_owner before insert or update on public.collection_items
  for each row execute function public.mypro_check_junction_owner('collections','collection_id','library_items','library_item_id');
create trigger mypro_junction_owner before insert or update on public.email_message_labels
  for each row execute function public.mypro_check_junction_owner();

create or replace function public.mypro_mailbox_immutable()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.gmail_account_id is distinct from old.gmail_account_id then
    raise exception 'Mailbox transfer requires a reviewed data migration' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.mypro_mailbox_immutable() from public,anon,authenticated,service_role;
create trigger mypro_mailbox_immutable before update of gmail_account_id on public.email_messages
  for each row execute function public.mypro_mailbox_immutable();
create trigger mypro_mailbox_immutable before update of gmail_account_id on public.email_labels
  for each row execute function public.mypro_mailbox_immutable();

-- Keep the normalized library subtype consistent. Type is already immutable
-- in the API. Details of the wrong category cannot be created or moved.
create or replace function public.mypro_library_type_immutable()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.type is distinct from old.type then
    raise exception 'Library item type cannot be changed; create the correct subtype instead' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.mypro_library_type_immutable() from public,anon,authenticated,service_role;
create trigger mypro_library_type_immutable before update of type on public.library_items
  for each row execute function public.mypro_library_type_immutable();

create or replace function public.mypro_check_library_subtype()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare actual_type text; expected_type text;
begin
  expected_type := case when tg_table_name='library_revisions' then to_jsonb(new)->>'source_type' else tg_argv[0] end;
  select type into actual_type from public.library_items where id=new.library_item_id for key share;
  if actual_type is null or actual_type is distinct from expected_type then
    raise exception 'Library details must match the item type' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.mypro_check_library_subtype() from public,anon,authenticated,service_role;
create trigger mypro_library_subtype before insert or update of library_item_id on public.book_details for each row execute function public.mypro_check_library_subtype('book');
create trigger mypro_library_subtype before insert or update of library_item_id on public.podcast_details for each row execute function public.mypro_check_library_subtype('podcast');
create trigger mypro_library_subtype before insert or update of library_item_id on public.article_details for each row execute function public.mypro_check_library_subtype('article');
create trigger mypro_library_subtype before insert or update of library_item_id on public.note_details for each row execute function public.mypro_check_library_subtype('note');
create trigger mypro_library_subtype before insert or update of library_item_id,source_type on public.library_revisions for each row execute function public.mypro_check_library_subtype();

-- Delivery records intentionally retain device IDs after an expired device
-- is unregistered. Only NEW relationships require an existing same-owner device.
create or replace function public.mypro_check_delivery_owner()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare job_owner uuid; device_owner uuid;
begin
  if tg_op='UPDATE' and new.job_id is not distinct from old.job_id and new.device_id is not distinct from old.device_id then return new; end if;
  select user_id into job_owner from public.notification_jobs where id=new.job_id for key share;
  select user_id into device_owner from public.device_tokens where id=new.device_id for key share;
  if job_owner is null or job_owner is distinct from device_owner then
    raise exception 'Related record is unavailable for this owner' using errcode='23503';
  end if;
  return new;
end $$;
revoke all on function public.mypro_check_delivery_owner() from public,anon,authenticated,service_role;
create trigger mypro_delivery_owner before insert or update of job_id,device_id on public.notification_deliveries
  for each row execute function public.mypro_check_delivery_owner();
create trigger mypro_owner_immutable before update of user_id on public.notification_jobs
  for each row execute function public.mypro_owner_immutable();
create trigger mypro_owner_immutable before update of user_id on public.device_tokens
  for each row execute function public.mypro_owner_immutable();

-- The AI must not receive health data even if an old consent still exists.
-- No health rows are read, updated, or removed. The user-facing health CRUD
-- continues to use its own authenticated RLS policies.
revoke execute on function public.assistant_read_health(uuid) from public,anon,authenticated,service_role;
revoke execute on function public.has_active_health_grant(uuid,text) from public,anon,authenticated,service_role;

