-- 047_rtd_requirements_autoshare.sql — new CRM requirements go to the RTD automatically (12/6/2026)
--
-- Dan (12/6/2026), on the RTD Requirements page: "can this requirements table
-- be constructed like the requirements table in the CRM? … can we just share
-- new requirements from the CRM to the RTD and not the entire requirements
-- history from the CRM because I think it would be too much information and
-- possibly stale, old and of no use." He picked "all retail tenant reqs" and
-- "sort of" everything incl. investor / buyer requirements.
--
-- This reverses 029 §8's "share one at a time" rule — going forward only:
--
--   1. Every requirement INSERTED into the CRM from the moment this migration
--      runs is shared to the RTD (rtd_shared = true, rtd_shared_at = now()),
--      whatever its side (tenant / buyer / investor / developer) and however
--      it got there — the CRM web form, the agent API, the connector's
--      create_requirement / bulk_create_requirements, or plain SQL. It's a
--      BEFORE INSERT trigger on requirements, so there's one rule, in one
--      place, for every path.
--   2. Requirements already in the CRM are NOT touched. They stay unshared
--      unless Dan presses "Share to RTD" on the requirement's CRM page, as
--      before.
--   3. "Stop sharing" on the CRM page works the same on an auto-shared
--      requirement as on a hand-shared one (it's an UPDATE; the trigger only
--      fires on INSERT, so it never re-shares).
--   4. What the RTD can see of a shared requirement doesn't change:
--      rtd__req_values still leaves out details ("Why"), priority, source and
--      the investor criteria. Requirements added in the RTD were already
--      inserted with rtd_shared = true (rtd__apply_requirement), so nothing
--      about them changes and nothing is shared twice.
--   5. rtd_requirements gains created_at and sides (tenant / buyer / investor
--      / developer), for the rebuilt RTD table that mirrors the CRM's
--      Requirements table, and lists newest-created first like the CRM.
--      Its arguments are unchanged; its return type grows, so it's dropped
--      and recreated with the same grants.
--
-- Escape hatch for a one-off backfill / import that should NOT reach the RTD:
--   begin; set local crm.rtd_autoshare = 'off'; insert …; commit;
--
-- Re-runnable. Run in the Supabase SQL editor (Run without RLS), then:
--   notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 1. Auto-share on insert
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
  return new;
end
$$;
revoke execute on function requirements__rtd_autoshare() from public, anon, authenticated;

drop trigger if exists requirements_rtd_autoshare on requirements;
create trigger requirements_rtd_autoshare
  before insert on requirements
  for each row execute function requirements__rtd_autoshare();

-- ---------------------------------------------------------------------------
-- 2. rtd_requirements: + created_at, + sides; newest-created first
--    (body otherwise as 030; same arguments, same grants)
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
  created_at timestamptz, sides text[]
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
         f.cat, f.sd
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
