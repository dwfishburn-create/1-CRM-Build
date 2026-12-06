-- 046_liquor_token_match.sql — liquor search matches like every other search (12/6/2026)
--
-- Dan: "chick fil a" must find "CHICK-FIL-A #1". liquor_search (032) matched
-- the whole query as one phrase (trade_name ilike '%chick fil a%' …), so
-- spacing and punctuation had to line up exactly. Every other search in the
-- CRM and RTD goes through 017's search_ids_generic: punctuation-insensitive,
-- every token must match, raw or normalized form.
--
-- This migration gives liquor_search that same matcher, without changing the
-- liquor_licenses table:
--   * liquor__search_text — a view with the id / created_at / search_text
--     shape search_ids_generic needs. search_text = the fields the old
--     predicate looked at (trade name, licensee, manager, license number,
--     email, street, city, normalized premises address) raw, plus the
--     normalized trade name, licensee and manager.
--   * two trigram indexes on that same expression (plain and space-prefixed,
--     the two forms search_ids_generic tests), so tokens of 3+ characters use
--     a bitmap index scan instead of normalizing every row on every keystroke.
--   * liquor_search: the body is 032's with three additions marked "046" —
--     a license now also matches when the 017 matcher finds it. The old
--     phrase predicate stays (ORed), so every license that matched before
--     still matches, and those phrase matches sort FIRST, in 032's order;
--     licenses found only by the token match follow. So the first page of any
--     query a screen or the MCP connector ran before shows what it showed
--     before. License-number lookup (exact) is unchanged. A query with no
--     token of 3+ characters ("pi", "st") skips the token match (no index
--     can serve it) and behaves exactly as in 032.
--   * rtd_quick_search (045): the liquor branch only — ranks on the licensee
--     as well as the trade name, and breaks ties in liquor_search's order
--     (phrase matches first). Everything else in the function is 045's text.
--
-- Callers, all of which get the fix and none of which change shape:
--   CRM  /liquor-licenses page, export, entity/property license panels,
--        agent API + MCP find_liquor_licenses (lib/liquorLicenses.ts)
--   RTD  Liquor page + export (rtd_liquor_search), quick search's liquor
--        group (rtd_quick_search, 045)
-- liquor_operators (the multi-unit operators view) is not changed.
--
-- Paste into the Supabase SQL editor and use "Run without RLS". Then run
--   notify pgrst, 'reload schema';
-- Re-runnable.

begin;

-- The haystack. Only immutable functions, so the index below can carry the
-- identical expression and the planner can use it through the view.
create or replace view liquor__search_text with (security_invoker = on) as
  select l.id, l.created_at,
         lower(
           coalesce(l.trade_name, '') || ' ' ||
           coalesce(l.licensee, '') || ' ' ||
           coalesce(l.manager_name, '') || ' ' ||
           coalesce(l.license_number, '') || ' ' ||
           coalesce(l.email, '') || ' ' ||
           coalesce(l.premises_street, '') || ' ' ||
           coalesce(l.premises_city, '') || ' ' ||
           coalesce(l.premises_normalized, '') || ' ' ||
           normalize_entity_name(coalesce(l.trade_name, '')) || ' ' ||
           normalize_entity_name(coalesce(l.licensee, '')) || ' ' ||
           normalize_person_name(coalesce(l.manager_name, ''))
         ) as search_text
    from liquor_licenses l;

create index if not exists idx_liquor_licenses_search_text_trgm
  on liquor_licenses using gin ((
         lower(
           coalesce(trade_name, '') || ' ' ||
           coalesce(licensee, '') || ' ' ||
           coalesce(manager_name, '') || ' ' ||
           coalesce(license_number, '') || ' ' ||
           coalesce(email, '') || ' ' ||
           coalesce(premises_street, '') || ' ' ||
           coalesce(premises_city, '') || ' ' ||
           coalesce(premises_normalized, '') || ' ' ||
           normalize_entity_name(coalesce(trade_name, '')) || ' ' ||
           normalize_entity_name(coalesce(licensee, '')) || ' ' ||
           normalize_person_name(coalesce(manager_name, ''))
         )) gin_trgm_ops);
-- search_ids_generic tests each token as (search_text like '%tok%' OR
-- (' ' || search_text) like '% norm%'); an OR is only index-usable when both
-- sides are, so the space-prefixed form gets its own index too.
create index if not exists idx_liquor_licenses_search_text_sp_trgm
  on liquor_licenses using gin ((' ' || lower(
           coalesce(trade_name, '') || ' ' ||
           coalesce(licensee, '') || ' ' ||
           coalesce(manager_name, '') || ' ' ||
           coalesce(license_number, '') || ' ' ||
           coalesce(email, '') || ' ' ||
           coalesce(premises_street, '') || ' ' ||
           coalesce(premises_city, '') || ' ' ||
           coalesce(premises_normalized, '') || ' ' ||
           normalize_entity_name(coalesce(trade_name, '')) || ' ' ||
           normalize_entity_name(coalesce(licensee, '')) || ' ' ||
           normalize_person_name(coalesce(manager_name, ''))
         )) gin_trgm_ops);

