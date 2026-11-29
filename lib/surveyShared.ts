// Occupier search — survey candidates on a project (migration 042, 11/29/2026).
//
// Client-safe: constants and pure costing helpers only. Never import
// lib/supabase.ts (or anything that does) from here — the PR #17 lesson: a
// client component that pulls in the server client fails in the browser.
//
// Costing follows Client_Property_Survey_-_Search_and_Availability_Outreach_-_SOP.md,
// Section 3:
//   fs  (Full Service)                         → asking rent as listed
//   mg  (Modified Gross / Plus Utilities / IG) → asking rent + MG add-on
//   nnn / tbd                                  → asking rent + listed CAM, or the
//                                                opex placeholder when no CAM
//   est. annual all-in = all-in $/SF × available SF
// An agent-confirmed est_annual_cost always wins over the estimate.

export const SURVEY_STATUSES = [
  "candidate",
  "outreach_sent",
  "available",
  "not_available",
  "on_map",
  "removed",
] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];

export const SURVEY_STATUS_LABELS: Record<SurveyStatus, string> = {
  candidate: "Candidate",
  outreach_sent: "Outreach sent",
  available: "Available (confirmed)",
  not_available: "Not available",
  on_map: "On map",
  removed: "Removed",
};

export const RATE_BASES = ["fs", "mg", "nnn", "tbd"] as const;
export type RateBasis = (typeof RATE_BASES)[number];

export const RATE_BASIS_LABELS: Record<RateBasis, string> = {
  fs: "Full Service",
  mg: "Modified Gross",
  nnn: "NNN",
  tbd: "TBD",
};

/** Map the ways a rent basis gets written to the stored code. */
export function normalizeRateBasis(raw: unknown): RateBasis | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  if (["fs", "fullservice", "fullservicegross", "gross"].includes(s)) return "fs";
  if (["mg", "modifiedgross", "plusutilities", "plusutil", "industrialgross", "ig", "plusall", "plusjanitorial"].includes(s))
    return "mg";
  if (["nnn", "triplenet", "net", "singlenet", "sn", "nn", "doublenet"].includes(s)) return "nnn";
  if (["tbd", "negotiable", "withheld", "unknown", "callforrate"].includes(s)) return "tbd";
  return null;
}

export type SurveyAssumptions = {
  survey_budget_annual: number | null;
  survey_opex_placeholder: number;
  survey_mg_addon: number;
  survey_budget_tolerance_pct: number;
};

export const DEFAULT_ASSUMPTIONS: SurveyAssumptions = {
  survey_budget_annual: null,
  survey_opex_placeholder: 7,
  survey_mg_addon: 2,
  survey_budget_tolerance_pct: 15,
};

export type BudgetFit = "under" | "close" | "over" | null;

export type SurveyCost = {
  all_in_psf: number | null;
  est_annual_cost: number | null;
  /** "confirmed" = the agent's number; "estimate" = computed; null = not enough facts */
  cost_source: "confirmed" | "estimate" | null;
  /** which placeholder the estimate leaned on, if any */
  placeholder: "opex" | "mg_addon" | null;
  budget_fit: BudgetFit;
};

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function surveyCost(
  c: {
    available_sf?: number | string | null;
    asking_rate?: number | string | null;
    rate_basis?: string | null;
    listed_cam?: number | string | null;
    est_annual_cost?: number | string | null;
  },
  a: SurveyAssumptions = DEFAULT_ASSUMPTIONS
): SurveyCost {
  const sf = num(c.available_sf);
  const rate = num(c.asking_rate);
  const cam = num(c.listed_cam);
  const confirmed = num(c.est_annual_cost);
  const basis = (c.rate_basis ?? null) as RateBasis | null;

  let all_in_psf: number | null = null;
  let placeholder: SurveyCost["placeholder"] = null;
  if (rate !== null) {
    if (basis === "fs") all_in_psf = rate;
    else if (basis === "mg") {
      all_in_psf = rate + Number(a.survey_mg_addon);
      placeholder = "mg_addon";
    } else if (basis === "nnn" || basis === "tbd" || basis === null) {
      if (cam !== null) all_in_psf = rate + cam;
      else {
        all_in_psf = rate + Number(a.survey_opex_placeholder);
        placeholder = "opex";
      }
    }
  } else if (confirmed !== null && sf) {
    all_in_psf = confirmed / sf;
  }

  let est: number | null = null;
  let cost_source: SurveyCost["cost_source"] = null;
  if (confirmed !== null) {
    est = confirmed;
    cost_source = "confirmed";
    placeholder = null;
  } else if (all_in_psf !== null && sf !== null) {
    est = Math.round(all_in_psf * sf);
    cost_source = "estimate";
  }

  const budget = num(a.survey_budget_annual);
  let budget_fit: BudgetFit = null;
  if (budget && est !== null) {
    if (est <= budget) budget_fit = "under";
    else if (est <= budget * (1 + Number(a.survey_budget_tolerance_pct) / 100)) budget_fit = "close";
    else budget_fit = "over";
  }

  return {
    all_in_psf: all_in_psf === null ? null : Math.round(all_in_psf * 100) / 100,
    est_annual_cost: est,
    cost_source,
    placeholder,
    budget_fit,
  };
}

export const BUDGET_FIT_LABELS: Record<Exclude<BudgetFit, null>, string> = {
  under: "Under",
  close: "Close",
  over: "Over",
};
