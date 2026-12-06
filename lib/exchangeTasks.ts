import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { addDays, todayCentral } from "./centralDate";

// 1031 exchange dates on a buyer requirement become tasks (migration 044 build,
// 12/5/2026 — closes the 11/14 open item (a): "1031 dates create no
// deadline/task yet"). project_deadlines needs a project and a requirement
// has none, so each date is one dated task instead, kept in step the same way
// as the re-confirm task: created, re-dated or cancelled as the requirement's
// dates, exchange_1031 flag and status change.
//
//   identify_by → task "1031 identify-by <date>: <label>" due 7 days before
//   close_by    → task "1031 close-by <date>: <label>"    due 14 days before
// (never earlier than today). Only while the requirement is active.

export const EXCHANGE_CATEGORY = "exchange_1031";
const LEAD_DAYS = { identify: 7, close: 14 } as const;

type Req = {
  id: string;
  display_code: string | null;
  status: string;
  exchange_1031: boolean | null;
  exchange_identify_by: string | null;
  exchange_close_by: string | null;
};

export async function syncExchangeTasks(requirementId: string, label: string, entityId: string | null) {
  const { data, error } = await supabase
    .from("requirements")
    .select("id, display_code, status, exchange_1031, exchange_identify_by, exchange_close_by")
    .eq("id", requirementId)
    .single();
  if (error) throw new Error(error.message);
  const r = data as Req;

  const { data: open, error: oErr } = await supabase
    .from("tasks")
    .select("id, title, due_date, description")
    .eq("requirement_id", r.id)
    .eq("category", EXCHANGE_CATEGORY)
    .eq("status", "open");
  if (oErr) throw new Error(oErr.message);
  const tasks = open ?? [];
  const now = new Date().toISOString();
  const today = todayCentral();
  const actions: string[] = [];

  for (const kind of ["identify", "close"] as const) {
    const dateVal = kind === "identify" ? r.exchange_identify_by : r.exchange_close_by;
    const tag = kind === "identify" ? "1031 identify-by" : "1031 close-by";
    const mine = tasks.filter((t) => (t.title ?? "").startsWith(tag));
    const wanted = r.status === "active" && !!r.exchange_1031 && !!dateVal;
    if (!wanted) {
      for (const t of mine) await supabase.from("tasks").update({ status: "cancelled", updated_at: now }).eq("id", t.id);
      if (mine.length) actions.push(`${kind}: cancelled`);
      continue;
    }
    const lead = addDays(dateVal as string, -LEAD_DAYS[kind]);
    const due = lead < today ? today : lead;
    const title = `${tag} ${dateVal}: ${label}`;
    const description =
      kind === "identify"
        ? `${label}'s 1031 identification deadline is ${dateVal} (45-day window). Get replacement properties in front of them before then.`
        : `${label}'s 1031 exchange must close by ${dateVal}.`;
    const [keep, ...extra] = mine;
    for (const t of extra) await supabase.from("tasks").update({ status: "cancelled", updated_at: now }).eq("id", t.id);
    if (keep) {
      if (keep.title !== title || keep.due_date !== due) {
        await supabase.from("tasks").update({ title, due_date: due, description, updated_at: now }).eq("id", keep.id);
        actions.push(`${kind}: redated`);
      }
      continue;
    }
    const display_code = await nextDisplayCode("tasks", "TASK");
    const { error: insErr } = await supabase.from("tasks").insert({
      display_code,
      title,
      description,
      due_date: due,
      status: "open",
      category: EXCHANGE_CATEGORY,
      requirement_id: r.id,
      entity_id: entityId,
    });
    if (insErr) throw new Error(insErr.message);
    actions.push(`${kind}: created (due ${due})`);
  }
  return { action: actions.length ? actions.join("; ") : "none" };
}
