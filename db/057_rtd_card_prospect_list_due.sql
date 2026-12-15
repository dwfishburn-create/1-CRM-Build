-- CRM - Dan Fishburn — migration 057: Existing Prospect List due date on the RTD card (12/15/2026)
--
-- Asked by Dan 12/15/2026: under the listing details row, show the listing agreement's
-- executed date, expiration and the Existing Prospect List due date (§10(b)), so the
-- co-brokers see when the protected-prospect list has to go to the client.
-- rtd__listing_card() adds prospect_list_due_on (latest prospect_list_due deadline).
-- Widens 056's co-broker exception by this one date; other LA terms stay CRM-only.
--
-- Paste into the Supabase SQL editor and use "Run without RLS". Re-runnable.

begin;

create or replace function rtd__listing_card(p projects)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  with prop as (
    select pr.* from project_properties pp join properties pr on pr.id = pp.property_id
     where pp.project_id = p.id
     order by (pp.status = 'selected') desc, pp.created_at limit 1
  ), price as (
    select lph.* from listing_price_history lph join prop on prop.id = lph.property_id
     order by lph.observed_on desc, lph.created_at desc limit 1
  ), flyer as (
    select rl.label, rl.url from reference_links rl
     where rl.url is not null
       and (rl.project_id = p.id or rl.property_id in (select id from prop))
       and (rl.link_type in ('listing_flyer', 'marketing_package', 'flyer') or rl.label ilike '%flyer%' or rl.label ilike '%brochure%')
     order by (rl.project_id = p.id) desc, rl.created_at desc limit 1
  )
  select jsonb_build_object(
    'id', p.id,
    'project_code', p.project_code,
    'project_type', p.project_type,
    'status', p.status,
    'shared_at', p.rtd_shared_at,
    'address', (select address from prop),
    'city', (select concat_ws(', ', city, state) from prop),
    'property_type', (select property_type from prop),
    'building_sf', (select building_sf from prop),
    'land_acres', (select land_acres from prop),
    'photo_url', (select to_jsonb(prop) ->> 'photo_url' from prop),
    'market_status', (select to_jsonb(prop) ->> 'market_status' from prop),
    'lat', (select latitude from prop),
    'lng', (select longitude from prop),
    'listing_type', (select listing_type from price),
    'asking_price', (select asking_price from price),
    'asking_rate', (select asking_rate from price),
    'rate_basis', (select rate_basis from price),
    'listing_sf', (select sf from price),
    'flyer_label', (select label from flyer),
    'flyer_url', (select url from flyer),
    -- 056: the listing agreement's dates (co-brokers are on the agreement).
    'la_executed_on', (select min(d.deadline_date) from project_deadlines d
                        where d.project_id = p.id and d.deadline_type = 'la_executed'),
    'la_expires_on', (select max(d.deadline_date) from project_deadlines d
                       where d.project_id = p.id and d.deadline_type = 'la_expiration'),
    -- 057: the §10(b) Existing Prospect List due date (latest).
    'prospect_list_due_on', (select max(d.deadline_date) from project_deadlines d
                              where d.project_id = p.id and d.deadline_type = 'prospect_list_due')
  );
$$;

revoke execute on function rtd__listing_card(projects) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
