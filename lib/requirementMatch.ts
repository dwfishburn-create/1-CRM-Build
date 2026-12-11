import { createHash } from "crypto";
import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { todayCentral } from "./centralDate";
import { sendIndex, sendLabel, type SendStatus } from "./matchSends";
import {
  compareMatches,
  isTaskable,
  TASK_MIN_PCT,
  sidesOf,
  scoreMatch,
  type MatchListing,
  type MatchProperty,
  type MatchRequirement,
  type MatchResult,
} from "./requirementMatchCore";

// Requirement ↔ property matching — the database side (11/14/2026, Phase 4 of
// Retail Listing Intake & Matching). The scoring rule itself is in
// lib/requirementMatchCore.ts. Used by:
//   - the property page "Who wants this?" section (matchesForProperty)
//   - the requirement page "Possible matches" (matchesForRequirement)
//   - GET/POST /api/agent/requirement-matches and through it the connector's
//     find_requirement_matches tool, which the Listing Intake Sweep calls.

export const MATCH_TASK_CATEGORY = "listing_match";

const REQ_COLUMNS =
  "id, display_code, status, deal_type, property_type, sides, asset_classes, target_markets, outside_markets, size_min, size_max, " +
  "acres_min, acres_max, budget_min, budget_max, cap_rate_min, tenancy_types, credit_floor, min_term_years, " +
  "exchange_1031, exchange_identify_by, exchange_close_by, retail_subtypes, investment_profile, priority, details";

const PROP_COLUMNS =
  "id, display_code, address, suite_number, city, state, county, property_type, building_sf, land_acres, market_status, " +
  "retail_subtype, sale_watch";

const LISTING_COLUMNS =
  "property_id, listing_type, status, asking_price, asking_rate, rate_basis, sf, cap_rate, noi, tenancy_type, " +
  "tenant_credit, term_remaining_years, land_acres, last_observed_on, is_dan_listing, is_cbre";

export type ReqRow = MatchRequirement & { priority: string | null; details: string | null };
export type PropRow = MatchProperty & { suite_number: string | null; sale_watch?: string | null };

/** Migration 044: an investor-only requirement (no owner-user or developer side). */
function investorOnly(r: Pick<ReqRow, "sides" | "deal_type">): boolean {
  const s = sidesOf(r);
  return s.includes("investor") && !s.some((x) => x === "buyer" || x === "developer" || x === "tenant");
}

/** Already sent? (migration 044) — "Sent 9/30 — no response". */
export type SentInfo = (SendStatus & { label: string }) | null;
type ListingRow = MatchListing & { property_id: string; is_dan_listing: boolean; is_cbre: boolean };

export type Party = { contact_id: string | null; entity_id: string | null; name: string };

export type RequirementMatch = MatchResult & {
  sent: SentInfo;
  requirement: Pick<ReqRow, "id" | "display_code" | "status" | "deal_type" | "property_type" | "priority">;
  parties: Party[];
  label: string;
};

export type PropertyMatch = MatchResult & {
  sent: SentInfo;
  property: PropRow;
  listing: (MatchListing & { is_dan_listing: boolean; is_cbre: boolean }) | null;
};

function one<T>(x: T | T[] | null | undefined): T | null {
  return Array.isArray(x) ? (x[0] ?? null) : (x ?? null);
}

async function partiesFor(reqIds: string[]): Promise<Map<string, Party[]>> {
  const out = new Map<string, Party[]>();
  if (!reqIds.length) return out;
  const { data, error } = await supabase
    .from("requirement_parties")
    .select(
      "requirement_id, contact_id, entity_id, contact:contacts!contact_id(first_name, last_name), entity:entities!entity_id(name, trade_name)"
    )
    .in("requirement_id", reqIds)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const c = one(row.contact as unknown as { first_name: string | null; last_name: string | null } | null);
    const e = one(row.entity as unknown as { name: string; trade_name: string | null } | null);
    const name = e ? e.trade_name || e.name : [c?.first_name, c?.last_name].filter(Boolean).join(" ");
    const list = out.get(row.requirement_id) ?? [];
    list.push({ contact_id: row.contact_id, entity_id: row.entity_id, name: name || "(unnamed)" });
    out.set(row.requirement_id, list);
  }
  return out;
}

function labelFor(r: Pick<ReqRow, "display_code" | "deal_type" | "property_type">, parties: Party[]): string {
  const who = parties.find((p) => p.entity_id)?.name ?? parties[0]?.name;
  const what = [r.deal_type, r.property_type].filter(Boolean).join(", ");
  return [r.display_code, who || what].filter(Boolean).join(" — ");
}

