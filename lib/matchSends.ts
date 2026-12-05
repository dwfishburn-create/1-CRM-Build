import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { addDays, dayOfWeek, todayCentral } from "./centralDate";
import { resolveOptionalId, resolveRecordId } from "./resolveRecordId";
import type { Provenance } from "./provenance";

// Matches sent and responses (migration 044, 12/5/2026 — Investment Sales
// Matching, design §3.3). One row per offering sent to a requirement's party:
// who actually sent it (colleagues count — Sutton's relationship runs through
// Mark Seger), when, how, and what came back.
//
// Follow-up rule: a send still at no_response gets one Waiting On task
// (category match_send_followup) due 7 business days after sent_on, unless
// the requirement is on hold or the send has no recipient. Any response other
// than no_response completes that task.

export const SEND_CHANNELS = ["email", "call", "om_link", "in_person", "text", "other"] as const;
export const SEND_RESPONSES = ["no_response", "interested", "requested_info", "toured", "offer", "passed"] as const;
export const PASS_REASONS = ["price", "location", "tenancy", "size", "timing", "other"] as const;
export const SEND_FOLLOWUP_CATEGORY = "match_send_followup";
export const FOLLOWUP_BUSINESS_DAYS = 7;

export type SendRow = {
  id: string;
  display_code: string | null;
  requirement_id: string;
  property_id: string | null;
  offering_label: string | null;
  contact_id: string | null;
  sent_on: string;
  sent_by: string;
  channel: string | null;
  response: string;
  response_on: string | null;
  response_note: string | null;
  pass_reason: string | null;
  activity_id: string | null;
  followup_task_id: string | null;
};

export const SEND_SELECT =
  "id, display_code, requirement_id, property_id, offering_label, contact_id, sent_on, sent_by, channel, response, " +
  "response_on, response_note, pass_reason, activity_id, followup_task_id, created_at, updated_at, " +
  "requirement:requirements!requirement_id(display_code, status, deal_type), " +
  "property:properties!property_id(display_code, address, city, state), " +
  "contact:contacts!contact_id(display_code, first_name, last_name)";

export class SendError extends Error {}

/** Short form for match views: "Sent 9/30 — no response". */
export type SendStatus = Pick<SendRow, "id" | "display_code" | "sent_on" | "sent_by" | "response" | "response_on" | "contact_id">;

export function addBusinessDays(d: string, n: number): string {
  let x = d;
  let left = n;
  while (left > 0) {
    x = addDays(x, 1);
    const dow = dayOfWeek(x);
    if (dow !== 0 && dow !== 6) left--;
  }
  return x;
}

function pick<T extends readonly string[]>(list: T, field: string, raw: unknown): T[number] | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const v = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if ((list as readonly string[]).includes(v)) return v as T[number];
  throw new SendError(`${field} must be one of ${list.join(", ")} (got "${String(raw)}").`);
}

function date(field: string, raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new SendError(`${field} must be YYYY-MM-DD (got "${s}").`);
  return s;
}

