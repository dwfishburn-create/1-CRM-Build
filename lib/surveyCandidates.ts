import { supabase } from "./supabase";
import { nextDisplayCode } from "./displayCode";
import { geocodeAddress } from "./geocode";
import { findNearMatches, blockingMatches, type DuplicateCandidate } from "./nearMatch";
import type { Provenance } from "./provenance";
import {
  DEFAULT_ASSUMPTIONS,
  normalizeRateBasis,
  surveyCost,
  SURVEY_STATUSES,
  type SurveyAssumptions,
  type SurveyStatus,
} from "./surveyShared";

// Occupier search package (migration 042, 11/29/2026). Server-only.
//
// Three jobs the Nebraska Table search did by hand:
//   (a) put every CoStar candidate on the project — find-or-create the property
//       by address + suite, link it with its survey facts, in one call;
//   (b) put every listing agent in the CRM — find-or-create the person and the
//       brokerage, tie them to the property as listing broker;
//   (c) (in lib/tasks.ts) close the follow-up when the reply is logged.
//
// Matching is deliberately conservative. A property is reused only on an exact
// normalized address in the same city (or the same parcel); "same street,
// different city" (the Coventry case) and fuzzy matches are reported, never
// silently reused. A person is reused on the same email or the same full name
// only (12/1/2026 fix).

export type CandidateInput = {
  address: string;
  suite_number?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  property_type?: string | null;
  building_sf?: number | null;
  survey_status?: string | null;
  available_sf?: number | null;
  asking_rate?: number | null;
  rate_basis?: string | null;
  listed_cam?: number | null;
  est_annual_cost?: number | null;
  status_note?: string | null;
  notes?: string | null;
  pin_no?: number | null;
  outreach_sent_on?: string | null;
  reply_received_on?: string | null;
  removed_reason?: string | null;
  listing_agent?: AgentInput | null;
};

export type AgentInput = {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile_phone?: string | null;
  title?: string | null;
  company_name?: string | null;
};