/** Best result for one requirement across a property's listing rows (or none). */
function bestFor(req: ReqRow, prop: PropRow, listings: ListingRow[], today: string): MatchResult | null {
  // A property with a live listing is scored only as that listing (a sale
  // listing is not an "off-market fit" for a tenant); no live listing → off-market.
  const AVAILABLE = ["active", "price_change", "relisted", "under_contract"];
  const live = listings.filter((l) => AVAILABLE.includes(l.status));
  const candidates: (ListingRow | null)[] = live.length ? live : [null];
  let best: MatchResult | null = null;
  for (const l of candidates) {
    const r = scoreMatch(req, prop, l, today);
    if (r && (!best || compareMatches(r, best) < 0)) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Property → requirements ("Who wants this?")
// ---------------------------------------------------------------------------

export async function matchesForProperty(propertyId: string): Promise<{
  property: PropRow;
  listings: ListingRow[];
  matches: RequirementMatch[];
  owners: { id: string; name: string; do_not_solicit: boolean; represented_by: string | null }[];
}> {
  const [propRes, listRes, reqRes, ownerRes] = await Promise.all([
    supabase.from("properties").select(PROP_COLUMNS).eq("id", propertyId).maybeSingle(),
    supabase.from("listing_price_summary").select(LISTING_COLUMNS).eq("property_id", propertyId),
    supabase.from("requirements").select(REQ_COLUMNS).in("status", ["active", "on_hold"]),
    supabase
      .from("property_owner")
      .select("entity:entities!entity_id(id, name, do_not_solicit, represented_by)")
      .eq("property_id", propertyId)
      .eq("is_current", true),
  ]);
  for (const r of [propRes, listRes, reqRes, ownerRes]) if (r.error) throw new Error(r.error.message);
  const property = propRes.data as unknown as PropRow | null;
  if (!property) throw new Error("Property not found.");
  const listings = (listRes.data ?? []) as unknown as ListingRow[];
  const reqs = (reqRes.data ?? []) as unknown as ReqRow[];
  const parties = await partiesFor(reqs.map((r) => r.id));
  const sends = await sendIndex({ propertyIds: [propertyId] });
  const today = todayCentral();

  const matches: RequirementMatch[] = [];
  for (const req of reqs) {
    const m = bestFor(req, property, listings, today);
    if (!m || m.score === null || m.met.length === 0) continue;
    const ps = parties.get(req.id) ?? [];
    const sent = sends.get(`${req.id}|${propertyId}`);
    matches.push({
      ...m,
      sent: sent ? { ...sent, label: sendLabel(sent) } : null,
      requirement: {
        id: req.id,
        display_code: req.display_code,
        status: req.status,
        deal_type: req.deal_type,
        property_type: req.property_type,
        priority: req.priority,
      },
      parties: ps,
      label: labelFor(req, ps),
    });
  }
  matches.sort(compareMatches);

  const owners = (ownerRes.data ?? [])
    .map((o) => one(o.entity as unknown as { id: string; name: string; do_not_solicit: boolean; represented_by: string | null } | null))
    .filter((e): e is NonNullable<typeof e> => !!e);

  return { property, listings, matches, owners };
}

// ---------------------------------------------------------------------------
// Requirement → properties
// ---------------------------------------------------------------------------

async function allProperties(): Promise<PropRow[]> {
  const out: PropRow[] = [];
  const page = 1000;
  for (let from = 0; from < 20000; from += page) {
    const { data, error } = await supabase
      .from("properties")
      .select(PROP_COLUMNS)
      .is("parent_property_id", null)
      .order("id")
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as PropRow[]));
    if (!data || data.length < page) break;
  }
  return out;
}

/**
 * Score every listed property (anything with listing history, or marked
 * on-market) and, when includeOffMarket, every other property too — returning
 * only the strong off-market fits, capped at offMarketLimit.
 */
