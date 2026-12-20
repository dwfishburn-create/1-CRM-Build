-- CRM - Dan Fishburn — migration 059: RealNex full import (12/20/2026)
--
-- Dan, 12/20/2026: "Load it" (review report: 1-CRM Build/RealNex Migration/04 - Import Logs/
-- RealNex_Import_Review_Report_2026-12-20.md). Six phases, loaded in order from
-- /admin/realnex-full-import, which uploads the phase files (kept in Dropbox, never in this
-- public repo) and feeds them here in chunks:
--
--   1 companies  -> entities                 (match name / alias, else create)
--   2 contacts   -> contacts, contact_entities (match key / email / name+company / name+phone)
--   3 projects   -> projects, project_contacts, project_properties (45 fold into hand-built ones)
--   4 leads      -> project_properties.survey_status, project_contacts.prospect_stage
--   5 history    -> activity_log (Tier 1, Tier 2 subject-only, Lead notes, events)
--   6 comps/spaces -> sale_comps, lease_comps, spaces, leases, lease_events
--
-- Every write is recorded in realnex_import_ledger (inserted row id, or the old values of the
-- columns an update changed), and every RealNex key -> CRM id in realnex_key_map. Rollback of a
-- phase undoes exactly its ledger rows, newest first, and refuses while a later phase is loaded.
-- Matched records Dan built by hand are never overwritten: blanks are filled, tags unioned, a
-- prospect stage only moves forward, and nothing he made is archived or deleted.
--
-- Provenance: source_system 'realnex', source_record_id = RealNex key, source_batch_id
-- 'realnex-2026-12-20:p<n>'. Re-runnable: a second run of any chunk writes nothing new.
--
-- Paste into the Supabase SQL editor ("Run without RLS"), then: notify pgrst, 'reload schema';

begin;

-- ---------------------------------------------------------------------------
-- 0. Bookkeeping
-- ---------------------------------------------------------------------------
create table if not exists realnex_key_map (
  kind       text not null,          -- company | contact | project | property
  rn_key     text not null,
  crm_id     uuid not null,
  created    boolean not null,       -- true = this import made the CRM row
  phase      int  not null,
  created_at timestamptz not null default now(),
  primary key (kind, rn_key)
);
create index if not exists idx_realnex_key_map_crm on realnex_key_map(crm_id);

create table if not exists realnex_import_ledger (
  id         bigserial primary key,
  phase      int  not null,
  tbl        text not null,
  row_id     uuid not null,
  action     text not null check (action in ('insert', 'update')),
  old_values jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_realnex_ledger_phase on realnex_import_ledger(phase, id);

alter table realnex_key_map enable row level security;
alter table realnex_import_ledger enable row level security;

-- Reserve n display codes in one step (next_display_code scans the table per call).
create or replace function rn_reserve_codes(p_table text, p_prefix text, p_n int)
returns int
language plpgsql
set search_path = public
as $$
declare v_base int;
begin
  if p_n <= 0 then return 0; end if;
  insert into display_code_counters (prefix, last_value)
  values (p_prefix, max_display_code_number(p_table, p_prefix))
  on conflict (prefix) do nothing;
  update display_code_counters
     set last_value = greatest(last_value, max_display_code_number(p_table, p_prefix)) + p_n,
         updated_at = now()
   where prefix = p_prefix
  returning last_value - p_n into v_base;
  return v_base;
end $$;

create or replace function rn_code(p_prefix text, p_num int)
returns text language sql immutable as $$
  select p_prefix || '-' || case when p_num < 10000 then lpad(p_num::text, 4, '0') else p_num::text end;
$$;

create or replace function rn_digits(p text)
returns text language sql immutable as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), 10), '');
$$;

create or replace function rn_company_id(p_name text)
returns uuid language sql stable set search_path = public as $$
  select crm_id from realnex_key_map
   where kind = 'company' and rn_key = normalize_entity_name(p_name) and coalesce(p_name, '') <> '';
$$;

create or replace function rn_id(p_kind text, p_key text)
returns uuid language sql stable set search_path = public as $$
  select crm_id from realnex_key_map where kind = p_kind and rn_key = p_key;
$$;

create or replace function rn_stage_rank(p text)
returns int language sql immutable as $$
  select coalesce(array_position(array['cold','contacted','brochure_sent','ca_pending','ca_signed',
    'package_sent','touring','offer','under_contract'], p), 0);
$$;

-- Each phase needs the one before it loaded.
create or replace function rn_require_phase(p_phase int)
returns void language plpgsql set search_path = public as $$
begin
  if p_phase > 1 and not exists (select 1 from realnex_import_ledger where phase = p_phase - 1)
     and not exists (select 1 from realnex_key_map where phase = p_phase - 1) then
    raise exception 'Load phase % first.', p_phase - 1;
  end if;
  if exists (select 1 from realnex_import_ledger where phase > p_phase) then
    raise exception 'A later phase is already loaded; roll it back before reloading phase %.', p_phase;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Phase 1 — companies
