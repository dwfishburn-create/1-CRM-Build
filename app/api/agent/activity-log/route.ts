import { provenance } from "@/lib/provenance";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import {
  logActivity,
  updateActivity,
  ActivityEditError,
  ACTIVITY_EDITABLE_FIELDS,
  type ActivityPatch,
} from "@/lib/activity";
import { closeTasks, openWaitingTasks } from "@/lib/tasks";
import { resolveRecordId } from "@/lib/resolveRecordId";

// GET /api/agent/activity-log?limit=50&project_id=&property_id=&entity_id=&contact_id=
// List activity log entries, most recent by activity_date first. Any of the
// four filters can be combined; omit all to get the global feed.
export async function GET(request: NextRequest) {
  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Math.min(Number(limitParam) || 50, 200) : 50;
  const projectId = request.nextUrl.searchParams.get("project_id");
  const propertyId = request.nextUrl.searchParams.get("property_id");
  const entityId = request.nextUrl.searchParams.get("entity_id");
  const contactId = request.nextUrl.searchParams.get("contact_id");

  let query = supabase
    .from("activity_log")
    .select(
      "*, project:projects(project_code, client_name), property:properties(display_code, address, suite_number), entity:entities(display_code, name), contact:contacts(display_code, first_name, last_name)"
    )
    .order("activity_date", { ascending: false })
    .limit(limit);

  if (projectId) query = query.eq("project_id", projectId);
  if (propertyId) query = query.eq("property_id", propertyId);
  if (entityId) query = query.eq("entity_id", entityId);
  if (contactId) query = query.eq("contact_id", contactId);

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ activity_log: data });
}

// POST /api/agent/activity-log — log an activity (call / email / meeting /
// tour / note / etc. — activity_type is free text, a convention rather than a
// DB constraint).
// Body: { activity_type, project_id?, property_id?, contact_id?, entity_id?,
//         activity_date?, performed_by?, summary?, next_step?,
//         next_step_due_date?, waiting_on_contact_id?, client_visible?,
//         source?, create_task_from_next_step?, source_system?,
//         source_record_id?, source_batch_id?, closes_task_ids?,
//         close_waiting_tasks? }
// closes_task_ids (uuids or TASK-#### codes) are completed after the entry is
// saved; close_waiting_tasks: true completes every open task waiting on
// contact_id (scoped to project_id when given). Both report closed_tasks.
//
// A next step WITH a due date also creates a task (migration 018, Dan's call
// 9/24/2026 — the activity is the history, the task is the queue). As of the
// 9/24/2026 fifth pass, waiting_on_contact_id puts that task straight into
// the Dashboard's Waiting On column. The logic lives in lib/activity.ts and
// is shared with the web form on the record pages, so the two paths cannot
// drift.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!String(body.activity_type || "").trim()) {
    return NextResponse.json({ error: "activity_type is required." }, { status: 400 });
  }

  // Reply-closes-the-follow-up (11/29/2026). Resolved before anything is
  // written, so a mistyped task code fails the call instead of logging the
  // reply and leaving the task open.
  const closeIds: string[] = [];
  if (Array.isArray(body.closes_task_ids)) {
    for (const v of body.closes_task_ids as unknown[]) {
      const s = String(v ?? "").trim();
      if (!s) continue;
      try {
        closeIds.push(await resolveRecordId("tasks", s));
      } catch (e) {
        return NextResponse.json(
          { error: `closes_task_ids: ${e instanceof Error ? e.message : s + " not found"} Nothing was logged.` },
          { status: 400 }
        );
      }
    }
  }
  const closeWaiting = body.close_waiting_tasks === true;
  if (closeWaiting && !String(body.contact_id || "").trim()) {
    return NextResponse.json(
      { error: "close_waiting_tasks needs contact_id (whose reply this is). Nothing was logged." },
      { status: 400 }
    );
  }

  try {
    const result = await logActivity({
      activity_type: String(body.activity_type),
      project_id: body.project_id as string | undefined,
      property_id: body.property_id as string | undefined,
      contact_id: body.contact_id as string | undefined,
      entity_id: body.entity_id as string | undefined,
      activity_date: body.activity_date as string | undefined,
      performed_by: body.performed_by as string | undefined,
      summary: body.summary as string | undefined,
      next_step: body.next_step as string | undefined,
      next_step_due_date: body.next_step_due_date as string | undefined,
      waiting_on_contact_id: body.waiting_on_contact_id as string | undefined,
      client_visible: Boolean(body.client_visible),
      source: (body.source as string | undefined) ?? "agent_api",
      create_task_from_next_step:
        "create_task_from_next_step" in body
          ? Boolean(body.create_task_from_next_step)
          : true,
      provenance: provenance(body),
    });

    if (closeIds.length === 0 && !closeWaiting) {
      return NextResponse.json(result, { status: 201 });
    }
    if (closeWaiting) {
      const waiting = await openWaitingTasks(
        String(body.contact_id).trim(),
        String(body.project_id || "").trim() || null
      );
      for (const t of waiting) closeIds.push(t.id);
    }
    // never close the follow-up this same call just created
    const newTaskId = (result.task as { id?: string } | undefined)?.id;
    const closing = await closeTasks(closeIds.filter((i) => i !== newTaskId), "complete");
    return NextResponse.json(
      { ...result, closed_tasks: closing.closed, ...(closing.skipped.length ? { close_skipped: closing.skipped } : {}) },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Insert failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// PATCH /api/agent/activity-log — correct an existing activity (9/27/2026,
// migration 021). Body: { id, ...fields, waiting_on_contact_id? }.
//
// Editable: activity_type, activity_date, performed_by, summary, next_step,
// next_step_due_date, client_visible, contact_id, entity_id, project_id,
// property_id. Only the fields present change; an empty string clears one
// (activity_type and activity_date cannot be cleared). Every field that
// actually changes is written to activity_log_edits with its old and new
// value, and edited_at is stamped — the log is evidence, so edits stay
// visible.
//
// An existing follow-up task is left alone (use update_task). If the edit
// gives an undated next step its first date, the task is created then, and
// waiting_on_contact_id applies to it.
//
// No delete: a mistaken entry gets its summary rewritten "[VOID — reason]"
// and its links cleared.
export async function PATCH(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const id = String(body.id || "").trim();
  if (!id) {
    return NextResponse.json({ error: "id is required." }, { status: 400 });
  }

  const patch: ActivityPatch = {};
  for (const key of ACTIVITY_EDITABLE_FIELDS) {
    if (key in body) patch[key] = body[key] as string | boolean | null;
  }

  try {
    const result = await updateActivity(id, patch, {
      source: typeof body.source === "string" && body.source.trim() ? body.source.trim() : "agent_api",
      waiting_on_contact_id: (body.waiting_on_contact_id as string | undefined) ?? null,
    });
    return NextResponse.json(result);
  } catch (err) {
    const status = err instanceof ActivityEditError ? err.status : 500;
    const message = err instanceof Error ? err.message : "Update failed.";
    return NextResponse.json({ error: message }, { status });
  }
}