function clean(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function num(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function normalizeSuite(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\b(suite|ste|unit|space|spc|bay|rm|room)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

export type PropertyResolution = {
  property_id: string | null;
  display_code: string | null;
  outcome: "matched" | "created" | "created_suite" | "would_match" | "would_create";
  note?: string;
  possible_duplicates?: DuplicateCandidate[];
};

export async function findOrCreateProperty(
  c: CandidateInput,
  opts: { dryRun?: boolean; provenance?: Provenance } = {}
): Promise<PropertyResolution> {
  const address = clean(c.address);
  if (!address) throw new Error("address is required for every candidate.");
  const city = clean(c.city);
  const suite = clean(c.suite_number);

  const near = await findNearMatches("find_similar_properties", {
    p_address: address,
    p_city: city,
    p_parcel: null,
    p_limit: 15,
  });
  if (!near.ok) throw new Error(`Property lookup failed: ${near.error}`);

  const exact = near.candidates.filter((x) => Number(x.score) >= 1);
  const others = near.candidates.filter((x) => Number(x.score) < 1 && blockingMatches([x]).length > 0);
  const wantSuite = normalizeSuite(suite);

  const sameSuite = exact.find((x) => normalizeSuite(x.suite_number) === wantSuite);
  if (sameSuite) {
    return {
      property_id: sameSuite.id,
      display_code: (sameSuite.display_code as string) ?? null,
      outcome: opts.dryRun ? "would_match" : "matched",
    };
  }

  const building = suite ? exact.find((x) => !normalizeSuite(x.suite_number)) : undefined;
  const warn = others.length > 0 ? others : undefined;
  if (opts.dryRun) {
    return {
      property_id: null,
      display_code: null,
      outcome: "would_create",
      note: building ? `would add suite under ${building.display_code}` : undefined,
      possible_duplicates: warn,
    };
  }

  const geo = await geocodeAddress({ address, city, state: clean(c.state) ?? "NE", zip: clean(c.zip) });
  const display_code = await nextDisplayCode("properties", "PROP");
  const { data, error } = await supabase
    .from("properties")
    .insert({
      ...(opts.provenance ?? {}),
      display_code,
      address,
      suite_number: suite,
      city,
      state: clean(c.state) ?? "NE",
      zip: clean(c.zip),
      property_type: clean(c.property_type),
      building_sf: building ? null : num(c.building_sf),
      parent_property_id: building?.id ?? null,
      latitude: geo?.latitude ?? null,
      longitude: geo?.longitude ?? null,
    })
    .select("id, display_code")
    .single();
  if (error) throw new Error(`Property create failed for ${address}: ${error.message}`);

  return {
    property_id: data.id,
    display_code: data.display_code,
    outcome: building ? "created_suite" : "created",
    note: building ? `suite added under ${building.display_code}` : undefined,
    possible_duplicates: warn,
  };
}

// ---------------------------------------------------------------------------
// Entities and contacts
// ---------------------------------------------------------------------------

export async function findOrCreateEntity(
  name: string,
  opts: { provenance?: Provenance } = {}
): Promise<{ id: string; display_code: string | null; outcome: "matched" | "created" }> {
  const near = await findNearMatches("find_similar_entities", { p_name: name, p_limit: 5 });
  if (near.ok) {
    const hit = blockingMatches(near.candidates)[0];
    if (hit) return { id: hit.id, display_code: (hit.display_code as string) ?? null, outcome: "matched" };
  }
  const display_code = await nextDisplayCode("entities", "ENT");
  const { data, error } = await supabase
    .from("entities")
    .insert({ ...(opts.provenance ?? {}), name, display_code, industry: "Commercial real estate brokerage" })
    .select("id, display_code")
    .single();
  if (error) throw new Error(`Entity create failed for ${name}: ${error.message}`);
  return { id: data.id, display_code: data.display_code, outcome: "created" };
}

export type ContactResolution = {
  contact_id: string;
  display_code: string | null;
  entity_id: string | null;
  outcome: "matched" | "created";
  entity_outcome?: "matched" | "created";
  note?: string;
};

export async function findOrCreateContact(
  a: AgentInput,
  opts: { provenance?: Provenance } = {}
): Promise<ContactResolution> {
  const first = clean(a.first_name);
  const last = clean(a.last_name);
  const email = clean(a.email);
  const company = clean(a.company_name);
  if (!first && !last && !email) throw new Error("A listing agent needs a name or an email.");

  let entity: Awaited<ReturnType<typeof findOrCreateEntity>> | null = null;
  const entityFor = async () => {
    if (!company) return null;
    entity = entity ?? (await findOrCreateEntity(company, opts));
    return entity;
  };

  // 1. same email
  if (email) {
    const { data, error } = await supabase
      .from("contacts")
      .select("id, display_code, entity_id, phone")
      .ilike("email", email)
      .limit(1);
    if (error) throw new Error(error.message);
    const hit = (data ?? [])[0] as { id: string; display_code: string | null; entity_id: string | null; phone: string | null } | undefined;
    if (hit) return fillAndReturn(hit, a, await entityFor());
  }

  // 2. the SAME full name only. Not find_similar_contacts' block-level match:
  // it treats "same last name, same first initial" (Mitch / Mitchell) as a
  // block, which on 12/1/2026 reused Arianne Bennett (a restaurant CEO) for
  // Andrew Bennett, a Lund listing agent. Blocking a create is right for a
  // human at a form; silently reusing a record isn't. Near misses are left
  // alone — a duplicate is cheaper to merge than a wrong link is to find.
  if (first && last) {
    const want = `${first} ${last}`.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
    const near = await findNearMatches("find_similar_contacts", {
      p_first: first,
      p_last: last,
      p_email: email,
      p_limit: 5,
    });
    if (near.ok) {
      const hit = near.candidates.find(
        (c) => String(c.name ?? "").toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim() === want
      );
      if (hit) {
        const { data } = await supabase
          .from("contacts")
          .select("id, display_code, entity_id, phone")
          .eq("id", hit.id)
          .maybeSingle();
        if (data) return fillAndReturn(data, a, await entityFor(), "matched by exact name");
      }
    }
  }

  // 3. create
  const ent = await entityFor();
  const display_code = await nextDisplayCode("contacts", "CON");
  const { data, error } = await supabase
    .from("contacts")
    .insert({
      ...(opts.provenance ?? {}),
      display_code,
      first_name: first,
      last_name: last,
      email,
      phone: clean(a.phone),
      mobile_phone: clean(a.mobile_phone),
      title: clean(a.title) ?? "Listing broker",
      entity_id: ent?.id ?? null,
    })
    .select("id, display_code, entity_id")
    .single();
  if (error) throw new Error(`Contact create failed: ${error.message}`);
  return {
    contact_id: data.id,
    display_code: data.display_code,
    entity_id: data.entity_id,
    outcome: "created",
    entity_outcome: ent?.outcome,
  };
}

// An existing contact: fill blanks only (never overwrite what's on file).
async function fillAndReturn(
  hit: { id: string; display_code: string | null; entity_id: string | null; phone: string | null },
  a: AgentInput,
  ent: { id: string; outcome: "matched" | "created" } | null,
  note?: string
): Promise<ContactResolution> {
  const patch: Record<string, unknown> = {};
  if (!hit.entity_id && ent) patch.entity_id = ent.id;
  if (!hit.phone && clean(a.phone)) patch.phone = clean(a.phone);
  if (Object.keys(patch).length > 0) {
    patch.updated_at = new Date().toISOString();
    await supabase.from("contacts").update(patch).eq("id", hit.id);
  }
  return {
    contact_id: hit.id,
    display_code: hit.display_code,
    entity_id: (patch.entity_id as string | undefined) ?? hit.entity_id,
    outcome: "matched",
    entity_outcome: ent?.outcome,
    note,
  };
}

// ---------------------------------------------------------------------------
// property_contacts
// ---------------------------------------------------------------------------

export async function upsertPropertyContact(input: {
  property_id: string;
  contact_id?: string | null;
  entity_id?: string | null;
  role?: string | null;
  notes?: string | null;
  is_current?: boolean;
  last_confirmed_on?: string | null;
  provenance?: Provenance;
}): Promise<{ property_contact: Record<string, unknown>; outcome: "created" | "updated" }> {
  const role = clean(input.role) ?? "listing broker";
  const contact_id = clean(input.contact_id);
  const entity_id = clean(input.entity_id);
  if (!contact_id && !entity_id) throw new Error("contact_id or entity_id is required.");

  let q = supabase.from("property_contacts").select("id").eq("property_id", input.property_id).ilike("role", role);
  q = contact_id ? q.eq("contact_id", contact_id) : q.is("contact_id", null).eq("entity_id", entity_id!);
  const { data: existing, error: findErr } = await q.limit(1);
  if (findErr) throw new Error(findErr.message);

  const fields: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (entity_id) fields.entity_id = entity_id;
  if (input.notes !== undefined && input.notes !== null) fields.notes = clean(input.notes);
  if (input.is_current !== undefined) fields.is_current = input.is_current;
  if (input.last_confirmed_on) fields.last_confirmed_on = input.last_confirmed_on;

  if (existing && existing[0]) {
    const { data, error } = await supabase
      .from("property_contacts")
      .update(fields)
      .eq("id", (existing[0] as { id: string }).id)
      .select()
      .single();
    if (error) throw new Error(error.message);
    return { property_contact: data, outcome: "updated" };
  }

  const { data, error } = await supabase
    .from("property_contacts")
    .insert({
      ...(input.provenance ?? {}),
      ...fields,
      property_id: input.property_id,
      contact_id,
      role,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return { property_contact: data, outcome: "created" };
}

// ---------------------------------------------------------------------------
// Survey fields on project_properties
// ---------------------------------------------------------------------------

export const SURVEY_FIELD_KEYS = [
  "survey_status",
  "pin_no",
  "available_sf",
  "asking_rate",
  "rate_basis",
  "listed_cam",
  "est_annual_cost",
  "status_note",
  "notes",
  "outreach_sent_on",
  "reply_received_on",
  "removed_reason",
  "listing_contact_id",
] as const;

const NUMERIC_KEYS = new Set(["pin_no", "available_sf", "asking_rate", "listed_cam", "est_annual_cost"]);

/**
 * Turn a request body into a project_properties patch: only the keys present,
 * "" / null clears (except survey_status), values validated. Throws on a bad value.
 */
export function surveyPatch(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SURVEY_FIELD_KEYS) {
    if (!(key in body) || body[key] === undefined) continue;
    const raw = body[key];
    if (key === "survey_status") {
      const s = clean(raw);
      if (!s) continue;
      if (!SURVEY_STATUSES.includes(s as SurveyStatus))
        throw new Error(`survey_status must be one of: ${SURVEY_STATUSES.join(", ")}.`);
      out.survey_status = s;
    } else if (key === "rate_basis") {
      if (raw === null || raw === "") out.rate_basis = null;
      else {
        const b = normalizeRateBasis(raw);
        if (!b) throw new Error(`rate_basis "${raw}" not recognized — use fs, mg, nnn or tbd.`);
        out.rate_basis = b;
      }
    } else if (NUMERIC_KEYS.has(key)) {
      if (raw === null || raw === "") {
        if (key === "pin_no") continue; // pins are never cleared
        out[key] = null;
      } else {
        const n = num(raw);
        if (n === null) throw new Error(`${key} must be a number.`);
        if (key === "pin_no" && (!Number.isInteger(n) || n < 1)) throw new Error("pin_no must be a whole number ≥ 1.");
        out[key] = n;
      }
    } else {
      out[key] = clean(raw);
    }
  }
  return out;
}

export async function projectAssumptions(projectId: string): Promise<SurveyAssumptions & { project_code: string | null }> {
  const { data, error } = await supabase
    .from("projects")
    .select("project_code, survey_budget_annual, survey_opex_placeholder, survey_mg_addon, survey_budget_tolerance_pct")
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Project not found.");
  const d = data as Record<string, unknown>;
  const n = (v: unknown, fallback: number) => (v === null || v === undefined ? fallback : Number(v));
  return {
    project_code: (d.project_code as string | null) ?? null,
    survey_budget_annual: d.survey_budget_annual === null || d.survey_budget_annual === undefined ? null : Number(d.survey_budget_annual),
    survey_opex_placeholder: n(d.survey_opex_placeholder, DEFAULT_ASSUMPTIONS.survey_opex_placeholder),
    survey_mg_addon: n(d.survey_mg_addon, DEFAULT_ASSUMPTIONS.survey_mg_addon),
    survey_budget_tolerance_pct: n(d.survey_budget_tolerance_pct, DEFAULT_ASSUMPTIONS.survey_budget_tolerance_pct),
  };
}

export const SURVEY_SELECT =
  "id, project_id, property_id, status, notes, survey_status, pin_no, available_sf, asking_rate, rate_basis, listed_cam, est_annual_cost, status_note, outreach_sent_on, reply_received_on, removed_reason, created_at, updated_at, " +
  "property:properties!property_id(id, display_code, address, suite_number, city, state, zip, latitude, longitude), " +
  "listing_contact:contacts!listing_contact_id(id, display_code, first_name, last_name, email, phone, entity:entities!entity_id(id, display_code, name))";

export async function listSurvey(projectId: string, opts: { includeNonSurvey?: boolean } = {}) {
  const assumptions = await projectAssumptions(projectId);
  let q = supabase.from("project_properties").select(SURVEY_SELECT).eq("project_id", projectId);
  if (!opts.includeNonSurvey) q = q.not("survey_status", "is", null);
  const { data, error } = await q
    .order("pin_no", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);

  const rows: (Record<string, unknown> & { id: string; cost: ReturnType<typeof surveyCost> })[] = (
    (data ?? []) as unknown as (Record<string, unknown> & { id: string })[]
  ).map((r) => ({
    ...r,
    cost: surveyCost(r as Parameters<typeof surveyCost>[0], assumptions),
  }));
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const s = String(r.survey_status ?? "none");
    counts[s] = (counts[s] ?? 0) + 1;
  }
  return { assumptions, counts, candidates: rows };
}