-- ---------------------------------------------------------------------------
create or replace function rn_load_companies(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_base int; v_new int; r jsonb;
begin
  perform rn_require_phase(1);
  create temp table if not exists rn_co (n text primary key, name text, ent uuid, how text) on commit drop;
  truncate rn_co;
  insert into rn_co (n, name)
  select distinct on (normalize_entity_name(x.name)) normalize_entity_name(x.name), btrim(x.name)
    from jsonb_to_recordset(p_rows) x(name text)
   where coalesce(normalize_entity_name(x.name), '') <> ''
   order by normalize_entity_name(x.name), x.name;

  update rn_co c set ent = m.crm_id, how = 'already_mapped'
    from realnex_key_map m where m.kind = 'company' and m.rn_key = c.n;
  update rn_co c set ent = e.id, how = 'matched_name'
    from (select distinct on (name_normalized) name_normalized, id from entities order by name_normalized, created_at) e
   where c.ent is null and e.name_normalized = c.n;
  update rn_co c set ent = a.entity_id, how = 'matched_alias'
    from (select distinct on (normalize_entity_name(alias)) normalize_entity_name(alias) n, entity_id
            from entity_aliases order by normalize_entity_name(alias), created_at) a
   where c.ent is null and a.n = c.n;

  select count(*) into v_new from rn_co where ent is null;
  v_base := rn_reserve_codes('entities', 'ENT', v_new);
  with todo as (select n, name, row_number() over (order by n) rn from rn_co where ent is null),
  ins as (
    insert into entities (display_code, name, entity_type, notes, source_system, source_record_id, source_batch_id)
    select rn_code('ENT', v_base + t.rn::int), t.name,
           case when t.name ~* '\y(llc|l\.l\.c\.)\y' then 'LLC'
                when t.name ~* '\y(inc|corp|corporation|incorporated)\y' then 'Corporation'
                when t.name ~* '\ytrust\y' then 'Trust'
                when t.name ~* '\y(lp|llp|partnership|partners)\y' then 'Partnership' end,
           'Company from the RealNex import (12/20/2026).', 'realnex', 'co:' || t.n, 'realnex-2026-12-20:p1'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_co c set ent = ins.id, how = 'created' from ins where ins.source_record_id = 'co:' || c.n;
  -- a 'co:' row left by an earlier partial run
  update rn_co c set ent = e.id, how = 'already_imported'
    from entities e where c.ent is null and e.source_system = 'realnex' and e.source_record_id = 'co:' || c.n;

  insert into realnex_import_ledger (phase, tbl, row_id, action)
  select 1, 'entities', ent, 'insert' from rn_co where how = 'created';
  insert into realnex_key_map (kind, rn_key, crm_id, created, phase)
  select 'company', n, ent, how = 'created', 1 from rn_co where ent is not null and how <> 'already_mapped'
  on conflict do nothing;

  select jsonb_object_agg(coalesce(how, 'unresolved'), cnt) into r
    from (select how, count(*) cnt from rn_co group by how) t;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Phase 2 — contacts
-- ---------------------------------------------------------------------------
create or replace function rn_load_contacts(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_base int; v_new int; r jsonb;
begin
  perform rn_require_phase(2);
  create temp table if not exists rn_ct (
    key text primary key, keys text[], first_name text, last_name text, email text, email_matchable boolean,
    phone text, mobile text, title text, company text, company_any text, notes text, archived boolean,
    tags text[], client_grade text, top_buyer boolean, postcard_list boolean, rtd_brand boolean, placeholder boolean,
    nm text, cid uuid, how text) on commit drop;
  truncate rn_ct;
  insert into rn_ct (key, keys, first_name, last_name, email, email_matchable, phone, mobile, title, company, company_any,
                     notes, archived, tags, client_grade, top_buyer, postcard_list, rtd_brand, placeholder)
  select x.key, array(select jsonb_array_elements_text(x.keys)), x.first_name, x.last_name, x.email, x.email_matchable,
         x.phone, x.mobile, x.title, x.company, x.company_any, x.notes, x.archived,
         array(select jsonb_array_elements_text(x.tags)), x.client_grade, x.top_buyer, x.postcard_list, x.rtd_brand, x.placeholder
    from jsonb_to_recordset(p_rows) x(key text, keys jsonb, first_name text, last_name text, email text, email_matchable boolean,
         phone text, mobile text, title text, company text, company_any text, notes text, archived boolean, tags jsonb,
         client_grade text, top_buyer boolean, postcard_list boolean, rtd_brand boolean, placeholder boolean)
  on conflict (key) do nothing;
  update rn_ct set nm = normalize_person_name(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) where key is not null;

  update rn_ct t set cid = m.crm_id, how = 'already_mapped'
    from realnex_key_map m where m.kind = 'contact' and m.rn_key = t.key;
  update rn_ct t set cid = c.id, how = 'matched_key'
    from contacts c where t.cid is null and c.source_system = 'realnex' and c.source_record_id = any(t.keys);
  update rn_ct t set cid = m.id, how = 'matched_email'
    from (select distinct on (lower(email)) lower(email) em, id from contacts where coalesce(email, '') <> ''
           order by lower(email), created_at) m
   where t.cid is null and t.email_matchable and lower(t.email) = m.em;
  update rn_ct t set cid = m.id, how = 'matched_name_company'
    from (select distinct on (c.name_normalized, e.name_normalized) c.name_normalized nm, e.name_normalized en, c.id
            from contacts c join entities e on e.id = c.entity_id
           order by c.name_normalized, e.name_normalized, c.created_at) m
   where t.cid is null and not t.placeholder and t.nm <> '' and m.nm = t.nm
     and m.en = normalize_entity_name(t.company_any);
  update rn_ct t set cid = m.id, how = 'matched_name_phone'
    from (select c.id, c.name_normalized nm, rn_digits(c.phone) p1, rn_digits(c.mobile_phone) p2 from contacts c) m
   where t.cid is null and not t.placeholder and t.nm <> '' and m.nm = t.nm
     and (rn_digits(t.phone) in (m.p1, m.p2) or rn_digits(t.mobile) in (m.p1, m.p2));

  -- Matched: fill blanks only; never archive or re-point a contact Dan already has.
  insert into realnex_import_ledger (phase, tbl, row_id, action, old_values)
  select 2, 'contacts', c.id, 'update',
         jsonb_build_object('email', c.email, 'phone', c.phone, 'mobile_phone', c.mobile_phone, 'title', c.title,
                            'tags', c.tags, 'client_grade', c.client_grade, 'top_buyer', c.top_buyer,
                            'postcard_list', c.postcard_list, 'updated_at', c.updated_at)
    from rn_ct t join contacts c on c.id = t.cid
   where t.how like 'matched%';
  update contacts c set
    email = coalesce(nullif(c.email, ''), t.email),
    phone = coalesce(nullif(c.phone, ''), t.phone),
    mobile_phone = coalesce(nullif(c.mobile_phone, ''), t.mobile),
    title = coalesce(nullif(c.title, ''), t.title),
    tags = array(select distinct z from unnest(c.tags || t.tags) z order by 1),
    client_grade = coalesce(c.client_grade, t.client_grade),
    top_buyer = c.top_buyer or t.top_buyer,
    postcard_list = c.postcard_list or t.postcard_list,
    updated_at = now()
   from rn_ct t where t.cid = c.id and t.how like 'matched%';

  select count(*) into v_new from rn_ct where cid is null;
  v_base := rn_reserve_codes('contacts', 'CON', v_new);
  with todo as (select t.*, row_number() over (order by key) rn from rn_ct t where cid is null),
  ins as (
    insert into contacts (display_code, first_name, last_name, email, phone, mobile_phone, title, entity_id, notes,
                          tags, client_grade, top_buyer, postcard_list, archived_at, archived_note,
                          source_system, source_record_id, source_batch_id)
    select rn_code('CON', v_base + t.rn::int), t.first_name, t.last_name, t.email, t.phone, t.mobile, t.title,
           case when not t.archived then rn_company_id(t.company) end, t.notes,
           t.tags, t.client_grade, coalesce(t.top_buyer, false), coalesce(t.postcard_list, false),
           case when t.archived then now() end,
           case when t.archived then 'RealNex import — no role, kept group or deal link (Tier C #10)' end,
           'realnex', t.key, 'realnex-2026-12-20:p2'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_ct t set cid = ins.id, how = 'created' from ins where ins.source_record_id = t.key;

  insert into realnex_import_ledger (phase, tbl, row_id, action)
  select 2, 'contacts', cid, 'insert' from rn_ct where how = 'created';
  insert into realnex_key_map (kind, rn_key, crm_id, created, phase)
  select 'contact', k, t.cid, t.how = 'created', 2 from rn_ct t, unnest(t.keys) k
   where t.cid is not null and t.how <> 'already_mapped'
  on conflict do nothing;

  -- Retail Tenants / RTD 2 members: link to their brand entity (#12).
  with ins as (
    insert into contact_entities (contact_id, entity_id, role, notes, source_system, source_record_id, source_batch_id)
    select t.cid, rn_company_id(t.company_any), 'Real estate contact', 'RealNex Retail Tenants group',
           'realnex', 'rtd:' || t.key, 'realnex-2026-12-20:p2'
      from rn_ct t
     where t.rtd_brand and t.cid is not null and t.how <> 'already_mapped' and rn_company_id(t.company_any) is not null
    on conflict (contact_id, entity_id) do nothing
    returning id
  )
  insert into realnex_import_ledger (phase, tbl, row_id, action) select 2, 'contact_entities', id, 'insert' from ins;

  select jsonb_object_agg(coalesce(how, 'unresolved'), cnt) into r
    from (select how, count(*) cnt from rn_ct group by how) t;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Phase 3 — projects
-- ---------------------------------------------------------------------------
create or replace function rn_load_projects(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r jsonb; v_fold int := 0; v_pc int := 0; v_pp int := 0; f record;
begin
  perform rn_require_phase(3);
  create temp table if not exists rn_pj (
    key text primary key, folded boolean, crm_project_id uuid, name text,
    code text, project_type text, client_name text, client_company text, client_contact_key text,
    counterparty_contact_key text, status text, result text, result_date date, result_note text, start_date date,
    archived boolean, archived_note text, listing_property_key text, notes text, pid uuid, how text) on commit drop;
  truncate rn_pj;
  insert into rn_pj (key, folded, crm_project_id, name, code, project_type, client_name, client_company, client_contact_key,
                     counterparty_contact_key, status, result, result_date, result_note, start_date, archived, archived_note,
                     listing_property_key, notes)
  select x.key, coalesce(x.folded, false), x.crm_project_id, x.name, x.code, x.project_type, x.client_name, x.client_company,
         x.client_contact_key, x.counterparty_contact_key, x.status, x.result, x.result_date, x.result_note, x.start_date,
         coalesce(x.archived, false), x.archived_note, x.listing_property_key, x.notes
    from jsonb_to_recordset(p_rows) x(key text, folded boolean, crm_project_id uuid, name text, code text, project_type text,
         client_name text, client_company text, client_contact_key text, counterparty_contact_key text, status text, result text,
         result_date date, result_note text, start_date date, archived boolean, archived_note text, listing_property_key text,
         notes text)
  on conflict (key) do nothing;

  update rn_pj t set pid = m.crm_id, how = 'already_mapped'
    from realnex_key_map m where m.kind = 'project' and m.rn_key = t.key;

  -- Folded: same engagement as a hand-built project. Map it; note the merge on the project.
  for f in select * from rn_pj where folded and pid is null order by key loop
    insert into realnex_import_ledger (phase, tbl, row_id, action, old_values)
    select 3, 'projects', p.id, 'update', jsonb_build_object('notes', p.notes, 'updated_at', p.updated_at)
      from projects p where p.id = f.crm_project_id;
    update projects set notes = coalesce(notes || E'\n\n', '') ||
           'RealNex history merged 12/20/2026: "' || f.name || '" (RealNex key ' || f.key || ').',
           updated_at = now()
     where id = f.crm_project_id;
    update rn_pj set pid = f.crm_project_id, how = 'folded' where key = f.key;
    v_fold := v_fold + 1;
  end loop;

  with ins as (
    insert into projects (project_code, project_type, client_name, status, result, result_date, result_note, start_date,
                          notes, client_entity_id, archived_at, archived_note, source_system, source_record_id, source_batch_id)
    select case when exists (select 1 from projects p where lower(p.project_code) = lower(t.code))
                then left(t.code, 90) || ' [' || left(t.key, 8) || ']' else t.code end,
           t.project_type, t.client_name, t.status, t.result, t.result_date, t.result_note, t.start_date, t.notes,
           rn_company_id(t.client_company), case when t.archived then now() end, t.archived_note,
           'realnex', t.key, 'realnex-2026-12-20:p3'
      from rn_pj t where t.pid is null and not t.folded
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_pj t set pid = ins.id, how = 'created' from ins where ins.source_record_id = t.key;

  insert into realnex_import_ledger (phase, tbl, row_id, action)
  select 3, 'projects', pid, 'insert' from rn_pj where how = 'created';
  insert into realnex_key_map (kind, rn_key, crm_id, created, phase)
  select 'project', key, pid, how = 'created', 3 from rn_pj where pid is not null and how in ('created', 'folded')
  on conflict do nothing;

  -- Client / counterparty contacts on new projects.
  with ins as (
    insert into project_contacts (project_id, contact_id, role, party_side, notes, added_via)
    select t.pid, c.cid, c.role, c.side, 'From RealNex', 'realnex_import'
      from rn_pj t
      cross join lateral (values (rn_id('contact', t.client_contact_key), 'Client', 'client'),
                                 (rn_id('contact', t.counterparty_contact_key), 'Counterparty', 'counterparty')) c(cid, role, side)
     where t.how = 'created' and c.cid is not null
    on conflict do nothing
    returning id
  )
  insert into realnex_import_ledger (phase, tbl, row_id, action) select 3, 'project_contacts', id, 'insert' from ins;
  get diagnostics v_pc = row_count;

  -- The listed property on new listing projects.
  with ins as (
    insert into project_properties (project_id, property_id, status, notes)
    select t.pid, pr.id, 'selected', 'Listed property (RealNex)'
      from rn_pj t join properties pr on pr.source_system = 'realnex' and pr.source_record_id = t.listing_property_key
     where t.how = 'created' and t.listing_property_key is not null
    on conflict (project_id, property_id) do nothing
    returning id
  )
  insert into realnex_import_ledger (phase, tbl, row_id, action) select 3, 'project_properties', id, 'insert' from ins;
  get diagnostics v_pp = row_count;

  select coalesce(jsonb_object_agg(coalesce(how, 'unresolved'), cnt), '{}'::jsonb) into r
    from (select how, count(*) cnt from rn_pj group by how) t;
  return r || jsonb_build_object('client_links', v_pc, 'listing_properties', v_pp);
end $$;

-- ---------------------------------------------------------------------------
-- Phase 4 — leads
-- ---------------------------------------------------------------------------
create or replace function rn_load_leads(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r jsonb; v_base int; v_new int;
begin
  perform rn_require_phase(4);
  create temp table if not exists rn_ld (
    key text primary key, project_key text, kind text, status_text text, first_contact_date date, amount text, size text,
    survey_status text, prospect_stage text, street text, city text, state text, name text, property_key text,
    contact_key text, company text, linked_to text, source text,
    pid uuid, prop uuid, cid uuid, eid uuid, how text) on commit drop;
  truncate rn_ld;
  insert into rn_ld (key, project_key, kind, status_text, first_contact_date, amount, size, survey_status, prospect_stage,
                     street, city, state, name, property_key, contact_key, company, linked_to, source)
  select x.key, x.project_key, x.kind, x.status_text, x.first_contact_date, x.amount, x.size, x.survey_status,
         replace(x.prospect_stage, ' ', '_'), x.street, x.city, x.state, x.name, x.property_key, x.contact_key, x.company,
         x.linked_to, x.source
    from jsonb_to_recordset(p_rows) x(key text, project_key text, kind text, status_text text, first_contact_date date,
         amount text, size text, survey_status text, prospect_stage text, street text, city text, state text, name text,
         property_key text, contact_key text, company text, linked_to text, source text)
  on conflict (key) do nothing;

  update rn_ld set pid = rn_id('project', project_key) where key is not null;
  update rn_ld set how = 'no_project' where pid is null;
  update rn_ld set how = 'already_loaded'
   where how is null and exists (select 1 from realnex_key_map m where m.kind = 'lead' and m.rn_key = rn_ld.key);

  -- ---- candidate properties ----
  update rn_ld t set prop = pr.id
    from properties pr where t.how is null and t.kind = 'property' and t.property_key is not null
     and pr.source_system = 'realnex' and pr.source_record_id = t.property_key;
  update rn_ld t set prop = m.id
    from (select distinct on (address_normalized, lower(coalesce(city, ''))) address_normalized a, lower(coalesce(city, '')) c, id
            from properties where suite_number is null order by address_normalized, lower(coalesce(city, '')), created_at) m
   where t.how is null and t.kind = 'property' and t.prop is null and t.street is not null
     and m.a = normalize_address(t.street) and m.c = lower(coalesce(t.city, ''));
  update rn_ld set how = 'no_address' where how is null and kind = 'property' and prop is null and street is null;

  select count(*) into v_new from rn_ld where how is null and kind = 'property' and prop is null;
  v_base := rn_reserve_codes('properties', 'PROP', v_new);
  with todo as (select t.*, row_number() over (order by key) rn from rn_ld t where how is null and kind = 'property' and prop is null),
  ins as (
    insert into properties (display_code, address, city, state, research_status, market_status, notes,
                            source_system, source_record_id, source_batch_id)
    select rn_code('PROP', v_base + t.rn::int), t.street, t.city, coalesce(t.state, 'NE'), 'unresearched', 'off_market',
           'Candidate site from a RealNex lead' || coalesce(' — ' || t.name, '') || '.', 'realnex', 'lead:' || t.key,
           'realnex-2026-12-20:p4'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_ld t set prop = ins.id, how = 'property_created' from ins where ins.source_record_id = 'lead:' || t.key;
  insert into realnex_import_ledger (phase, tbl, row_id, action)
  select 4, 'properties', prop, 'insert' from rn_ld where how = 'property_created';

  with ins as (
    insert into project_properties (project_id, property_id, status, survey_status, status_note, notes)
    select t.pid, t.prop, case when t.survey_status = 'not_available' then 'rejected' else 'candidate' end, t.survey_status,
           'RealNex: ' || coalesce(t.status_text, '—'), 'RealNex lead ' || t.key
      from rn_ld t where t.kind = 'property' and t.prop is not null and coalesce(t.how, 'property_created') = 'property_created'
    on conflict (project_id, property_id) do nothing
    returning id, notes
  ), led as (
    insert into realnex_import_ledger (phase, tbl, row_id, action) select 4, 'project_properties', id, 'insert' from ins
  )
  update rn_ld t set how = case when t.how = 'property_created' then 'candidate_new_property' else 'candidate_linked' end
    from ins where ins.notes = 'RealNex lead ' || t.key;
  update rn_ld set how = 'already_on_project' where kind = 'property' and how is null and prop is not null;
  update rn_ld set how = 'already_on_project' where kind = 'property' and how = 'property_created';

  -- ---- prospects ----
  update rn_ld set cid = rn_id('contact', contact_key) where how is null and kind = 'contact' and contact_key is not null;
  update rn_ld set eid = rn_company_id(company) where how is null and kind = 'contact' and cid is null;
  update rn_ld set how = 'unresolved_party' where how is null and kind = 'contact' and cid is null and eid is null;

  -- existing prospect row: move the stage forward only
  insert into realnex_import_ledger (phase, tbl, row_id, action, old_values)
  select 4, 'project_contacts', pc.id, 'update', jsonb_build_object('prospect_stage', pc.prospect_stage, 'updated_at', pc.updated_at)
    from rn_ld t join project_contacts pc on pc.project_id = t.pid and pc.contact_id = t.cid
   where t.how is null and t.kind = 'contact' and t.cid is not null
     and coalesce(pc.prospect_stage, '') <> 'passed' and rn_stage_rank(t.prospect_stage) > rn_stage_rank(pc.prospect_stage);
  update project_contacts pc set prospect_stage = t.prospect_stage, updated_at = now()
    from rn_ld t where t.how is null and t.kind = 'contact' and pc.project_id = t.pid and pc.contact_id = t.cid
     and coalesce(pc.prospect_stage, '') <> 'passed' and rn_stage_rank(t.prospect_stage) > rn_stage_rank(pc.prospect_stage);
  update rn_ld t set how = 'prospect_existing'
    from project_contacts pc where t.how is null and t.kind = 'contact' and pc.project_id = t.pid and pc.contact_id = t.cid;
  update rn_ld t set how = 'prospect_existing'
    from project_contacts pc where t.how is null and t.kind = 'contact' and t.cid is null
     and pc.project_id = t.pid and pc.entity_id = t.eid;

  with ins as (
    insert into project_contacts (project_id, contact_id, entity_id, role, party_side, prospect_stage, prospect_source,
                                  first_contact_date, notes, added_via)
    select distinct on (t.pid, coalesce(t.cid, t.eid)) t.pid, t.cid, case when t.cid is null then t.eid end, 'Prospect', 'counterparty',
           t.prospect_stage, t.source, t.first_contact_date,
           'RealNex lead ' || t.key || ' — ' || coalesce(t.status_text, '') ||
             coalesce(' · amount ' || t.amount, '') || coalesce(' · size ' || t.size, '') ||
             case when t.cid is null and t.linked_to is not null then ' · person: ' || t.linked_to else '' end,
           'realnex_import'
      from rn_ld t where t.how is null and t.kind = 'contact'
     order by t.pid, coalesce(t.cid, t.eid), rn_stage_rank(t.prospect_stage) desc, t.key
    on conflict do nothing
    returning id, project_id, contact_id, entity_id
  ), led as (
    insert into realnex_import_ledger (phase, tbl, row_id, action) select 4, 'project_contacts', id, 'insert' from ins
  )
  update rn_ld t set how = 'prospect_added'
    from ins where t.how is null and ins.project_id = t.pid and (ins.contact_id = t.cid or (t.cid is null and ins.entity_id = t.eid));
  update rn_ld set how = 'prospect_duplicate_in_file' where how is null and kind = 'contact';

  insert into realnex_key_map (kind, rn_key, crm_id, created, phase)
  select 'lead', key, pid, false, 4 from rn_ld where pid is not null and how not in ('already_loaded')
  on conflict do nothing;

  select jsonb_object_agg(coalesce(how, 'other'), cnt) into r from (select how, count(*) cnt from rn_ld group by how) t;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Phase 5 — history
-- ---------------------------------------------------------------------------
create or replace function rn_load_history(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r jsonb; v_base int; v_new int;
begin
  perform rn_require_phase(5);
  create temp table if not exists rn_hx (
    key text primary key, tier text, activity_type text, activity_date timestamptz, project_key text, summary text,
    contact_key text, property_key text, company text, linked_text text,
    pid uuid, cid uuid, prop uuid, eid uuid, how text) on commit drop;
  truncate rn_hx;
  insert into rn_hx (key, tier, activity_type, activity_date, project_key, summary, contact_key, property_key, company, linked_text)
  select x.key, x.tier, x.activity_type, x.activity_date, x.project_key, x.summary, x.contact_key, x.property_key, x.company, x.linked_text
    from jsonb_to_recordset(p_rows) x(key text, tier text, activity_type text, activity_date timestamptz, project_key text,
         summary text, contact_key text, property_key text, company text, linked_text text)
  on conflict (key) do nothing;

  update rn_hx t set how = 'already_loaded'
    from activity_log a where a.source_system = 'realnex' and a.source_record_id = t.key;
  update rn_hx set pid = rn_id('project', project_key), cid = rn_id('contact', contact_key), eid = rn_company_id(company)
   where how is null;
  update rn_hx t set prop = pr.id
    from properties pr where t.how is null and t.property_key is not null
     and pr.source_system = 'realnex' and pr.source_record_id = t.property_key;

  select count(*) into v_new from rn_hx where how is null;
  v_base := rn_reserve_codes('activity_log', 'LOG', v_new);
  with todo as (select t.*, row_number() over (order by key) rn from rn_hx t where how is null),
  ins as (
    insert into activity_log (display_code, project_id, contact_id, property_id, entity_id, activity_type, activity_date,
                              performed_by, summary, client_visible, source, source_system, source_record_id, source_batch_id)
    select rn_code('LOG', v_base + t.rn::int), t.pid, t.cid, t.prop, t.eid, t.activity_type,
           coalesce(t.activity_date, '2016-01-01'::timestamptz), 'Dan',
           coalesce(nullif(t.summary, ''), '(no text)') ||
             case when t.cid is null and t.prop is null and t.eid is null and t.linked_text is not null
                  then E'\n\nLinked to (RealNex): ' || t.linked_text else '' end,
           false, 'realnex_import', 'realnex', t.key, 'realnex-2026-12-20:p5'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_hx t set how = 'created_' || t.tier from ins where ins.source_record_id = t.key;
  insert into realnex_import_ledger (phase, tbl, row_id, action)
  select 5, 'activity_log', a.id, 'insert'
    from rn_hx t join activity_log a on a.source_system = 'realnex' and a.source_record_id = t.key
   where t.how like 'created%';

  select jsonb_object_agg(coalesce(how, 'other'), cnt) into r from (select how, count(*) cnt from rn_hx group by how) t;
  return r || jsonb_build_object('on_project', (select count(*) from rn_hx where pid is not null),
                                 'on_contact', (select count(*) from rn_hx where cid is not null));
end $$;

-- ---------------------------------------------------------------------------
-- Phase 6 — comps, spaces, leases
-- ---------------------------------------------------------------------------
create or replace function rn_load_comps_spaces(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r jsonb := '{}'::jsonb; n int; v_base int; v_new int;
begin
  perform rn_require_phase(6);
  create temp table if not exists rn_cs (
    key text primary key, kind text, name text, address text, city text, state text, suite text,
    sale_date date, sale_price numeric, building_sf numeric, land_acres numeric, cap_rate numeric, property_type text,
    buyer text, buyer_company text, seller text, seller_company text, notes text,
    lease_date date, sf numeric, final_rent numeric, ti_allowance numeric, lease_term text, lease_type text, lease_exp date,
    tenant text, tenant_company text, landlord text, landlord_company text, retail boolean, industrial boolean,
    property_key text, lease_end date, option_notice date, options text, rent_psf numeric, term text, increases text,
    dan_involved boolean, prop uuid, space_id uuid, how text) on commit drop;
  truncate rn_cs;
  insert into rn_cs
  select x.key, x.kind, x.name, x.address, x.city, x.state, x.suite, x.sale_date, x.sale_price, x.building_sf, x.land_acres,
         x.cap_rate, x.property_type, x.buyer, x.buyer_company, x.seller, x.seller_company, x.notes, x.lease_date, x.sf,
         x.final_rent, x.ti_allowance, x.lease_term, x.lease_type, x.lease_exp, x.tenant, x.tenant_company, x.landlord,
         x.landlord_company, x.retail, x.industrial, x.property_key, x.lease_end, x.option_notice, x.options, x.rent_psf,
         x.term, x.increases, x.dan_involved
    from jsonb_to_recordset(p_rows) x(key text, kind text, name text, address text, city text, state text, suite text,
         sale_date date, sale_price numeric, building_sf numeric, land_acres numeric, cap_rate numeric, property_type text,
         buyer text, buyer_company text, seller text, seller_company text, notes text, lease_date date, sf numeric,
         final_rent numeric, ti_allowance numeric, lease_term text, lease_type text, lease_exp date, tenant text,
         tenant_company text, landlord text, landlord_company text, retail boolean, industrial boolean, property_key text,
         lease_end date, option_notice date, options text, rent_psf numeric, term text, increases text, dan_involved boolean)
  on conflict (key) do nothing;

  -- property for comps: exact normalized address + city
  update rn_cs t set prop = m.id
    from (select distinct on (address_normalized, lower(coalesce(city, ''))) address_normalized a, lower(coalesce(city, '')) c, id
            from properties where suite_number is null order by address_normalized, lower(coalesce(city, '')), created_at) m
   where t.kind in ('sale', 'lease') and t.address is not null
     and m.a = normalize_address(t.address) and m.c = lower(coalesce(t.city, ''));
  update rn_cs t set prop = pr.id from properties pr
   where t.kind = 'space' and pr.source_system = 'realnex' and pr.source_record_id = t.property_key;

  -- sale comps
  with ins as (
    insert into sale_comps (property_address, property_id, sale_date, sale_price, buyer, seller, building_sf, land_acres,
                            cap_rate, property_type, confidence_level, notes, source, buyer_entity_id, seller_entity_id,
                            source_system, source_record_id, source_batch_id)
    select coalesce(t.address, t.name) || coalesce(', ' || t.city, '') || coalesce(' ' || t.state, '') ||
             case when t.name is not null and t.address is not null then ' (' || t.name || ')' else '' end,
           t.prop, t.sale_date, nullif(t.sale_price, 0), t.buyer, t.seller, nullif(t.building_sf, 0), nullif(t.land_acres, 0),
           nullif(t.cap_rate, 0), t.property_type, 'broker_reported', t.notes,
           'RealNex (Dan''s comp database, imported 12/20/2026)', rn_company_id(t.buyer_company), rn_company_id(t.seller_company),
           'realnex', t.key, 'realnex-2026-12-20:p6'
      from rn_cs t where t.kind = 'sale'
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id
  ), led as (insert into realnex_import_ledger (phase, tbl, row_id, action) select 6, 'sale_comps', id, 'insert' from ins returning 1)
  select count(*) into n from led;
  r := r || jsonb_build_object('sale_comps', n);

  -- lease comps
  with ins as (
    insert into lease_comps (property_address, property_id, tenant, landlord, lease_date, sf, final_rent, ti_allowance,
                             property_type, confidence_level, notes, source, tenant_entity_id, landlord_entity_id,
                             source_system, source_record_id, source_batch_id)
    select coalesce(t.address, t.name) || coalesce(' #' || t.suite, '') || coalesce(', ' || t.city, '') || coalesce(' ' || t.state, ''),
           t.prop, t.tenant, t.landlord, t.lease_date, nullif(t.sf, 0), nullif(t.final_rent, 0), nullif(t.ti_allowance, 0),
           case when t.retail then 'Retail' when t.industrial then 'Industrial' end, 'broker_reported',
           nullif(concat_ws(' · ', 'Term: ' || t.lease_term, 'Type: ' || t.lease_type, 'Expires: ' || t.lease_exp), ''),
           'RealNex (Dan''s comp database, imported 12/20/2026)', rn_company_id(t.tenant_company), rn_company_id(t.landlord_company),
           'realnex', t.key, 'realnex-2026-12-20:p6'
      from rn_cs t where t.kind = 'lease'
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id
  ), led as (insert into realnex_import_ledger (phase, tbl, row_id, action) select 6, 'lease_comps', id, 'insert' from ins returning 1)
  select count(*) into n from led;
  r := r || jsonb_build_object('lease_comps', n);

  -- spaces: reuse one already loaded (the 9/24–9/25 Call List rows), else create
  update rn_cs t set space_id = s.id, how = 'space_existing'
    from spaces s where t.kind = 'space' and s.source_system = 'realnex' and s.source_record_id = t.key;
  update rn_cs set how = 'space_no_property' where kind = 'space' and how is null and prop is null;
  select count(*) into v_new from rn_cs where kind = 'space' and how is null;
  v_base := rn_reserve_codes('spaces', 'SPACE', v_new);
  with todo as (select t.*, row_number() over (order by key) rn from rn_cs t where kind = 'space' and how is null),
  ins as (
    insert into spaces (display_code, property_id, suite_number, building_sf, space_status, notes,
                        source_system, source_record_id, source_batch_id)
    select rn_code('SPACE', v_base + t.rn::int), t.prop, t.suite, t.sf,
           case when t.tenant is not null then 'occupied' else 'vacant' end,
           concat_ws(' ', case when t.tenant is null then 'No tenant recorded in RealNex (status unverified).' end,
                          case when t.dan_involved then 'Dan involved (RealNex).' end), 'realnex', t.key, 'realnex-2026-12-20:p6'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  update rn_cs t set space_id = ins.id, how = 'space_created' from ins where ins.source_record_id = t.key;
  insert into realnex_import_ledger (phase, tbl, row_id, action) select 6, 'spaces', space_id, 'insert' from rn_cs where how = 'space_created';
  r := r || jsonb_build_object('spaces', (select coalesce(jsonb_object_agg(coalesce(how, 'other'), cnt), '{}'::jsonb)
                                           from (select how, count(*) cnt from rn_cs where kind = 'space' group by how) z));

  -- leases: tenant + expiration; skip a space that already has a lease, and a tenant that
  -- already has a current lease at the same property (hand-built leases win, e.g. EZ Smart)
  create temp table if not exists rn_ls (key text primary key, lease_id uuid) on commit drop;
  truncate rn_ls;
  select count(*) into v_new from rn_cs t
   where t.kind = 'space' and t.space_id is not null and t.tenant is not null and t.lease_end is not null
     and rn_company_id(t.tenant) is not null
     and not exists (select 1 from leases l where l.space_id = t.space_id)
     and not exists (select 1 from leases l join spaces s on s.id = l.space_id
                      where s.property_id = t.prop and l.tenant_entity_id = rn_company_id(t.tenant) and l.is_current);
  v_base := rn_reserve_codes('leases', 'LEASE', v_new);
  with todo as (
    select t.*, row_number() over (order by key) rn from rn_cs t
     where t.kind = 'space' and t.space_id is not null and t.tenant is not null and t.lease_end is not null
       and rn_company_id(t.tenant) is not null
       and not exists (select 1 from leases l where l.space_id = t.space_id)
       and not exists (select 1 from leases l join spaces s on s.id = l.space_id
                        where s.property_id = t.prop and l.tenant_entity_id = rn_company_id(t.tenant) and l.is_current)),
  ins as (
    insert into leases (display_code, space_id, tenant_entity_id, lease_end_date, rent_psf, is_current, as_of_date, notes,
                        source_system, source_record_id, source_batch_id)
    select rn_code('LEASE', v_base + t.rn::int), t.space_id, rn_company_id(t.tenant), t.lease_end, t.rent_psf,
           t.lease_end >= current_date, '2026-09-18',
           nullif(concat_ws(' · ', 'Options (RealNex): ' || t.options, 'Option notice: ' || t.option_notice,
                            'Term: ' || t.term, 'Increases: ' || t.increases, 'Lease type: ' || t.lease_type,
                            case when t.dan_involved then 'Dan involved per RealNex' end), '') ||
             ' Loaded 12/20/2026 from the RealNex space export; terms unverified.',
           'realnex', t.key, 'realnex-2026-12-20:p6'
      from todo t
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id, source_record_id
  )
  insert into rn_ls select source_record_id, id from ins;
  insert into realnex_import_ledger (phase, tbl, row_id, action) select 6, 'leases', lease_id, 'insert' from rn_ls;

  -- future expiration and option-notice dates as lease events
  select count(*) into v_new from rn_ls l join rn_cs t on t.key = l.key
   cross join lateral (values (t.lease_end), (t.option_notice)) d(dt) where d.dt >= current_date;
  v_base := rn_reserve_codes('lease_events', 'EVENT', v_new);
  with ev as (
    select l.lease_id, e.typ, e.dt, l.key || ':' || e.typ k, row_number() over (order by l.key, e.typ) rn
      from rn_ls l join rn_cs t on t.key = l.key
     cross join lateral (values ('Lease Expiration', t.lease_end), ('Option Notice Deadline', t.option_notice)) e(typ, dt)
     where e.dt >= current_date
  ), ins as (
    insert into lease_events (display_code, lease_id, event_type, event_date, is_completed, notes,
                              source_system, source_record_id, source_batch_id)
    select rn_code('EVENT', v_base + ev.rn::int), ev.lease_id, ev.typ, ev.dt, false, 'From RealNex (unverified).',
           'realnex', ev.k, 'realnex-2026-12-20:p6'
      from ev
    on conflict (source_system, source_record_id) where source_record_id is not null do nothing
    returning id
  ), led as (insert into realnex_import_ledger (phase, tbl, row_id, action) select 6, 'lease_events', id, 'insert' from ins returning 1)
  select count(*) into n from led;

  return r || jsonb_build_object('leases', (select count(*) from rn_ls), 'lease_events', n);
end $$;

-- ---------------------------------------------------------------------------
-- Rollback one phase (newest ledger rows first). Refuses while a later phase is loaded.
-- ---------------------------------------------------------------------------
create or replace function rn_rollback_phase(p_phase int, p_limit int default 2000)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare x record; v_set text; v_del int := 0; v_upd int := 0; v_left int;
begin
  if exists (select 1 from realnex_import_ledger where phase > p_phase) then
    raise exception 'Roll back phase % first.', (select max(phase) from realnex_import_ledger);
  end if;
  for x in select * from realnex_import_ledger where phase = p_phase order by id desc limit p_limit loop
    if x.action = 'insert' then
      execute format('delete from %I where id = %L', x.tbl, x.row_id);
      v_del := v_del + 1;
    else
      select string_agg(case when k = 'tags'
                               then format('%I = array(select jsonb_array_elements_text(%L::jsonb -> %L))', k, x.old_values::text, k)
                             else format('%I = (%L::jsonb ->> %L)::%s', k, x.old_values::text, k,
                                         format_type(a.atttypid, a.atttypmod)) end, ', ')
        into v_set
        from jsonb_object_keys(x.old_values) k
        join pg_attribute a on a.attrelid = x.tbl::regclass and a.attname = k and not a.attisdropped;
      execute format('update %I set %s where id = %L', x.tbl, v_set, x.row_id);
      v_upd := v_upd + 1;
    end if;
    delete from realnex_import_ledger where id = x.id;
  end loop;
  select count(*) into v_left from realnex_import_ledger where phase = p_phase;
  if v_left = 0 then
    delete from realnex_key_map where phase = p_phase;
  end if;
  return jsonb_build_object('phase', p_phase, 'rows_deleted', v_del, 'rows_restored', v_upd, 'remaining', v_left);
end $$;

create or replace function rn_import_status()
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'ledger', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
                 from (select 'p' || phase || ' ' || tbl || ' ' || action k, count(*) n
                         from realnex_import_ledger group by 1) t),
    'key_map', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
                  from (select kind || case when created then ' (created)' else ' (matched)' end k, count(*) n
                          from realnex_key_map group by 1) t),
    'totals', jsonb_build_object(
      'contacts', (select count(*) from contacts), 'contacts_active', (select count(*) from contacts where archived_at is null),
      'entities', (select count(*) from entities), 'projects', (select count(*) from projects),
      'projects_live', (select count(*) from projects where archived_at is null),
      'activity_log', (select count(*) from activity_log), 'sale_comps', (select count(*) from sale_comps),
      'lease_comps', (select count(*) from lease_comps), 'leases', (select count(*) from leases)));
$$;

revoke all on function rn_load_companies(jsonb) from public, anon, authenticated;
revoke all on function rn_load_contacts(jsonb) from public, anon, authenticated;
revoke all on function rn_load_projects(jsonb) from public, anon, authenticated;
revoke all on function rn_load_leads(jsonb) from public, anon, authenticated;
revoke all on function rn_load_history(jsonb) from public, anon, authenticated;
revoke all on function rn_load_comps_spaces(jsonb) from public, anon, authenticated;
revoke all on function rn_rollback_phase(int, int) from public, anon, authenticated;
revoke all on function rn_import_status() from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
select rn_import_status();
