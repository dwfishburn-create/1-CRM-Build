-- CRM - Dan Fishburn — migration 043
-- Archive projects (12/5/2026). From 1-CRM Daily: Dan asked to archive
-- CS-916 US Hwy 30 Blair NE after the owner canceled the listing, and the CRM
-- had no way to do it — closed deals kept coming back in every list, and
-- list_projects (46 rows, ~200K characters) no longer fit in one response.
-- Decisions Log, 12/5/2026 entry.
--
-- 1. projects.archived_at / archived_note — a flag that sits ALONGSIDE status
--    and result, never replacing them. A won deal stays closed_won / won, a
--    dropped listing stays closed_lost / dropped, so win-rate stats are
--    untouched by archiving. Null archived_at = not archived.
-- 2. project_deadlines.closed_reason — why an open deadline was closed without
--    being met (archiving sets 'project archived'), so "completed" isn't read
--    as "handled".
-- 3. project_status_history — every change to status, result or the archive
--    flag, logged by trigger with the old and new value. This is the status
--    trail that used to live as banners at the top of `notes`.
-- 4. archive_projects(...) — the one place archiving happens, in a single
--    transaction. Dry run by default. Per project it reports open tasks, open
--    deadlines and unpaid commission, and refuses (that project only) when:
--      - the deal isn't closed (status closed_won/closed_lost, or result
--        won/lost/dropped);
--      - commission is earned-or-scheduled and not received, unless
--        p_allow_unpaid (Dan's 9/5 rule: an engagement isn't closed until
--        the commission is actually received);
--      - open tasks or deadlines remain and p_close_open is false.
--    With p_close_open: open tasks are cancelled (except p_keep_task_ids, which
--    stay open on purpose — e.g. a signature still being chased), open
--    deadlines are marked complete with closed_reason 'project archived'.
-- 5. unarchive_project(...) — clears the flag. Cancelled tasks and closed
--    deadlines are NOT reopened (reported so they can be redone by hand).
--
-- Run in the Supabase SQL editor (Run without RLS), then the VERIFICATION
-- query at the bottom, then: notify pgrst, 'reload schema';

begin;

-- ---------------------------------------------------------------------------
-- 1. The archive flag
-- ---------------------------------------------------------------------------
alter table projects
  add column if not exists archived_at timestamptz,
  add column if not exists archived_note text;

create index if not exists idx_projects_not_archived on projects(created_at desc) where archived_at is null;

-- ---------------------------------------------------------------------------
-- 2. Why a deadline was closed
-- ---------------------------------------------------------------------------
alter table project_deadlines
  add column if not exists closed_reason text;

-- ---------------------------------------------------------------------------
-- 3. Status history
-- ---------------------------------------------------------------------------
create table if not exists project_status_history (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects(id) on delete cascade,
  changed_at  timestamptz not null default now(),
  field       text not null check (field in ('status', 'result', 'archived')),
  old_value   text,
  new_value   text,
  note        text
);
create index if not exists idx_project_status_history_project
  on project_status_history(project_id, changed_at desc);
alter table project_status_history enable row level security;

create or replace function projects_log_status_history()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    insert into project_status_history (project_id, field, old_value, new_value)
    values (new.id, 'status', old.status, new.status);
  end if;
  if new.result is distinct from old.result then
    insert into project_status_history (project_id, field, old_value, new_value, note)
    values (new.id, 'result', old.result, new.result, new.result_note);
  end if;
  if (new.archived_at is null) is distinct from (old.archived_at is null) then
    insert into project_status_history (project_id, field, old_value, new_value, note)
    values (new.id, 'archived',
            case when old.archived_at is null then 'no' else 'yes' end,
            case when new.archived_at is null then 'no' else 'yes' end,
            new.archived_note);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_projects_status_history on projects;
create trigger trg_projects_status_history
  after update of status, result, archived_at on projects
  for each row execute function projects_log_status_history();

