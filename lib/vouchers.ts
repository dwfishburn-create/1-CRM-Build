import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { addDays, dayOfWeek, todayCentral } from "./centralDate";

// CBRE voucher job — Part 2 of the voucher build (12/14/2026; Decisions Log
// 12/9/2026 "CBRE Voucher & Invoice process", CBRE_Voucher_and_Invoice_-_SOP.md).
// Part 1 (migration 051) put the voucher fields on commission_payments; this
// turns them into Dashboard tasks. It reads only the CRM — Outlook is read by
// the morning sweep (Part 3, a Claude scheduled task), which advances
// voucher_status and drafts the follow-up emails when these tasks come due.
//
// One task per payment per kind, keyed by tasks(source_system, source_record_id)
// = ('voucher_job', '<payment id>:<kind>') — that unique index (migration 018)
// is what makes the job idempotent. Run from the daily cron, on Dashboard load,
// after a voucher edit, and by the run_voucher_job tool.
//
//   prep       no voucher yet and the payment is (about to be) earned:
//              earned_date ≤ today + 7, or no earned_date and an open closing /
//              outside_closing deadline ≤ today + 7. Skips payments already
//              invoiced or received, and archived or lost deals.
//   approve    voucher_status = finops_confirmed → approve the deal report today.
//   check48    FinOps has it, no invoice: due when 48 business hours have passed
//              since finops_received_at (Mon–Fri, CBRE holidays skipped).
//   check5d    same, 5 business days — escalate to the FinOps supervisor.
// Each closes itself (status done) once the voucher moves past it.

export const VOUCHER_SOURCE = "voucher_job";
type Kind = "prep" | "approve" | "check48" | "check5d";
const CATEGORY: Record<Kind, string> = {
  prep: "voucher_prep",
  approve: "voucher_deal_report",
  check48: "voucher_followup",
  check5d: "voucher_followup",
};

const FINOPS = "FinOpsVouchersMidwest@cbre.com";
const ESCALATION = "Sandy Emery (FinOps supervisor)";

// ---------------------------------------------------------------------------
// Business time (America/Chicago)
// ---------------------------------------------------------------------------

function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  // month 1-12; n = 1..5, or -1 for the last one
  if (n > 0) {
    const first = `${year}-${String(month).padStart(2, "0")}-01`;
    const offset = (weekday - dayOfWeek(first) + 7) % 7;
    return addDays(first, offset + (n - 1) * 7);
  }
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const last = addDays(nextMonth, -1);
  const back = (dayOfWeek(last) - weekday + 7) % 7;
  return addDays(last, -back);
}

function observed(d: string): string {
  const w = dayOfWeek(d);
  return w === 6 ? addDays(d, -1) : w === 0 ? addDays(d, 1) : d;
}

/** CBRE US office holidays (approximation; observed dates for weekend holidays). */
export function cbreHolidays(year: number): Set<string> {
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  return new Set([
    observed(`${year}-01-01`),
    nthWeekday(year, 5, 1, -1), // Memorial Day
    observed(`${year}-07-04`),
    nthWeekday(year, 9, 1, 1), // Labor Day
    thanksgiving,
    addDays(thanksgiving, 1),
    observed(`${year}-12-25`),
    observed(`${year + 1}-01-01`), // next New Year's can be observed on 12/31
  ]);
}

export function isBusinessDay(d: string): boolean {
  const w = dayOfWeek(d);
  if (w === 0 || w === 6) return false;
  return !cbreHolidays(Number(d.slice(0, 4))).has(d);
}

