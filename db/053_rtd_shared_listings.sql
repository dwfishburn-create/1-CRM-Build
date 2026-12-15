-- CRM - Dan Fishburn — migration 053: RTD Shared Listings (12/15/2026)
--
-- Design: /1-CRM Build/RTD_Shared_Listings_-_Design.md. Decided with Dan 12/15/2026:
--   * every listing (CL, CS, L, SL) Dan co-lists with a colleague is shared to the RTD;
--   * a shared listing is visible ONLY to its co-brokers (plus Dan, the RTD admin) —
--     the first exception to "nothing in the RTD is private", enforced here in the
--     database by caller identity, never in the page;
--   * a co-broker's prospect adds and logged touches go STRAIGHT into the CRM —
--     no review queue. Every row is stamped (added_via / source_system = 'rtd',
--     added_by / performed_by = the person) so Dan can see and fix anything.
--
-- What a co-broker sees: the listing card (public marketing facts only — address,
-- size, asking price/rate, market status, photo, flyer link, map pin) and the
-- listing's Prospect Checklist (permanent prospect_no, contact, stage, who's working
-- it, next step, one-line note, last touch). Never: pipeline fields, listing
-- agreement terms or deadlines, commission, project notes, tasks.
--
-- 1. projects.rtd_shared_at; project_contacts.working_by / next_step / added_by / added_via.
-- 2. Auto-share: when an RTD colleague (an active, non-admin rtd_users row) is
--    added to a listing as a co-broker — a colleague/co_broker commission participant
--    or a client-side project contact — the listing is shared. Dan unshares by
--    clearing rtd_shared_at (CRM project page or update_project rtd_shared=false);
--    it stays unshared until a colleague is newly added again.
-- 3. Backfill: the 10 listings Jami co-lists (confirmed by Dan 12/15/2026).
-- 4. rtd_* functions: rtd_shared_listings, rtd_shared_listing, rtd_listing_add_prospect,
--    rtd_listing_update_prospect, rtd_listing_log_touch.
--
-- Paste into the Supabase SQL editor and use "Run without RLS". Then run
--   notify pgrst, 'reload schema';
-- Re-runnable.

begin;

-- ===========================================================================
-- 1. Columns
-- ===========================================================================
alter table projects add column if not exists rtd_shared_at timestamptz;
comment on column projects.rtd_shared_at is
  'RTD Shared Listings (053): when set, the listing shows in the RTD to its co-brokers (and Dan). Null = not shared.';

alter table project_contacts
  add column if not exists working_by text,
  add column if not exists next_step  text,
  add column if not exists added_by   text,
  add column if not exists added_via  text;
comment on column project_contacts.working_by is 'Prospect Checklist: who is working this prospect (Dan / Jami ...). Set from the RTD or the CRM (053).';
comment on column project_contacts.next_step  is 'Prospect Checklist: the next step on this prospect, one line (053).';
comment on column project_contacts.added_by   is 'Who added this link when it came from the RTD (053).';
comment on column project_contacts.added_via  is 'rtd when added through the RTD (053); null = the CRM.';

-- ===========================================================================
-- 2. Helpers + auto-share
-- ===========================================================================
create or replace function rtd__is_listing_type(p_type text)
returns boolean language sql immutable as $$
  select split_part(upper(coalesce(p_type, '')), '/', 1) in ('CL', 'CS', 'L', 'SL', 'CS-L');
$$;

-- May this RTD user see this listing? Shared, not archived, a listing, and the
-- user is Dan (admin) or a co-broker on it.
create or replace function rtd__can_see_listing(p_project uuid, u rtd_users)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from projects p
     where p.id = p_project
       and p.rtd_shared_at is not null
       and p.archived_at is null
       and rtd__is_listing_type(p.project_type)
       and (
         u.is_admin
         or (u.contact_id is not null and (
               exists (select 1 from project_commission_participants cp
                        where cp.project_id = p.id and cp.contact_id = u.contact_id
                          and cp.role in ('colleague', 'co_broker'))
            or exists (select 1 from project_contacts pc
                        where pc.project_id = p.id and pc.contact_id = u.contact_id
                          and coalesce(pc.party_side, 'client') = 'client')))
       )
  );
$$;

