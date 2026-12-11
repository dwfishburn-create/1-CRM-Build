// Requirement ↔ listing scoring — pure functions, no database access, so the
// rule can be read and tested in one place (11/14/2026, Phase 4).
//
// Dan's rule (11/10/2026, design doc §10.1):
//   score = share of the requirement's STATED criteria the listing meets.
//   A criterion the requirement leaves blank is not counted. A criterion the
//   listing doesn't state is UNKNOWN — not a miss — and is named in the report.
//   Strong match = 50% or better.
// So score = met / (met + missed), with unknowns listed separately.
//
// Guards on "strong" (confirmed by Dan 11/14/2026, with the acres gate and
// outside_markets added the same day — migration 038):
//   - strong needs at least 2 criteria actually known (met or missed) —
//     raised to 3 on 12/11/2026, see MIN_KNOWN_CRITERIA below;
//   - strong needs the asset class AND the market not to be a miss (an
//     Omaha-only buyer is not a strong match for a Lincoln listing just
//     because the property type fits — 2 known criteria, 1 met = 50%);
//   - a requirement that states acres needs acres KNOWN and MET — site size
//     is a dealbreaker for a pad/land user, so an unknown or missed acreage
//     stays a near miss (no task) until acres are on the listing;
//   - outside_markets = the party's market is outside Dan's four, so market
//     scores as a miss on any property inside them (it used to be blank and
//     never counted — the REQ-0002 Wildcat false positive).
// Requirements on hold are scored and shown as "paused", never strong
// (lesson b, 11/10). not_strong_reason says which guard held a match back.
//
// Investment Sales Matching (migration 044, 12/5/2026):
//   - retail_subtypes is scored against the property's retail_subtype, or,
//     when that's blank, what its property_type text says (strip, freestanding,
//     pad …); a plain "Retail" reads as unknown, not a miss;
//   - investment_profile (stabilized / value_add / redevelopment) is scored
//     against what the listing says: vacant or value-add tenancy → value_add,
//     leased with a cap rate or NOI → stabilized;
//   - a missed retail type blocks "strong" the way a missed property type does
//     (an anchored-center buyer isn't a strong match for a strip at 75%);
//   - an investor-only requirement is never a strong match on a VACANT
//     listing unless it asked for value_add or redevelopment (12/5: the
//     vacant 8404 N 30th box scored 100% for an income buyer).
//
// Match tuning (12/11/2026, Dan — the 12/7 run made 193 tasks and the 12/10
// run 16 on one Burger King, 3100 S Expressway CB):
//   - KNOCKOUTS: sale price (buy side only — a tenant's rent budget is still
//     scored, not pass/fail), tenancy (single-tenant NNN / multi-tenant /
//     owner-user …) and investment profile (value-add / stabilized) are
//     pass/fail. A miss on any of them = no match, whatever the score
//     (Tabani wants $40M+, Rental City wants owner-user, Drake wants value-add).
//     An UNKNOWN knockout criterion is still unknown, not a miss.
//   - MINIMUM KNOWN: strong needs at least MIN_KNOWN_CRITERIA (3) criteria
//     known — "100%" on 2 known criteria reads "weak match – requirement
//     incomplete" instead (was 2, 11/14).
//   - TASK THRESHOLD: a strong match only becomes a task at TASK_MIN_PCT
//     (75%) or better; 50–74% strong matches stay on the property's
//     "Who wants this?" and the requirement's "Possible matches" only.
//     See isTaskable(); tasks themselves are built in lib/requirementMatch.ts.

export type Side = "tenant" | "buyer" | "investor" | "developer";
export type Market = "omaha_metro" | "lincoln" | "greater_nebraska" | "cb_western_iowa";

