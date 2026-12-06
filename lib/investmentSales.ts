import { supabase } from "./supabase";
import { todayCentral, daysBetween } from "./centralDate";
import { investorRoster, type RosterRecord } from "./investorRoster";
import { listSaleWatch } from "./saleWatch";
import { listSends } from "./matchSends";
import { matchesForRequirement, type PropertyMatch } from "./requirementMatch";

// /investment-sales page data (migration 044, 12/5/2026 — Investment Sales
// Matching, design §3.5): Buyers (investor requirements), Sellers (Dan's
// active CS listings + the seller watch list), Matches (strong and not yet
// sent → sent and waiting → responses). Dan-only — never in the RTD.

export type ListingCard = {
  project_id: string;
  project_code: string;
  probability_pct: number | null;
  property_id: string | null;
  property_code: string | null;
  address: string | null;
  city: string | null;
  asking_price: number | null;
  cap_rate: number | null;
  noi: number | null;
  tenancy_type: string | null;
  missing: string[];
};

export type MatchCard = PropertyMatch & { requirement_code: string | null; requirement_id: string; party: string };

export type SendCard = {
  id: string;
  display_code: string | null;
  requirement_id: string;
  requirement_code: string | null;
  property_id: string | null;
  what: string;
  who: string;
  sent_on: string;
  sent_by: string;
  response: string;
  response_on: string | null;
  response_note: string | null;
  pass_reason: string | null;
  age_days: number;
};

function one<T>(x: unknown): T | null {
  return (Array.isArray(x) ? (x[0] ?? null) : (x ?? null)) as T | null;
}

async function csListings(): Promise<ListingCard[]> {
  const { data, error } = await supabase
    .from("projects")
    .select("id, project_code, project_type, status, result, archived_at, probability_pct, project_properties(property:properties!property_id(id, display_code, address, city))")
    .ilike("project_type", "CS%")
    .eq("status", "active")
    .is("archived_at", null)
    .order("project_code");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as {
    id: string;
    project_code: string;
    result: string | null;
    probability_pct: number | null;
    project_properties: { property: unknown }[];
  }[];
  const propIds: string[] = [];
  for (const p of rows) for (const pp of p.project_properties ?? []) {
    const prop = one<{ id: string }>(pp.property);
    if (prop) propIds.push(prop.id);
  }
  const { data: ls } = propIds.length
    ? await supabase
        .from("listing_price_summary")
        .select("property_id, listing_type, asking_price, cap_rate, noi, tenancy_type")
        .in("property_id", propIds)
        .in("listing_type", ["sale", "land"])
    : { data: [] };
  const byProp = new Map<string, { asking_price: number | null; cap_rate: number | null; noi: number | null; tenancy_type: string | null }>();
  for (const l of (ls ?? []) as { property_id: string; asking_price: number | null; cap_rate: number | null; noi: number | null; tenancy_type: string | null }[])
    byProp.set(l.property_id, l);

  const out: ListingCard[] = [];
  for (const p of rows) {
    if ((p.result ?? "active") !== "active") continue;
    const props = (p.project_properties ?? []).map((pp) => one<{ id: string; display_code: string | null; address: string | null; city: string | null }>(pp.property)).filter(Boolean) as {
      id: string;
      display_code: string | null;
      address: string | null;
      city: string | null;
    }[];
    const prop = props[0] ?? null;
    const l = prop ? byProp.get(prop.id) : undefined;
    const missing: string[] = [];
    if (!l) missing.push("no sale listing row");
    else {
      if (l.asking_price === null) missing.push("price");
      if (l.tenancy_type !== "vacant") {
        if (l.cap_rate === null) missing.push("cap rate");
        if (l.noi === null) missing.push("NOI");
      }
      if (!l.tenancy_type) missing.push("tenancy");
    }
    out.push({
      project_id: p.id,
      project_code: p.project_code,
      probability_pct: p.probability_pct,
      property_id: prop?.id ?? null,
      property_code: prop?.display_code ?? null,
      address: prop?.address ?? null,
      city: prop?.city ?? null,
      asking_price: l?.asking_price ?? null,
      cap_rate: l?.cap_rate ?? null,
      noi: l?.noi ?? null,
      tenancy_type: l?.tenancy_type ?? null,
      missing,
    });
  }
  return out;
}

export async function loadInvestmentSales() {
  const today = todayCentral();
  const [roster, listings, watch, sendsRaw] = await Promise.all([investorRoster(), csListings(), listSaleWatch(), listSends({ limit: 500 })]);

  // strong matches not yet sent, per active investor requirement
  const strong: MatchCard[] = [];
  for (const r of roster.filter((x) => x.status === "active")) {
    const { listed, off_market } = await matchesForRequirement(r.id, { includeOffMarket: true });
    for (const m of [...listed, ...off_market]) {
      if (!m.strong || m.sent) continue;
      strong.push({
        ...m,
        requirement_id: r.id,
        requirement_code: (r.display_code as string) ?? null,
        party: (r.group_name as string) || [r.first_name, r.last_name].filter(Boolean).join(" ") || (r.display_code as string),
      });
    }
  }

  const sends: SendCard[] = (sendsRaw as unknown as Record<string, unknown>[]).map((s) => {
    const req = one<{ display_code: string | null }>(s.requirement);
    const prop = one<{ address: string | null; city: string | null }>(s.property);
    const c = one<{ first_name: string | null; last_name: string | null }>(s.contact);
    return {
      id: s.id as string,
      display_code: (s.display_code as string) ?? null,
      requirement_id: s.requirement_id as string,
      requirement_code: req?.display_code ?? null,
      property_id: (s.property_id as string) ?? null,
      what: prop ? [prop.address, prop.city].filter(Boolean).join(", ") : ((s.offering_label as string) ?? "—"),
      who: [c?.first_name, c?.last_name].filter(Boolean).join(" ") || "—",
      sent_on: s.sent_on as string,
      sent_by: s.sent_by as string,
      response: s.response as string,
      response_on: (s.response_on as string) ?? null,
      response_note: (s.response_note as string) ?? null,
      pass_reason: (s.pass_reason as string) ?? null,
      age_days: daysBetween(s.sent_on as string, today),
    };
  });
  const waiting = sends.filter((s) => s.response === "no_response").sort((a, b) => b.age_days - a.age_days);
  const RANK: Record<string, number> = { offer: 0, toured: 1, interested: 2, requested_info: 3, passed: 4 };
  const answered = sends.filter((s) => s.response !== "no_response").sort((a, b) => (RANK[a.response] ?? 9) - (RANK[b.response] ?? 9));

  const monthStart = today.slice(0, 8) + "01";
  const sentThisMonth = sends.filter((s) => s.sent_on >= monthStart).length;
  const responseRate = sends.length ? Math.round((answered.length / sends.length) * 100) : null;

  return {
    roster: roster as RosterRecord[],
    listings,
    watch,
    strong,
    waiting,
    answered,
    counts: {
      buyers_active: roster.filter((r) => r.status === "active").length,
      buyers_on_hold: roster.filter((r) => r.status === "on_hold").length,
      listings: listings.length,
      watch_a: watch.filter((w) => (w as { sale_watch?: string }).sale_watch === "a").length,
      watch_b: watch.filter((w) => (w as { sale_watch?: string }).sale_watch === "b").length,
      watch_c: watch.filter((w) => (w as { sale_watch?: string }).sale_watch === "c").length,
      sent_this_month: sentThisMonth,
      response_rate: responseRate,
    },
  };
}