revoke all on liquor__search_text from public, anon, authenticated;
grant select on liquor__search_text to service_role;

-- 032's liquor_search, with the 017 matcher added (see the "046" comment).
create or replace function liquor_search(
  p_q              text    default null,
  p_city           text    default null,
  p_county         text    default null,
  p_sale_types     text[]  default null,
  p_status         text    default 'active',    -- active | dropped | all
  p_min_operator   int     default null,        -- operator holds at least N active licenses
  p_new_since      date    default null,        -- first seen on/after (not the baseline)
  p_dropped_since  date    default null,
  p_entity_id      uuid    default null,        -- brand or licensee company
  p_property_id    uuid    default null,
  p_brand          text    default 'any',       -- any | linked | unlinked
  p_sort           text    default 'name',      -- name | operator | newest | city
  p_limit          int     default 50,
  p_offset         int     default 0,
  p_public         boolean default false)       -- the RTD: p_entity_id matches the brand only; name-only operators
returns table (
  id uuid, license_number text, class text, class_label text, sale_type text, secondary_licenses text[],
  trade_name text, premises_street text, premises_city text, premises_zip text, county text,
  phone text, email text, manager_name text, licensee text, corporate_address text,
  issue_date date, expiration_date date, status text, first_seen_on date, last_seen_on date, dropped_on date,
  brand_entity_id uuid, brand_name text, brand_code text, brand_link_source text,
  licensee_entity_id uuid, licensee_entity_name text, licensee_entity_code text, licensee_link_source text,
  property_id uuid, property_code text, property_address text,
  contact_id uuid, notes text, operator_licenses int, total_count bigint)
language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_qn text;
  v_baseline uuid;
  v_ids uuid[];