export async function matchesForRequirement(
  requirementId: string,
  opts: { includeOffMarket?: boolean; offMarketLimit?: number } = {}
): Promise<{ requirement: ReqRow; listed: PropertyMatch[]; off_market: PropertyMatch[]; off_market_total: number }> {
  const { data: reqData, error: reqErr } = await supabase
    .from("requirements")
    .select(REQ_COLUMNS)
    .eq("id", requirementId)
    .maybeSingle();
  if (reqErr) throw new Error(reqErr.message);
  const requirement = reqData as unknown as ReqRow | null;
  if (!requirement) throw new Error("Requirement not found.");

  const { data: lData, error: lErr } = await supabase.from("listing_price_summary").select(LISTING_COLUMNS);
  if (lErr) throw new Error(lErr.message);
  const listingsByProp = new Map<string, ListingRow[]>();
  for (const l of (lData ?? []) as unknown as ListingRow[]) {
    const arr = listingsByProp.get(l.property_id) ?? [];
    arr.push(l);
    listingsByProp.set(l.property_id, arr);
  }

  let props: PropRow[];
  if (opts.includeOffMarket && investorOnly(requirement)) {
    const ids = [...listingsByProp.keys()];
    const [a, b] = await Promise.all([
      ids.length ? supabase.from("properties").select(PROP_COLUMNS).in("id", ids) : Promise.resolve({ data: [], error: null }),
      supabase.from("properties").select(PROP_COLUMNS).not("sale_watch", "is", null).limit(2000),
    ]);
    if (a.error) throw new Error(a.error.message);
    if (b.error) throw new Error(b.error.message);
    const seen = new Map<string, PropRow>();
    for (const p of [...((a.data ?? []) as unknown as PropRow[]), ...((b.data ?? []) as unknown as PropRow[])]) seen.set(p.id, p);
    props = [...seen.values()];
  } else if (opts.includeOffMarket) {
    props = await allProperties();
  } else {
    const ids = [...listingsByProp.keys()];
    const [a, b] = await Promise.all([
      ids.length ? supabase.from("properties").select(PROP_COLUMNS).in("id", ids) : Promise.resolve({ data: [], error: null }),
      supabase.from("properties").select(PROP_COLUMNS).eq("market_status", "on_market").is("parent_property_id", null).limit(1000),
    ]);
    if (a.error) throw new Error(a.error.message);
    if (b.error) throw new Error(b.error.message);
    const seen = new Map<string, PropRow>();
    for (const p of [...((a.data ?? []) as unknown as PropRow[]), ...((b.data ?? []) as unknown as PropRow[])]) seen.set(p.id, p);
    props = [...seen.values()];
  }

  const today = todayCentral();
  const sends = await sendIndex({ requirementIds: [requirement.id] });
  const invOnly = investorOnly(requirement);
  const listed: PropertyMatch[] = [];
  const off: PropertyMatch[] = [];
  for (const p of props) {
    const ls = listingsByProp.get(p.id) ?? [];
    const m = bestFor(requirement, p, ls, today);
    if (!m || m.score === null || m.met.length === 0) continue;
    // Investor-only buyers (migration 044, design G5): an "off-market fit" is
    // only a watch-list property — not every retail record or the tenant-rep
    // survey spaces marked on_market with no sale listing.
    if (invOnly && m.lane === "off_market" && !p.sale_watch) continue;
    const isListed = m.lane !== "off_market" || p.market_status === "on_market";
    const used = ls.find((l) => l.listing_type === m.listing_type) ?? null;
    const sent = sends.get(`${requirement.id}|${p.id}`);
    const row: PropertyMatch = {
      ...m,
      sent: sent ? { ...sent, label: sendLabel(sent) } : null,
      property: p,
      listing: used
        ? { ...used, is_dan_listing: used.is_dan_listing, is_cbre: used.is_cbre }
        : null,
    };
    if (isListed) listed.push(row);
    else if (m.strong) off.push(row);
  }
  listed.sort(compareMatches);
  off.sort(compareMatches);
  const limit = opts.offMarketLimit ?? 25;
  return { requirement, listed, off_market: off.slice(0, limit), off_market_total: off.length };
}

// ---------------------------------------------------------------------------
// Tasks for strong matches (the sweep's output, design doc §8)
// Reworked 12/11/2026 (listing-match tuning, migration 051):
//   - only matches that pass isTaskable() count: strong (knockouts + 3 known
//     criteria) AND 75%+ AND on a live listing;
//   - ONE rolled-up task per listing ("3100 S Expressway — 7 buyer matches"),
//     buyers and scores in the description; new pairs are appended to the
//     listing's open match task instead of opening another one;
//   - tasks only on DAN'S OWN listings (pitch tasks). Matches on outside
//     listings are returned as "report" for the sweep's daily report and stay
//     on the property's "Who wants this?" — no task;
//   - no repeat alerts: listing_match_alerts remembers each pair; a pair is
//     re-alerted only when the asking price/rent or the requirement's
//     matching criteria change.
// ---------------------------------------------------------------------------

