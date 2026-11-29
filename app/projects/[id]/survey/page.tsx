import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/app/_components/ActionForm";
import { listSurvey } from "@/lib/surveyCandidates";
import {
  BUDGET_FIT_LABELS,
  RATE_BASES,
  RATE_BASIS_LABELS,
  SURVEY_STATUSES,
  SURVEY_STATUS_LABELS,
  type SurveyCost,
  type SurveyStatus,
} from "@/lib/surveyShared";
import { supabase } from "@/lib/supabase";
import { saveAssumptionsAction, updateCandidateAction } from "./actions";

export const dynamic = "force-dynamic";

// Property Survey — the occupier search on a project, worked from the CRM
// instead of only the survey workbook (11/29/2026, migration 042). This is the
// Agent Response Tracker: every candidate, its listing agent, outreach and
// reply, cost against the client's budget, and the pin it holds on the map.
// INTERNAL — listing agent details are on this page, so it never goes to a
// client.

type Row = {
  id: string;
  survey_status: SurveyStatus | null;
  pin_no: number | null;
  available_sf: number | null;
  asking_rate: number | null;
  rate_basis: string | null;
  listed_cam: number | null;
  est_annual_cost: number | null;
  status_note: string | null;
  notes: string | null;
  outreach_sent_on: string | null;
  reply_received_on: string | null;
  removed_reason: string | null;
  property: { id: string; display_code: string | null; address: string; suite_number: string | null; city: string | null } | null;
  listing_contact: {
    id: string;
    display_code: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    entity: { name: string } | { name: string }[] | null;
  } | null;
  cost: SurveyCost;
};

const money = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : `$${Math.round(n).toLocaleString("en-US")}`;
const psf = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `$${n.toFixed(2)}`);

function one<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? v[0] ?? null : v;
}

// 3 business days after the send, the Search SOP's follow-up rule.
function followUpDue(sent: string | null): string | null {
  if (!sent) return null;
  const d = new Date(`${sent}T12:00:00Z`);
  let added = 0;
  while (added < 3) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) added++;
  }
  return d.toISOString().slice(0, 10);
}

const STATUS_CLASS: Record<SurveyStatus, string> = {
  candidate: "text-gray-600 dark:text-gray-300",
  outreach_sent: "text-purple-700 dark:text-purple-300",
  available: "text-teal-700 dark:text-teal-300",
  not_available: "text-gray-500 line-through",
  on_map: "text-blue-700 dark:text-blue-300 font-medium",
  removed: "text-gray-500 line-through",
};

const FIT_CLASS = {
  under: "bg-teal-100 text-teal-800 dark:bg-teal-900 dark:text-teal-200",
  close: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  over: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
} as const;

