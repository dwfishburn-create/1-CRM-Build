import { supabase } from "@/lib/supabase";
import { createRequirement } from "./actions";
import { ActionForm } from "../_components/ActionForm";
import { SignalFields } from "./SignalFields";
import { CriteriaFields } from "./CriteriaFields";
import { WhoPartyField } from "./WhoPartyField";
import { WhoRepresentedByField } from "./WhoRepresentedByField";
import { SIDES, labelOf } from "@/lib/requirementCriteria";
import { choiceLabel, TARGET_MARKETS } from "@/lib/retailBrands";
import { contactHref, entityHref, entityLabel, one, personName } from "@/lib/records";
import { RequirementsTable, type RequirementRow } from "./RequirementsTable";

export const dynamic = "force-dynamic";

// The raw shape Supabase returns — kept separate from RequirementRow (the
// client table's prop type) because target_markets and sides get resolved
// into display strings below before they're handed to a Client Component.
// See the warning in RequirementsTable.tsx about never importing
// lib/retailBrands.ts (or lib/supabase.ts) from client code.
type DbRow = Omit<RequirementRow, "markets_label" | "sides_label" | "party_name" | "party_href"> & {
  target_markets: string[] | null;
  sides: string[] | null;
};

// Who (12/6/2026 redesign). Dan: the Who column showed sides/source mashed
// together instead of the actual party ("The Salvation Army") — because
// nothing searchable existed to link one at add time. This mirrors the RTD's
// own rtd__req_party() preference order (db/029): a directory brand entity
// first, then any other linked entity, then a linked contact — just computed
// here in JS against requirement_parties instead of a Postgres function,
// since the CRM's own Requirements list was never built on one.
type PartyEntity = { id: string; name: string; trade_name: string | null; retail_brands: unknown };
type PartyContact = { id: string; first_name: string | null; last_name: string | null };
type PartyJoinRow = {
  requirement_id: string;
  created_at: string;
  entity: PartyEntity | PartyEntity[] | null;
  contact: PartyContact | PartyContact[] | null;
};

function isBrand(rb: unknown): boolean {
  return Array.isArray(rb) ? rb.length > 0 : !!rb;
}

function pickParty(rows: PartyJoinRow[]): { name: string; href: string } | null {
  const entities = rows
    .map((r) => ({ e: one(r.entity), created_at: r.created_at }))
    .filter((x): x is { e: PartyEntity; created_at: string } => !!x.e);
  if (entities.length > 0) {
    entities.sort((a, b) => {
      const ab = isBrand(a.e.retail_brands);
      const bb = isBrand(b.e.retail_brands);
      if (ab !== bb) return ab ? -1 : 1;
      return a.created_at < b.created_at ? -1 : 1;
    });
    const e = entities[0].e;
    return { name: entityLabel(e), href: entityHref(e.id) };
  }
  const contacts = rows
    .map((r) => ({ c: one(r.contact), created_at: r.created_at }))
    .filter((x): x is { c: PartyContact; created_at: string } => !!x.c)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  if (contacts.length > 0) {
    return { name: personName(contacts[0].c), href: contactHref(contacts[0].c.id) };
  }
  return null;
}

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

export default async function RequirementsPage() {
  const { data: requirements, error } = await supabase
    .from("requirements")
    .select(
      "id, display_code, deal_type, property_type, size_min, size_max, budget_min, budget_max, target_location, status, priority, reconfirm_date, confidence, target_markets, rtd_shared, rtd_share_details, represented_by, created_at, sides, timeline, details, source"
    )
    .order("created_at", { ascending: false })
    .returns<DbRow[]>();

  const reqIds = (requirements ?? []).map((r) => r.id);
  const { data: partyRows } = reqIds.length
    ? await supabase
        .from("requirement_parties")
        .select(
          "requirement_id, created_at, entity:entities!entity_id(id, name, trade_name, retail_brands(entity_id)), contact:contacts!contact_id(id, first_name, last_name)"
        )
        .in("requirement_id", reqIds)
        .returns<PartyJoinRow[]>()
    : { data: [] as PartyJoinRow[] };

  const partiesByReq = new Map<string, PartyJoinRow[]>();
  for (const row of partyRows ?? []) {
    const arr = partiesByReq.get(row.requirement_id) ?? [];
    arr.push(row);
    partiesByReq.set(row.requirement_id, arr);
  }

  const rows: RequirementRow[] = (requirements ?? []).map((r) => {
    const { target_markets, sides, ...rest } = r;
    const party = pickParty(partiesByReq.get(r.id) ?? []);
    return {
      ...rest,
      party_name: party?.name ?? null,
      party_href: party?.href ?? null,
      markets_label: (target_markets ?? [])
        .map((m) => choiceLabel(TARGET_MARKETS, m, true))
        .join(", "),
      sides_label: (sides ?? []).map((v) => labelOf(SIDES, v)).join(", "),
    };
  });

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <h1 className="text-2xl font-semibold mb-1">Requirements</h1>
      <p className="text-gray-500 mb-6 text-sm">
        What someone told you they need — &quot;let me know if you find this
        for me&quot; — with no engagement attached yet. Distinct from a formal
        Project/Assignment. Open a requirement to link the contacts/entities
        it belongs to and see possible matches among your properties.
        {/* 047/049 (12/6–12/7/2026): new requirements go to the RTD
            automatically, fully shared (Details and any linked contact info
            included) — the opt-out case is a colleague's client or something
            genuinely private, flipped off from the requirement's own page. */}
        {" "}New requirements are shared to the RTD automatically, fully
        (Details and linked contact info included); open one and press
        &quot;Stop sharing&quot; or &quot;Stop sharing fully&quot; to pull
        either back.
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
            <WhoPartyField />
            <div className="flex flex-col gap-1 mb-2">
              {SIDES.map((s) => (
                <label key={s.value} className="flex items-center gap-1 text-sm text-gray-800">
                  <input type="checkbox" name="sides" value={s.value} />
                  {s.label}
                </label>
              ))}
            </div>
            <WhoRepresentedByField sourceOptions={SOURCES} />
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

      <RequirementsTable requirements={rows} />
    </div>
  );
}