export type MatchTaskResult = {
  requirement: string;
  requirement_id: string;
  pct: number | null;
  /** tasked = added to the listing's match task; report = outside listing, for the sweep report; skipped = not alerted */
  action: "tasked" | "report" | "skipped";
  reason?: string;
};

export type ListingMatchTask = { id: string; display_code: string; action: "created" | "updated" } | null;

/** Signature of the requirement's matching criteria — a change re-alerts its pairs. */
function criteriaSig(r: ReqRow): string {
  const pick = {
    deal_type: r.deal_type, property_type: r.property_type, sides: r.sides, asset_classes: r.asset_classes,
    target_markets: r.target_markets, outside_markets: r.outside_markets ?? null, size_min: r.size_min,
    size_max: r.size_max, acres_min: r.acres_min, acres_max: r.acres_max, budget_min: r.budget_min,
    budget_max: r.budget_max, cap_rate_min: r.cap_rate_min, tenancy_types: r.tenancy_types,
    credit_floor: r.credit_floor, min_term_years: r.min_term_years, retail_subtypes: r.retail_subtypes ?? null,
    investment_profile: r.investment_profile ?? null,
  };
  return createHash("sha1").update(JSON.stringify(pick)).digest("hex").slice(0, 16);
}

function priceSig(l: ListingRow | null | undefined): string {
  if (!l) return "";
  return [l.asking_price ?? "", l.asking_rate ?? "", l.rate_basis ?? ""].join("|");
}

function matchLine(m: RequirementMatch): string {
  const known = m.met.length + m.missed.length;
  const parts = [
    ...m.met.map((c) => `✓ ${c.label}`),
    ...m.missed.map((c) => `✗ ${c.label}: ${c.detail}`),
    ...(m.unknown.length ? [`? ${m.unknown.map((c) => c.label).join(", ")}`] : []),
  ];
  const sent = m.exchange_note ? ` · ${m.exchange_note}` : "";
  return `• ${m.label} — ${m.pct}% (${m.met.length} of ${known} known)${sent}\n    ${parts.join(" · ")}`;
}

