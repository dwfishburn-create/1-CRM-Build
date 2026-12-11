-- 051_listing_match_alerts.sql — listing-match tuning (12/11/2026).
--
-- The daily Listing Intake Sweep (find_requirement_matches create_tasks) made
-- one Your Move task per listing × requirement pair at 50%+: 193 tasks on
-- 12/7, 16 on one Burger King (3100 S Expressway, CB) on 12/10. The rule
-- changes (knockouts, 3-criteria minimum, 75% task threshold, one rolled-up
-- task per listing, tasks only on Dan's own listings) are in code
-- (lib/requirementMatchCore.ts, lib/requirementMatch.ts). This migration adds
-- the one thing code can't: a memory of which pairs were already alerted, so
-- the same listing × requirement pair is never re-alerted unless the asking
-- price/rent or the requirement's matching criteria change.
--
-- One row per requirement + property. price_sig = the listing's asking
-- price/rent at alert time; criteria_sig = a hash of the requirement's
-- matching fields. task_id = the rolled-up listing task the pair went into
-- (null for an outside listing, which is reported in the sweep, not tasked).
--
-- Also closes the old per-pair match-task backlog (see the cleanup block).
--
-- Run in the Supabase SQL editor (Run without RLS), then check the
-- VERIFICATION row at the end.

begin;

create table if not exists listing_match_alerts (
  id uuid primary key default gen_random_uuid(),
  requirement_id uuid not null references requirements(id) on delete cascade,
  property_id uuid not null references properties(id) on delete cascade,
  listing_type text,
  pct integer,
  price_sig text,
  criteria_sig text,
  task_id uuid references tasks(id) on delete set null,
  first_alerted_at timestamptz not null default now(),
  last_alerted_at timestamptz not null default now(),
  unique (requirement_id, property_id)
);

create index if not exists lma_property_idx on listing_match_alerts (property_id);

comment on table listing_match_alerts is
  'Listing × requirement pairs already alerted by Requirement Matching (migration 051, 12/11/2026). '
  'A pair is re-alerted only when price_sig or criteria_sig changes.';

alter table listing_match_alerts enable row level security;

-- ---------------------------------------------------------------------------
-- Backlog cleanup (Dan, 12/11/2026): bulk-complete every open old-style
-- per-pair match task (the 12/7 run, the 12/10 3100 S Expressway run and the
-- 12/9 4930 L St run) — superseded by the rolled-up listing task.
-- KEPT: TASK-0696 (Nebraska Table → 4930 L St, 75%) — the one still-valid
-- 75%+ match on one of Dan's own listings under the new rules. (TASK-0695
-- Rosati's was 2 known criteria; TASK-0697 Alquhaif 67% — both close.)
-- ---------------------------------------------------------------------------
update tasks
   set status = 'done',
       completed_at = now(),
       updated_at = now(),
       description = coalesce(description, '') || E'\n\nClosed 12/11/2026 — superseded by match tuning (PR #34, migration 051).'
 where category = 'listing_match'
   and status = 'open'
   and requirement_id is not null
   and display_code <> 'TASK-0696';

commit;

notify pgrst, 'reload schema';

-- VERIFICATION
select 'listing_match_alerts' as table_name,
       (select count(*) from information_schema.columns where table_name = 'listing_match_alerts') as columns,
       (select relrowsecurity from pg_class where relname = 'listing_match_alerts') as rls_on,
       (select count(*) from tasks where category = 'listing_match' and status = 'open') as open_match_tasks_left,  -- expect 1 (TASK-0696)
       (select count(*) from tasks where category = 'listing_match'
          and description like '%superseded by match tuning%') as closed_by_cleanup;              -- expect ~210