create or replace function rtd__auto_share_listing()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if new.contact_id is null then return new; end if;
  -- (nested IFs: PL/pgSQL can't reference a column the other table lacks, even behind AND)
  if tg_table_name = 'project_commission_participants' then
    if new.role not in ('colleague', 'co_broker') then return new; end if;
  else
    if to_jsonb(new) ->> 'party_side' is not null and to_jsonb(new) ->> 'party_side' <> 'client' then
      return new;
    end if;
  end if;
  if not exists (select 1 from rtd_users r where r.contact_id = new.contact_id and r.active and not r.is_admin) then
    return new;
  end if;
  update projects p set rtd_shared_at = now()
   where p.id = new.project_id and p.rtd_shared_at is null and rtd__is_listing_type(p.project_type);
  return new;
end
$$;

drop trigger if exists trg_rtd_auto_share_participant on project_commission_participants;
create trigger trg_rtd_auto_share_participant
  after insert on project_commission_participants
  for each row execute function rtd__auto_share_listing();

drop trigger if exists trg_rtd_auto_share_contact on project_contacts;
create trigger trg_rtd_auto_share_contact
  after insert on project_contacts
  for each row execute function rtd__auto_share_listing();

-- ===========================================================================
-- 3. Backfill — the 10 listings Jami co-lists (Dan, 12/15/2026)
-- ===========================================================================
update projects set rtd_shared_at = coalesce(rtd_shared_at, now())
 where id in (
   '121cb707-161c-46f8-a217-4c245b366313',  -- Titan Machinery - L-Papillion Land
   'f96c4e78-05ac-4fee-877c-5402415ead27',  -- L-Titan Machinery - Lexington Hwy 30 Land
   'fcde2079-91f0-4df0-8e73-ef6cf2a35459',  -- CS-Titan Machinery - 75481 Road 435 Lexington (on hold)
   '10a82235-aeea-4d45-bfed-c69aa92d036d',  -- CS-2802 Plum Creek Pky - Shoppes of Lexington
   'c60a2b04-50f8-4ea3-ab6f-b6395e94eb1b',  -- CS-8404 N 30th St.
   '0341c684-81f2-40e7-9a5d-8aab60ebd91b',  -- L-11010 Blondo St
   '13c1babd-f690-41e0-b943-bd832ae567c9',  -- L-Hy-Vee-Coventry Lot
   '018e2d9b-c1cb-4448-8f02-73b4c879b026',  -- SL-W2W-12977 W Center Rd
   '4b311d25-1b9c-4131-8b31-61be7e571834',  -- SL-W2W-5040 N 27th
   '7e5f683c-cd8b-453f-939e-2692c7468e65'   -- L-Lot 9 - 156th & State St. - Hy-Vee (pre-LA)
 );

-- ===========================================================================
-- 4. The RTD window
-- ===========================================================================

-- One prospect row as the RTD shows it.
create or replace function rtd__listing_prospect(pc project_contacts)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', pc.id,
    'prospect_no', pc.prospect_no,
    'name', coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), e.name, pc.company_note, 'Unnamed'),
    'has_person', c.id is not null,
    'title', c.title,
    'company', coalesce(e.name, pc.company_note, ce.name),
    'email', case when coalesce(c.email, '') like '%@%' then c.email end,
    'phone', coalesce(c.mobile_phone, c.phone),
    'role', pc.role,
    'stage', pc.prospect_stage,
    'source', pc.prospect_source,
    'first_contact_date', pc.first_contact_date,
    'working_by', pc.working_by,
    'next_step', pc.next_step,
    'note', pc.notes,
    'added_by', pc.added_by,
    'ca_signed_on', pc.ca_signed_on,
    'package_sent', pc.package_sent,
    'offer_made', pc.offer_made,
    'last_touch', (
      select jsonb_build_object('at', a.activity_date, 'type', a.activity_type, 'who', a.performed_by, 'summary', a.summary)
        from activity_log a
       where a.project_id = pc.project_id
         and ((pc.contact_id is not null and a.contact_id = pc.contact_id)
              or (pc.contact_id is null and a.source_system = 'rtd' and a.source_record_id = pc.id::text))
       order by a.activity_date desc
       limit 1)
  )
    from (select 1) one
    left join contacts c on c.id = pc.contact_id
    left join entities e on e.id = pc.entity_id
    left join entities ce on ce.id = c.entity_id;
$$;

