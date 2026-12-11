// Deal Flow view for the in-app /map (12/10/2026).
//
// Dan found the full map "has too much going on". Rather than build a third
// map, /map?view=dealflow shows only the properties linked to the CRM project
// DF-Deal Flow, colored by what the link note says they are. The CRM is
// internal, so popups here may carry buyer names and logged sends; the public
// Netlify Deal Flow map never does.
//
// The category comes from project_properties.notes on the DF-Deal Flow link
// (free text, written by the Listing Intake SOP: "Dan's listing", "Market sale
// listing; shown to a buyer", "Off-market buyer target", "Sale comp ...").
// A logged send to a buyer also counts as "shown to a buyer".

export const DF_PROJECT_CODE = "DF-Deal Flow";

export type DealFlowCategory = "our_listing" | "shown" | "market" | "off_market" | "sale_comp";

export type DealFlowCategoryDef = {
  key: DealFlowCategory;
  label: string;
  color: string;
};

// Order = display priority (first match colors the pin).
export const DF_CATEGORIES: DealFlowCategoryDef[] = [
  { key: "our_listing", label: "Our listings", color: "#ef4444" },
  { key: "shown", label: "Shown to a buyer", color: "#7c3aed" },
  { key: "market", label: "Market sale listings", color: "#d97706" },
  { key: "off_market", label: "Off-market buyer targets", color: "#0d9488" },
  { key: "sale_comp", label: "Recent top 12 sales", color: "#2563eb" },
];

// 12/11/2026 (Dan): a general sale-comps toggle alongside the curated set.
// Any property with a sale_comps row; slate like the All-layers comp layer.
export const DF_ALL_SALE_COMPS = { label: "All sale comps", color: "#334155" };

export const DF_CATEGORY_BY_KEY: Record<DealFlowCategory, DealFlowCategoryDef> = Object.fromEntries(
  DF_CATEGORIES.map((c) => [c.key, c])
) as Record<DealFlowCategory, DealFlowCategoryDef>;

export function dealFlowCategory(note: string | null | undefined, sendCount: number): DealFlowCategory {
  const n = String(note ?? "").toLowerCase();
  if (/^\s*(dan('|’)s|dan & jami|dan and jami|our)\b/.test(n)) return "our_listing";
  if (n.includes("sale comp") || /^\s*comp\b/.test(n)) return "sale_comp";
  if (n.includes("shown to a buyer") || sendCount > 0) return "shown";
  if (n.includes("off-market") || n.includes("off market")) return "off_market";
  return "market";
}

export type DealFlowSend = {
  code: string | null;
  requirement: string | null;
  buyer: string | null;
  sent_on: string | null;
  response: string | null;
};

export type DealFlowInfo = {
  category: DealFlowCategory;
  note: string | null;
  sends: DealFlowSend[];
};
