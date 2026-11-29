-- CRM - Dan Fishburn — migration 042
-- Occupier search package (11/29/2026). From the Nebraska Table TR-Omaha Office
-- search: CoStar candidates, listing-agent outreach and replies ran entirely
-- from chat and a spreadsheet, and the CRM ended the search with one property
-- linked to the project and none of the ten agents on file. Decisions Log,
-- 11/29/2026 entry, gaps (a), (b) and (c).
--
-- 1. project_properties gains the survey fields (gap a):
--      survey_status      candidate → outreach_sent → available / not_available
--                         → on_map; removed. Null = not a survey row (listing
--                         comps and older candidate links keep using `status`).
--      pin_no             map pin number. Assigned automatically, in confirmation
--                         order, the first time a row reaches on_map. NEVER
--                         reused or renumbered (Map SOP 11/29): removing a pin
--                         leaves a gap. projects.survey_pin_seq is the counter,
--                         so a deleted row's number is not handed out again.
--      available_sf, asking_rate, rate_basis, listed_cam  — the facts costing
--                         needs (Search SOP Section 3).
--      est_annual_cost    a confirmed all-in figure from the agent. Left null,
--                         the app computes the estimate from the project's
--                         survey assumptions — never stored, so changing an
--                         assumption re-costs every candidate.
--      listing_contact_id the listing agent asked about this space.
--      outreach_sent_on, reply_received_on, status_note (the one-line compact
--                         Status the map popup shows), removed_reason.
-- 2. projects gains the survey assumptions (the workbook's yellow cells):
--      survey_budget_annual, survey_opex_placeholder ($7.00), survey_mg_addon
--      ($2.00), survey_budget_tolerance_pct (15), survey_pin_seq.
-- 3. property_contacts (gap b; designed 9/16/2026, never built): a person or
--    brokerage tied to a property in a role — listing broker first. Role is
--    free text by design (9/16: genuinely open vocabulary); 'listing broker'
--    is the default. Internal only — never in a client-facing popup.
-- 4. merge_properties / merge_contacts / merge_entities carry the new links
--    (wrapped, the 026/032 way), so a merge never drops a listing broker.
--
-- Run in the Supabase SQL editor (Run without RLS), then:
--   notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 1. Survey fields on project_properties
-- ---------------------------------------------------------------------------
alter table project_properties
  add column if not exists survey_status text,
  add column if not exists pin_no integer,
  add column if not exists available_sf numeric,
  add column if not exists asking_rate numeric,
  add column if not exists rate_basis text,
  add column if not exists listed_cam numeric,
  add column if not exists est_annual_cost numeric,
  add column if not exists listing_contact_id uuid references contacts(id) on delete set null,
  add column if not exists outreach_sent_on date,
  add column if not exists reply_received_on date,
  add column if not exists status_note text,
  add column if not exists removed_reason text;

alter table project_properties drop constraint if exists project_properties_survey_status_check;
alter table project_properties add constraint project_properties_survey_status_check
  check (survey_status is null or survey_status in (
    'candidate', 'outreach_sent', 'available', 'not_available', 'on_map', 'removed'));

-- fs = Full Service; mg = Modified Gross / Plus Utilities / Industrial Gross;
-- nnn = NNN / Single Net; tbd = not quoted (costed like NNN).
alter table project_properties drop constraint if exists project_properties_rate_basis_check;
alter table project_properties add constraint project_properties_rate_basis_check
  check (rate_basis is null or rate_basis in ('fs', 'mg', 'nnn', 'tbd'));

create unique index if not exists project_properties_pin_no_uniq
  on project_properties (project_id, pin_no) where pin_no is not null;
create index if not exists idx_project_properties_listing_contact
  on project_properties (listing_contact_id) where listing_contact_id is not null;

comment on column project_properties.pin_no is
  'Survey map pin number (migration 042). Assigned on first reaching on_map, in confirmation order; never reused or renumbered.';
comment on column project_properties.est_annual_cost is
  'Agent-confirmed all-in annual cost. Null = the app estimates it from the project''s survey assumptions.';

-- ---------------------------------------------------------------------------
-- 2. Survey assumptions on projects
-- ---------------------------------------------------------------------------
alter table projects
  add column if not exists survey_budget_annual numeric,
  add column if not exists survey_opex_placeholder numeric not null default 7.00,
  add column if not exists survey_mg_addon numeric not null default 2.00,
  add column if not exists survey_budget_tolerance_pct numeric not null default 15,
  add column if not exists survey_pin_seq integer not null default 0;

-- Pin numbers: next number on first reaching on_map; an explicitly supplied
-- number (backfilling a map that already exists) is accepted and moves the
-- counter past it; a number, once set, can't change.
create or replace function project_properties_assign_pin()
returns trigger language plpgsql as $$
declare
  v_seq integer;
begin
  if tg_op = 'UPDATE' and old.pin_no is not null
     and new.pin_no is distinct from old.pin_no then
    raise exception 'Pin #% is permanent — pin numbers are never renumbered or cleared (Map SOP).', old.pin_no;
  end if;

  if new.pin_no is null and new.survey_status = 'on_map' then
    update projects set survey_pin_seq = survey_pin_seq + 1
     where id = new.project_id
     returning survey_pin_seq into v_seq;
    new.pin_no := v_seq;
  elsif new.pin_no is not null and (tg_op = 'INSERT' or old.pin_no is null) then
    update projects set survey_pin_seq = greatest(survey_pin_seq, new.pin_no)
     where id = new.project_id;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_project_properties_pin on project_properties;
create trigger trg_project_properties_pin
  before insert or update on project_properties
  for each row execute function project_properties_assign_pin();

-- ---------------------------------------------------------------------------
-- 3. property_contacts
-- ---------------------------------------------------------------------------
create table if not exists property_contacts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id) on delete cascade,
  contact_id uuid references contacts(id) on delete cascade,
  entity_id uuid references entities(id) on delete set null,
  role text not null default 'listing broker',
  is_current boolean not null default true,
  first_seen_on date not null default ((now() at time zone 'America/Chicago')::date),
  last_confirmed_on date,
  notes text,
  source_system text,
  source_record_id text,
  source_batch_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (contact_id is not null or entity_id is not null)
);