export type MatchRequirement = {
  id: string;
  display_code: string | null;
  status: string;
  deal_type: string | null;
  property_type: string | null;
  sides: string[] | null;
  asset_classes: string[] | null;
  target_markets: string[] | null;
  /** migration 038 — wants markets outside Dan's four */
  outside_markets?: boolean | null;
  size_min: number | null;
  size_max: number | null;
  acres_min: number | null;
  acres_max: number | null;
  budget_min: number | null;
  budget_max: number | null;
  cap_rate_min: number | null;
  tenancy_types: string[] | null;
  credit_floor: string | null;
  min_term_years: number | null;
  exchange_1031: boolean | null;
  exchange_identify_by: string | null;
  exchange_close_by: string | null;
  /** migration 044 */
  retail_subtypes?: string[] | null;
  investment_profile?: string[] | null;
};

export type MatchProperty = {
  id: string;
  display_code: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  county: string | null;
  property_type: string | null;
  building_sf: number | null;
  land_acres: number | null;
  market_status: string | null;
  /** migration 044 — blank = read from property_type */
  retail_subtype?: string | null;
};

/** Latest listing observation (a listing_price_summary row), if any. */
export type MatchListing = {
  listing_type: string; // sale | lease | sublease | land
  status: string;
  asking_price: number | null;
  asking_rate: number | null;
  rate_basis: string | null;
  sf: number | null;
  cap_rate: number | null;
  noi: number | null;
  tenancy_type: string | null;
  tenant_credit: string | null;
  term_remaining_years: number | null;
  land_acres: number | null;
  last_observed_on?: string | null;
};

export type Criterion = { key: string; label: string; detail: string };

export type MatchResult = {
  requirement_id: string;
  property_id: string;
  /** buyer = lane 1 (sale/land listing vs buy-side), tenant = lane 2, off_market = no live listing */
  lane: "buyer" | "tenant" | "off_market";
  listing_type: string | null;
  score: number | null; // 0..1; null when nothing is known
  pct: number | null;
  met: Criterion[];
  missed: Criterion[];
  unknown: Criterion[];
  strong: boolean;
  paused: boolean;
  /** Why a 50%+ match isn't strong (null when strong or under 50%). */
  not_strong_reason: string | null;
  /** Knockout criteria that were missed (12/11/2026) — any entry = no match. */
  knockouts: string[];
  exchange_note: string | null;
};

const BUY_SIDES: Side[] = ["buyer", "investor", "developer"];

/** Strong needs at least this many criteria known (met or missed). Dan, 12/11/2026. */
export const MIN_KNOWN_CRITERIA = 3;
/** A strong match only becomes a task at this score or better. Dan, 12/11/2026. */
export const TASK_MIN_PCT = 75;
/** Pass/fail criteria: a miss on any of these = no match, whatever the score. */
export const KNOCKOUT_LABELS: Record<string, string> = {
  budget: "price",
  tenancy: "tenancy",
  profile: "investment profile",
};

/** A match worth a task: strong, on a live listing, 75%+. */
export function isTaskable(m: Pick<MatchResult, "strong" | "lane" | "pct">): boolean {
  return m.strong && m.lane !== "off_market" && (m.pct ?? 0) >= TASK_MIN_PCT;
}
const AVAILABLE = new Set(["active", "price_change", "relisted", "under_contract"]);

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

const CLASS_RULES: [string, RegExp][] = [
  ["land", /\b(land|pad|pads|lot|lots|acre|acres|acreage)\b/i],
  ["retail", /\b(retail|restaurant|qsr|c-?store|convenience|fuel|gas station|shopping|strip|bank|quick lube|drive[- ]?thru|coffee|store)\b/i],
  ["industrial", /\b(industrial|warehouse|distribution|manufacturing|logistics)\b/i],
  ["flex", /\b(flex|storage|showroom)\b/i],
  ["office", /\boffice\b/i],
  ["multifamily", /\b(multi-?family|apartment|apartments|mf)\b/i],
  ["hospitality", /\b(hotel|motel|hospitality)\b/i],
  ["mixed_use", /\bmixed[- ]?use\b/i],
  ["special_purpose", /\b(special purpose|church|school|daycare|car wash)\b/i],
];

