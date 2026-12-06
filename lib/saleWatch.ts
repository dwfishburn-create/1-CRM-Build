import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { todayCentral } from "./centralDate";
import { resolveRecordId } from "./resolveRecordId";

// Seller watch (migration 044, 12/5/2026 — Investment Sales Matching, design
// §3.2). Dan's call: a likely seller is a watch flag on the PROPERTY, with
// owner_signals holding what the owner actually says. It becomes a CS project
// at Pursuit (10%) only when there's a real seller conversation — so /pipeline
// doesn't fill with speculative 10% rows.
//
//   sale_watch            a = likely seller within 12 months, b = worth a call, c = watching
//   sale_watch_review_on  while set, and the property isn't in an active CS
//                         project, the CRM keeps exactly ONE open task
//                         (category sale_watch) due that day — the same
//                         pattern as the requirement re-confirm task.
//
// Colleague guard: an owner marked do_not_solicit / represented_by (the
// Obermeyers' clients) can't be watch-flagged — it's a colleague's client.

export const WATCH_TIERS = ["a", "b", "c"] as const;
export const WATCH_LABEL: Record<string, string> = {
  a: "A — likely seller within 12 months",
  b: "B — worth a call",
  c: "C — watching",
};
export const SALE_WATCH_CATEGORY = "sale_watch";

export class SaleWatchError extends Error {}

export const WATCH_SELECT =
  "id, display_code, address, suite_number, city, state, property_type, building_sf, land_acres, market_status, " +
  "retail_subtype, sale_watch, sale_watch_reason, sale_watch_since, sale_watch_review_on";

type Owner = { id: string; name: string; do_not_solicit: boolean | null; represented_by: string | null };

async function currentOwners(propertyId: string): Promise<Owner[]> {
  const { data, error } = await supabase
    .from("property_owner")
    .select("entity:entities!entity_id(id, name, do_not_solicit, represented_by)")
    .eq("property_id", propertyId)
    .eq("is_current", true);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .map((r) => {
      const e = r.entity as unknown as Owner | Owner[] | null;
      return Array.isArray(e) ? e[0] : e;
    })
    .filter((e): e is Owner => !!e);
}

/** Active CS project this property is already part of, if any. */
async function activeCsProject(propertyId: string): Promise<{ id: string; project_code: string } | null> {
  const { data, error } = await supabase
    .from("project_properties")
    .select("project:projects!project_id(id, project_code, project_type, status, result, archived_at)")
    .eq("property_id", propertyId);
  if (error) throw new Error(error.message);
  for (const r of data ?? []) {
    const raw = r.project as unknown;
    const p = (Array.isArray(raw) ? raw[0] : raw) as
      | { id: string; project_code: string; project_type: string | null; status: string; result: string | null; archived_at: string | null }
      | null;
    if (p && /^CS/i.test(p.project_type ?? p.project_code) && p.status === "active" && (p.result ?? "active") === "active" && !p.archived_at)
      return { id: p.id, project_code: p.project_code };
  }
  return null;
}

function propLabel(p: { address: string | null; city: string | null }) {
  return [p.address, p.city].filter(Boolean).join(", ");
}

export async function syncReviewTask(propertyId: string): Promise<{ action: string; task_id?: string; due_date?: string }> {
  const { data: p, error } = await supabase.from("properties").select(WATCH_SELECT).eq("id", propertyId).single();
  if (error) throw new Error(error.message);
  const prop = p as unknown as { id: string; address: string | null; city: string | null; sale_watch: string | null; sale_watch_reason: string | null; sale_watch_review_on: string | null };

  const { data: open, error: oErr } = await supabase
    .from("tasks")
    .select("id, due_date, title")
    .eq("property_id", propertyId)
    .eq("category", SALE_WATCH_CATEGORY)
    .eq("status", "open")
    .order("created_at", { ascending: true });
  if (oErr) throw new Error(oErr.message);
  const tasks = open ?? [];
  const now = new Date().toISOString();

  const pursuit = prop.sale_watch ? await activeCsProject(propertyId) : null;
  const wanted = !!prop.sale_watch && !!prop.sale_watch_review_on && !pursuit;
  if (!wanted) {
    for (const t of tasks) await supabase.from("tasks").update({ status: "cancelled", updated_at: now }).eq("id", t.id);
    return { action: tasks.length ? "cancelled" : "none" };
  }

  const due = prop.sale_watch_review_on as string;
  const title = `Review seller watch (${(prop.sale_watch as string).toUpperCase()}): ${propLabel(prop)}`;
  const [keep, ...extra] = tasks;
  for (const t of extra) await supabase.from("tasks").update({ status: "cancelled", updated_at: now }).eq("id", t.id);
  if (keep) {
    if (keep.due_date === due && keep.title === title) return { action: "unchanged", task_id: keep.id, due_date: due };
    await supabase.from("tasks").update({ due_date: due, title, updated_at: now }).eq("id", keep.id);
    return { action: keep.due_date !== due ? "redated" : "unchanged", task_id: keep.id, due_date: due };
  }
  const owners = await currentOwners(propertyId);
  const display_code = await nextDisplayCode("tasks", "TASK");
  const { data: t, error: insErr } = await supabase
    .from("tasks")
    .insert({
      display_code,
      title,
      description:
        `Seller watch: ${WATCH_LABEL[prop.sale_watch as string]}.` +
        (prop.sale_watch_reason ? ` Why: ${prop.sale_watch_reason}.` : "") +
        ` Check in with the owner${owners[0] ? ` (${owners[0].name})` : ""}; log what they say as an owner signal, then move the review date, change the tier, or start a CS pursuit if there's a real conversation.`,
      due_date: due,
      status: "open",
      category: SALE_WATCH_CATEGORY,
      property_id: propertyId,
      entity_id: owners[0]?.id ?? null,
    })
    .select("id")
    .single();
  if (insErr) throw new Error(insErr.message);
  return { action: "created", task_id: t.id, due_date: due };
}

