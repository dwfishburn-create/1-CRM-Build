-- 049_requirement_representation_and_full_share.sql — who represents this,
-- and a true "fully shared" button (12/7/2026)
--
-- Dan, working through the Who-column / RTD-sharing design with Claude:
--   - There's no field anywhere that says who represents a Requirement's
--     party — not Dan, not the CRM. The closest thing is prose buried in the
--     free-text `source` field (e.g. REQ-0102's source reads "Scott Moore
--     (Lee & Associates) email ..."). Dan wants a real, always-visible field.
--   - His reasoning on sharing: when an outside broker already represents the
--     party, there's no relationship of Dan's to protect, so withholding
--     contact info costs him nothing and just slows Jami/Trey down. The case
--     for holding back is narrower — do-not-solicit, a colleague's client,
--     something genuinely private — and should be the opt-OUT, not the
--     default. His worry: if the RTD isn't highly transparent, Jami/Trey
--     won't bother using it.
--   - He asked for the existing second share button ("Share Details too",
--     db/048) to mean what its name always implied to him: click it and
--     EVERYTHING about that requirement — Details and the linked party's
--     contact info — goes to the group. One button, full transparency.
--
-- This migration:
--
--   1. requirements.represented_by (text, nullable) — "Dan Fishburn", an
--      outside broker's name, or blank if nobody's claimed it yet. Always
--      visible once a requirement is shared at all (it's a low-sensitivity
--      routing signal, not contact info) — unlike Details and contact info,
--      it is NOT gated behind rtd_share_details.
--
--   2. requirements__rtd_autoshare (047) now also defaults new rows to
--      rtd_share_details = true — full transparency is the default going
--      forward; Dan switches it off by hand for the rarer private case,
--      same escape hatch (crm.rtd_autoshare = 'off') skips both flags as
--      before. Existing shared requirements are NOT touched — same
--      no-backfill rule as every other change to this app.
--
--   3. rtd__req_contacts(p_id) — new helper, same gather-and-dedupe pattern
--      as the Brand Directory's own contacts (028 §"people"): every contact
--      linked to the requirement directly (e.g. a broker), plus everyone
--      currently affiliated with a linked entity (contact_entities) or whose
--      primary employer is that entity. Full profile — name, title, email,
--      phone, company.
--
--   4. rtd__req_values gains 'represented_by' (always) and 'contacts' (only
--      when rtd_share_details is true, same gate as 'details' from 048) —
--      both flow through rtd_requirement() automatically since it already
--      spreads rtd__req_values()'s keys onto its result.
--
--   5. rtd_requirements (047's list function) gains a represented_by column
--      so it shows up in the RTD's table, not just the detail page. Same
--      args, same grants; dropped and recreated because its return type
--      grows (Postgres requires this for a RETURNS TABLE change).
--
-- Re-runnable. Run in the Supabase SQL editor (Run without RLS), then:
--   notify pgrst, 'reload schema';

begin;

-- ---------------------------------------------------------------------------
-- 1. Who represents this
-- ---------------------------------------------------------------------------
alter table requirements add column if not exists represented_by text;

comment on column requirements.represented_by is
  'Free text: who represents this requirement''s party going forward — "Dan Fishburn", an outside broker''s name, or null if unclaimed. Always shown in the RTD once the requirement is shared at all (not gated behind rtd_share_details, unlike contact info).';

-- ---------------------------------------------------------------------------
-- 2. Auto-share defaults to fully shared too
-- ---------------------------------------------------------------------------
create or replace function requirements__rtd_autoshare()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('crm.rtd_autoshare', true), '') = 'off' then
    return new;
  end if;
  new.rtd_shared := true;
  new.rtd_shared_at := coalesce(new.rtd_shared_at, now());
  new.rtd_share_details := true;
  return new;
end
$$;
revoke execute on function requirements__rtd_autoshare() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Full contact profiles for a requirement's linked parties
-- ---------------------------------------------------------------------------
create or replace function rtd__req_contacts(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', x.name, 'title', x.title, 'email', x.email, 'phone', x.phone, 'company', x.company)
           order by x.company nulls last, x.name), '[]'::jsonb)
    from (
      -- Contacts linked to the requirement directly (e.g. a broker, a named
      -- decision-maker) — their own employer, if any, shown as "company".
      select nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), '') as name,
             c.title, c.email, coalesce(c.phone, c.mobile_phone) as phone, ce.name as company
        from requirement_parties rp
        join contacts c on c.id = rp.contact_id
        left join entities ce on ce.id = c.entity_id
       where rp.requirement_id = p_id
      union all
      -- Everyone at a linked entity: current contact_entities affiliations,
      -- plus anyone whose primary employer is that entity and isn't already
      -- counted there — same gather-and-dedupe as the Brand Directory (028).
      select nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''),
             c.title, c.email, coalesce(c.phone, c.mobile_phone), e.name
        from requirement_parties rp
        join entities e on e.id = rp.entity_id
        join (
          select ce.entity_id, ce.contact_id
            from contact_entities ce
           where ce.is_current
          union
          select c2.entity_id, c2.id
            from contacts c2
           where c2.entity_id is not null
             and not exists (select 1 from contact_entities x2
                              where x2.contact_id = c2.id and x2.entity_id = c2.entity_id and not x2.is_current)
        ) people on people.entity_id = e.id
        join contacts c on c.id = people.contact_id
       where rp.requirement_id = p_id
    ) x
   where x.name is not null;