-- Baseline: one row per existing project so the history has a starting point.
insert into project_status_history (project_id, changed_at, field, old_value, new_value, note)
select p.id, now(), 'status', null, p.status, 'baseline at migration 043 (status as of 12/5/2026)'
  from projects p
 where not exists (select 1 from project_status_history h where h.project_id = p.id);

-- ---------------------------------------------------------------------------
-- 4. archive_projects
-- ---------------------------------------------------------------------------
create or replace function archive_projects(
  p_ids            uuid[],
  p_note           text default null,
  p_dry_run        boolean default true,
  p_close_open     boolean default false,
  p_keep_task_ids  uuid[] default '{}',
  p_allow_unpaid   boolean default false
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id         uuid;
  p            record;
  v_tasks      jsonb;
  v_kept       jsonb;
  v_deadlines  jsonb;
  v_unpaid     jsonb;
  v_blockers   text[];
  v_report     jsonb := '[]'::jsonb;
  v_done       int := 0;
  v_blocked    int := 0;
  v_ncancel    int;
  v_nclose     int;
  v_keep       uuid[] := coalesce(p_keep_task_ids, '{}');
begin
  foreach v_id in array coalesce(p_ids, '{}') loop
    select id, project_code, status, result, archived_at into p from projects where id = v_id;
    if not found then
      v_report := v_report || jsonb_build_object('id', v_id, 'outcome', 'not_found');
      v_blocked := v_blocked + 1;
      continue;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'code', t.display_code,
             'title', coalesce(t.title, left(t.description, 100)), 'due_date', t.due_date)
             order by t.due_date nulls last), '[]'::jsonb)
      into v_tasks
      from tasks t
     where t.project_id = v_id and t.status = 'open' and not (t.id = any(v_keep));

    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'code', t.display_code,
             'title', coalesce(t.title, left(t.description, 100)), 'due_date', t.due_date)), '[]'::jsonb)
      into v_kept
      from tasks t
     where t.project_id = v_id and t.status = 'open' and t.id = any(v_keep);

    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'code', d.display_code,
             'type', d.deadline_type, 'date', d.deadline_date) order by d.deadline_date nulls last), '[]'::jsonb)
      into v_deadlines
      from project_deadlines d
     where d.project_id = v_id and not d.is_completed;

    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label,
             'amount', c.amount, 'earned_date', c.earned_date)), '[]'::jsonb)
      into v_unpaid
      from commission_payments c
     where c.project_id = v_id and c.received_date is null;

    v_blockers := '{}';
    if p.archived_at is not null then
      v_blockers := v_blockers || 'already archived';
    end if;
    if not (coalesce(p.status, '') in ('closed_won', 'closed_lost')
            or coalesce(p.result, '') in ('won', 'lost', 'dropped')) then
      v_blockers := v_blockers || ('not closed (status ' || coalesce(p.status, 'null') ||
                                   ', result ' || coalesce(p.result, 'null') || ') — close it first');
    end if;
    if jsonb_array_length(v_unpaid) > 0 and not p_allow_unpaid then
      v_blockers := v_blockers || (jsonb_array_length(v_unpaid) || ' commission payment(s) not received — pass allow_unpaid to archive anyway');
    end if;
    if (jsonb_array_length(v_tasks) > 0 or jsonb_array_length(v_deadlines) > 0) and not p_close_open then
      v_blockers := v_blockers || (jsonb_array_length(v_tasks) || ' open task(s) and ' ||
                                   jsonb_array_length(v_deadlines) || ' open deadline(s) — pass close_open_items to cancel/close them, or keep_task_ids for tasks that should stay open');
    end if;

    if array_length(v_blockers, 1) > 0 then
      v_blocked := v_blocked + 1;
      v_report := v_report || jsonb_build_object(
        'id', v_id, 'project_code', p.project_code, 'status', p.status, 'result', p.result,
        'outcome', 'blocked', 'blockers', to_jsonb(v_blockers),
        'open_tasks', v_tasks, 'kept_tasks', v_kept, 'open_deadlines', v_deadlines, 'unpaid_commission', v_unpaid);
      continue;
    end if;

    if p_dry_run then
      v_report := v_report || jsonb_build_object(
        'id', v_id, 'project_code', p.project_code, 'status', p.status, 'result', p.result,
        'outcome', 'would_archive',
        'would_cancel_tasks', v_tasks, 'kept_tasks', v_kept,
        'would_close_deadlines', v_deadlines, 'unpaid_commission', v_unpaid);
      continue;
    end if;

    update tasks
       set status = 'cancelled', updated_at = now(),
           description = coalesce(description, '') ||
             case when coalesce(description, '') = '' then '' else E'\n\n' end ||
             'Cancelled ' || to_char((now() at time zone 'America/Chicago')::date, 'FMMM/FMDD/YYYY') ||
             ': project archived.'
     where project_id = v_id and status = 'open' and not (id = any(v_keep));
    get diagnostics v_ncancel = row_count;

    update project_deadlines
       set is_completed = true, closed_reason = 'project archived', updated_at = now()
     where project_id = v_id and not is_completed;
    get diagnostics v_nclose = row_count;

    update projects
       set archived_at = now(), archived_note = nullif(trim(coalesce(p_note, '')), '')
     where id = v_id;

    v_done := v_done + 1;
    v_report := v_report || jsonb_build_object(
      'id', v_id, 'project_code', p.project_code, 'status', p.status, 'result', p.result,
      'outcome', 'archived', 'tasks_cancelled', v_ncancel, 'deadlines_closed', v_nclose,
      'cancelled_tasks', v_tasks, 'kept_tasks', v_kept, 'unpaid_commission', v_unpaid);
  end loop;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'archived', case when p_dry_run then 0 else v_done end,
    'would_archive', case when p_dry_run then (select count(*) from jsonb_array_elements(v_report) e
                                               where e->>'outcome' = 'would_archive') else 0 end,
    'blocked', v_blocked,
    'projects', v_report);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. unarchive_project
