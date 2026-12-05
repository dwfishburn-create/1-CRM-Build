import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { findNearMatches } from "./nearMatch";
import { findOrCreateContact } from "./surveyCandidates";
import { parseSignalFields, syncReconfirmTaskSafe } from "./requirementReconfirm";
import { parseCriteriaFields, RETAIL_SUBTYPES, labelOf } from "./requirementCriteria";
import { RetailBrandError } from "./retailBrands";
import type { Provenance } from "./provenance";

// Investor buyer roster (migration 044, 12/5/2026 — Investment Sales Matching,
// design §3.4). Dan's call: investor buyers live in Requirements, one per
// investor or buyer group. This is the one-time bulk load behind
// Investor_Buyer_Roster_Template.xlsx and the roster export; the CRM stays the
// working system (Dan doesn't run operations out of spreadsheets).
//
// Matching rules (the 12/1 PR #24 lesson): a person is reused only on the same
// email or the exact full name; a buyer group only on the exact normalized
// name. Anything looser is created new — a duplicate is cheaper to merge than
// a wrong link is to find. After a load, check every `matched` outcome.

export type RosterRow = {
  row?: number | string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  title?: string | null;
  group_name?: string | null;
  [field: string]: unknown;
};

export type RosterResult = {
  row: number | string;
  party: string;
  action: "would_create" | "created" | "skipped" | "error";
  reason?: string;
  requirement_code?: string;
  contact?: { display_code: string | null; outcome: string; note?: string } | null;
  group?: { display_code: string | null; outcome: string } | null;
  possible_duplicates?: string[];
};

const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9 ]/g, " ").replace(/\b(llc|inc|co|corp|company|lp|llp|ltd)\b/g, "").replace(/\s+/g, " ").trim();
const clean = (v: unknown) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s || null;
};
const num = (field: string, v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) throw new RetailBrandError(`${field} must be a number (got "${String(v)}").`);
  return n;
};

async function findGroup(name: string): Promise<{ id: string; display_code: string | null } | null> {
  const near = await findNearMatches("find_similar_entities", { p_name: name, p_limit: 10 });
  if (!near.ok) return null;
  const want = norm(name);
  const hit = near.candidates.find((c) => norm(String(c.name ?? "")) === want);
  return hit ? { id: hit.id, display_code: (hit.display_code as string) ?? null } : null;
}

async function findOrCreateGroup(name: string, prov: Provenance, dry: boolean) {
  const hit = await findGroup(name);
  if (hit) return { ...hit, outcome: "matched" as const };
  if (dry) return { id: "", display_code: null, outcome: "would_create" as const };
  const display_code = await nextDisplayCode("entities", "ENT");
  const { data, error } = await supabase
    .from("entities")
    .insert({ ...prov, name, display_code, industry: "Real estate investor" })
    .select("id, display_code")
    .single();
  if (error) throw new Error(`Buyer group create failed for ${name}: ${error.message}`);
  return { id: data.id, display_code: data.display_code, outcome: "created" as const };
}

async function findExistingContact(r: RosterRow): Promise<{ id: string; display_code: string | null; how: string } | null> {
  const email = clean(r.email);
  if (email) {
    const { data } = await supabase.from("contacts").select("id, display_code").ilike("email", email).limit(1);
    if (data?.[0]) return { ...data[0], how: "same email" };
  }
  const first = clean(r.first_name);
  const last = clean(r.last_name);
  if (first && last) {
    const near = await findNearMatches("find_similar_contacts", { p_first: first, p_last: last, p_email: email, p_limit: 5 });
    const want = norm(`${first} ${last}`);
    const hit = near.ok ? near.candidates.find((c) => norm(String(c.name ?? "")) === want) : undefined;
    if (hit) return { id: hit.id, display_code: (hit.display_code as string) ?? null, how: "exact name" };
  }
  return null;
}

/** Active / on-hold investor requirements already linked to this contact or group. */
async function existingInvestorReqs(contactId: string | null, entityId: string | null): Promise<string[]> {
  const ors = [contactId && `contact_id.eq.${contactId}`, entityId && `entity_id.eq.${entityId}`].filter(Boolean).join(",");
  if (!ors) return [];
  const { data, error } = await supabase
    .from("requirement_parties")
    .select("requirement:requirements!requirement_id(display_code, status, sides)")
    .or(ors);
  if (error) throw new Error(error.message);
  const out = new Set<string>();
  for (const r of data ?? []) {
    const q = (Array.isArray(r.requirement) ? r.requirement[0] : r.requirement) as { display_code: string; status: string; sides: string[] } | null;
    if (q && (q.status === "active" || q.status === "on_hold") && (q.sides ?? []).includes("investor")) out.add(q.display_code);
  }
  return [...out];
}

const BASE_STRINGS = ["deal_type", "property_type", "target_location", "timeline", "priority", "details", "source"] as const;

