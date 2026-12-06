import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { createRequirement } from "./actions";
import { ActionForm } from "../_components/ActionForm";
import { SignalFields } from "./SignalFields";
import { CriteriaFields } from "./CriteriaFields";
import { choiceLabel, TARGET_MARKETS } from "@/lib/retailBrands";
import { dueClass } from "@/lib/records";
import { SIDES } from "@/lib/requirementCriteria";

export const dynamic = "force-dynamic";

type RequirementRow = {
  id: string;
  display_code: string | null;
  deal_type: string | null;
  property_type: string | null;
  size_min: number | null;
  size_max: number | null;
  budget_min: number | null;
  budget_max: number | null;
  target_location: string | null;
  status: string;
  priority: string | null;
  reconfirm_date: string | null;
  confidence: string | null;
  target_markets: string[] | null;
  rtd_shared: boolean;
};

// Freeform per Dan's own design note (categories shouldn't be a fixed DB
// enum) — these are just convenience suggestions in the form, not enforced.
// Deal type / timeline suggestions rewritten 12/6/2026 to match Dan's own
// "What" / "When" vocabulary from the quick-add redesign — see
// CRM_Requirements_and_Decisions_Log.md.
const DEAL_TYPES = [
  "Lease — Space",
  "Buy — Land",
  "Buy — Building (Owner/User)",
  "Buy — Investment Property",
  "Sell",
  "Build-to-suit",
  "1031 Exchange",
];
const PROPERTY_TYPES = [
  "Retail",
  "Office",
  "Industrial",
  "Land",
  "Flex",
  "Multifamily",
  "Hospitality",
];
const TIMELINES = [
  "Now (0-3 months)",
  "Soon (3-6 months)",
  "Later (6-12 months)",
  "Ongoing / passive",
];
const PRIORITIES = ["High", "Medium", "Low"];
const SOURCES = ["Direct (no broker)", "Referral", "Cold call", "Networking", "Inbound", "Broker — name in Why/Details"];

const STATUSES = [
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On Hold" },
  { value: "fulfilled", label: "Fulfilled" },
  { value: "dead", label: "Dead" },
];

function statusLabel(value: string): string {
  return STATUSES.find((s) => s.value === value)?.label ?? value;
}

function formatNumber(n: number | null): string {
  if (n === null || n === undefined) return "";
  return new Intl.NumberFormat("en-US").format(n);
}

function rangeLabel(
  min: number | null,
  max: number | null,
  prefix = ""
): string {
  if (min === null && max === null) return "—";
  if (min !== null && max !== null)
    return `${prefix}${formatNumber(min)}–${prefix}${formatNumber(max)}`;
  if (min !== null) return `${prefix}${formatNumber(min)}+`;
  return `up to ${prefix}${formatNumber(max)}`;
}