export async function createMatchTasks(propertyId: string, opts: { dryRun?: boolean } = {}): Promise<{
  property: PropRow;
  results: MatchTaskResult[];
  task: ListingMatchTask;
  matches: RequirementMatch[];
}> {
  const { property, listings, matches } = await matchesForProperty(propertyId);
  const results: MatchTaskResult[] = [];
  const today = todayCentral();
  const where = [property.address, property.city].filter(Boolean).join(", ");

  const { data: reqData, error: reqErr } = await supabase
    .from("requirements")
    .select(REQ_COLUMNS)
    .in("id", matches.map((m) => m.requirement_id).length ? matches.map((m) => m.requirement_id) : ["00000000-0000-0000-0000-000000000000"]);
  if (reqErr) throw new Error(reqErr.message);
  const reqById = new Map(((reqData ?? []) as unknown as ReqRow[]).map((r) => [r.id, r]));

  const { data: alertData, error: alertErr } = await supabase
    .from("listing_match_alerts")
    .select("id, requirement_id, price_sig, criteria_sig, task_id")
    .eq("property_id", propertyId);
  if (alertErr) throw new Error(alertErr.message);
  const alerts = new Map((alertData ?? []).map((a) => [a.requirement_id as string, a]));

  // Pre-12/11 per-pair tasks still count as "already alerted" for their pair.
  const { data: oldTasks, error: oldErr } = await supabase
    .from("tasks")
    .select("id, display_code, status, updated_at, requirement_id")
    .eq("category", MATCH_TASK_CATEGORY)
    .eq("property_id", propertyId);
  if (oldErr) throw new Error(oldErr.message);

  const AVAILABLE = ["active", "price_change", "relisted", "under_contract"];
  const isDanListing = listings.some((l) => l.is_dan_listing && AVAILABLE.includes(l.status));

  const fresh: { m: RequirementMatch; listing: ListingRow | null; price: string; crit: string; existingId: string | null }[] = [];
  for (const m of matches) {
    if (!isTaskable(m)) {
      if (m.strong && m.lane !== "off_market") {
        results.push({ requirement: m.label, requirement_id: m.requirement_id, pct: m.pct, action: "skipped", reason: `below ${TASK_MIN_PCT}% — on Who wants this? only` });
      }
      continue;
    }
    if (m.sent) {
      results.push({ requirement: m.label, requirement_id: m.requirement_id, pct: m.pct, action: "skipped", reason: `already sent (${m.sent.label})` });
      continue;
    }
    const listing = listings.find((l) => l.listing_type === m.listing_type && AVAILABLE.includes(l.status)) ?? null;
    const req = reqById.get(m.requirement_id);
    const price = priceSig(listing);
    const crit = req ? criteriaSig(req) : "";
    const prior = alerts.get(m.requirement_id);
    if (prior && prior.price_sig === price && prior.criteria_sig === crit) {
      results.push({ requirement: m.label, requirement_id: m.requirement_id, pct: m.pct, action: "skipped", reason: "already alerted — price and requirement unchanged" });
      continue;
    }
    if (!prior) {
      const observed = listing?.last_observed_on ?? null;
      const old = (oldTasks ?? []).find(
        (t) => t.requirement_id === m.requirement_id && (t.status === "open" || (observed && t.updated_at.slice(0, 10) >= observed))
      );
      if (old) {
        results.push({ requirement: m.label, requirement_id: m.requirement_id, pct: m.pct, action: "skipped", reason: `already alerted (${old.display_code})` });
        continue;
      }
    }
    fresh.push({ m, listing, price, crit, existingId: prior?.id ?? null });
  }

  const outcome: MatchTaskResult["action"] = isDanListing ? "tasked" : "report";
  for (const f of fresh) {
    results.push({
      requirement: f.m.label,
      requirement_id: f.m.requirement_id,
      pct: f.m.pct,
      action: opts.dryRun ? "skipped" : outcome,
      reason: opts.dryRun ? `dry run — would be ${outcome}` : isDanListing ? undefined : "outside listing — sweep report only, no task",
    });
  }
  if (opts.dryRun || !fresh.length) return { property, results, task: null, matches };

  // Dan's listing → one rolled-up pitch task (append to the open one if any).
  let task: ListingMatchTask = null;
  if (isDanListing) {
    const lanes = new Set(fresh.map((f) => f.m.lane));
    const noun = lanes.size > 1 ? "matches" : lanes.has("tenant") ? "tenant matches" : "buyer matches";
    const open = (oldTasks ?? []).find((t) => t.status === "open" && !t.requirement_id);
    const newLines = fresh.map((f) => matchLine(f.m));
    if (open) {
      const { data: cur, error: curErr } = await supabase.from("tasks").select("description").eq("id", open.id).single();
      if (curErr) throw new Error(curErr.message);
      const desc = `${cur.description ?? ""}\n\nAdded ${today}:\n${newLines.join("\n")}`;
      const count = (desc.match(/^• /gm) ?? []).length;
      const { error: upErr } = await supabase
        .from("tasks")
        .update({ description: desc, title: `${where} — ${count} ${noun} (your listing)`, due_date: today })
        .eq("id", open.id);
      if (upErr) throw new Error(upErr.message);
      task = { id: open.id, display_code: open.display_code, action: "updated" };
    } else {
      const display_code = await nextDisplayCode("tasks", "TASK");
      const desc = [
        `This is one of Dan's listings — pitch it. ${fresh.length} requirement${fresh.length === 1 ? "" : "s"} at ${TASK_MIN_PCT}%+ after knockouts:`,
        ...newLines,
      ].join("\n");
      const { data: t, error: insErr } = await supabase
        .from("tasks")
        .insert({
          display_code,
          title: `${where} — ${fresh.length} ${noun} (your listing)`,
          description: desc,
          due_date: today,
          status: "open",
          category: MATCH_TASK_CATEGORY,
          requirement_id: null,
          property_id: propertyId,
        })
        .select("id, display_code")
        .single();
      if (insErr) throw new Error(insErr.message);
      task = { id: t.id, display_code: t.display_code, action: "created" };
    }
  }

  // Remember every alerted pair (tasked or reported) so it isn't repeated.
  const now = new Date().toISOString();
  const rows = fresh.map((f) => ({
    requirement_id: f.m.requirement_id,
    property_id: propertyId,
    listing_type: f.m.listing_type,
    pct: f.m.pct,
    price_sig: f.price,
    criteria_sig: f.crit,
    task_id: task?.id ?? null,
    last_alerted_at: now,
  }));
  const { error: lErr } = await supabase.from("listing_match_alerts").upsert(rows, { onConflict: "requirement_id,property_id" });
  if (lErr) throw new Error(lErr.message);

  return { property, results, task, matches };
}
