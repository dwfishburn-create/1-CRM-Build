import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import { provenance } from "@/lib/provenance";
import { resolveOptionalId, resolveRecordId } from "@/lib/resolveRecordId";
import {
  findOrCreateContact,
  findOrCreateProperty,
  listSurvey,
  surveyPatch,
  upsertPropertyContact,
  type CandidateInput,
} from "@/lib/surveyCandidates";

// /api/agent/project-candidates — survey candidates on a project (migration 042,
// 11/29/2026, occupier search package). A survey candidate is a
// project_properties row with survey_status set; costing is computed on read
// from the project's survey assumptions (lib/surveyShared.ts).
//
// GET   ?project_id=  (uuid or project_code) [&all=1 to include non-survey links]
// POST  bulk: { project_id, candidates: [...], dry_run? } — find-or-create each
//       property by address + suite, link it with its survey facts, and (when
//       listing_agent is given) find-or-create the agent + brokerage and tie
//       them to the property as listing broker. Up to 50 per call.
// PATCH { id } or { project_id, property_id } plus any survey field, and
//       optionally listing_agent — e.g. survey_status: "available" when the
//       reply lands, or "on_map" (which assigns the pin number).

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
}

export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("project_id");
  if (!raw) return NextResponse.json({ error: "project_id is required." }, { status: 400 });
  try {
    const projectId = await resolveRecordId("projects", raw);
    const all = request.nextUrl.searchParams.get("all") === "1";
    return NextResponse.json(await listSurvey(projectId, { includeNonSurvey: all }));
  } catch (e) {
    const message = e instanceof Error ? e.message : "Lookup failed.";
    return NextResponse.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
  }
}

async function attachAgent(
  propertyId: string,
  agent: CandidateInput["listing_agent"],
  prov: ReturnType<typeof provenance>
) {
  if (!agent) return null;
  const contact = await findOrCreateContact(agent, { provenance: prov });
  const link = await upsertPropertyContact({
    property_id: propertyId,
    contact_id: contact.contact_id,
    entity_id: contact.entity_id,
    role: "listing broker",
    last_confirmed_on: today(),
    provenance: prov,
  });
  return { ...contact, property_contact_id: link.property_contact.id, link_outcome: link.outcome };
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const candidates = Array.isArray(body.candidates) ? (body.candidates as CandidateInput[]) : null;
  if (!candidates || candidates.length === 0 || candidates.length > 50) {
    return NextResponse.json({ error: "candidates must list 1–50 spaces." }, { status: 400 });
  }
  const dryRun = body.dry_run === true;
  const prov = provenance(body);

  let projectId: string;
  try {
    projectId = await resolveRecordId("projects", String(body.project_id || ""));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "project not found" }, { status: 404 });
  }

  // Validate every row's survey fields before writing anything.
  const patches: Record<string, unknown>[] = [];
  for (const [i, c] of candidates.entries()) {
    if (!c || !String(c.address ?? "").trim()) {
      return NextResponse.json({ error: `candidates[${i}]: address is required. Nothing was written.` }, { status: 400 });
    }
    try {
      patches.push(surveyPatch(c as unknown as Record<string, unknown>));
    } catch (e) {
      return NextResponse.json(
        { error: `candidates[${i}] (${c.address}): ${e instanceof Error ? e.message : "bad value"} Nothing was written.` },
        { status: 400 }
      );
    }
  }

  const results: Record<string, unknown>[] = [];
  for (const [i, c] of candidates.entries()) {
    const label = [c.address, c.suite_number].filter(Boolean).join(", ");
    try {
      const prop = await findOrCreateProperty(c, { dryRun, provenance: prov });
      if (dryRun || !prop.property_id) {
        results.push({ index: i, candidate: label, property: prop });
        continue;
      }

      const agent = await attachAgent(prop.property_id, c.listing_agent, prov);
      const patch = { ...patches[i] };
      if (patch.listing_contact_id) patch.listing_contact_id = await resolveRecordId("contacts", String(patch.listing_contact_id));
      if (agent && !("listing_contact_id" in patch)) patch.listing_contact_id = agent.contact_id;

      const { data: existing } = await supabase
        .from("project_properties")
        .select("id, survey_status")
        .eq("project_id", projectId)
        .eq("property_id", prop.property_id)
        .maybeSingle();

      let link;
      if (existing) {
        if (!existing.survey_status && !patch.survey_status) patch.survey_status = "candidate";
        const { data, error } = await supabase
          .from("project_properties")
          .update(patch)
          .eq("id", existing.id)
          .select("id, survey_status, pin_no")
          .single();
        if (error) throw new Error(error.message);
        link = { ...data, outcome: "updated" };
      } else {
        const { data, error } = await supabase
          .from("project_properties")
          .insert({
            project_id: projectId,
            property_id: prop.property_id,
            status: "candidate",
            survey_status: "candidate",
            ...patch,
          })
          .select("id, survey_status, pin_no")
          .single();
        if (error) throw new Error(error.message);
        link = { ...data, outcome: "linked" };
      }
      results.push({ index: i, candidate: label, property: prop, link, listing_agent: agent });
    } catch (e) {
      results.push({ index: i, candidate: label, error: e instanceof Error ? e.message : "failed" });
    }
  }

  const failed = results.filter((r) => r.error).length;
  return NextResponse.json(
    {
      dry_run: dryRun,
      project_id: projectId,
      total: results.length,
      failed,
      results,
      ...(results.some((r) => (r.property as { possible_duplicates?: unknown[] } | undefined)?.possible_duplicates?.length)
        ? {
            duplicate_warning:
              "Some candidates resemble existing properties that weren't reused (different city or a fuzzy match) — check possible_duplicates and merge_properties if any is the same place.",
          }
        : {}),
    },
    { status: dryRun ? 200 : failed === results.length ? 500 : 201 }
  );
}

