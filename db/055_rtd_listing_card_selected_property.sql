-- CRM - Dan Fishburn — migration 055: RTD listing card uses the listing's "selected" property (12/15/2026)
--
-- Found 12/15/2026 on Titan Machinery - L-Papillion Land: the RTD card showed Lot 27
-- (1.1 AC, no price) because rtd__listing_card() took the OLDEST linked property.
-- A listing that spans several parcels now has one listing property for the whole
-- site (PROP-3545, ±6.5 AC, $1,633,500) linked with status 'selected', with the
-- lot records under it. The card now prefers the 'selected' link, then the oldest.
-- Only the ORDER BY changes; the card's fields (public marketing facts only) don't.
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
    'flyer_url', (select url from flyer)
  );
$$;

revoke execute on function rtd__listing_card(projects) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