function clean(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s || null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listSends(filter: {
  requirement_id?: string | null;
  property_id?: string | null;
  contact_id?: string | null;
  response?: string | null;
  limit?: number;
}) {
  let q = supabase.from("requirement_match_sends").select(SEND_SELECT).order("sent_on", { ascending: false }).limit(Math.min(filter.limit ?? 100, 500));
  if (filter.requirement_id) q = q.eq("requirement_id", await resolveRecordId("requirements", filter.requirement_id));
  if (filter.property_id) q = q.eq("property_id", await resolveRecordId("properties", filter.property_id));
  if (filter.contact_id) q = q.eq("contact_id", await resolveRecordId("contacts", filter.contact_id));
  if (filter.response) q = q.eq("response", pick(SEND_RESPONSES, "response", filter.response) as string);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Sends keyed "requirementId|propertyId" — for marking matches as already sent. */
export async function sendIndex(opts: { requirementIds?: string[]; propertyIds?: string[] } = {}): Promise<Map<string, SendStatus>> {
  let q = supabase
    .from("requirement_match_sends")
    .select("id, display_code, requirement_id, property_id, contact_id, sent_on, sent_by, response, response_on")
    .not("property_id", "is", null)
    .order("sent_on", { ascending: false });
  if (opts.requirementIds?.length) q = q.in("requirement_id", opts.requirementIds);
  if (opts.propertyIds?.length) q = q.in("property_id", opts.propertyIds);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const out = new Map<string, SendStatus>();
  for (const r of (data ?? []) as (SendStatus & { requirement_id: string; property_id: string })[]) {
    const k = `${r.requirement_id}|${r.property_id}`;
    if (!out.has(k)) out.set(k, r); // newest first
  }
  return out;
}

export function sendLabel(s: Pick<SendStatus, "sent_on" | "response" | "sent_by">): string {
  const [, m, d] = s.sent_on.split("-");
  const who = s.sent_by && s.sent_by !== "Dan" ? ` by ${s.sent_by.replace(/\s*\(.*\)$/, "")}` : "";
  return `Sent ${Number(m)}/${Number(d)}${who} — ${s.response.replace(/_/g, " ")}`;
}

// ---------------------------------------------------------------------------
// Follow-up task
// ---------------------------------------------------------------------------

async function syncFollowup(sendId: string): Promise<{ action: string; task_id?: string; due_date?: string }> {
  const { data: s, error } = await supabase
    .from("requirement_match_sends")
    .select(
      "id, requirement_id, property_id, offering_label, contact_id, sent_on, sent_by, response, followup_task_id, " +
        "requirement:requirements!requirement_id(display_code, status), property:properties!property_id(address, city), contact:contacts!contact_id(first_name, last_name)"
    )
    .eq("id", sendId)
    .single();
  if (error) throw new Error(error.message);
  const row = s as unknown as SendRow & {
    requirement: { display_code: string | null; status: string } | null;
    property: { address: string | null; city: string | null } | null;
    contact: { first_name: string | null; last_name: string | null } | null;
  };

  let task: { id: string; status: string; due_date: string | null } | null = null;
  if (row.followup_task_id) {
    const { data } = await supabase.from("tasks").select("id, status, due_date").eq("id", row.followup_task_id).maybeSingle();
    task = data ?? null;
  }

  const wanted = row.response === "no_response" && !!row.contact_id && row.requirement?.status === "active";
  const now = new Date().toISOString();

  if (!wanted) {
    if (task && task.status === "open") {
      const answered = row.response !== "no_response";
      await supabase
        .from("tasks")
        .update({ status: answered ? "done" : "cancelled", completed_at: answered ? now : null, updated_at: now })
        .eq("id", task.id);
      return { action: answered ? "completed" : "cancelled", task_id: task.id };
    }
    return { action: "none" };
  }

  const due = addBusinessDays(row.sent_on, FOLLOWUP_BUSINESS_DAYS);
  if (task && task.status === "open") {
    if (task.due_date !== due) await supabase.from("tasks").update({ due_date: due, updated_at: now }).eq("id", task.id);
    return { action: task.due_date !== due ? "redated" : "unchanged", task_id: task.id, due_date: due };
  }

  const who = [row.contact?.first_name, row.contact?.last_name].filter(Boolean).join(" ") || "the buyer";
  const what = row.property ? [row.property.address, row.property.city].filter(Boolean).join(", ") : row.offering_label;
  const display_code = await nextDisplayCode("tasks", "TASK");
  const { data: t, error: insErr } = await supabase
    .from("tasks")
    .insert({
      display_code,
      title: `Follow up: ${who} on ${what}`,
      description:
        `${row.sent_by} sent ${what} to ${who} on ${row.sent_on} (${row.requirement?.display_code ?? "requirement"}). ` +
        `No response yet. Log the answer with update_match_send, which closes this task.`,
      due_date: due,
      status: "open",
      category: SEND_FOLLOWUP_CATEGORY,
      requirement_id: row.requirement_id,
      property_id: row.property_id,
      contact_id: row.contact_id,
      waiting_on_contact_id: row.contact_id,
    })
    .select("id")
    .single();
  if (insErr) throw new Error(insErr.message);
  await supabase.from("requirement_match_sends").update({ followup_task_id: t.id }).eq("id", row.id);
  return { action: "created", task_id: t.id, due_date: due };
}

async function syncFollowupSafe(sendId: string) {
  try {
    return { followup_task: await syncFollowup(sendId) };
  } catch (e) {
    return { followup_warning: "Send saved, but its follow-up task was not updated: " + (e instanceof Error ? e.message : String(e)) };
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type SendInput = {
  requirement_id: string;
  property_id?: string | null;
  offering_label?: string | null;
  contact_id?: string | null;
  sent_on?: string | null;
  sent_by?: string | null;
  channel?: string | null;
  response?: string | null;
  response_on?: string | null;
  response_note?: string | null;
  pass_reason?: string | null;
  activity_id?: string | null;
  dry_run?: boolean;
};

/**
 * Log a send. The same requirement + property (or offering label) + recipient
 * is one row: logging it again is a re-send and moves sent_on forward rather
 * than creating a duplicate (resend: true in the result).
 */
export async function logSend(input: SendInput, prov: Provenance = {}) {
  const requirement_id = await resolveRecordId("requirements", input.requirement_id);
  const property_id = await resolveOptionalId("properties", input.property_id);
  const contact_id = await resolveOptionalId("contacts", input.contact_id);
  const offering_label = clean(input.offering_label);
  if (!property_id && !offering_label) throw new SendError("Give property_id, or offering_label for an offering not in the CRM yet.");

  let activity_id: string | null = null;
  if (clean(input.activity_id)) {
    const v = String(input.activity_id).trim();
    if (/^LOG-/i.test(v)) {
      const { data } = await supabase.from("activity_log").select("id").ilike("display_code", v).maybeSingle();
      if (!data) throw new SendError(`Activity ${v} not found.`);
      activity_id = data.id;
    } else activity_id = v;
  }

  const row = {
    requirement_id,
    property_id,
    offering_label,
    contact_id,
    sent_on: date("sent_on", input.sent_on) ?? todayCentral(),
    sent_by: clean(input.sent_by) ?? "Dan",
    channel: pick(SEND_CHANNELS, "channel", input.channel),
    response: pick(SEND_RESPONSES, "response", input.response) ?? "no_response",
    response_on: date("response_on", input.response_on),
    response_note: clean(input.response_note),
    pass_reason: pick(PASS_REASONS, "pass_reason", input.pass_reason),
    activity_id,
  };
  if (row.response !== "no_response" && !row.response_on) row.response_on = todayCentral();

  // existing row for the same requirement + offering + recipient?
  let q = supabase.from("requirement_match_sends").select("id, display_code, sent_on").eq("requirement_id", requirement_id);
  q = property_id ? q.eq("property_id", property_id) : q.is("property_id", null).ilike("offering_label", offering_label as string);
  q = contact_id ? q.eq("contact_id", contact_id) : q.is("contact_id", null);
  const { data: existing, error: exErr } = await q.maybeSingle();
  if (exErr) throw new Error(exErr.message);

  if (input.dry_run) return { dry_run: true, would: existing ? "re-send (update)" : "create", existing: existing ?? null, send: row };

  if (existing) {
    const { data, error } = await supabase
      .from("requirement_match_sends")
      .update({ ...row, updated_at: new Date().toISOString() })
      .eq("id", existing.id)
      .select(SEND_SELECT)
      .single();
    if (error) throw new Error(error.message);
    return { send: data, resend: true, previous_sent_on: existing.sent_on, ...(await syncFollowupSafe(existing.id)) };
  }

  const display_code = await nextDisplayCode("requirement_match_sends", "SEND");
  const { data, error } = await supabase
    .from("requirement_match_sends")
    .insert({ ...row, ...prov, display_code })
    .select(SEND_SELECT)
    .single();
  if (error) throw new Error(error.message);
  return { send: data, resend: false, ...(await syncFollowupSafe((data as unknown as { id: string }).id)) };
}

export async function updateSend(idOrCode: string, patchIn: Record<string, unknown>) {
  const v = idOrCode.trim();
  let id = v;
  if (/^SEND-/i.test(v)) {
    const { data } = await supabase.from("requirement_match_sends").select("id").ilike("display_code", v).maybeSingle();
    if (!data) throw new SendError(`Send ${v} not found.`);
    id = data.id;
  }
  const patch: Record<string, unknown> = {};
  if ("response" in patchIn) patch.response = pick(SEND_RESPONSES, "response", patchIn.response) ?? "no_response";
  if ("response_on" in patchIn) patch.response_on = date("response_on", patchIn.response_on);
  if ("response_note" in patchIn) patch.response_note = clean(patchIn.response_note);
  if ("pass_reason" in patchIn) patch.pass_reason = pick(PASS_REASONS, "pass_reason", patchIn.pass_reason);
  if ("channel" in patchIn) patch.channel = pick(SEND_CHANNELS, "channel", patchIn.channel);
  if ("sent_on" in patchIn) {
    const d = date("sent_on", patchIn.sent_on);
    if (!d) throw new SendError("sent_on can't be cleared.");
    patch.sent_on = d;
  }
  if ("sent_by" in patchIn) patch.sent_by = clean(patchIn.sent_by) ?? "Dan";
  if (Object.keys(patch).length === 0)
    throw new SendError("Give at least one of response, response_on, response_note, pass_reason, channel, sent_on, sent_by.");
  if (patch.response && patch.response !== "no_response" && !("response_on" in patch)) patch.response_on = todayCentral();
  if (patch.response === "no_response") patch.response_on = null;
  patch.updated_at = new Date().toISOString();
  const { data, error } = await supabase.from("requirement_match_sends").update(patch).eq("id", id).select(SEND_SELECT).single();
  if (error) throw new Error(error.message);
  return { send: data, ...(await syncFollowupSafe(id)) };
}

/** Requirement moved in or out of active: bring its sends' follow-up tasks in line. */
export async function resyncFollowupsForRequirement(requirementId: string) {
  const { data } = await supabase.from("requirement_match_sends").select("id").eq("requirement_id", requirementId).eq("response", "no_response");
  for (const r of data ?? []) await syncFollowupSafe(r.id);
}