/** Asset classes a free-text property type describes ("Industrial/Flex" → industrial, flex). */
const SUBTYPE_RULES: [string, RegExp][] = [
  ["anchored_center", /\b(anchored|power center|community center|grocery[- ]anchored|regional center)\b/i],
  ["unanchored_strip", /\b(strip|unanchored|multi-?tenant)\b/i],
  ["single_tenant_nnn", /\b(single[- ]tenant|stnl|nnn investment|net lease)\b/i],
  ["pad", /\b(pad|outlot|out-?parcel)\b/i],
  ["freestanding", /\b(free-?standing|freestanding)\b/i],
  ["mixed_use_retail", /\bmixed[- ]?use\b/i],
];

/** Retail subtype: the stored value, else read from the free-text property type. */
export function retailSubtypeOf(p: Pick<MatchProperty, "retail_subtype" | "property_type">): string | null {
  if (p.retail_subtype) return p.retail_subtype;
  const t = p.property_type ?? "";
  for (const [sub, re] of SUBTYPE_RULES) if (re.test(t)) return sub;
  return null;
}

/** Investment profile a listing shows: value_add, stabilized, or null (can't tell). */
export function investmentProfileOf(l: MatchListing | null): "value_add" | "stabilized" | null {
  if (!l) return null;
  if (l.tenancy_type === "vacant" || l.tenancy_type === "value_add") return "value_add";
  if (l.tenancy_type && l.tenancy_type !== "owner_user" && (l.cap_rate !== null || l.noi !== null)) return "stabilized";
  if (!l.tenancy_type && (l.cap_rate !== null || l.noi !== null)) return "stabilized";
  return null;
}

export function assetClassesOf(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const [cls, re] of CLASS_RULES) if (re.test(text)) out.push(cls);
  return out;
}

const OMAHA_COUNTIES = new Set(["douglas", "sarpy", "cass", "washington", "saunders"]);
const OMAHA_CITIES = new Set([
  "omaha", "bellevue", "papillion", "la vista", "ralston", "gretna", "elkhorn", "bennington",
  "millard", "boys town", "valley", "waterloo", "springfield", "blair", "plattsmouth",
  "louisville", "ashland", "wahoo", "offutt afb",
]);
const LINCOLN_CITIES = new Set(["lincoln", "waverly", "hickman", "bennet", "firth", "malcolm", "raymond"]);

/** Which of Dan's four markets a property is in; null = unknown, "out" = outside all four. */
export function marketOf(p: Pick<MatchProperty, "city" | "state" | "county">): Market | "out" | null {
  const state = (p.state ?? "").trim().toUpperCase();
  const city = (p.city ?? "").trim().toLowerCase();
  const county = (p.county ?? "").trim().toLowerCase().replace(/\s+county$/, "");
  if (state === "IA" || state === "IOWA") return "cb_western_iowa";
  if (state && state !== "NE" && state !== "NEBRASKA") return "out";
  if (county === "lancaster" || LINCOLN_CITIES.has(city)) return "lincoln";
  if (OMAHA_COUNTIES.has(county) || OMAHA_CITIES.has(city)) return "omaha_metro";
  if (city || county) return "greater_nebraska";
  return null;
}

/** The requirement's sides; falls back to reading deal_type when none are set. */
export function sidesOf(r: Pick<MatchRequirement, "sides" | "deal_type">): Side[] {
  if (r.sides && r.sides.length) return r.sides as Side[];
  const d = (r.deal_type ?? "").toLowerCase();
  const out: Side[] = [];
  if (/lease|sublease|rent/.test(d)) out.push("tenant");
  if (/buy|purchase|acqui|1031/.test(d)) out.push("buyer");
  if (/develop|build/.test(d)) out.push("developer");
  return out;
}

const CREDIT_RANK: Record<string, number> = { investment_grade: 4, national: 3, regional: 2, local: 1 };

const fmtNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtMoney = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
function rangeText(min: number | null, max: number | null, f: (n: number) => string): string {
  if (min !== null && max !== null) return min === max ? f(min) : `${f(min)}–${f(max)}`;
  if (min !== null) return `${f(min)}+`;
  if (max !== null) return `up to ${f(max)}`;
  return "";
}
function inRange(v: number, min: number | null, max: number | null) {
  return (min === null || v >= min) && (max === null || v <= max);
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T12:00:00Z`) - Date.parse(`${fromIso}T12:00:00Z`)) / 86400000);
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/**
 * Score one requirement against one property (+ its latest listing, if any).
 * Returns null when the two can't be matched at all: the requirement is dead
 * or fulfilled, or the listing is for the other side of the deal (a lease
 * listing vs. a buyer, a sale listing vs. a tenant).
 */
export function scoreMatch(
  req: MatchRequirement,
  prop: MatchProperty,
  listing: MatchListing | null,
  today: string = new Date().toISOString().slice(0, 10)
): MatchResult | null {
  if (req.status !== "active" && req.status !== "on_hold") return null;

  const sides = sidesOf(req);
  const live = listing && AVAILABLE.has(listing.status) ? listing : null;
  const lt = live?.listing_type ?? null;

  let lane: MatchResult["lane"];
  if (lt === "sale" || lt === "land") {
    if (sides.length && !sides.some((s) => BUY_SIDES.includes(s))) return null;
    lane = "buyer";
  } else if (lt === "lease" || lt === "sublease") {
    if (sides.length && !sides.includes("tenant")) return null;
    lane = "tenant";
  } else {
    lane = "off_market";
  }
  const buySide = lane === "buyer" || (lane === "off_market" && sides.some((s) => BUY_SIDES.includes(s)));

  const met: Criterion[] = [];
  const missed: Criterion[] = [];
  const unknown: Criterion[] = [];
  const put = (ok: boolean | null, c: Criterion) => (ok === null ? unknown : ok ? met : missed).push(c);

  // 1. Asset class
  const wantClasses = req.asset_classes?.length ? req.asset_classes : assetClassesOf(req.property_type);
  if (wantClasses.length) {
    const have = assetClassesOf(prop.property_type);
    if (lt === "land" && !have.includes("land")) have.push("land");
    const label = "Property type";
    if (!have.length) put(null, { key: "asset_class", label, detail: `wants ${wantClasses.join("/")}; property type not recorded` });
    else {
      const ok = have.some((c) => wantClasses.includes(c));
      put(ok, { key: "asset_class", label, detail: `wants ${wantClasses.join("/")}; is ${prop.property_type}` });
    }
  }

  // 2. Market (target_markets and/or outside_markets)
  const wantMarkets = req.target_markets ?? [];
  const wantsOutside = !!req.outside_markets;
  if (wantMarkets.length || wantsOutside) {
    const m = marketOf(prop);
    const label = "Market";
    const wantText = [...wantMarkets, ...(wantsOutside ? ["outside Dan's markets"] : [])].join(", ");
    if (m === null) put(null, { key: "market", label, detail: `wants ${wantText}; city not recorded` });
    else {
      const where = [prop.city, prop.state].filter(Boolean).join(", ");
      const ok = m === "out" ? wantsOutside : wantMarkets.includes(m);
      put(ok, { key: "market", label, detail: `wants ${wantText}; in ${where || m}` });
    }
  }

  // 3. Building size (not judged on a land listing)
  if (req.size_min !== null || req.size_max !== null) {
    const want = rangeText(req.size_min, req.size_max, (n) => `${fmtNum(n)} SF`);
    const label = "Building size";
    const sf = live?.sf ?? prop.building_sf;
    if (lt === "land") put(null, { key: "size", label, detail: `wants ${want}; land listing` });
    else if (sf === null || sf === undefined) put(null, { key: "size", label, detail: `wants ${want}; SF not stated` });
    else put(inRange(sf, req.size_min, req.size_max), { key: "size", label, detail: `wants ${want}; ${fmtNum(sf)} SF` });
  }

  // 4. Land size
  if (req.acres_min !== null || req.acres_max !== null) {
    const want = rangeText(req.acres_min, req.acres_max, (n) => `${fmtNum(n)} ac`);
    const label = "Land size";
    const ac = live?.land_acres ?? prop.land_acres;
    if (ac === null || ac === undefined) put(null, { key: "acres", label, detail: `wants ${want}; acres not stated` });
    else put(inRange(ac, req.acres_min, req.acres_max), { key: "acres", label, detail: `wants ${want}; ${fmtNum(ac)} ac` });
  }

  // 5. Price / rent budget
  if (req.budget_min !== null || req.budget_max !== null) {
    const want = rangeText(req.budget_min, req.budget_max, fmtMoney);
    if (lane === "tenant") {
      const label = "Rent budget";
      const rate = live?.asking_rate ?? null;
      const sf = live?.sf ?? prop.building_sf;
      if (rate === null || !sf) put(null, { key: "budget", label, detail: `wants ${want}/yr; asking rent not stated` });
      else {
        const annual = /mo/i.test(live?.rate_basis ?? "") ? rate * 12 : rate * sf;
        put(inRange(annual, req.budget_min, req.budget_max), {
          key: "budget",
          label,
          detail: `wants ${want}/yr; ~${fmtMoney(annual)}/yr asking`,
        });
      }
    } else {
      const label = "Price";
      const price = live?.asking_price ?? null;
      if (price === null) put(null, { key: "budget", label, detail: `wants ${want}; ${lane === "off_market" ? "not listed" : "price not stated"}` });
      else put(inRange(price, req.budget_min, req.budget_max), { key: "budget", label, detail: `wants ${want}; asking ${fmtMoney(price)}` });
    }
  }

  // 6–9. Investment criteria — only judged on the buy side.
  if (buySide) {
    if (req.cap_rate_min !== null) {
      const label = "Cap rate";
      let cap = live?.cap_rate ?? null;
      if (cap === null && live?.noi && live?.asking_price) cap = Math.round((live.noi / live.asking_price) * 10000) / 100;
      if (cap === null) put(null, { key: "cap_rate", label, detail: `wants ${req.cap_rate_min}%+; cap rate not stated` });
      else put(cap >= req.cap_rate_min, { key: "cap_rate", label, detail: `wants ${req.cap_rate_min}%+; ${cap}%` });
    }
    if (req.tenancy_types?.length) {
      const label = "Tenancy";
      const t = live?.tenancy_type ?? null;
      if (!t) put(null, { key: "tenancy", label, detail: `wants ${req.tenancy_types.join("/")}; not stated` });
      else put(req.tenancy_types.includes(t), { key: "tenancy", label, detail: `wants ${req.tenancy_types.join("/")}; ${t}` });
    }
    if (req.credit_floor) {
      const label = "Tenant credit";
      const c = live?.tenant_credit ?? null;
      if (!c) put(null, { key: "credit", label, detail: `wants ${req.credit_floor} or better; not stated` });
      else put((CREDIT_RANK[c] ?? 0) >= (CREDIT_RANK[req.credit_floor] ?? 0), { key: "credit", label, detail: `wants ${req.credit_floor} or better; ${c}` });
    }
    if (req.retail_subtypes?.length) {
      const label = "Retail type";
      const sub = retailSubtypeOf(prop);
      if (!sub) put(null, { key: "retail_subtype", label, detail: `wants ${req.retail_subtypes.join("/")}; type not recorded` });
      else put(req.retail_subtypes.includes(sub), { key: "retail_subtype", label, detail: `wants ${req.retail_subtypes.join("/")}; ${sub}` });
    }
    if (req.investment_profile?.length) {
      const label = "Investment profile";
      const prof = investmentProfileOf(live);
      if (!prof) put(null, { key: "profile", label, detail: `wants ${req.investment_profile.join("/")}; can't tell from the listing` });
      else
        put(
          req.investment_profile.includes(prof) || (prof === "value_add" && req.investment_profile.includes("redevelopment")),
          { key: "profile", label, detail: `wants ${req.investment_profile.join("/")}; reads as ${prof}` }
        );
    }
    if (req.min_term_years !== null) {
      const label = "Lease term left";
      const y = live?.term_remaining_years ?? null;
      if (y === null) put(null, { key: "term", label, detail: `wants ${req.min_term_years}+ yrs; not stated` });
      else put(y >= req.min_term_years, { key: "term", label, detail: `wants ${req.min_term_years}+ yrs; ${y} yrs` });
    }
  }

  const known = met.length + missed.length;
  const score = known ? met.length / known : null;
  const paused = req.status === "on_hold";
  const wantsAcres = req.acres_min !== null || req.acres_max !== null;
  // Price is a knockout on the buy side only: a tenant's rent budget stays a
  // scored criterion (rents flex with concessions; 4930 L St / Nebraska Table).
  const knockouts = missed
    .filter((c) => c.key in KNOCKOUT_LABELS && !(c.key === "budget" && lane === "tenant"))
    .map((c) => KNOCKOUT_LABELS[c.key]);
  let not_strong_reason: string | null = null;
  if (score !== null && score >= 0.5 && !paused) {
    if (missed.some((c) => c.key === "asset_class")) not_strong_reason = "property type missed";
    else if (missed.some((c) => c.key === "market")) not_strong_reason = "market missed";
    else if (knockouts.length) not_strong_reason = `knockout: ${knockouts.join(", ")}`;
    else if (missed.some((c) => c.key === "retail_subtype")) not_strong_reason = "retail type missed";
    else if (wantsAcres && missed.some((c) => c.key === "acres")) not_strong_reason = "land size missed";
    else if (wantsAcres && unknown.some((c) => c.key === "acres")) not_strong_reason = "acres unknown";
    else if (known < MIN_KNOWN_CRITERIA) not_strong_reason = "weak match – requirement incomplete";
    else if (
      sides.includes("investor") &&
      !sides.some((x) => x === "buyer" || x === "developer") &&
      live?.tenancy_type === "vacant" &&
      !(req.investment_profile ?? []).some((x) => x === "value_add" || x === "redevelopment")
    )
      not_strong_reason = "vacant — investor wants income";
  }
  const strong = !paused && score !== null && score >= 0.5 && not_strong_reason === null;

  let exchange_note: string | null = null;
  if (req.exchange_1031) {
    const parts: string[] = [];
    if (req.exchange_identify_by) parts.push(`identify by ${req.exchange_identify_by} (${daysBetween(today, req.exchange_identify_by)} days)`);
    if (req.exchange_close_by) parts.push(`close by ${req.exchange_close_by} (${daysBetween(today, req.exchange_close_by)} days)`);
    exchange_note = `1031 buyer${parts.length ? ": " + parts.join(", ") : ""}`;
  }

  return {
    requirement_id: req.id,
    property_id: prop.id,
    lane,
    listing_type: lt,
    score,
    pct: score === null ? null : Math.round(score * 100),
    met,
    missed,
    unknown,
    strong,
    paused,
    not_strong_reason,
    knockouts,
    exchange_note,
  };
}

/** Strong first, then by score, then most criteria known. */
export function compareMatches(a: MatchResult, b: MatchResult): number {
  if (a.strong !== b.strong) return a.strong ? -1 : 1;
  if (a.paused !== b.paused) return a.paused ? 1 : -1;
  const sa = a.score ?? -1;
  const sb = b.score ?? -1;
  if (sa !== sb) return sb - sa;
  return b.met.length + b.missed.length - (a.met.length + a.missed.length);
}