export async function bulkCreateRequirements(
  rows: RosterRow[],
  opts: { dryRun?: boolean; allowDuplicates?: boolean; provenance?: Provenance } = {}
): Promise<{ dry_run: boolean; results: RosterResult[]; counts: Record<string, number> }> {
  const dry = !!opts.dryRun;
  const prov = opts.provenance ?? {};
  const results: RosterResult[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowNo = r.row ?? i + 1;
    const person = [clean(r.first_name), clean(r.last_name)].filter(Boolean).join(" ");
    const party = clean(r.group_name) ?? (person || clean(r.email) || `row ${rowNo}`);
    try {
      if (!person && !clean(r.email) && !clean(r.group_name)) throw new RetailBrandError("Each row needs a person (name or email) or a group_name.");

      // criteria first, so a bad value stops the row before anything is written
      const withDefaults: Record<string, unknown> = { ...r };
      if (!("sides" in r) || !r.sides || (Array.isArray(r.sides) && !r.sides.length)) withDefaults.sides = ["investor"];
      if (!("asset_classes" in r) || !r.asset_classes || (Array.isArray(r.asset_classes) && !r.asset_classes.length)) withDefaults.asset_classes = ["retail"];
      const fields: Record<string, unknown> = { ...parseSignalFields(withDefaults), ...parseCriteriaFields(withDefaults) };
      for (const k of BASE_STRINGS) fields[k] = clean(r[k]);
      fields.size_min = num("size_min", r.size_min);
      fields.size_max = num("size_max", r.size_max);
      fields.budget_min = num("budget_min", r.budget_min);
      fields.budget_max = num("budget_max", r.budget_max);
      const status = (clean(r.status) ?? "active").toLowerCase();
      if (!["active", "on_hold", "fulfilled", "dead"].includes(status)) throw new RetailBrandError(`status must be active, on_hold, fulfilled or dead (got "${status}").`);
      fields.status = status;
      fields.priority = fields.priority ?? "medium";
      fields.deal_type = fields.deal_type ?? "Buy — investment";
      if (!fields.property_type) {
        const subs = (fields.retail_subtypes as string[] | undefined) ?? [];
        fields.property_type = subs.length ? `Retail investment — ${subs.map((s) => labelOf(RETAIL_SUBTYPES, s)).join(", ")}` : "Retail investment";
      }

      // who
      const groupName = clean(r.group_name);
      const existingContact = person || clean(r.email) ? await findExistingContact(r) : null;
      const existingGroup = groupName ? await findGroup(groupName) : null;
      const dups = await existingInvestorReqs(existingContact?.id ?? null, existingGroup?.id ?? null);
      if (dups.length && !opts.allowDuplicates) {
        results.push({
          row: rowNo,
          party,
          action: "skipped",
          reason: `already has investor requirement ${dups.join(", ")} — update that one, or pass allow_duplicates for a distinct second criteria set`,
          possible_duplicates: dups,
          contact: existingContact ? { display_code: existingContact.display_code, outcome: "matched", note: existingContact.how } : null,
          group: existingGroup ? { display_code: existingGroup.display_code, outcome: "matched" } : null,
        });
        continue;
      }

      if (dry) {
        results.push({
          row: rowNo,
          party,
          action: "would_create",
          possible_duplicates: dups.length ? dups : undefined,
          contact: person || clean(r.email) ? (existingContact ? { display_code: existingContact.display_code, outcome: "matched", note: existingContact.how } : { display_code: null, outcome: "would_create" }) : null,
          group: groupName ? (existingGroup ? { display_code: existingGroup.display_code, outcome: "matched" } : { display_code: null, outcome: "would_create" }) : null,
        });
        continue;
      }

      const group = groupName ? await findOrCreateGroup(groupName, prov, false) : null;
      let contact: Awaited<ReturnType<typeof findOrCreateContact>> | null = null;
      if (person || clean(r.email)) {
        contact = await findOrCreateContact(
          { first_name: clean(r.first_name), last_name: clean(r.last_name), email: clean(r.email), phone: clean(r.phone), title: clean(r.title) ?? "Investor" },
          { provenance: prov }
        );
        if (group && !contact.entity_id) {
          await supabase.from("contacts").update({ entity_id: group.id, updated_at: new Date().toISOString() }).eq("id", contact.contact_id);
        }
      }

      const display_code = await nextDisplayCode("requirements", "REQ");
      const { data: req, error } = await supabase
        .from("requirements")
        .insert({ ...fields, ...prov, display_code })
        .select("id, display_code")
        .single();
      if (error) throw new Error(error.message);
      const links: { requirement_id: string; contact_id?: string; entity_id?: string }[] = [];
      if (contact) links.push({ requirement_id: req.id, contact_id: contact.contact_id });
      if (group) links.push({ requirement_id: req.id, entity_id: group.id });
      if (links.length) {
        const { error: lErr } = await supabase.from("requirement_parties").insert(links);
        if (lErr) throw new Error(`Requirement ${req.display_code} created, but linking its party failed: ${lErr.message}`);
      }
      await syncReconfirmTaskSafe(req.id);
      results.push({
        row: rowNo,
        party,
        action: "created",
        requirement_code: req.display_code,
        contact: contact ? { display_code: contact.display_code, outcome: contact.outcome, note: contact.note } : null,
        group: group ? { display_code: group.display_code, outcome: group.outcome } : null,
        possible_duplicates: dups.length ? dups : undefined,
      });
    } catch (e) {
      results.push({ row: rowNo, party, action: "error", reason: e instanceof Error ? e.message : String(e) });
    }
  }
  const counts: Record<string, number> = {};
  for (const x of results) counts[x.action] = (counts[x.action] ?? 0) + 1;
  return { dry_run: dry, results, counts };
}