begin
  if p_limit is null or p_limit < 1 then p_limit := 50; end if;
  if p_limit > 5000 then p_limit := 5000; end if;
  v_qn := case when v_q is null then null else normalize_address(v_q) end;
  -- 046: the 017 matcher over liquor__search_text — every token must match,
  -- raw or normalized ("chick fil a" finds "CHICK-FIL-A #1"). Only when some
  -- token has 3+ characters: trigram indexes can't serve shorter ones, so a
  -- query like "pi" or "st" would normalize every license row (~0.5 s on 9,000
  -- rows, measured) and gain nothing — such a query keeps 032's phrase match.
  if v_q is not null
     and exists (select 1 from regexp_split_to_table(v_q, '\s+') t where length(t) >= 3) then
    v_ids := array(select (x #>> '{}')::uuid
                     from jsonb_array_elements(
                       search_ids_generic('liquor__search_text', v_q, 'normalize_entity_name', 1000000, 0) -> 'ids') x);
  end if;
  select s.id into v_baseline from liquor_license_snapshots s where s.is_baseline;

  return query
  with ops as (
    select liquor__operator_key(x.licensee_entity_id, x.licensee_normalized, p_public) as k, count(*)::int as n
      from liquor_licenses x where x.status = 'active'
     group by 1
  ), f as (
    select l.*, coalesce(o.n, 0) as op_n,
           -- 046: what 032 matched (the whole query as one phrase). Kept as
           -- a sort key so those licenses still come first, in 032's order.
           (v_q is null
            or l.trade_name ilike '%' || v_q || '%' or l.licensee ilike '%' || v_q || '%'
            or l.manager_name ilike '%' || v_q || '%' or l.license_number = v_q
            or l.email ilike '%' || v_q || '%' or l.premises_city ilike v_q
            or (v_qn <> '' and l.premises_normalized like '%' || v_qn || '%')) as phrase_hit
      from liquor_licenses l
      left join ops o on o.k = liquor__operator_key(l.licensee_entity_id, l.licensee_normalized, p_public)
     where (coalesce(p_status, 'active') = 'all' or l.status = coalesce(p_status, 'active'))
       and (p_city is null or btrim(p_city) = '' or lower(l.premises_city) = lower(btrim(p_city)))
       and (p_county is null or btrim(p_county) = '' or lower(l.county) = lower(btrim(p_county)))
       and (p_sale_types is null or cardinality(p_sale_types) = 0 or l.sale_type = any (p_sale_types))
       and (p_new_since is null or (l.first_seen_on >= p_new_since and l.first_seen_snapshot_id is distinct from v_baseline))
       and (p_dropped_since is null or l.dropped_on >= p_dropped_since)
       and (p_entity_id is null or l.brand_entity_id = p_entity_id
            or (not p_public and l.licensee_entity_id = p_entity_id))
       and (p_property_id is null or l.property_id = p_property_id)
       and (coalesce(p_brand, 'any') = 'any'
            or (p_brand = 'linked' and l.brand_entity_id is not null)
            or (p_brand = 'unlinked' and l.brand_entity_id is null))
       and (v_q is null
            or l.trade_name ilike '%' || v_q || '%' or l.licensee ilike '%' || v_q || '%'
            or l.manager_name ilike '%' || v_q || '%' or l.license_number = v_q
            or l.email ilike '%' || v_q || '%' or l.premises_city ilike v_q
            or (v_qn <> '' and l.premises_normalized like '%' || v_qn || '%')
            or l.id = any (v_ids))
  ), g as (
    select f.* from f where p_min_operator is null or f.op_n >= p_min_operator
  )
  select g.id, g.license_number, g.class, c.label, g.sale_type, g.secondary_licenses,
         g.trade_name, g.premises_street, g.premises_city, g.premises_zip, g.county,
         g.phone, g.email, g.manager_name, g.licensee, g.corporate_address,
         g.issue_date, g.expiration_date, g.status, g.first_seen_on, g.last_seen_on, g.dropped_on,
         g.brand_entity_id, be.name, be.display_code, g.brand_link_source,
         g.licensee_entity_id, le.name, le.display_code, g.licensee_link_source,
         g.property_id, p.display_code, p.address,
         g.contact_id, g.notes, g.op_n, count(*) over ()
    from g
    left join liquor_license_classes c on c.code = g.class
    left join entities be on be.id = g.brand_entity_id
    left join entities le on le.id = g.licensee_entity_id
    left join properties p on p.id = g.property_id
   order by
     not g.phrase_hit,   -- 046: 032's phrase matches first; token-only matches after
     case when p_sort = 'operator' then -g.op_n end nulls last,
     case when p_sort = 'newest' then g.first_seen_on end desc nulls last,
     case when p_sort = 'city' then lower(g.premises_city) end,
     case when p_sort = 'operator' then g.licensee end,
     lower(g.trade_name), g.premises_city, g.license_number
   limit p_limit offset greatest(coalesce(p_offset, 0), 0);
end
$$;

-- 045's rtd_quick_search; only the liquor branch changes (marked "046").
create or replace function rtd_quick_search(
  p_q      text,
  p_group  text default null,
  p_limit  int  default 5,
  p_offset int  default 0
)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
-- Type-ahead runs on every pause in typing. The haystacks' function scans
-- (rtd__req_party and friends) carry Postgres' default 1,000-row estimate,
-- which pushes small queries over the JIT threshold: measured locally, JIT
-- compile time was ~240 ms of a 265 ms requirements scan. Off for this call only.
set jit = off
as $$
declare
  v_q    text := left(btrim(regexp_replace(coalesce(p_q, ''), '\s+', ' ', 'g')), 100);
  v_grp  text := nullif(btrim(coalesce(p_group, '')), '');
  v_lim  int  := least(greatest(coalesce(p_limit, 5), 1), 100);
  v_off  int  := greatest(coalesce(p_offset, 0), 0);
  m      record;
  hits   jsonb;
  total  int;
  groups jsonb := '[]'::jsonb;
begin
  perform rtd_current_user();
  if v_grp is not null and v_grp not in ('brand', 'person', 'requirement', 'liquor') then
    raise exception 'RTD: unknown search group %', v_grp using errcode = '22023';
  end if;
  if length(v_q) < 2 then
    return jsonb_build_object('query', v_q, 'groups', groups);
  end if;

  -- Brands --------------------------------------------------------------------
  if v_grp is null or v_grp = 'brand' then
    select * into m from rtd__qs_match('rtd__qs_brands', 'normalize_entity_name', v_q);
    with pg as (
      select b.id, b.src, b.name, b.trade_name, b.code, b.category, b.category_detail,
             b.size_min_sf, b.size_max_sf,
             least(rtd__qs_score(b.name, v_q), rtd__qs_score(b.trade_name, v_q)) as s
        from rtd__qs_brands b
       where cardinality(m.ids) > 0 and b.id = any (m.ids)
       order by s, lower(b.name), b.id
       limit v_lim offset v_off
    ), cl as (
      select c.entity_id, c.holder
        from rtd__claims_for(array(select pg.id from pg where pg.src = 'crm')) c
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', pg.id, 'src', pg.src, 'name', pg.name, 'trade_name', pg.trade_name, 'code', pg.code,
             'category_label', rc.label, 'category_detail', pg.category_detail,
             'size_min_sf', pg.size_min_sf, 'size_max_sf', pg.size_max_sf,
             'claimed_by', cl.holder)
           order by pg.s, lower(pg.name), pg.id), '[]'::jsonb)
      into hits
      from pg
      left join retail_categories rc on rc.code = pg.category
      left join cl on cl.entity_id = pg.id;
    groups := groups || jsonb_build_object('kind', 'brand', 'total', m.total, 'hits', hits);
  end if;

  -- People --------------------------------------------------------------------
  if v_grp is null or v_grp = 'person' then
    select * into m from rtd__qs_match('rtd__qs_people', 'normalize_person_name', v_q);
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'src', x.src,
             'name', nullif(btrim(coalesce(x.first_name, '') || ' ' || coalesce(x.last_name, '')), ''),
             'title', x.title, 'email', x.email,
             'brand_id', x.brand_id, 'brand_name', x.brand_name,
             'brand_count', x.brand_count, 'is_current', x.is_current)
           order by x.s, x.sortname, x.id), '[]'::jsonb)
      into hits
      from (
        select p.id, p.src, p.first_name, p.last_name, p.title, p.email,
               p.brand_id, p.brand_name, p.brand_count, p.is_current,
               lower(coalesce(p.last_name, '') || ' ' || coalesce(p.first_name, '')) as sortname,
               rtd__qs_score(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), v_q) as s
          from rtd__qs_people p
         where cardinality(m.ids) > 0 and p.id = any (m.ids)
         order by s, sortname, p.id
         limit v_lim offset v_off
      ) x;
    groups := groups || jsonb_build_object('kind', 'person', 'total', m.total, 'hits', hits);
  end if;

  -- Requirements --------------------------------------------------------------
  if v_grp is null or v_grp = 'requirement' then
    select * into m from rtd__qs_match('rtd__qs_requirements', 'normalize_entity_name', v_q);
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'src', x.src, 'code', x.code, 'party', x.party, 'entity_id', x.entity_id,
             'is_brand', x.is_brand, 'deal_type', x.deal_type, 'property_type', x.property_type,
             'size_min', x.size_min, 'size_max', x.size_max, 'target_location', x.target_location,
             'target_markets', x.target_markets, 'status', x.status)
           order by x.s, x.status <> 'active', lower(x.party), x.id), '[]'::jsonb)
      into hits
      from (
        select r.id, r.src, r.code, r.party, r.entity_id, r.is_brand, r.deal_type, r.property_type,
               r.size_min, r.size_max, r.target_location, r.target_markets, r.status,
               least(rtd__qs_score(r.party, v_q), rtd__qs_score(r.code, v_q)) as s
          from rtd__qs_requirements r
         where cardinality(m.ids) > 0 and r.id = any (m.ids)
         order by s, r.status <> 'active', lower(r.party), r.id
         limit v_lim offset v_off
      ) x;
    groups := groups || jsonb_build_object('kind', 'requirement', 'total', m.total, 'hits', hits);
  end if;

  -- Liquor licenses: 032's matcher, the RTD's public view of it ---------------
  if v_grp is null or v_grp = 'liquor' then
    with s as (
      -- 046: rank on trade name or licensee; ties keep liquor_search's order
      -- (032's phrase matches first, then by name).
      select l.*, least(rtd__qs_score(l.trade_name, v_q), rtd__qs_score(l.licensee, v_q)) as sc
        from liquor_search(v_q, null, null, null, 'active', null, null, null, null, null,
                           'any', 'name', 5000, 0, true) with ordinality as l
    ), pg as (
      select * from s
       order by sc, s.ordinality
       limit v_lim offset v_off
    )
    select coalesce((select max(s.total_count)::int from s), 0),
           coalesce(jsonb_agg(jsonb_build_object(
             'license_number', pg.license_number, 'trade_name', pg.trade_name, 'licensee', pg.licensee,
             'premises_street', pg.premises_street, 'premises_city', pg.premises_city,
             'sale_type', pg.sale_type, 'class_label', pg.class_label,
             'brand_entity_id', case when rb.entity_id is not null then pg.brand_entity_id end,
             'brand_name', case when rb.entity_id is not null then pg.brand_name end)
           order by pg.sc, pg.ordinality), '[]'::jsonb)
      into total, hits
      from pg left join retail_brands rb on rb.entity_id = pg.brand_entity_id;
    groups := groups || jsonb_build_object('kind', 'liquor', 'total', total, 'hits', hits);
  end if;

  return jsonb_build_object('query', v_q, 'groups', groups);
end
$$;

revoke execute on function rtd_quick_search(text, text, int, int) from public, anon;
grant execute on function rtd_quick_search(text, text, int, int) to authenticated;

revoke execute on function
  liquor_search(text, text, text, text[], text, int, date, date, uuid, uuid, text, text, int, int, boolean)
  from public, anon, authenticated;
grant execute on function
  liquor_search(text, text, text, text[], text, int, date, date, uuid, uuid, text, text, int, int, boolean)
  to service_role;

commit;

notify pgrst, 'reload schema';
