-- CRM - Dan Fishburn — migration 054: "Shared with" on the RTD Shared listings page (12/15/2026)
--
-- Asked by Dan 12/15/2026: make it obvious on /listings who each listing is shared
-- between ("Dan & Jami"). rtd_shared_listings() now returns `team` on every row —
-- the same people rtd_shared_listing() already returns on the detail page (active
-- RTD users who can see that listing: Dan as admin plus its co-brokers), with Dan
-- (the admin) listed first. Nothing else changes; visibility is still decided by
-- rtd__can_see_listing().
--
-- Paste into the Supabase SQL editor and use "Run without RLS". Then run
--   notify pgrst, 'reload schema';
-- Re-runnable.

begin;

create or replace function rtd__listing_team(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(t.display_name order by t.is_admin desc, t.display_name), '[]'::jsonb)
    from (
      select distinct r.display_name, r.is_admin
        from rtd_users r
       where r.active and (r.is_admin or rtd__can_see_listing(p_id, r))
    ) t;
$$;

create or replace function rtd_shared_listings()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  u rtd_users := rtd_current_user();
begin
  return coalesce((
    select jsonb_agg(x.card || jsonb_build_object(
             'prospects', x.n_prospects,
             'active_prospects', x.n_active,
             'last_touch_at', x.last_at,
             'team', x.team)
           order by x.last_at desc nulls last, x.code)
      from (
        select p.project_code as code, rtd__listing_card(p) as card,
               rtd__listing_team(p.id) as team,
               (select count(*) from project_contacts pc
                 where pc.project_id = p.id and is_buyer_prospect(pc.party_side, pc.role)) as n_prospects,
               (select count(*) from project_contacts pc
                 where pc.project_id = p.id and is_buyer_prospect(pc.party_side, pc.role)
                   and coalesce(pc.prospect_stage, '') <> 'passed') as n_active,
               (select max(a.activity_date) from activity_log a
                 join project_contacts pc on pc.project_id = p.id and pc.contact_id = a.contact_id
                 where a.project_id = p.id and is_buyer_prospect(pc.party_side, pc.role)) as last_at
          from projects p
         where rtd__can_see_listing(p.id, u)
      ) x), '[]'::jsonb);
end
$$;

revoke execute on function rtd__listing_team(uuid) from public, anon, authenticated;
revoke execute on function rtd_shared_listings() from public, anon;
grant execute on function rtd_shared_listings() to authenticated;

commit;