$$;
revoke execute on function rtd__req_contacts(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. rtd__req_values: + represented_by (always), + contacts (fully-shared only)
-- ---------------------------------------------------------------------------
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
    'details', case when r.rtd_share_details then r.details else null end,
    'represented_by', r.represented_by,
    'contacts', case when r.rtd_share_details then rtd__req_contacts(r.id) else '[]'::jsonb end)
  from requirements r where r.id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- 5. rtd_requirements: + represented_by column (list view, not just detail)
-- ---------------------------------------------------------------------------
drop function if exists rtd_requirements(text, text, text, text, numeric, text, int, int);
create or replace function rtd_requirements(
  p_status        text    default 'active',
  p_property_type text    default null,
  p_deal_type     text    default null,
  p_market        text    default null,
  p_size          numeric default null,
  p_q             text    default null,
  p_limit         int     default 200,
  p_offset        int     default 0
)
returns table (
  id uuid, display_code text, party text, entity_id uuid, is_brand boolean,
  deal_type text, property_type text, size_min numeric, size_max numeric,
  budget_min numeric, budget_max numeric, target_location text, target_markets text[],
  timeline text, status text, confidence text, source_date date, reconfirm_date date,
  rtd_note text, rtd_contact text, added_by text, shared_at timestamptz, updated_at timestamptz,
  rtd_only boolean, not_in_crm boolean, total_count bigint,
  created_at timestamptz, sides text[], represented_by text
)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
begin
  perform rtd_current_user();
  if p_limit is null or p_limit < 1 then p_limit := 200; end if;
  if p_limit > 5000 then p_limit := 5000; end if;
  return query
  with allr as (
    select r.id as rid, r.display_code as code, pty.name as pname, pty.entity_id as peid, pty.is_brand as pbrand,
           rtd__overlay('requirement', r.id, rtd__req_values(r.id)) as v,
           r.reconfirm_date as rdate, r.rtd_shared_at as sat, r.updated_at as uat, r.created_at as cat,
           (select rtd__who(c.author_id) from rtd_changes c
             where c.kind = 'new_requirement' and c.status = 'accepted'
               and c.payload ->> 'requirement_id' = r.id::text limit 1) as who,
           false as only_rtd,
           exists (select 1 from rtd_changes c
                    where c.kind = 'requirement_update' and c.status = 'pending'
                      and c.payload ->> 'requirement_id' = r.id::text) as unsynced,
           coalesce(r.sides, '{}'::text[]) as sd
      from requirements r cross join lateral rtd__req_party(r.id) pty
     where r.rtd_shared
    union all
    select c.id, 'New', coalesce(e.name, c.payload ->> 'party_name'), c.entity_id,
           (c.entity_id is not null and exists (select 1 from retail_brands rb where rb.entity_id = c.entity_id)),
           c.payload, null::date, c.created_at, c.created_at, c.created_at,
           rtd__who(c.author_id), true, c.status = 'pending', '{}'::text[]
      from rtd_changes c left join entities e on e.id = c.entity_id
     where c.kind = 'new_requirement' and c.status in ('pending', 'kept')
  ), f as (
    select a.*,
           coalesce(a.v ->> 'status', 'active') as st,
           array(select jsonb_array_elements_text(coalesce(a.v -> 'target_markets', '[]'::jsonb))) as mk,
           (a.v ->> 'size_min')::numeric as smin, (a.v ->> 'size_max')::numeric as smax
      from allr a
  )
  select f.rid, f.code, f.pname, f.peid, f.pbrand,
         f.v ->> 'deal_type', f.v ->> 'property_type', f.smin, f.smax,
         (f.v ->> 'budget_min')::numeric, (f.v ->> 'budget_max')::numeric, f.v ->> 'target_location', f.mk,
         f.v ->> 'timeline', f.st, f.v ->> 'confidence', (f.v ->> 'source_date')::date, f.rdate,
         f.v ->> 'rtd_note', f.v ->> 'rtd_contact', f.who, f.sat, f.uat,
         f.only_rtd, (f.only_rtd and f.unsynced) or (not f.only_rtd and f.unsynced),
         count(*) over (),
         f.cat, f.sd, f.v ->> 'represented_by'
    from f
   where (coalesce(p_status, '') = '' or f.st = p_status)
     and (nullif(p_property_type, '') is null or lower(f.v ->> 'property_type') = lower(p_property_type))
     and (nullif(p_deal_type, '') is null or lower(f.v ->> 'deal_type') = lower(p_deal_type))
     and (nullif(p_market, '') is null or f.mk = '{}' or p_market = any (f.mk))
     and (p_size is null or ((f.smin is null or f.smin <= p_size) and (f.smax is null or f.smax >= p_size)))
     and (v_q is null or f.pname ilike '%' || v_q || '%' or (f.v ->> 'target_location') ilike '%' || v_q || '%'
          or f.code ilike v_q || '%')
   order by f.cat desc, f.code desc
   limit p_limit offset greatest(coalesce(p_offset, 0), 0);
end
$$;

revoke execute on function rtd_requirements(text, text, text, text, numeric, text, int, int) from public, anon;
grant execute on function rtd_requirements(text, text, text, text, numeric, text, int, int) to authenticated;

commit;

-- VERIFICATION (run after, outside the transaction):
--   select column_name from information_schema.columns
--    where table_name = 'requirements' and column_name = 'represented_by';
--   -- expect 1 row
--
--   select rtd__req_values(id) ->> 'represented_by', rtd__req_values(id) -> 'contacts'
--     from requirements where display_code = 'REQ-0102';
--   -- expect represented_by null (not yet set), contacts a non-empty array
--   -- (rtd_share_details defaults false on existing rows — see below) once
--   -- Dan sets represented_by and flips "Share fully" on that record.