-- The listing card: public marketing facts only.
create or replace function rtd__listing_card(p projects)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  with prop as (
    select pr.* from project_properties pp join properties pr on pr.id = pp.property_id
     where pp.project_id = p.id
     order by pp.created_at limit 1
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
             'last_touch_at', x.last_at)
           order by x.last_at desc nulls last, x.code)
      from (
        select p.project_code as code, rtd__listing_card(p) as card,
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

create or replace function rtd_shared_listing(p_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  u rtd_users := rtd_current_user();
  p projects;
begin
  if not rtd__can_see_listing(p_id, u) then return null; end if;
  select * into p from projects where id = p_id;
  return rtd__listing_card(p) || jsonb_build_object(
    'me', jsonb_build_object('display_name', u.display_name, 'is_admin', u.is_admin),
    'team', (select coalesce(jsonb_agg(distinct r.display_name), '[]'::jsonb)
               from rtd_users r
              where r.active and (r.is_admin or rtd__can_see_listing(p_id, r))),
    'prospects', coalesce((
      select jsonb_agg(rtd__listing_prospect(pc) order by pc.prospect_no nulls last, pc.created_at)
        from project_contacts pc
       where pc.project_id = p_id and is_buyer_prospect(pc.party_side, pc.role)), '[]'::jsonb),
    'recent', coalesce((
      select jsonb_agg(t order by (t ->> 'at') desc)
        from (
          select jsonb_build_object(
                   'at', a.activity_date, 'type', a.activity_type, 'who', a.performed_by,
                   'summary', a.summary, 'next_step', a.next_step,
                   'prospect_no', pc.prospect_no,
                   'name', coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), pc.company_note)) as t
            from activity_log a
            join project_contacts pc on pc.project_id = a.project_id and pc.contact_id = a.contact_id
            left join contacts c on c.id = a.contact_id
           where a.project_id = p_id and is_buyer_prospect(pc.party_side, pc.role)
           order by a.activity_date desc
           limit 30) s), '[]'::jsonb)
  );
end
$$;

-- Add a prospect. Goes straight into the CRM (no review). Person reuse: same
-- email, else the same full name; otherwise a near-match (0.8+) is reported back
-- unless p_force. With no person, the company is linked if it is already in the
-- CRM by exact name, else kept as the company note.
create or replace function rtd_listing_add_prospect(p_project uuid, p_fields jsonb, p_force boolean default false)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  u rtd_users := rtd_current_user();
  f jsonb := coalesce(p_fields, '{}'::jsonb);
  v_first text := nullif(btrim(f ->> 'first_name'), '');
  v_last  text := nullif(btrim(f ->> 'last_name'), '');
  v_email text := nullif(lower(btrim(f ->> 'email')), '');
  v_company text := nullif(btrim(f ->> 'company'), '');
  v_contact uuid;
  v_entity uuid;
  v_code text;
  v_pc project_contacts;
  matches jsonb;
  n int;
