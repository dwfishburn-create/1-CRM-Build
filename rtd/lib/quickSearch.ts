import { db } from "./supabase";
import { dbMessage, REQ_STATUS } from "./rtd";
import { marketLabel, sizeRange } from "./search";
import { saleLabel } from "./liquor";

// Quick search (12/6/2026, migration 045) — the box at the top of the home
// page and the /find page. Modeled on the CRM's global search: one call to
// rtd_quick_search, which matches through the CRM's 017 matcher (brands,
// people, requirements) and 032's liquor_search, with the team's live RTD
// edits applied, already ranked (name starts with the query first). Nothing
// here matches or ranks; it only turns rows into display lines and links.

export type QuickKind = "brand" | "person" | "requirement" | "liquor";

export type QuickHit = {
  id: string;
  kind: QuickKind;
  title: string;
  code: string | null;
  context: string;
  href: string;
};

export type QuickGroup = { kind: QuickKind; label: string; total: number; hits: QuickHit[] };

export type QuickResults = { query: string; groups: QuickGroup[]; error: string | null };

export const QUICK_KINDS: QuickKind[] = ["brand", "person", "requirement", "liquor"];

export const QUICK_LABELS: Record<QuickKind, string> = {
  brand: "Brands",
  person: "People",
  requirement: "Requirements",
  liquor: "Liquor licenses",
};

export const MIN_QUERY = 2;
export const MAX_QUERY = 100;

export function cleanQuery(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
}

export function isQuickKind(v: unknown): v is QuickKind {
  return typeof v === "string" && (QUICK_KINDS as string[]).includes(v);
}

type Num = number | string | null;
type BrandRow = {
  id: string; src: "crm" | "rtd"; name: string | null; trade_name: string | null; code: string | null;
  category_label: string | null; category_detail: string | null; size_min_sf: Num; size_max_sf: Num;
  claimed_by: string | null;
};
type PersonRow = {
  id: string; src: "crm" | "rtd"; name: string | null; title: string | null; email: string | null;
  brand_id: string; brand_name: string | null; brand_count: number; is_current: boolean;
};
type ReqRow = {
  id: string; src: "crm" | "rtd"; code: string | null; party: string | null; deal_type: string | null;
  property_type: string | null; size_min: Num; size_max: Num; target_location: string | null;
  target_markets: string[] | null; status: string;
};
type LiquorRow = {
  license_number: string; trade_name: string | null; licensee: string | null; premises_street: string | null;
  premises_city: string | null; sale_type: string | null; brand_name: string | null;
};
type RawGroup = { kind: QuickKind; total: number; hits: unknown[] };

function num(v: Num): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function join(parts: (string | null | undefined | false)[]): string {
  return parts.filter((p): p is string => !!p && !!p.trim()).join(" · ");
}

function sizeOrNull(min: Num, max: Num): string | null {
  const a = num(min), b = num(max);
  return a == null && b == null ? null : `${sizeRange(a, b)} SF`;
}

function brandHit(r: BrandRow): QuickHit {
  const name = r.name ?? "Unnamed brand";
  return {
    id: r.id, kind: "brand", title: name, code: r.code,
    context: join([
      r.trade_name && r.trade_name !== name ? `d/b/a ${r.trade_name}` : null,
      r.category_label ?? r.category_detail ?? "No category",
      sizeOrNull(r.size_min_sf, r.size_max_sf),
      r.claimed_by ? `Claimed by ${r.claimed_by}` : null,
      r.src === "rtd" ? "Just added" : null,
    ]),
    href: `/brands/${r.id}`,
  };
}

function personHit(r: PersonRow): QuickHit {
  const brand = r.brand_name
    ? `${r.is_current ? "" : "Formerly "}${r.brand_name}${r.brand_count > 1 ? ` +${r.brand_count - 1} more` : ""}`
    : null;
  return {
    id: r.id, kind: "person", title: r.name ?? r.email ?? "Unnamed contact", code: null,
    context: join([r.title, brand]),
    href: `/brands/${r.brand_id}`,
  };
}

function reqHit(r: ReqRow): QuickHit {
  const markets = (r.target_markets ?? []).map(marketLabel).join(", ");
  return {
    id: r.id, kind: "requirement", title: r.party ?? r.code ?? "Requirement", code: r.code,
    context: join([
      join([r.deal_type, r.property_type]),
      sizeOrNull(r.size_min, r.size_max),
      markets || r.target_location,
      r.status !== "active" ? REQ_STATUS[r.status] ?? r.status : null,
    ]),
    href: `/requirements/${r.id}`,
  };
}

function liquorHit(r: LiquorRow): QuickHit {
  const title = r.trade_name ?? r.licensee ?? r.license_number;
  return {
    id: r.license_number, kind: "liquor", title, code: r.license_number,
    context: join([
      r.licensee && r.licensee !== title ? r.licensee : null,
      join([r.premises_street, r.premises_city]),
      r.sale_type ? saleLabel(r.sale_type) : null,
      r.brand_name ? `Brand: ${r.brand_name}` : null,
    ]),
    href: `/liquor?q=${encodeURIComponent(r.license_number)}`,
  };
}

function toGroup(g: RawGroup): QuickGroup | null {
  if (!isQuickKind(g.kind)) return null;
  const rows = Array.isArray(g.hits) ? g.hits : [];
  const hits =
    g.kind === "brand" ? (rows as BrandRow[]).map(brandHit)
    : g.kind === "person" ? (rows as PersonRow[]).map(personHit)
    : g.kind === "requirement" ? (rows as ReqRow[]).map(reqHit)
    : (rows as LiquorRow[]).map(liquorHit);
  return { kind: g.kind, label: QUICK_LABELS[g.kind], total: Number(g.total) || 0, hits };
}

/**
 * Search everything the RTD shows. `group` limits it to one kind (the /find
 * page's per-group paging); `limit` is hits per group, `offset` within it.
 * Groups with no matches are left out.
 */
export async function quickSearch(
  raw: string, opts: { group?: QuickKind | null; limit?: number; offset?: number } = {}
): Promise<QuickResults> {
  const q = cleanQuery(raw);
  if (q.length < MIN_QUERY) return { query: q, groups: [], error: null };
  const supabase = await db();
  const { data, error } = await supabase.rpc("rtd_quick_search", {
    p_q: q, p_group: opts.group ?? null, p_limit: opts.limit ?? 5, p_offset: opts.offset ?? 0,
  });
  if (error) return { query: q, groups: [], error: dbMessage(error.message) };
  const raws = ((data as { groups?: RawGroup[] } | null)?.groups ?? []);
  const groups = raws.map(toGroup).filter((g): g is QuickGroup => !!g && g.total > 0);
  return { query: q, groups, error: null };
}