export async function PATCH(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    let rowId = String(body.id || "").trim();
    if (!rowId) {
      const projectId = await resolveOptionalId("projects", body.project_id);
      const propertyId = await resolveOptionalId("properties", body.property_id);
      if (!projectId || !propertyId) {
        return NextResponse.json({ error: "Pass id, or project_id + property_id." }, { status: 400 });
      }
      const { data } = await supabase
        .from("project_properties")
        .select("id")
        .eq("project_id", projectId)
        .eq("property_id", propertyId)
        .maybeSingle();
      if (!data) return NextResponse.json({ error: "That property isn't linked to that project." }, { status: 404 });
      rowId = data.id;
    }

    const patch = surveyPatch(body);
    if (body.listing_contact_id) patch.listing_contact_id = await resolveRecordId("contacts", String(body.listing_contact_id));

    const { data: row } = await supabase
      .from("project_properties")
      .select("id, project_id, property_id, survey_status")
      .eq("id", rowId)
      .maybeSingle();
    if (!row) return NextResponse.json({ error: "Candidate not found." }, { status: 404 });

    let agent = null;
    if (body.listing_agent && typeof body.listing_agent === "object") {
      agent = await attachAgent(row.property_id, body.listing_agent as CandidateInput["listing_agent"], provenance(body));
      if (!("listing_contact_id" in patch)) patch.listing_contact_id = agent?.contact_id;
    }
    if (!row.survey_status && !patch.survey_status) patch.survey_status = "candidate";
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
    }

    const { error } = await supabase.from("project_properties").update(patch).eq("id", rowId);
    if (error) throw new Error(error.message);

    const survey = await listSurvey(row.project_id, { includeNonSurvey: true });
    const candidate = survey.candidates.find((c) => c.id === rowId);
    return NextResponse.json({ candidate, listing_agent: agent });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Update failed.";
    const status = /not found/i.test(message) ? 404 : /must be|not recognized|permanent|whole number/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