export async function syncReviewTaskSafe(propertyId: string) {
  try {
    return { review_task: await syncReviewTask(propertyId) };
  } catch (e) {
    return { review_warning: "Watch saved, but its review task was not updated: " + (e instanceof Error ? e.message : String(e)) };
  }
}

export type WatchInput = {
  property_id: string;
  sale_watch?: string | null;
  sale_watch_reason?: string | null;
  sale_watch_since?: string | null;
  sale_watch_review_on?: string | null;
  retail_subtype?: string | null;
};

const SUBTYPES = ["anchored_center", "unanchored_strip", "single_tenant_nnn", "pad", "freestanding", "mixed_use_retail"];

function dateOrNull(field: string, raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new SaleWatchError(`${field} must be YYYY-MM-DD (got "${s}").`);
  return s;
}

/**
 * Set, change or clear (sale_watch: null) a property's seller watch. Only the
 * fields present are written. Setting a tier for the first time stamps
 * sale_watch_since with today unless given.
 */
export async function setSaleWatch(input: WatchInput) {
  const id = await resolveRecordId("properties", input.property_id);
  const patch: Record<string, unknown> = {};
  if ("sale_watch" in input) {
    const raw = input.sale_watch;
    const t = raw === null || raw === undefined || raw === "" ? null : String(raw).trim().toLowerCase().replace(/^tier\s*/, "");
    if (t !== null && !(WATCH_TIERS as readonly string[]).includes(t)) throw new SaleWatchError(`sale_watch must be a, b, c or null (got "${raw}").`);
    patch.sale_watch = t;
    if (t) {
      const owners = await currentOwners(id);
      const guarded = owners.find((o) => o.do_not_solicit || o.represented_by);
      if (guarded)
        throw new SaleWatchError(
          `${guarded.name} is marked do-not-solicit${guarded.represented_by ? ` (represented by ${guarded.represented_by})` : ""} — a colleague's client can't be watch-flagged for outreach.`
        );
    }
  }
  if ("sale_watch_reason" in input) patch.sale_watch_reason = String(input.sale_watch_reason ?? "").trim() || null;
  if ("sale_watch_since" in input) patch.sale_watch_since = dateOrNull("sale_watch_since", input.sale_watch_since);
  if ("sale_watch_review_on" in input) patch.sale_watch_review_on = dateOrNull("sale_watch_review_on", input.sale_watch_review_on);
  if ("retail_subtype" in input) {
    const v = String(input.retail_subtype ?? "").trim().toLowerCase();
    if (v && !SUBTYPES.includes(v)) throw new SaleWatchError(`retail_subtype must be one of ${SUBTYPES.join(", ")}.`);
    patch.retail_subtype = v || null;
  }
  if (Object.keys(patch).length === 0) throw new SaleWatchError("Nothing to change.");

  if (patch.sale_watch) {
    const { data: cur } = await supabase.from("properties").select("sale_watch, sale_watch_since").eq("id", id).single();
    if (!cur?.sale_watch_since && !("sale_watch_since" in patch)) patch.sale_watch_since = todayCentral();
  }
  if (patch.sale_watch === null) {
    // cleared: drop the review date so no task lingers; reason and since stay as history
    patch.sale_watch_review_on = null;
  }
  patch.updated_at = new Date().toISOString();
  const { data, error } = await supabase.from("properties").update(patch).eq("id", id).select(WATCH_SELECT).single();
  if (error) throw new Error(error.message);
  return { property: data, ...(await syncReviewTaskSafe(id)) };
}

