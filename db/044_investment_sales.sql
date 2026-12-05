-- CRM - Dan Fishburn — migration 044
-- Investment Sales Matching (12/5/2026). Design:
-- /1-CRM Build/Investment_Sales_Matching_-_Design.md; Decisions Log 12/5/2026
-- (second pass). Dan's calls: investor buyers live in Requirements; likely
-- sellers are a watch flag on the property (owner_signals hold what the owner
-- says) and become a CS project only at a real seller conversation.
--
-- Stacked on 043 (project archiving, PR #25) — apply 043 first.
--
--   1. requirements gain investor criteria the matcher scores:
--        retail_subtypes     anchored_center / unanchored_strip /
--                            single_tenant_nnn / pad / freestanding /
--                            mixed_use_retail. Blank = not scored.
--        investment_profile  stabilized / value_add / redevelopment.
--                            Blank = not scored.
--        price_basis_note    free text ("all cash", "65% LTV") — not scored.
--   2. properties gain retail_subtype (same vocabulary; when blank the matcher
--      reads it from property_type text) and the seller watch:
--        sale_watch          a / b / c (A = likely seller within 12 months,
--                            B = worth a call, C = watching)
--        sale_watch_reason, sale_watch_since, sale_watch_review_on
--      The review task (one open task, category 'sale_watch') is kept in step
--      by the app (lib/saleWatch.ts), the same pattern as the requirement
--      re-confirm task.
--   3. requirement_match_sends — one row per offering sent to a requirement's
--      party: who sent it (colleagues count), when, how, and the response.
--      property_id is optional for an offering not in the CRM yet
--      (offering_label). One open send per requirement + property + contact.
--   4. merge_properties / merge_contacts carry the sends (wrapped, the
--      026/032/042 way).
--   5. Backfill: The Edge Retail Center → Greg Sutton (REQ-0008), sent
--      9/30/2026 by Mark Seger, no response (LOG-0944).
--
-- Run in the Supabase SQL editor (Run without RLS), then check the
-- VERIFICATION row at the end. notify pgrst is at the bottom.

-- ---------------------------------------------------------------------------
-- 1. Requirements: investor criteria
-- ---------------------------------------------------------------------------
alter table requirements
  add column if not exists retail_subtypes text[] not null default '{}',
  add column if not exists investment_profile text[] not null default '{}',
  add column if not exists price_basis_note text;

alter table requirements drop constraint if exists requirements_retail_subtypes_check;
alter table requirements add constraint requirements_retail_subtypes_check
  check (retail_subtypes <@ array['anchored_center', 'unanchored_strip', 'single_tenant_nnn',
                                  'pad', 'freestanding', 'mixed_use_retail']::text[]);

alter table requirements drop constraint if exists requirements_investment_profile_check;
alter table requirements add constraint requirements_investment_profile_check
  check (investment_profile <@ array['stabilized', 'value_add', 'redevelopment']::text[]);

comment on column requirements.retail_subtypes is
  'Retail product the buyer wants (migration 044). Blank = not scored.';
comment on column requirements.investment_profile is
  'stabilized / value_add / redevelopment (migration 044). Blank = not scored.';
comment on column requirements.price_basis_note is
  'How the buyer pays or finances (all cash, 65% LTV …). Not scored.';

-- ---------------------------------------------------------------------------
-- 2. Properties: retail subtype + seller watch
-- ---------------------------------------------------------------------------
alter table properties
  add column if not exists retail_subtype text,
  add column if not exists sale_watch text,
  add column if not exists sale_watch_reason text,
  add column if not exists sale_watch_since date,
  add column if not exists sale_watch_review_on date;

alter table properties drop constraint if exists properties_retail_subtype_check;
alter table properties add constraint properties_retail_subtype_check
  check (retail_subtype is null or retail_subtype in ('anchored_center', 'unanchored_strip',
        'single_tenant_nnn', 'pad', 'freestanding', 'mixed_use_retail'));

alter table properties drop constraint if exists properties_sale_watch_check;
alter table properties add constraint properties_sale_watch_check
  check (sale_watch is null or sale_watch in ('a', 'b', 'c'));

create index if not exists idx_properties_sale_watch on properties (sale_watch) where sale_watch is not null;

comment on column properties.sale_watch is
  'Seller watch tier (migration 044): a = likely seller within 12 months, b = worth a call, c = watching. Becomes a CS project only at a real seller conversation.';

-- ---------------------------------------------------------------------------
-- 3. Matches sent and responses
-- ---------------------------------------------------------------------------
create table if not exists requirement_match_sends (
  id uuid primary key default gen_random_uuid(),
  display_code text unique,                                  -- SEND-0001
  requirement_id uuid not null references requirements(id) on delete cascade,
  property_id uuid references properties(id) on delete set null,
  offering_label text,                                       -- when not in the CRM yet
  contact_id uuid references contacts(id) on delete set null,
  sent_on date not null default ((now() at time zone 'America/Chicago')::date),
  sent_by text not null default 'Dan',
  channel text,
  response text not null default 'no_response',
  response_on date,
  response_note text,
  pass_reason text,
  activity_id uuid references activity_log(id) on delete set null,
  followup_task_id uuid references tasks(id) on delete set null,
  source_system text,
  source_record_id text,
  source_batch_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (property_id is not null or nullif(trim(offering_label), '') is not null)
);

alter table requirement_match_sends drop constraint if exists rms_channel_check;
alter table requirement_match_sends add constraint rms_channel_check
  check (channel is null or channel in ('email', 'call', 'om_link', 'in_person', 'text', 'other'));
alter table requirement_match_sends drop constraint if exists rms_response_check;
alter table requirement_match_sends add constraint rms_response_check
  check (response in ('no_response', 'interested', 'requested_info', 'toured', 'offer', 'passed'));
alter table requirement_match_sends drop constraint if exists rms_pass_reason_check;
alter table requirement_match_sends add constraint rms_pass_reason_check
  check (pass_reason is null or pass_reason in ('price', 'location', 'tenancy', 'size', 'timing', 'other'));

-- One send per requirement + property + recipient (a re-send updates sent_on).
create unique index if not exists rms_req_prop_contact_uniq
  on requirement_match_sends (requirement_id, property_id, coalesce(contact_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where property_id is not null;
create unique index if not exists rms_req_label_contact_uniq
  on requirement_match_sends (requirement_id, lower(offering_label), coalesce(contact_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where property_id is null;
create index if not exists idx_rms_property on requirement_match_sends (property_id);
create index if not exists idx_rms_contact on requirement_match_sends (contact_id);

alter table requirement_match_sends enable row level security;

comment on table requirement_match_sends is
  'An offering sent to a requirement''s party and the response (migration 044). sent_by records who actually sent it — colleague relationships matter (Sutton runs through Mark Seger).';

-- ---------------------------------------------------------------------------
-- 4. Merges carry the sends
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'merge_properties_042') then
    alter function merge_properties(uuid, uuid) rename to merge_properties_042;
  end if;
  if not exists (select 1 from pg_proc where proname = 'merge_contacts_042') then
    alter function merge_contacts(uuid, uuid) rename to merge_contacts_042;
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
  -- the survivor already has a send for the same requirement + recipient: keep that one
  delete from requirement_match_sends m
   where m.property_id = p_merge_id
     and exists (select 1 from requirement_match_sends k
                  where k.property_id = p_keep_id and k.requirement_id = m.requirement_id
                    and k.contact_id is not distinct from m.contact_id);
  update requirement_match_sends set property_id = p_keep_id, updated_at = now() where property_id = p_merge_id;
  get diagnostics n = row_count;
  return merge_properties_042(p_keep_id, p_merge_id) || jsonb_build_object('match_sends_moved', n);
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
  delete from requirement_match_sends m
   where m.contact_id = p_merge_id
     and exists (select 1 from requirement_match_sends k
                  where k.contact_id = p_keep_id and k.requirement_id = m.requirement_id
                    and k.property_id is not distinct from m.property_id
                    and lower(coalesce(k.offering_label, '')) = lower(coalesce(m.offering_label, '')));
  update requirement_match_sends set contact_id = p_keep_id, updated_at = now() where contact_id = p_merge_id;
  get diagnostics n = row_count;
  return merge_contacts_042(p_keep_id, p_merge_id) || jsonb_build_object('match_sends_moved', n);
end
$$;

revoke execute on function
  merge_properties(uuid, uuid), merge_contacts(uuid, uuid),
  merge_properties_042(uuid, uuid), merge_contacts_042(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Backfill: The Edge → Sutton (9/30/2026, Mark Seger, no response)
-- ---------------------------------------------------------------------------
insert into requirement_match_sends
  (display_code, requirement_id, offering_label, contact_id, sent_on, sent_by, channel,
   response, response_note, activity_id, source_system, source_record_id)
select 'SEND-0001', r.id, 'The Edge Retail Center (56th & Hwy 2, Lincoln)', c.id, date '2026-09-30',
       'Mark Seger (CBRE Capital Markets)', 'email', 'no_response',
       'Offered "just in case" in the Gilligan Ground email at ~7.5% cap. Sutton''s 10/13 reply covered Gilligan only.',
       a.id, 'claude_chat', 'LOG-0944'
from requirements r
left join contacts c on c.display_code = 'CON-0110'
left join activity_log a on a.display_code = 'LOG-0944'
where r.display_code = 'REQ-0008'
  and not exists (select 1 from requirement_match_sends s where s.display_code = 'SEND-0001');

-- ---------------------------------------------------------------------------
-- VERIFICATION — expect every column to read true and sends >= 1
-- ---------------------------------------------------------------------------
select
  (select count(*) = 3 from information_schema.columns
    where table_name = 'requirements' and column_name in ('retail_subtypes', 'investment_profile', 'price_basis_note')) as requirement_columns,
  (select count(*) = 5 from information_schema.columns
    where table_name = 'properties' and column_name in ('retail_subtype', 'sale_watch', 'sale_watch_reason', 'sale_watch_since', 'sale_watch_review_on')) as property_columns,
  (select to_regclass('public.requirement_match_sends') is not null) as sends_table,
  (select count(*) = 2 from pg_proc where proname in ('merge_properties_042', 'merge_contacts_042')) as merges_wrapped,
  (select count(*) from requirement_match_sends) as sends;

notify pgrst, 'reload schema';
