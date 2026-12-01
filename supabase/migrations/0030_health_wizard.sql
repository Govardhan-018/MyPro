-- =====================================================================
-- MyPro — 0030 Health: the swipe wizard, continuations, and the edit window
--
--   health_records gains
--     parent_record_id   — "Continuation" of an earlier sickness (same owner)
--     doctor_visited     — did you see a doctor? (null = not said)
--     hospital_location  — where (doctor/hospital name stays in `doctor`,
--                          the visit date in `consultation_on`)
--     recovery_days      — days it took to recover
--     last_edited_at     — start of the 10-day edit window; reset on every
--                          successful edit. Enforced by the API (backend-render
--                          health module), which answers 403 once it lapses.
--
--   health_medications gains `form` (pills | syrup | other) and `quantity`
--   (pills / fills).
--
--   Severity is normalised to mild | moderate | severe.
--
-- Documents: the app no longer stores or uploads any health documents or
-- photos — the API and UI for them are gone. The `health_documents` table is
-- left in place so nothing already saved is destroyed; drop it yourself once
-- you are sure you do not want those rows:  drop table health_documents;
--
-- APPLY BY HAND in the Supabase SQL editor. Safe to re-run.
-- =====================================================================

alter table health_records
  add column if not exists parent_record_id uuid references health_records(id) on delete set null,
  add column if not exists doctor_visited boolean,
  add column if not exists hospital_location text,
  add column if not exists recovery_days int check (recovery_days is null or recovery_days between 0 and 3650),
  add column if not exists last_edited_at timestamptz;

-- Existing records start their window from their last update.
update health_records set last_edited_at = coalesce(updated_at, created_at) where last_edited_at is null;
alter table health_records alter column last_edited_at set default now();
alter table health_records alter column last_edited_at set not null;

update health_records
   set severity = lower(severity)
 where severity is not null and lower(severity) in ('mild', 'moderate', 'severe');

create index if not exists health_records_parent on health_records (parent_record_id)
  where parent_record_id is not null;

-- A continuation must point at the same owner's record, and never at itself.
create or replace function health_records_parent_check() returns trigger
language plpgsql as $$
begin
  if new.parent_record_id is not null then
    if new.parent_record_id = new.id then
      raise exception 'a record cannot continue itself';
    end if;
    if not exists (
      select 1 from health_records p where p.id = new.parent_record_id and p.user_id = new.user_id
    ) then
      raise exception 'parent record must belong to the same user';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists health_records_parent_check on health_records;
create trigger health_records_parent_check before insert or update on health_records
  for each row execute function health_records_parent_check();

alter table health_medications
  add column if not exists form text check (form is null or form in ('pills', 'syrup', 'other')),
  add column if not exists quantity int check (quantity is null or quantity between 1 and 10000);