-- ---------------------------------------------------------------------------
create or replace function unarchive_project(p_id uuid, p_note text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p record;
begin
  select id, project_code, archived_at into p from projects where id = p_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found', 'id', p_id);
  end if;
  if p.archived_at is null then
    return jsonb_build_object('outcome', 'not_archived', 'id', p_id, 'project_code', p.project_code);
  end if;
  update projects
     set archived_at = null,
         archived_note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_id;
  return jsonb_build_object(
    'outcome', 'unarchived', 'id', p_id, 'project_code', p.project_code,
    'not_reopened', jsonb_build_object(
      'cancelled_tasks', (select count(*) from tasks
                           where project_id = p_id and status = 'cancelled'
                             and description like '%: project archived.'),
      'closed_deadlines', (select count(*) from project_deadlines
                            where project_id = p_id and closed_reason = 'project archived')));
end;
$$;

revoke execute on function
  archive_projects(uuid[], text, boolean, boolean, uuid[], boolean),
  unarchive_project(uuid, text),
  projects_log_status_history()
  from public, anon, authenticated;

commit;

-- VERIFICATION — run after the block above. Expected: one row,
--   has_archived_at = true | has_closed_reason = true | history_rows = <number of projects>
--   | archived_now = 0 | dry_run_ok = true
select
  exists (select 1 from information_schema.columns
           where table_name = 'projects' and column_name = 'archived_at')        as has_archived_at,
  exists (select 1 from information_schema.columns
           where table_name = 'project_deadlines' and column_name = 'closed_reason') as has_closed_reason,
  (select count(*) from project_status_history)                                  as history_rows,
  (select count(*) from projects where archived_at is not null)                  as archived_now,
  (archive_projects(array(select id from projects limit 1))->>'dry_run')::boolean as dry_run_ok;

notify pgrst, 'reload schema';