const TZ = "America/Chicago";
function centralParts(t: Date): { date: string; minutes: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(t)
      .map((x) => [x.type, x.value])
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * Central date on which `hours` of business time (whole weekdays that aren't
 * CBRE holidays, counted around the clock) have passed since `start`.
 * 48 hours from Wed 9:41 AM → Fri; from Fri 3 PM → Tue.
 */
export function businessHoursDueDate(start: Date | string, hours: number): string {
  const s = typeof start === "string" ? new Date(start) : start;
  let { date, minutes } = centralParts(s);
  let left = hours * 60;
  for (let guard = 0; guard < 400; guard++) {
    if (isBusinessDay(date)) {
      const avail = 1440 - minutes;
      if (left <= avail) return date;
      left -= avail;
    }
    date = addDays(date, 1);
    minutes = 0;
  }
  return date;
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

type Project = {
  id: string;
  project_code: string;
  client_name: string | null;
  result: string | null;
  status: string | null;
  archived_at: string | null;
};
type Payment = {
  id: string;
  project_id: string;
  label: string;
  amount: number | null;
  earned_date: string | null;
  invoiced_date: string | null;
  received_date: string | null;
  voucher_status: string | null;
  voucher_submitted_at: string | null;
  finops_received_at: string | null;
  deal_iq_id: string | null;
  pursuit_id: string | null;
  project: Project | Project[] | null;
};
type Wanted = { kind: Kind; due: string; title: string; description: string };

function one<T>(v: T | T[] | null): T | null {
  return Array.isArray(v) ? v[0] ?? null : v;
}

function usd(n: number | null): string {
  return n == null ? "amount not set" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function centralDay(ts: string | null): string {
  return ts ? centralParts(new Date(ts)).date : "";
}

function ids(p: Payment): string {
  const bits = [p.deal_iq_id && `Deal IQ ${p.deal_iq_id}`, p.pursuit_id && `Pursuit ${p.pursuit_id}`].filter(Boolean);
  return bits.length ? ` (${bits.join(", ")})` : "";
}

function wantedTasks(p: Payment, proj: Project, closingSoon: string | null, today: string): Wanted[] {
  const name = `${proj.project_code} — ${p.label}`;
  const out: Wanted[] = [];
  const open = !p.received_date && p.voucher_status !== "paid";
  if (!open) return out;

  if (!p.voucher_status && !p.invoiced_date) {
    const soon = addDays(today, 7);
    const earnedSoon = p.earned_date && p.earned_date <= soon;
    const closing = !p.earned_date && closingSoon && closingSoon <= soon;
    if (earnedSoon || closing) {
      out.push({
        kind: "prep",
        due: today,
        title: `Prep CBRE voucher: ${name}`,
        description:
          `${usd(p.amount)} gross` +
          (p.earned_date ? `, earned ${p.earned_date}` : `, closing ${closingSoon}`) +
          `. Run the voucher card from the CBRE Voucher & Invoice SOP, submit in Deal IQ and send it to ${FINOPS} (cc TA Omaha). ` +
          `Then set voucher_status = submitted with voucher_submitted_at, deal_iq_id and pursuit_id — that closes this task.`,
      });
    }
  }

  if (p.voucher_status === "finops_confirmed") {
    out.push({
      kind: "approve",
      due: today,
      title: `Approve CBRE deal report: ${name}`,
      description:
        `FinOps has the voucher${ids(p)}. As lead producer, approve the deal report so the invoice can issue. ` +
        `Then set voucher_status = deal_report_approved — that closes this task.`,
    });
  }

  const waiting = ["submitted", "finops_confirmed", "deal_report_approved"].includes(p.voucher_status ?? "");
  if (waiting && p.finops_received_at && !p.invoiced_date) {
    const received = centralDay(p.finops_received_at);
    out.push({
      kind: "check48",
      due: businessHoursDueDate(p.finops_received_at, 48),
      title: `Invoice check (48 business hrs): ${name}`,
      description:
        `FinOps received the voucher ${received}${ids(p)}; no invoice yet. Follow up with ${FINOPS}, cc TA Omaha — ` +
        `the morning sweep drafts it in Outlook (with the signature block); Dan sends. Set invoiced_date and voucher_status = invoiced when it issues.`,
    });
    out.push({
      kind: "check5d",
      due: businessHoursDueDate(p.finops_received_at, 120),
      title: `Escalate voucher (5 business days): ${name}`,
      description:
        `Still no invoice 5 business days after FinOps received it (${received})${ids(p)}. Second follow-up to ${ESCALATION}, ` +
        `cc ${FINOPS} and TA Omaha — the morning sweep drafts it; Dan sends.`,
    });
  }
  return out;
}

export type VoucherJobResult = {
  ran_at: string;
  dry_run: boolean;
  created: { kind: Kind; title: string; due_date: string }[];
  redated: { kind: Kind; title: string; due_date: string }[];
  closed: { kind: string; title: string }[];
};

export async function runVoucherJob(opts: { paymentId?: string; dryRun?: boolean } = {}): Promise<VoucherJobResult> {
  const today = todayCentral();
  const dryRun = !!opts.dryRun;
  const result: VoucherJobResult = { ran_at: new Date().toISOString(), dry_run: dryRun, created: [], redated: [], closed: [] };

  let q = supabase
    .from("commission_payments")
    .select(
      "id, project_id, label, amount, earned_date, invoiced_date, received_date, voucher_status, voucher_submitted_at, " +
        "finops_received_at, deal_iq_id, pursuit_id, project:projects!project_id(id, project_code, client_name, result, status, archived_at)"
    );
  if (opts.paymentId) q = q.eq("id", opts.paymentId);
  const { data: payData, error: payErr } = await q.returns<Payment[]>();
  if (payErr) throw new Error(payErr.message);
  const payments = payData ?? [];
  if (payments.length === 0) return result;

  // Nearest open closing / outside_closing deadline per project.
  const projectIds = [...new Set(payments.map((p) => p.project_id))];
  const closingByProject = new Map<string, string>();
  const { data: dls, error: dlErr } = await supabase
    .from("project_deadlines")
    .select("project_id, deadline_date")
    .in("project_id", projectIds)
    .in("deadline_type", ["closing", "outside_closing"])
    .eq("is_completed", false)
    .not("deadline_date", "is", null);
  if (dlErr) throw new Error(dlErr.message);
  for (const d of (dls ?? []) as { project_id: string; deadline_date: string }[]) {
    const cur = closingByProject.get(d.project_id);
    if (!cur || d.deadline_date < cur) closingByProject.set(d.project_id, d.deadline_date);
  }

  // Existing job tasks for these payments.
  const keys = payments.flatMap((p) => (["prep", "approve", "check48", "check5d"] as Kind[]).map((k) => `${p.id}:${k}`));
  const existing = new Map<string, { id: string; status: string; due_date: string | null; title: string }>();
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase
      .from("tasks")
      .select("id, status, due_date, title, source_record_id")
      .eq("source_system", VOUCHER_SOURCE)
      .in("source_record_id", keys.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const t of (data ?? []) as { id: string; status: string; due_date: string | null; title: string; source_record_id: string }[]) {
      existing.set(t.source_record_id, t);
    }
  }

  const now = new Date().toISOString();
  for (const p of payments) {
    const proj = one(p.project);
    if (!proj) continue;
    const inactive = !!proj.archived_at || ["lost", "dropped"].includes(proj.result ?? "");
    const wanted = inactive ? [] : wantedTasks(p, proj, closingByProject.get(p.project_id) ?? null, today);
    const wantedKinds = new Set(wanted.map((w) => w.kind));

    // Close open tasks the voucher has moved past.
    for (const k of ["prep", "approve", "check48", "check5d"] as Kind[]) {
      const t = existing.get(`${p.id}:${k}`);
      if (t && t.status === "open" && !wantedKinds.has(k)) {
        result.closed.push({ kind: k, title: t.title });
        if (!dryRun) {
          const { error } = await supabase
            .from("tasks")
            .update({ status: "done", completed_at: now, updated_at: now })
            .eq("id", t.id);
          if (error) throw new Error(error.message);
        }
      }
    }

    for (const w of wanted) {
      const key = `${p.id}:${w.kind}`;
      const t = existing.get(key);
      if (t) {
        // Done or cancelled by hand stays that way; an open one follows the dates.
        if (t.status === "open" && t.due_date !== w.due && (w.kind === "check48" || w.kind === "check5d")) {
          result.redated.push({ kind: w.kind, title: w.title, due_date: w.due });
          if (!dryRun) {
            const { error } = await supabase.from("tasks").update({ due_date: w.due, updated_at: now }).eq("id", t.id);
            if (error) throw new Error(error.message);
          }
        }
        continue;
      }
      result.created.push({ kind: w.kind, title: w.title, due_date: w.due });
      if (dryRun) continue;
      const display_code = await nextDisplayCode("tasks", "TASK");
      const { error } = await supabase.from("tasks").insert({
        display_code,
        title: w.title,
        description: w.description,
        due_date: w.due,
        status: "open",
        category: CATEGORY[w.kind],
        project_id: p.project_id,
        source_system: VOUCHER_SOURCE,
        source_record_id: key,
      });
      // A concurrent run inserted the same key first — that's fine.
      if (error && !/duplicate key/i.test(error.message)) throw new Error(error.message);
    }
  }
  return result;
}

/** Never throws — for the Dashboard and after a voucher edit. */
export async function runVoucherJobSafe(opts: { paymentId?: string } = {}): Promise<string | null> {
  try {
    await runVoucherJob(opts);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