export default async function RequirementsPage() {
  const { data: requirements, error } = await supabase
    .from("requirements")
    .select(
      "id, display_code, deal_type, property_type, size_min, size_max, budget_min, budget_max, target_location, status, priority, reconfirm_date, confidence, target_markets, rtd_shared"
    )
    .order("created_at", { ascending: false })
    .returns<RequirementRow[]>();

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <h1 className="text-2xl font-semibold mb-1">Requirements</h1>
      <p className="text-gray-500 mb-6 text-sm">
        What someone told you they need — &quot;let me know if you find this
        for me&quot; — with no engagement attached yet. Distinct from a formal
        Project/Assignment. Open a requirement to link the contacts/entities
        it belongs to and see possible matches among your properties.
      </p>

      <ActionForm
        action={createRequirement}
        className="mb-10 border border-gray-200 rounded-lg p-4"
      >
        {/* Quick add — 12/6/2026 redesign. Five fields, Who/What/When/Where/
            Why, built for speed when Dan's busy: everything else (size,
            budget, status, matching criteria, …) still exists below, just
            collapsed by default instead of standing between him and hitting
            submit. See CRM_Requirements_and_Decisions_Log.md. */}
        <div className="grid grid-cols-5 gap-4 items-start">
          <div className="border-l-2 border-blue-400 dark:border-blue-600 pl-2">
            <p className="text-xs font-semibold text-blue-700 dark:text-blue-400 mb-1">Who</p>
            <div className="flex flex-col gap-1 mb-2">
              {SIDES.map((s) => (
                <label key={s.value} className="flex items-center gap-1 text-sm text-gray-800">
                  <input type="checkbox" name="sides" value={s.value} />
                  {s.label}
                </label>
              ))}
            </div>
            <input
              name="source"
              list="sources"
              placeholder="Broker involved? (direct, referral, broker name…)"
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
            />
            <datalist id="sources">
              {SOURCES.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>

          <div className="border-l-2 border-purple-400 dark:border-purple-600 pl-2">
            <p className="text-xs font-semibold text-purple-700 dark:text-purple-400 mb-1">What</p>
            <input
              name="deal_type"
              list="deal-types"
              placeholder="Land, Buy, Lease, Sell…"
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full mb-1"
            />
            <datalist id="deal-types">
              {DEAL_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <input
              name="property_type"
              list="property-types"
              placeholder="Property type"
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
            />
            <datalist id="property-types">
              {PROPERTY_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

          <div className="border-l-2 border-amber-400 dark:border-amber-600 pl-2">
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-1">When</p>
            <input
              name="timeline"
              list="timelines"
              placeholder="Now, later, ongoing…"
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
            />
            <datalist id="timelines">
              {TIMELINES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

          <div className="border-l-2 border-emerald-400 dark:border-emerald-600 pl-2">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 mb-1">Where</p>
            <input
              name="target_location"
              placeholder="Omaha, Gretna, east of 72nd…"
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
            />
          </div>

          <div className="border-l-2 border-rose-400 dark:border-rose-600 pl-2">
            <p className="text-xs font-semibold text-rose-700 dark:text-rose-400 mb-1">Why</p>
            <textarea
              name="details"
              placeholder="Expanding, 1031, additional location, relocating…"
              rows={4}
              className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
            />
          </div>
        </div>

        <button
          type="submit"
          className="mt-3 bg-black text-white rounded px-4 py-2 text-sm"
        >
          Add requirement
        </button>

        <details className="mt-4 border-t border-gray-200 pt-3">
          <summary className="cursor-pointer text-sm text-gray-600 select-none">
            More fields (size, budget, status, priority, matching criteria…)
          </summary>
          <div className="grid grid-cols-4 gap-3 items-end mt-3">
            <input
              name="size_min"
              type="number"
              placeholder="Size min (SF)"
              className="border border-gray-300 rounded px-3 py-2"
            />
            <input
              name="size_max"
              type="number"
              placeholder="Size max (SF)"
              className="border border-gray-300 rounded px-3 py-2"
            />
            <input
              name="budget_min"
              type="number"
              placeholder="Budget min ($)"
              className="border border-gray-300 rounded px-3 py-2"
            />
            <input
              name="budget_max"
              type="number"
              placeholder="Budget max ($)"
              className="border border-gray-300 rounded px-3 py-2"
            />

            <select
              name="status"
              defaultValue="active"
              className="border border-gray-300 rounded px-3 py-2"
            >
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <input
              name="priority"
              list="priorities"
              placeholder="Priority"
              defaultValue="Medium"
              className="border border-gray-300 rounded px-3 py-2"
            />
            <datalist id="priorities">
              {PRIORITIES.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>

            <SignalFields input="border border-gray-300 rounded px-3 py-2" />

            <CriteriaFields input="border border-gray-300 rounded px-3 py-2" hideSides />
          </div>
        </details>
      </ActionForm>

      {error && (
        <p className="text-red-600 mb-4">
          Error loading requirements: {error.message}
        </p>
      )}

      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left border-b border-gray-300">
            <th className="py-2 pr-3">Code</th>
            <th className="py-2 pr-3">Deal</th>
            <th className="py-2 pr-3">Property Type</th>
            <th className="py-2 pr-3">Location</th>
            <th className="py-2 pr-3">Size (SF)</th>
            <th className="py-2 pr-3">Budget</th>
            <th className="py-2 pr-3">Priority</th>
            <th className="py-2 pr-3">Markets</th>
            <th className="py-2 pr-3">Re-confirm</th>
            <th className="py-2 pr-3">Status</th>
          </tr>
        </thead>
        <tbody>
          {requirements?.map((r) => (
            <tr key={r.id} className="border-b border-gray-100">
              <td className="py-2 pr-3">
                <Link
                  href={`/requirements/${r.id}`}
                  className="text-blue-600 underline"
                >
                  {r.display_code ?? r.id.slice(0, 8)}
                  {r.rtd_shared && (
                    <span className="ml-1 rounded bg-lime-100 px-1 text-[10px] font-semibold text-lime-900" title="Shared to the Retail Tenant Directory">RTD</span>
                  )}
                </Link>
              </td>
              <td className="py-2 pr-3 text-gray-500">{r.deal_type ?? "—"}</td>
              <td className="py-2 pr-3">{r.property_type ?? "—"}</td>
              <td className="py-2 pr-3">{r.target_location ?? "—"}</td>
              <td className="py-2 pr-3 text-gray-500">
                {rangeLabel(r.size_min, r.size_max)}
              </td>
              <td className="py-2 pr-3 text-gray-500">
                {rangeLabel(r.budget_min, r.budget_max, "$")}
              </td>
              <td className="py-2 pr-3">{r.priority ?? "—"}</td>
              <td className="py-2 pr-3 text-gray-500">
                {(r.target_markets ?? []).length
                  ? (r.target_markets ?? []).map((m) => choiceLabel(TARGET_MARKETS, m, true)).join(", ")
                  : "—"}
              </td>
              <td className="py-2 pr-3">
                <span className={r.status === "active" ? dueClass(r.reconfirm_date) : "text-gray-400"}>
                  {r.reconfirm_date ?? "—"}
                </span>
                {r.confidence && <span className="text-xs text-gray-400"> · {r.confidence}</span>}
              </td>
              <td className="py-2 pr-3">{statusLabel(r.status)}</td>
            </tr>
          ))}
          {requirements?.length === 0 && (
            <tr>
              <td colSpan={10} className="py-4 text-gray-400">
                No requirements yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
