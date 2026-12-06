-- 045_rtd_quick_search.sql — type-ahead search on the RTD home page (12/6/2026)
--
-- Dan: "I need a search feature on the home page of the RTD just like the one
-- you created for the CRM." The CRM's box (024 + lib/globalSearch.ts) searches
-- CRM tables with the secret key; the RTD can't — 028 leaves it only the rtd_*
-- functions. This adds one: rtd_quick_search(q, group, limit, offset).
--
-- What it searches is exactly what the RTD already shows, with the team's
-- live layer (030) applied, grouped in this order:
--
--   brand       every directory brand (CRM retail_brands with RTD edits on
--               top, via rtd__effective_brands) AND brands added in the RTD
--               that aren't in the CRM yet. Matches name, trade name, entity
--               aliases (entities.search_text, as the CRM's company search) and
--               category detail. Opens /brands/<entity or change id>.
--   person      the people a brand page shows: contacts linked to a directory
--               brand (job history or contacts.entity_id, current or former),
--               with RTD contact edits on top, plus contacts added in the RTD.
--               Matches name, email, title, phone. Opens the brand page.
--               A CRM contact not linked to any directory brand never appears.
--   requirement what the RTD Requirements list shows: CRM requirements Dan
--               shared (rtd_shared, with RTD edits on top) and requirements
--               added in the RTD. Matches code, who it's for, deal / property
--               type, location and the RTD note. Never the CRM's free-text
--               details. Opens /requirements/<id>.
--   liquor      active Nebraska liquor licenses, through liquor_search(...,
--               p_public => true) — the same matcher and the same public-
--               record fields rtd_liquor_search gives the Liquor page. Opens
--               /liquor?q=<license number>.
--
-- One matcher (017's rule). Brands, people and requirements go through
-- search_ids_generic unchanged — punctuation-insensitive, every token must
-- match, the normalizers the duplicate check uses. What's new is only the
-- haystack: three views (rtd__qs_*) that hold one row per RTD-visible record
-- with the same id / created_at / search_text shape the 017 tables have, so
-- search_ids_generic can run against them. Where the RTD shows the CRM value
-- unchanged, the haystack is the CRM's own stored search_text column. Liquor keeps 032's liquor_search.
--
-- Ranking (as lib/globalSearch.ts): a title that starts with the query (raw
-- or punctuation-stripped) first, then one with a word starting with it, then
-- one containing it, then the rest; ties by name. Ranking only orders the
-- matched set — it never adds or drops a match. Totals are per group.
--
-- Security: SECURITY DEFINER, refuses anyone not on rtd_users (rtd_current_user),
-- granted to authenticated only, like every other rtd_* entry point. The views
-- and helpers carry no browser grants.
--
-- Paste into the Supabase SQL editor and use "Run without RLS". Then run
--   notify pgrst, 'reload schema';
-- Re-runnable.

begin;

-- ===========================================================================
-- 1. The haystacks: one row per record the RTD can show
-- ===========================================================================
drop view if exists rtd__qs_brands;
drop view if exists rtd__qs_people;
drop view if exists rtd__qs_requirements;

-- Brands. A CRM brand's haystack IS entities.search_text (017's stored
-- column: name, trade name, aliases, industry, raw and normalized — exactly
-- what the CRM's own company search matches), plus the category detail the
-- RTD shows ("Restaurant-Pizza"), live-layer value included.
create view rtd__qs_brands with (security_invoker = on) as
  select e.id, e.created_at, 'crm'::text as src,
         e.name, e.trade_name, e.display_code as code,
         rb.category, rb.category_detail, rb.size_min_sf, rb.size_max_sf,
         e.search_text || ' ' ||
           lower(coalesce(rb.category_detail, '')) || ' ' ||
           normalize_entity_name(coalesce(rb.category_detail, '')) as search_text
    from rtd__effective_brands() rb
    join entities e on e.id = rb.entity_id
  union all
  select c.id, c.created_at, 'rtd'::text,
         c.payload ->> 'name', null::text, null::text,
         c.payload ->> 'category', c.payload ->> 'category_detail',
         (c.payload ->> 'size_min_sf')::numeric, (c.payload ->> 'size_max_sf')::numeric,
         lower(
           coalesce(c.payload ->> 'name', '') || ' ' ||
           coalesce(c.payload ->> 'category_detail', '') || ' ' ||
           normalize_entity_name(coalesce(c.payload ->> 'name', '')) || ' ' ||
           normalize_entity_name(coalesce(c.payload ->> 'category_detail', ''))
         )
    from rtd_changes c
   where c.kind = 'new_brand' and c.status in ('pending', 'kept');

-- People. The same set rtd_brand lists: job-history links and contacts.entity_id
-- to a directory brand. One row per person; brand_id is their current brand
-- (else a former one), brand_count how many directory brands they're on.
-- search_text is contacts.search_text (024's stored column) unless the team
-- has edited the person in the RTD; then the same formula is applied to the
-- values the RTD shows (CRM + still-applicable RTD contact edits).
create view rtd__qs_people with (security_invoker = on) as
  with links as (
    select ce.contact_id, ce.entity_id, ce.is_current
      from contact_entities ce
      join retail_brands rb on rb.entity_id = ce.entity_id
    union
    select c.id, c.entity_id, true
      from contacts c
      join retail_brands rb on rb.entity_id = c.entity_id
     where not exists (select 1 from contact_entities x where x.contact_id = c.id and x.entity_id = c.entity_id)
  ), lk as (
    select l.contact_id, l.entity_id,
           l.is_current and not exists (
             select 1 from rtd_changes ch
              where ch.kind = 'contact_left' and ch.entity_id = l.entity_id and ch.status in ('pending', 'kept')
                and (ch.payload ->> 'contact_id')::uuid = l.contact_id) as cur,
           e.name as brand_name
      from links l join entities e on e.id = l.entity_id
  ), best as (
    select distinct on (lk.contact_id) lk.contact_id, lk.entity_id, lk.cur, lk.brand_name,
           count(*) over (partition by lk.contact_id) as n
      from lk
     order by lk.contact_id, lk.cur desc, lower(lk.brand_name), lk.entity_id
  ), crm as (
    select c.id, c.created_at, b.entity_id, b.cur, b.brand_name, b.n, c.search_text,
           exists (select 1 from rtd_layer l where l.kind = 'contact' and l.ref_id = c.id) as edited,
           c.first_name, c.last_name, c.title, c.email, c.phone, c.mobile_phone
      from best b join contacts c on c.id = b.contact_id
  ), allp as materialized (
    select crm.id, crm.created_at, 'crm'::text as src,
           case when crm.edited then rtd__overlay('contact', crm.id, rtd__contact_values(crm.id))
                else jsonb_build_object('first_name', crm.first_name, 'last_name', crm.last_name, 'title', crm.title,
                                        'email', crm.email, 'phone', crm.phone, 'mobile_phone', crm.mobile_phone)
           end as v,
           crm.entity_id, crm.brand_name, crm.cur, crm.n,
           case when crm.edited then null else crm.search_text end as stored_text
      from crm
    union all
    select ch.id, ch.created_at, 'rtd'::text, ch.payload, ch.entity_id, e.name, true, 1::bigint, null::text
      from rtd_changes ch
      join retail_brands rb on rb.entity_id = ch.entity_id
      join entities e on e.id = ch.entity_id
     where ch.kind = 'new_contact' and ch.status in ('pending', 'kept')
  )
  select a.id, a.created_at, a.src,
         a.v ->> 'first_name' as first_name, a.v ->> 'last_name' as last_name,
         a.v ->> 'title' as title, a.v ->> 'email' as email,
         a.entity_id as brand_id, a.brand_name, a.cur as is_current, a.n::int as brand_count,
         coalesce(a.stored_text, lower(
           coalesce(a.v ->> 'first_name', '') || ' ' ||
           coalesce(a.v ->> 'last_name', '') || ' ' ||
           coalesce(a.v ->> 'email', '') || ' ' ||
           coalesce(a.v ->> 'title', '') || ' ' ||
           coalesce(a.v ->> 'phone', '') || ' ' ||
           coalesce(a.v ->> 'mobile_phone', '') || ' ' ||
           regexp_replace(coalesce(a.v ->> 'phone', ''), '[^0-9]', '', 'g') || ' ' ||
           regexp_replace(coalesce(a.v ->> 'mobile_phone', ''), '[^0-9]', '', 'g') || ' ' ||
           normalize_person_name(coalesce(a.v ->> 'phone', '')) || ' ' ||
           normalize_person_name(coalesce(a.v ->> 'mobile_phone', '')) || ' ' ||
           normalize_person_name(coalesce(a.v ->> 'first_name', '') || ' ' || coalesce(a.v ->> 'last_name', ''))
         )) as search_text
    from allp a;

-- Requirements. The same set and values rtd_requirements lists. search_text
-- is built from RTD-visible fields only (requirements.search_text carries the
-- CRM's free-text details, which never leave the CRM).
create view rtd__qs_requirements with (security_invoker = on) as
  with allr as materialized (
    select r.id, r.created_at, 'crm'::text as src, r.display_code as code,
           pty.name as party, pty.entity_id, pty.is_brand,
           rtd__overlay('requirement', r.id, rtd__req_values(r.id)) as v
      from requirements r cross join lateral rtd__req_party(r.id) pty
     where r.rtd_shared
    union all
    select c.id, c.created_at, 'rtd'::text, 'New'::text, coalesce(e.name, c.payload ->> 'party_name'), c.entity_id,
           (c.entity_id is not null and exists (select 1 from retail_brands rb where rb.entity_id = c.entity_id)),
           c.payload
      from rtd_changes c left join entities e on e.id = c.entity_id
     where c.kind = 'new_requirement' and c.status in ('pending', 'kept')
  )
  select a.id, a.created_at, a.src, a.code, a.party, a.entity_id, a.is_brand,
         a.v ->> 'deal_type' as deal_type, a.v ->> 'property_type' as property_type,
         (a.v ->> 'size_min')::numeric as size_min, (a.v ->> 'size_max')::numeric as size_max,
         a.v ->> 'target_location' as target_location,
         coalesce(a.v -> 'target_markets', '[]'::jsonb) as target_markets,
         coalesce(a.v ->> 'status', 'active') as status,
         lower(
           coalesce(a.code, '') || ' ' ||
           coalesce(a.party, '') || ' ' ||
           coalesce(a.v ->> 'deal_type', '') || ' ' ||
           coalesce(a.v ->> 'property_type', '') || ' ' ||
           coalesce(a.v ->> 'target_location', '') || ' ' ||
           coalesce(a.v ->> 'rtd_note', '') || ' ' ||
           coalesce(a.v ->> 'rtd_contact', '') || ' ' ||
           normalize_entity_name(coalesce(a.party, '')) || ' ' ||
           normalize_entity_name(coalesce(a.v ->> 'target_location', '')) || ' ' ||
           normalize_entity_name(coalesce(a.v ->> 'rtd_note', ''))
         ) as search_text
    from allr a;

revoke all on rtd__qs_brands, rtd__qs_people, rtd__qs_requirements from public, anon, authenticated;
grant select on rtd__qs_brands, rtd__qs_people, rtd__qs_requirements to service_role;

-- ===========================================================================
-- 2. Helpers (internal)
-- ===========================================================================

-- Every id the 017 matcher finds in one haystack, and how many.
create or replace function rtd__qs_match(p_view text, p_norm_fn text, p_q text)
returns table (ids uuid[], total int)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  r jsonb := search_ids_generic(p_view, p_q, p_norm_fn, 1000000, 0);
begin
  return query
    select coalesce(array(select (x #>> '{}')::uuid from jsonb_array_elements(r -> 'ids') x), '{}'::uuid[]),
           coalesce((r ->> 'count')::int, 0);
end
$$;

-- Rank of a title for a query: 0 starts with it, 1 a word starts with it,
-- 2 contains it, 3 matched elsewhere (alias, email, category detail…).
-- Compared raw and with punctuation stripped, so "chick fil a" ranks
-- "Chick-fil-A" first. Ordering only — never decides what matches.
create or replace function rtd__qs_score(p_title text, p_q text)
returns int
language sql immutable
as $$
  with v as (
    select lower(coalesce(p_title, '')) as t, normalize_person_name(p_title) as tn,
           lower(btrim(coalesce(p_q, ''))) as q, normalize_person_name(p_q) as qn
  )
  select case
           when starts_with(t, q) or (qn <> '' and starts_with(tn, qn)) then 0
           when qn <> '' and position(' ' || qn in ' ' || tn) > 0 then 1
           when position(q in t) > 0 or (qn <> '' and position(qn in tn) > 0) then 2
           else 3
         end
    from v;
$$;

revoke execute on function rtd__qs_match(text, text, text) from public, anon, authenticated;
revoke execute on function rtd__qs_score(text, text)       from public, anon, authenticated;

-- ===========================================================================
-- 3. rtd_quick_search
--   p_q      the typed text (2+ characters after trimming, else empty groups)
--   p_group  null = all four groups; or 'brand' | 'person' | 'requirement' | 'liquor'
--   p_limit  hits per group (1–100; the home-page box asks for 5)
--   p_offset paging within a group (the /find page's "Show more")
-- Returns {query, groups: [{kind, total, hits: [...]}, ...]} in group order.
-- ===========================================================================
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
      select l.*, rtd__qs_score(coalesce(l.trade_name, l.licensee), v_q) as sc
        from liquor_search(v_q, null, null, null, 'active', null, null, null, null, null,
                           'any', 'name', 5000, 0, true) l
    ), pg as (
      select * from s
       order by sc, lower(coalesce(s.trade_name, s.licensee)), s.premises_city, s.license_number
       limit v_lim offset v_off
    )
    select coalesce((select max(s.total_count)::int from s), 0),
           coalesce(jsonb_agg(jsonb_build_object(
             'license_number', pg.license_number, 'trade_name', pg.trade_name, 'licensee', pg.licensee,
             'premises_street', pg.premises_street, 'premises_city', pg.premises_city,
             'sale_type', pg.sale_type, 'class_label', pg.class_label,
             'brand_entity_id', case when rb.entity_id is not null then pg.brand_entity_id end,
             'brand_name', case when rb.entity_id is not null then pg.brand_name end)
           order by pg.sc, lower(coalesce(pg.trade_name, pg.licensee)), pg.premises_city, pg.license_number), '[]'::jsonb)
      into total, hits
      from pg left join retail_brands rb on rb.entity_id = pg.brand_entity_id;
    groups := groups || jsonb_build_object('kind', 'liquor', 'total', total, 'hits', hits);
  end if;

  return jsonb_build_object('query', v_q, 'groups', groups);
end
$$;

revoke execute on function rtd_quick_search(text, text, int, int) from public, anon;
grant execute on function rtd_quick_search(text, text, int, int) to authenticated;

commit;

notify pgrst, 'reload schema';