begin
  if not rtd__can_see_listing(p_project, u) then
    raise exception 'RTD: this listing isn''t shared with you' using errcode = '42501';
  end if;
  if v_first is null and v_last is null and v_company is null then
    raise exception 'Give a person''s name or a company.';
  end if;

  if v_company is not null then
    select e.id into v_entity from entities e
     where lower(e.name) = lower(v_company) or lower(coalesce(e.trade_name, '')) = lower(v_company)
     order by e.created_at limit 1;
  end if;

  if v_first is not null or v_last is not null then
    if v_email is not null then
      select c.id into v_contact from contacts c where lower(c.email) = v_email order by c.created_at limit 1;
    end if;
    if v_contact is null then
      select count(*), min(c.id::text)::uuid into n, v_contact from contacts c
       where lower(btrim(coalesce(c.first_name, ''))) = lower(coalesce(v_first, ''))
         and lower(btrim(coalesce(c.last_name, ''))) = lower(coalesce(v_last, ''));
      if n <> 1 then v_contact := null; end if;
    end if;
    if v_contact is null then
      if not coalesce(p_force, false) then
        select coalesce(jsonb_agg(m), '[]'::jsonb) into matches
          from jsonb_array_elements(find_similar_contacts(v_first, v_last, v_email, 5)) m
         where (m ->> 'score')::numeric >= 0.8;
        if jsonb_array_length(matches) > 0 then
          return jsonb_build_object('status', 'duplicate', 'matches', matches,
            'message', 'This looks like someone already in the CRM.');
        end if;
      end if;
      v_code := next_display_code('contacts', 'CON');
      insert into contacts (display_code, first_name, last_name, title, email, phone, entity_id,
                            needs_verification, verification_note, source_system)
      values (v_code, v_first, v_last, nullif(btrim(f ->> 'title'), ''), v_email, nullif(btrim(f ->> 'phone'), ''),
              v_entity, false,
              'Added in the RTD by ' || u.display_name || ' on ' || to_char(now() at time zone 'America/Chicago', 'FMMM/FMDD/YYYY')
                || ' (listing prospect)',
              'rtd')
      returning id into v_contact;
    end if;

    select * into v_pc from project_contacts where project_id = p_project and contact_id = v_contact;
    if found then
      if is_buyer_prospect(v_pc.party_side, v_pc.role) then
        return jsonb_build_object('status', 'exists', 'prospect_no', v_pc.prospect_no,
          'message', 'Already on this listing as #' || coalesce(v_pc.prospect_no::text, '?') || '.');
      end if;
      raise exception 'That person is already on this listing in another role (%).', coalesce(v_pc.role, 'no role');
    end if;
  else
    -- Company only. A link needs a contact or an entity, so a company not yet in
    -- the CRM is added as one (near-match check first, like a person).
    if v_entity is null then
      if not coalesce(p_force, false) then
        select coalesce(jsonb_agg(m), '[]'::jsonb) into matches
          from jsonb_array_elements(find_similar_entities(v_company, 5)) m
         where (m ->> 'score')::numeric >= 0.8;
        if jsonb_array_length(matches) > 0 then
          return jsonb_build_object('status', 'duplicate', 'matches', matches,
            'message', 'This looks like a company already in the CRM.');
        end if;
      end if;
      insert into entities (display_code, name, entity_type, source_system, notes)
      values (next_display_code('entities', 'ENT'), v_company, 'Other', 'rtd',
              'Added in the RTD by ' || u.display_name || ' on '
                || to_char(now() at time zone 'America/Chicago', 'FMMM/FMDD/YYYY') || ' (listing prospect)')
      returning id into v_entity;
    end if;
    if exists (select 1 from project_contacts where project_id = p_project
                and entity_id = v_entity and contact_id is null
                and is_buyer_prospect(party_side, role)) then
      return jsonb_build_object('status', 'exists', 'message', 'That company is already a prospect on this listing.');
    end if;
  end if;

  insert into project_contacts (project_id, contact_id, entity_id, role, party_side, prospect_source, prospect_stage,
                                company_note, notes, working_by, next_step, added_by, added_via)
  values (p_project, v_contact, v_entity, 'Prospect', 'counterparty',
          nullif(f ->> 'source', ''), nullif(f ->> 'stage', ''),
          case when v_entity is null then v_company end,
          nullif(btrim(f ->> 'note'), ''),
          coalesce(nullif(btrim(f ->> 'working_by'), ''), u.display_name),
          nullif(btrim(f ->> 'next_step'), ''),
          u.display_name, 'rtd')
  returning * into v_pc;

  return jsonb_build_object('status', 'added', 'id', v_pc.id, 'prospect_no', v_pc.prospect_no,
    'message', 'Added as #' || v_pc.prospect_no || '.');
end
$$;

