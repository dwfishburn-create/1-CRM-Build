-- 048_rtd_share_details.sql — second share control: send Details to the RTD too (12/6/2026)
--
-- Dan: "Sharing Requirements of mine with RTD Requirements. Can we add a
-- second button for sharing, the second button will share 100% of details
-- for any requirement record that I create with the RTD Requirements. First
-- button stays as is."
--
-- The existing "Share to RTD" / "Stop sharing" button (rtd_shared, actions.ts
-- setRtdShared) is UNCHANGED — it still only controls whether a requirement
-- shows in the RTD at all. This adds a second, independent flag that controls
-- whether its Details ("Why") field rides along once it does:
--
--   1. requirements.rtd_share_details (new column, default false) — set by
--      the new "Share Details too" / "Stop sharing Details" button on the
--      CRM's requirement page (setRtdShareDetails in
--      app/requirements/[id]/actions.ts).
--   2. rtd__req_values now returns the Details text when that flag is true,
--      null otherwise. Since rtd_requirement() still returns nothing at all
--      for a requirement that isn't rtd_shared, turning this flag on by
--      itself has no visible effect in the RTD until the requirement is also
--      shared.
--   3. The RTD's own edit form has no "Details" field, so this can never be
--      overwritten by a team edit (rtd__overlay only overlays fields a
--      requirement_update change actually posted).
--   4. The RTD's Requirements table (list view) is unchanged — this only
--      surfaces on the requirement's own detail page, same place the CRM
--      shows Details.
--
-- Re-runnable. Run in the Supabase SQL editor (Run without RLS), then:
--   notify pgrst, 'reload schema';

alter table requirements add column if not exists rtd_share_details boolean not null default false;

create or replace function rtd__req_values(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'deal_type', r.deal_type, 'property_type', r.property_type,
    'size_min', r.size_min, 'size_max', r.size_max, 'budget_min', r.budget_min, 'budget_max', r.budget_max,
    'target_location', r.target_location, 'timeline', r.timeline, 'status', r.status,
    'confidence', r.confidence, 'source_date', r.source_date,
    'target_markets', (select coalesce(jsonb_agg(x order by x), '[]'::jsonb) from unnest(r.target_markets) x),
    'rtd_note', r.rtd_note, 'rtd_contact', r.rtd_contact,
    'details', case when r.rtd_share_details then r.details else null end)
  from requirements r where r.id = p_id;
$$;
