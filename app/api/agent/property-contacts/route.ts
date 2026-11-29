import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import { provenance } from "@/lib/provenance";
import { resolveOptionalId, resolveRecordId } from "@/lib/resolveRecordId";
import {
  findOrCreateContact,
  findOrCreateEntity,
  upsertPropertyContact,
  type AgentInput,
} from "@/lib/surveyCandidates";

// /api/agent/property-contacts — people and companies tied to a property in a
// role, listing broker first (migration 042, 11/29/2026; designed 9/16/2026).
// INTERNAL — listing broker info never goes in a client-facing map popup.
//
// GET    ?property_id= | ?contact_id= | ?entity_id=  (uuids or display codes)
//        [&current=1 — only is_current rows]
// POST   { property_id, contact_id? | contact: {first_name, last_name, email,
//          phone, title, company_name}, entity_id? | company_name?, role?,
//          notes?, last_confirmed_on? } — find-or-create the person and
//        brokerage, then add or refresh the link (one row per person per role
//        per property).
// PATCH  { id, role?, is_current?, notes?, last_confirmed_on? }
// DELETE ?id=  — for a link made in error. A broker who simply stopped
//        representing the property is is_current: false, not a delete.

const SELECT =
  "id, property_id, contact_id, entity_id, role, is_current, first_seen_on, last_confirmed_on, notes, created_at, updated_at, " +
  "property:properties!property_id(id, display_code, address, suite_number, city), " +
  "contact:contacts!contact_id(id, display_code, first_name, last_name, email, phone, mobile_phone, title), " +
  "entity:entities!entity_id(id, display_code, name)";

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  try {
    const property_id = await resolveOptionalId("properties", p.get("property_id"));
    const contact_id = await resolveOptionalId("contacts", p.get("contact_id"));
    const entity_id = await resolveOptionalId("entities", p.get("entity_id"));
    if (!property_id && !contact_id && !entity_id) {
      return NextResponse.json({ error: "Pass property_id, contact_id or entity_id." }, { status: 400 });
    }
    let q = supabase.from("property_contacts").select(SELECT);
    if (property_id) q = q.eq("property_id", property_id);
    if (contact_id) q = q.eq("contact_id", contact_id);
    if (entity_id) q = q.eq("entity_id", entity_id);
    if (p.get("current") === "1") q = q.eq("is_current", true);
    const { data, error } = await q.order("is_current", { ascending: false }).order("updated_at", { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    return NextResponse.json({ property_contacts: data });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Lookup failed.";
    return NextResponse.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
  }
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const prov = provenance(body);

  try {
    const property_id = await resolveRecordId("properties", String(body.property_id || ""));
    let contact_id = await resolveOptionalId("contacts", body.contact_id);
    let entity_id = await resolveOptionalId("entities", body.entity_id);
    let contact_result = null;
    let entity_result = null;

    if (!contact_id && body.contact && typeof body.contact === "object") {
      contact_result = await findOrCreateContact(body.contact as AgentInput, { provenance: prov });
      contact_id = contact_result.contact_id;
      entity_id = entity_id ?? contact_result.entity_id;
    }
    const company = String(body.company_name || "").trim();
    if (!entity_id && company) {
      entity_result = await findOrCreateEntity(company, { provenance: prov });
      entity_id = entity_result.id;
    }
    if (!entity_id && contact_id) {
      const { data } = await supabase.from("contacts").select("entity_id").eq("id", contact_id).maybeSingle();
      entity_id = (data?.entity_id as string | null) ?? null;
    }
    if (!contact_id && !entity_id) {
      return NextResponse.json(
        { error: "Give contact_id, a contact {name/email}, entity_id or company_name." },
        { status: 400 }
      );
    }

    const result = await upsertPropertyContact({
      property_id,
      contact_id,
      entity_id,
      role: body.role as string | undefined,
      notes: body.notes as string | undefined,
      is_current: typeof body.is_current === "boolean" ? body.is_current : true,
      last_confirmed_on: (body.last_confirmed_on as string | undefined) ?? null,
      provenance: prov,
    });
    return NextResponse.json(
      { ...result, contact: contact_result, entity: entity_result },
      { status: result.outcome === "created" ? 201 : 200 }
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "Link failed.";
    return NextResponse.json({ error: message }, { status: /not found|required|needs/i.test(message) ? 400 : 500 });
  }
}

export async function PATCH(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const id = String(body.id || "").trim();
  if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });

  const patch: Record<string, unknown> = {};
  if (typeof body.role === "string" && body.role.trim()) patch.role = body.role.trim();
  if (typeof body.is_current === "boolean") patch.is_current = body.is_current;
  if ("notes" in body) patch.notes = String(body.notes ?? "").trim() || null;
  if ("last_confirmed_on" in body) patch.last_confirmed_on = String(body.last_confirmed_on ?? "").trim() || null;
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Give role, is_current, notes or last_confirmed_on." }, { status: 400 });
  }
  patch.updated_at = new Date().toISOString();

  const { data, error } = await supabase.from("property_contacts").update(patch).eq("id", id).select(SELECT).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Link not found." }, { status: 404 });
  return NextResponse.json({ property_contact: data });
}

export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });
  const { data, error } = await supabase.from("property_contacts").delete().eq("id", id).select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data || data.length === 0) return NextResponse.json({ error: "Link not found." }, { status: 404 });
  return NextResponse.json({ deleted: id });
}