/** Watch-list properties, A first, with the latest owner signal and owner. */
export async function listSaleWatch(opts: { tier?: string | null; limit?: number } = {}) {
  let q = supabase
    .from("properties")
    .select(WATCH_SELECT)
    .not("sale_watch", "is", null)
    .order("sale_watch", { ascending: true })
    .order("sale_watch_review_on", { ascending: true, nullsFirst: false })
    .limit(Math.min(opts.limit ?? 200, 500));
  if (opts.tier) q = q.eq("sale_watch", String(opts.tier).toLowerCase());
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as { id: string }[];
  const ids = rows.map((r) => r.id);
  const [signals, owners] = await Promise.all([
    ids.length
      ? supabase
          .from("owner_signals")
          .select("property_id, signal_type, signal_date, indicated_price, conditions, notes")
          .in("property_id", ids)
          .order("signal_date", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    ids.length
      ? supabase.from("property_owner").select("property_id, entity:entities!entity_id(id, name)").in("property_id", ids).eq("is_current", true)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const latest = new Map<string, unknown>();
  for (const s of (signals.data ?? []) as { property_id: string }[]) if (!latest.has(s.property_id)) latest.set(s.property_id, s);
  const ownerBy = new Map<string, string>();
  for (const o of (owners.data ?? []) as { property_id: string; entity: unknown }[]) {
    const e = (Array.isArray(o.entity) ? o.entity[0] : o.entity) as { name: string } | null;
    if (e && !ownerBy.has(o.property_id)) ownerBy.set(o.property_id, e.name);
  }
  return rows.map((r) => ({ ...r, owner: ownerBy.get(r.id) ?? null, latest_signal: latest.get(r.id) ?? null }));
}

/**
 * Start a CS pursuit from a watched property: a CS project at Pursuit (10%),
 * client = the current owner, the property linked, and the review task closed
 * (a project now carries the follow-up). The watch tier stays as history.
 */
export async function startCsPursuit(input: { property_id: string; project_code?: string | null; note?: string | null; dry_run?: boolean }) {
  const id = await resolveRecordId("properties", input.property_id);
  const { data: p, error } = await supabase.from("properties").select(WATCH_SELECT).eq("id", id).single();
  if (error) throw new Error(error.message);
  const prop = p as unknown as { id: string; address: string | null; city: string | null; sale_watch: string | null; sale_watch_reason: string | null };

  const existing = await activeCsProject(id);
  if (existing) throw new SaleWatchError(`Already in an active CS project: ${existing.project_code}.`);
  const owners = await currentOwners(id);
  const guarded = owners.find((o) => o.do_not_solicit || o.represented_by);
  if (guarded) throw new SaleWatchError(`${guarded.name} is a colleague's client (do-not-solicit) — no pursuit.`);
  const owner = owners[0] ?? null;

  const project_code = String(input.project_code ?? "").trim() || `CS-${prop.address ?? "Property"}`;
  const { data: clash } = await supabase.from("projects").select("id").ilike("project_code", project_code).limit(1);
  if (clash && clash.length) throw new SaleWatchError(`Project code ${project_code} is taken — pass project_code.`);

  const weight =
    `Pursuit 10% — from seller watch${prop.sale_watch ? ` tier ${prop.sale_watch.toUpperCase()}` : ""}` +
    (prop.sale_watch_reason ? ` (${prop.sale_watch_reason})` : "") +
    `. Next: listing pitch / BOV.`;
  const payload = {
    project_code,
    project_type: "CS",
    client_name: owner?.name ?? (prop.address ?? "Owner TBD"),
    client_entity_id: owner?.id ?? null,
    status: "active",
    start_date: todayCentral(),
    probability_pct: 10,
    strategic_weight_note: weight,
    notes: String(input.note ?? "").trim() || null,
  };
  if (input.dry_run) return { dry_run: true, would_create: payload, owner: owner?.name ?? null };

  const { data: proj, error: pErr } = await supabase.from("projects").insert(payload).select("id, project_code").single();
  if (pErr) throw new Error(pErr.message);
  const { error: lErr } = await supabase.from("project_properties").insert({ project_id: proj.id, property_id: id, status: "selected" });
  if (lErr) throw new Error(lErr.message);
  return { project: proj, ...(await syncReviewTaskSafe(id)) };
}
