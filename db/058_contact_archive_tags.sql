-- CRM - Dan Fishburn — migration 058: contact archive flag, tags and RealNex group fields (12/20/2026)
--
-- Prerequisite for the RealNex contact load (Decisions Log 12/20/2026; Tier C #10 and #12).
--  1. contacts.archived_at / archived_note — same pattern as projects (043). Archived
--     contacts stay searchable (global search, find_contact) but drop out of pick-lists,
--     the Contacts list and the home-page count. ~7,383 RealNex contacts load archived.
--  2. contacts.tags text[] + GIN index — the 11 kept RealNex groups that become tags
--     ("Office tenant", "Owner list" …) plus RealNex role flags (Tenant, Investor, Agent,
--     Vendor, Party to Deal, Client of Dan Fishburn, Top 100, Past Transaction).
--  3. contacts.client_grade ('A'/'B'/'C'), top_buyer, postcard_list — the three kept
--     groups that are real fields, not tags (CLIENT - A, Buyer 20, Post Cards).
--
-- Nothing is loaded here. Plain SQL — no "Run without RLS" needed. Re-runnable.
-- Then: notify pgrst, 'reload schema';

begin;

alter table contacts
  add column if not exists archived_at   timestamptz,
  add column if not exists archived_note text,
  add column if not exists tags          text[] not null default '{}',
  add column if not exists client_grade  text,
  add column if not exists top_buyer     boolean not null default false,
  add column if not exists postcard_list boolean not null default false;

alter table contacts drop constraint if exists contacts_client_grade_check;
alter table contacts add constraint contacts_client_grade_check
  check (client_grade is null or client_grade in ('A', 'B', 'C'));

create index if not exists idx_contacts_not_archived
  on contacts(last_name, first_name) where archived_at is null;
create index if not exists idx_contacts_tags on contacts using gin (tags);
create index if not exists idx_contacts_top_buyer on contacts(id) where top_buyer;

commit;

-- VERIFICATION (expect 6 rows)
select column_name, data_type, column_default
  from information_schema.columns
 where table_name = 'contacts'
   and column_name in ('archived_at', 'archived_note', 'tags', 'client_grade', 'top_buyer', 'postcard_list')
 order by column_name;