export default async function SurveyPage(props: PageProps<"/projects/[id]/survey">) {
  const { id } = await props.params;
  const { data: project } = await supabase
    .from("projects")
    .select("id, project_code, client_name, project_type")
    .eq("id", id)
    .maybeSingle();
  if (!project) notFound();

  const { assumptions, counts, candidates } = await listSurvey(id);
  const rows = candidates as unknown as Row[];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const input = "border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-sm bg-transparent";

  const waiting = rows.filter((r) => r.survey_status === "outreach_sent");
  const overdue = waiting.filter((r) => {
    const due = followUpDue(r.outreach_sent_on);
    return due !== null && due < today;
  }).length;

  return (
    <div className="p-6 max-w-[100rem] mx-auto">
      <Link href={`/projects/${id}`} className="text-sm text-blue-600 underline">
        ← {project.project_code}
      </Link>
      <h1 className="text-2xl font-semibold mt-2">Property Survey</h1>
      <p className="text-gray-500 text-sm mb-1">
        {project.project_code} · {project.client_name} · {rows.length} candidate{rows.length === 1 ? "" : "s"}
        {SURVEY_STATUSES.filter((s) => counts[s]).map((s) => (
          <span key={s}>
            {" "}· {counts[s]} {SURVEY_STATUS_LABELS[s].toLowerCase()}
          </span>
        ))}
        {overdue > 0 && (
          <span className="text-red-600 dark:text-red-400 font-medium">
            {" "}· {overdue} reply overdue
          </span>
        )}
      </p>
      <p className="text-xs text-gray-500 mb-4">
        INTERNAL — listing agents are shown here. Only agent-confirmed available spaces go on the map; a pin number is
        assigned the first time a space is set to <em>On map</em> and is never reused or renumbered. Candidates are added
        by Claude (bulk_link_project_candidates) or with Add candidate on the deal page.
      </p>

      <details className="mb-5 border border-gray-200 dark:border-gray-700 rounded-lg" open={!assumptions.survey_budget_annual}>
        <summary className="cursor-pointer px-4 py-2 text-sm font-medium select-none">
          Assumptions — budget {money(assumptions.survey_budget_annual)} / yr all-in · opex placeholder{" "}
          {psf(assumptions.survey_opex_placeholder)} · MG add-on {psf(assumptions.survey_mg_addon)} · Close ≤{" "}
          {assumptions.survey_budget_tolerance_pct}% over
        </summary>
        <ActionForm action={saveAssumptionsAction} className="p-4 pt-2 flex flex-wrap items-end gap-3">
          <input type="hidden" name="project_id" value={id} />
          <label className="text-xs text-gray-500 flex flex-col">
            Annual budget (all-in $)
            <input name="survey_budget_annual" defaultValue={assumptions.survey_budget_annual ?? ""} className={`${input} w-36`} />
          </label>
          <label className="text-xs text-gray-500 flex flex-col">
            Opex placeholder ($/SF, NNN/TBD with no CAM)
            <input name="survey_opex_placeholder" defaultValue={assumptions.survey_opex_placeholder} className={`${input} w-28`} />
          </label>
          <label className="text-xs text-gray-500 flex flex-col">
            MG add-on ($/SF)
            <input name="survey_mg_addon" defaultValue={assumptions.survey_mg_addon} className={`${input} w-28`} />
          </label>
          <label className="text-xs text-gray-500 flex flex-col">
            Close tolerance (% over)
            <input name="survey_budget_tolerance_pct" defaultValue={assumptions.survey_budget_tolerance_pct} className={`${input} w-24`} />
          </label>
          <button type="submit" className="px-3 py-1 rounded bg-blue-600 text-white text-sm">
            Save
          </button>
          <p className="w-full text-xs text-gray-500">
            Until the client confirms gross vs. NNN, treat the budget as all-in. FS = rate as listed; MG = rate + add-on;
            NNN/TBD = rate + listed CAM, or the placeholder.
          </p>
        </ActionForm>
      </details>

      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="text-left border-b border-gray-300 dark:border-gray-600 text-xs uppercase text-gray-500">
              <th className="py-2 pr-2">Pin</th>
              <th className="py-2 pr-3">Space</th>
              <th className="py-2 pr-3 text-right">SF</th>
              <th className="py-2 pr-3">Asking</th>
              <th className="py-2 pr-3 text-right">All-in / SF</th>
              <th className="py-2 pr-3 text-right">Est. annual</th>
              <th className="py-2 pr-3">Fit</th>
              <th className="py-2 pr-3">Listing agent</th>
              <th className="py-2 pr-3">Sent / reply</th>
              <th className="py-2 pr-3 min-w-[28rem]">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const p = r.property;
              const agent = r.listing_contact;
              const firm = one(agent?.entity ?? null);
              const due = r.survey_status === "outreach_sent" ? followUpDue(r.outreach_sent_on) : null;
              const late = due !== null && due < today;
              const status = (r.survey_status ?? "candidate") as SurveyStatus;
              return (
                <tr key={r.id} className="border-b border-gray-100 dark:border-gray-800 align-top">
                  <td className="py-2 pr-2 font-semibold">{r.pin_no ?? ""}</td>
                  <td className="py-2 pr-3">
                    {p ? (
                      <Link href={`/properties/${p.id}`} className="text-blue-600 underline">
                        {p.address}
                        {p.suite_number ? `, Ste ${p.suite_number}` : ""}
                      </Link>
                    ) : (
                      "—"
                    )}
                    <div className="text-xs text-gray-500">
                      {p?.display_code} {p?.city ? `· ${p.city}` : ""}
                    </div>
                    {r.notes && <div className="text-xs text-gray-500 mt-1 max-w-xs">{r.notes}</div>}
                  </td>
                  <td className="py-2 pr-3 text-right">{r.available_sf ? Number(r.available_sf).toLocaleString("en-US") : "—"}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {r.asking_rate !== null ? psf(Number(r.asking_rate)) : "—"}{" "}
                    <span className="text-xs text-gray-500">
                      {r.rate_basis ? RATE_BASIS_LABELS[r.rate_basis as keyof typeof RATE_BASIS_LABELS] : ""}
                      {r.listed_cam !== null ? ` + ${psf(Number(r.listed_cam))} CAM` : ""}
                    </span>
                  </td>
                  <td className="py-2 pr-3 text-right">{psf(r.cost.all_in_psf)}</td>
                  <td className="py-2 pr-3 text-right whitespace-nowrap">
                    {money(r.cost.est_annual_cost)}
                    <div className="text-xs text-gray-500">
                      {r.cost.cost_source === "confirmed"
                        ? "confirmed"
                        : r.cost.placeholder === "opex"
                          ? "est. · opex placeholder"
                          : r.cost.placeholder === "mg_addon"
                            ? "est. · MG add-on"
                            : r.cost.cost_source === "estimate"
                              ? "est."
                              : ""}
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    {r.cost.budget_fit && (
                      <span className={`px-1.5 py-0.5 rounded text-xs ${FIT_CLASS[r.cost.budget_fit]}`}>
                        {BUDGET_FIT_LABELS[r.cost.budget_fit]}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    {agent ? (
                      <>
                        <Link href={`/contacts/${agent.id}`} className="text-blue-600 underline">
                          {[agent.first_name, agent.last_name].filter(Boolean).join(" ") || agent.display_code}
                        </Link>
                        <div className="text-xs text-gray-500">{firm?.name}</div>
                        <div className="text-xs text-gray-500">{agent.email}</div>
                        <div className="text-xs text-gray-500">{agent.phone}</div>
                      </>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-xs whitespace-nowrap">
                    {r.outreach_sent_on && <div>Sent {r.outreach_sent_on}</div>}
                    {r.reply_received_on && <div className="text-teal-700 dark:text-teal-300">Reply {r.reply_received_on}</div>}
                    {due && (
                      <div className={late ? "text-red-600 dark:text-red-400 font-medium" : "text-gray-500"}>
                        Follow up {due}
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <ActionForm action={updateCandidateAction} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="project_id" value={id} />
                      <input type="hidden" name="id" value={r.id} />
                      <select name="survey_status" defaultValue={status} className={`${input} ${STATUS_CLASS[status]}`}>
                        {SURVEY_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {SURVEY_STATUS_LABELS[s]}
                          </option>
                        ))}
                      </select>
                      <input
                        name="status_note"
                        defaultValue={r.status_note ?? ""}
                        placeholder="One-line status (map popup)"
                        className={`${input} w-64`}
                      />
                      <details className="w-full">
                        <summary className="text-xs text-blue-700 cursor-pointer select-none">Terms & dates</summary>
                        <div className="flex flex-wrap gap-2 mt-2">
                          <input name="available_sf" defaultValue={r.available_sf ?? ""} placeholder="SF" className={`${input} w-20`} />
                          <input name="asking_rate" defaultValue={r.asking_rate ?? ""} placeholder="$/SF" className={`${input} w-20`} />
                          <select name="rate_basis" defaultValue={r.rate_basis ?? ""} className={input}>
                            <option value="">Basis…</option>
                            {RATE_BASES.map((b) => (
                              <option key={b} value={b}>
                                {RATE_BASIS_LABELS[b]}
                              </option>
                            ))}
                          </select>
                          <input name="listed_cam" defaultValue={r.listed_cam ?? ""} placeholder="CAM $/SF" className={`${input} w-24`} />
                          <input
                            name="est_annual_cost"
                            defaultValue={r.est_annual_cost ?? ""}
                            placeholder="Confirmed annual $"
                            className={`${input} w-36`}
                          />
                          <label className="text-xs text-gray-500 flex items-center gap-1">
                            Sent
                            <input type="date" name="outreach_sent_on" defaultValue={r.outreach_sent_on ?? ""} className={input} />
                          </label>
                          <label className="text-xs text-gray-500 flex items-center gap-1">
                            Reply
                            <input type="date" name="reply_received_on" defaultValue={r.reply_received_on ?? ""} className={input} />
                          </label>
                          <input
                            name="removed_reason"
                            defaultValue={r.removed_reason ?? ""}
                            placeholder="Why removed / not a fit"
                            className={`${input} w-64`}
                          />
                        </div>
                      </details>
                      <button type="submit" className="text-xs border border-gray-300 dark:border-gray-600 rounded px-2 py-1">
                        Save
                      </button>
                    </ActionForm>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={10} className="py-6 text-gray-500">
                  No survey candidates yet. Ask Claude to load the CoStar pull (bulk_link_project_candidates), or add
                  them from the deal page.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