// ---------------------------------------------------------------------------
// Export / page data
// ---------------------------------------------------------------------------

export const ROSTER_COLUMNS = [
  "display_code", "status", "priority", "group_name", "first_name", "last_name", "email", "phone",
  "sides", "asset_classes", "retail_subtypes", "investment_profile", "target_markets",
  "budget_min", "budget_max", "cap_rate_min", "tenancy_types", "credit_floor", "min_term_years",
  "exchange_1031", "exchange_identify_by", "exchange_close_by", "price_basis_note",
  "confidence", "source", "source_date", "reconfirm_date", "details",
  "sends", "last_sent_on", "responses",
] as const;

export type RosterRecord = Record<(typeof ROSTER_COLUMNS)[number], unknown> & { id: string };

/** Every buy-side investor requirement (sides includes investor), with its party and send counts. */
export async function investorRoster(opts: { includeClosed?: boolean } = {}): Promise<RosterRecord[]> {
  let q = supabase
    .from("requirements")
    .select(
      "id, display_code, status, priority, sides, asset_classes, retail_subtypes, investment_profile, target_markets, budget_min, budget_max, " +
        "cap_rate_min, tenancy_types, credit_floor, min_term_years, exchange_1031, exchange_identify_by, exchange_close_by, price_basis_note, " +
        "confidence, source, source_date, reconfirm_date, details, updated_at"
    )
    .contains("sides", ["investor"])
    .order("status", { ascending: true })
    .order("updated_at", { ascending: false });
  if (!opts.includeClosed) q = q.in("status", ["active", "on_hold"]);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const reqs = (data ?? []) as unknown as Record<string, unknown>[];
  const ids = reqs.map((r) => r.id as string);
  if (!ids.length) return [];

  const [parties, sends] = await Promise.all([
    supabase
      .from("requirement_parties")
      .select("requirement_id, contact:contacts!contact_id(first_name, last_name, email, phone), entity:entities!entity_id(name)")
      .in("requirement_id", ids)
      .order("created_at", { ascending: true }),
    supabase.from("requirement_match_sends").select("requirement_id, sent_on, response").in("requirement_id", ids),
  ]);
  if (parties.error) throw new Error(parties.error.message);
  if (sends.error) throw new Error(sends.error.message);

  const one = <T,>(x: unknown): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null)) as T | null;
  const who = new Map<string, { group?: string; c?: { first_name: string | null; last_name: string | null; email: string | null; phone: string | null } }>();
  for (const p of parties.data ?? []) {
    const cur = who.get(p.requirement_id) ?? {};
    const e = one<{ name: string }>(p.entity);
    const c = one<{ first_name: string | null; last_name: string | null; email: string | null; phone: string | null }>(p.contact);
    if (e && !cur.group) cur.group = e.name;
    if (c && !cur.c) cur.c = c;
    who.set(p.requirement_id, cur);
  }
  const sendAgg = new Map<string, { n: number; last: string | null; resp: Record<string, number> }>();
  for (const s of sends.data ?? []) {
    const a = sendAgg.get(s.requirement_id) ?? { n: 0, last: null, resp: {} };
    a.n++;
    if (!a.last || s.sent_on > a.last) a.last = s.sent_on;
    a.resp[s.response] = (a.resp[s.response] ?? 0) + 1;
    sendAgg.set(s.requirement_id, a);
  }

  return reqs.map((r) => {
    const w = who.get(r.id as string) ?? {};
    const a = sendAgg.get(r.id as string);
    return {
      ...(r as Record<string, unknown>),
      id: r.id as string,
      group_name: w.group ?? null,
      first_name: w.c?.first_name ?? null,
      last_name: w.c?.last_name ?? null,
      email: w.c?.email ?? null,
      phone: w.c?.phone ?? null,
      sends: a?.n ?? 0,
      last_sent_on: a?.last ?? null,
      responses: a ? Object.entries(a.resp).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ") : "",
    } as RosterRecord;
  });
}