-- Update stage / who's working it / next step / note. Keys present change; '' clears.
create or replace function rtd_listing_update_prospect(p_id uuid, p_fields jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  u rtd_users := rtd_current_user();
  f jsonb := coalesce(p_fields, '{}'::jsonb);
  pc project_contacts;
  v_after project_contacts;
begin
  select * into pc from project_contacts where id = p_id;
  if not found or not is_buyer_prospect(pc.party_side, pc.role) or not rtd__can_see_listing(pc.project_id, u) then
    raise exception 'RTD: that prospect isn''t on a listing shared with you' using errcode = '42501';
  end if;
  update project_contacts set
    prospect_stage = case when f ? 'stage'      then nullif(f ->> 'stage', '') else prospect_stage end,
    working_by     = case when f ? 'working_by' then nullif(btrim(f ->> 'working_by'), '') else working_by end,
    next_step      = case when f ? 'next_step'  then nullif(btrim(f ->> 'next_step'), '') else next_step end,
    notes          = case when f ? 'note'       then nullif(btrim(f ->> 'note'), '') else notes end,
    updated_at     = now()
   where id = p_id
  returning * into v_after;
  if row(v_after.prospect_stage, v_after.working_by, v_after.next_step, v_after.notes)
     is not distinct from row(pc.prospect_stage, pc.working_by, pc.next_step, pc.notes) then
    return jsonb_build_object('status', 'no_change');
  end if;
  return jsonb_build_object('status', 'updated');
end
$$;

-- Log a touch on a prospect: an activity_log row on the project, credited to the
-- person, plus optional stage / next step on the prospect. Straight into the CRM.
create or replace function rtd_listing_log_touch(
  p_id uuid, p_type text, p_summary text default null, p_next_step text default null, p_stage text default null
)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  u rtd_users := rtd_current_user();
  pc project_contacts;
  v_type text := btrim(coalesce(p_type, ''));
  v_code text;
begin
  select * into pc from project_contacts where id = p_id;
  if not found or not is_buyer_prospect(pc.party_side, pc.role) or not rtd__can_see_listing(pc.project_id, u) then
    raise exception 'RTD: that prospect isn''t on a listing shared with you' using errcode = '42501';
  end if;
  if v_type not in ('Call – talked', 'Call – left message', 'Call – no answer', 'Text', 'Email sent',
                    'Meeting', 'Tour', 'Package sent', 'Note') then
    raise exception 'Pick what kind of touch this was.';
  end if;
  if nullif(btrim(coalesce(p_summary, '')), '') is null
     and v_type not in ('Call – left message', 'Call – no answer') then
    raise exception 'Say what happened in a line.';
  end if;

  v_code := next_display_code('activity_log', 'LOG');
  insert into activity_log (display_code, activity_type, activity_date, performed_by, summary, next_step,
                            project_id, contact_id, entity_id, client_visible, source, source_system, source_record_id)
  values (v_code, v_type, now(), u.display_name, nullif(btrim(p_summary), ''), nullif(btrim(p_next_step), ''),
          pc.project_id, pc.contact_id, pc.entity_id, false, 'rtd', 'rtd', pc.id::text);

  update project_contacts set
    prospect_stage = case
                       when nullif(p_stage, '') is not null then p_stage
                       when coalesce(prospect_stage, 'cold') = 'cold'
                            and (v_type like 'Call%' or v_type in ('Text', 'Email sent', 'Meeting')) then 'contacted'
                       else prospect_stage end,
    next_step      = case when nullif(btrim(coalesce(p_next_step, '')), '') is not null then btrim(p_next_step) else next_step end,
    working_by     = coalesce(working_by, u.display_name),
    package_sent   = package_sent or v_type = 'Package sent',
    package_sent_on = case when v_type = 'Package sent' and package_sent_on is null
                           then (now() at time zone 'America/Chicago')::date else package_sent_on end,
    updated_at     = now()
   where id = p_id;

  return jsonb_build_object('status', 'logged', 'log', v_code);
end
$$;

revoke execute on function rtd__is_listing_type(text) from public, anon, authenticated;
revoke execute on function rtd__can_see_listing(uuid, rtd_users) from public, anon, authenticated;
revoke execute on function rtd__auto_share_listing() from public, anon, authenticated;
revoke execute on function rtd__listing_prospect(project_contacts) from public, anon, authenticated;
revoke execute on function rtd__listing_card(projects) from public, anon, authenticated;
revoke execute on function rtd_shared_listings() from public, anon;
revoke execute on function rtd_shared_listing(uuid) from public, anon;
revoke execute on function rtd_listing_add_prospect(uuid, jsonb, boolean) from public, anon;
revoke execute on function rtd_listing_update_prospect(uuid, jsonb) from public, anon;
revoke execute on function rtd_listing_log_touch(uuid, text, text, text, text) from public, anon;
grant execute on function rtd_shared_listings() to authenticated;
grant execute on function rtd_shared_listing(uuid) to authenticated;
grant execute on function rtd_listing_add_prospect(uuid, jsonb, boolean) to authenticated;
grant execute on function rtd_listing_update_prospect(uuid, jsonb) to authenticated;
grant execute on function rtd_listing_log_touch(uuid, text, text, text, text) to authenticated;

commit;
