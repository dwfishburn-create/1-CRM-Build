-- 050_dedupe_rtd_req_contacts.sql — fix a duplicate-contact bug found during
-- live verification of migration 049 (12/7/2026).
--
-- REQ-0102's Contacts card showed John Wehrle twice: he's linked to the
-- requirement two ways at once — directly (requirement_parties.contact_id)
-- AND via his employer, The Salvation Army (requirement_parties.entity_id +
-- contact_entities). rtd__req_contacts() UNION ALLs those two branches with
-- no dedupe between them (the dedupe it already had was only *within* the
-- entity-affiliation branch, between contact_entities and primary-employer).
--
-- Fix: wrap the gathered rows in SELECT DISTINCT before aggregating, so an
-- identical (name, title, email, phone, company) tuple only shows once no
-- matter how many ways it's linked.

begin;

create or replace function rtd__req_contacts(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', d.name, 'title', d.title, 'email', d.email, 'phone', d.phone, 'company', d.company)
           order by d.company nulls last, d.name), '[]'::jsonb)
    from (
      select distinct x.name, x.title, x.email, x.phone, x.company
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
       where x.name is not null
    ) d;
$$;
revoke execute on function rtd__req_contacts(uuid) from public, anon, authenticated;

commit;

-- VERIFICATION (run after, outside the transaction):
--   select rtd__req_values(id) -> 'contacts' from requirements where display_code = 'REQ-0102';
--   -- expect John Wehrle to appear exactly once