-- One row per person (or, with no person yet, per brokerage) per role per property.
create unique index if not exists property_contacts_person_uniq
  on property_contacts (property_id, contact_id, lower(role)) where contact_id is not null;
create unique index if not exists property_contacts_company_uniq
  on property_contacts (property_id, entity_id, lower(role)) where contact_id is null;
create index if not exists idx_property_contacts_contact on property_contacts (contact_id);
create index if not exists idx_property_contacts_entity on property_contacts (entity_id);

alter table property_contacts enable row level security;

comment on table property_contacts is
  'People/companies tied to a property in a role — listing broker first (migration 042, designed 9/16/2026). INTERNAL: never in a client-facing map popup.';

-- ---------------------------------------------------------------------------
-- 4. Merges carry the new links
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'merge_properties_032') then
    alter function merge_properties(uuid, uuid) rename to merge_properties_032;
  end if;
  if not exists (select 1 from pg_proc where proname = 'merge_contacts_014') then
    alter function merge_contacts(uuid, uuid) rename to merge_contacts_014;
  end if;
  if not exists (select 1 from pg_proc where proname = 'merge_entities_032') then
    alter function merge_entities(uuid, uuid) rename to merge_entities_032;
  end if;
end
$$;

create or replace function merge_properties(p_keep_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  n int;
begin
  -- drop the merged record's links the survivor already has, then move the rest
  delete from property_contacts m
   where m.property_id = p_merge_id
     and exists (select 1 from property_contacts k
                  where k.property_id = p_keep_id
                    and lower(k.role) = lower(m.role)
                    and ((m.contact_id is not null and k.contact_id = m.contact_id)
                      or (m.contact_id is null and k.contact_id is null and k.entity_id = m.entity_id)));
  update property_contacts set property_id = p_keep_id, updated_at = now() where property_id = p_merge_id;
  get diagnostics n = row_count;
  return merge_properties_032(p_keep_id, p_merge_id) || jsonb_build_object('property_contacts_moved', n);
end
$$;

create or replace function merge_contacts(p_keep_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  n int;
begin
  delete from property_contacts m
   where m.contact_id = p_merge_id
     and exists (select 1 from property_contacts k
                  where k.contact_id = p_keep_id and k.property_id = m.property_id
                    and lower(k.role) = lower(m.role));
  update property_contacts set contact_id = p_keep_id, updated_at = now() where contact_id = p_merge_id;
  get diagnostics n = row_count;
  update project_properties set listing_contact_id = p_keep_id where listing_contact_id = p_merge_id;
  return merge_contacts_014(p_keep_id, p_merge_id) || jsonb_build_object('property_contacts_moved', n);
end
$$;

create or replace function merge_entities(p_keep_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  n int;
begin
  delete from property_contacts m
   where m.entity_id = p_merge_id and m.contact_id is null
     and exists (select 1 from property_contacts k
                  where k.entity_id = p_keep_id and k.contact_id is null
                    and k.property_id = m.property_id and lower(k.role) = lower(m.role));
  update property_contacts set entity_id = p_keep_id, updated_at = now() where entity_id = p_merge_id;
  get diagnostics n = row_count;
  return merge_entities_032(p_keep_id, p_merge_id) || jsonb_build_object('property_contacts_moved', n);
end
$$;

revoke execute on function
  merge_properties(uuid, uuid), merge_contacts(uuid, uuid), merge_entities(uuid, uuid),
  merge_properties_032(uuid, uuid), merge_contacts_014(uuid, uuid), merge_entities_032(uuid, uuid),
  project_properties_assign_pin()
  from public, anon, authenticated;

-- Existing candidate links: no survey_status (they predate the survey workflow),
-- so nothing about them changes. Nebraska Table's candidates are loaded after
-- deploy with bulk_link_project_candidates, from the survey workbook.

notify pgrst, 'reload schema';
