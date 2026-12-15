-- CRM - Dan Fishburn — migration 052
-- Comp parties as CRM records (12/15/2026). Sale comps' buyer / seller and
-- lease comps' landlord / tenant were free text only (the 12/10 map popups
-- linked them by a loose name match). These columns tie each party to an
-- Entities record so the map popup links straight to it and the entity page
-- lists every comp the company was on — a running record of who actually
-- buys and sells centers in Dan's markets.
--
-- The text columns stay: they are what the source said (CoStar, broker), and
-- they still show when no entity is linked. Linking never rewrites them.
-- on delete set null: deleting or merging away an entity unlinks, never
-- deletes, the comp.
--
-- Also wraps merge_entities (the 026/032/042 way) so merging two entities
-- moves their comp links to the kept record instead of nulling them.
--
-- Run in the Supabase SQL editor, then: notify pgrst, 'reload schema';

begin;

alter table sale_comps
  add column if not exists buyer_entity_id uuid references entities(id) on delete set null,
  add column if not exists seller_entity_id uuid references entities(id) on delete set null;

alter table lease_comps
  add column if not exists landlord_entity_id uuid references entities(id) on delete set null,
  add column if not exists tenant_entity_id uuid references entities(id) on delete set null;

create index if not exists idx_sale_comps_buyer_entity on sale_comps(buyer_entity_id) where buyer_entity_id is not null;
create index if not exists idx_sale_comps_seller_entity on sale_comps(seller_entity_id) where seller_entity_id is not null;
create index if not exists idx_lease_comps_landlord_entity on lease_comps(landlord_entity_id) where landlord_entity_id is not null;
create index if not exists idx_lease_comps_tenant_entity on lease_comps(tenant_entity_id) where tenant_entity_id is not null;

-- merge_entities: carry comp party links to the kept entity.
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'merge_entities_042') then
    alter function merge_entities(uuid, uuid) rename to merge_entities_042;
  end if;
end
$$;

create or replace function merge_entities(p_keep_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  n int := 0;
  m int;
begin
  update sale_comps set buyer_entity_id = p_keep_id where buyer_entity_id = p_merge_id;
  get diagnostics m = row_count; n := n + m;
  update sale_comps set seller_entity_id = p_keep_id where seller_entity_id = p_merge_id;
  get diagnostics m = row_count; n := n + m;
  update lease_comps set landlord_entity_id = p_keep_id where landlord_entity_id = p_merge_id;
  get diagnostics m = row_count; n := n + m;
  update lease_comps set tenant_entity_id = p_keep_id where tenant_entity_id = p_merge_id;
  get diagnostics m = row_count; n := n + m;
  return merge_entities_042(p_keep_id, p_merge_id) || jsonb_build_object('comp_links_moved', n);
end
$$;

revoke execute on function merge_entities(uuid, uuid), merge_entities_042(uuid, uuid)
  from public, anon, authenticated;

commit;
