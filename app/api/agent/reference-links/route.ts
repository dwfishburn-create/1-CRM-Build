import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import { resolveOptionalId } from "@/lib/resolveRecordId";

// GET /api/agent/reference-links?limit=50 — list reference links (standing
// deal-terms answers, shareable marketing-package/due-diligence links),
// most recent first. Optional ?property_id=/?project_id= filter to one
// property or project.
export async function GET(request: NextRequest) {
  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Math.min(Number(limitParam) || 50, 200) : 50;
  const propertyId = request.nextUrl.searchParams.get("property_id");
  const projectId = request.nextUrl.searchParams.get("project_id");

  let query = supabase
    .from("reference_links")
    .select(
      "*, property:properties!property_id(display_code, address), project:projects(project_code, client_name), entity:entities!entity_id(display_code, name)"
    )
    .order("created_at", { ascending: false })
    .limit(limit);

  if (propertyId) query = query.eq("property_id", propertyId);
  if (projectId) query = query.eq("project_id", projectId);

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ reference_links: data });
}

// POST /api/agent/reference-links — log a structured reference link or
// standing answer, instead of an activity_log note. At least one of
// property_id/project_id is required; entity_id is optional context (e.g.
// "this concerns Hy-Vee specifically"). url is optional — a text-only
// standing answer (e.g. the NNN/CAM/tax figures themselves) can be logged
// via notes alone.
// Body: { label, property_id?, project_id?, entity_id?, url?, link_type?, notes? }
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const label = String(body.label || "").trim();
  if (!label) {
    return NextResponse.json({ error: "label is required." }, { status: 400 });
  }

  const property_id = String(body.property_id || "").trim() || null;
  const project_id = String(body.project_id || "").trim() || null;
  if (!property_id && !project_id) {
    return NextResponse.json(
      { error: "At least one of property_id or project_id is required." },
      { status: 400 }
    );
  }

  const entity_id = String(body.entity_id || "").trim() || null;
  const url = String(body.url || "").trim() || null;
  const link_type = String(body.link_type || "").trim() || null;
  const notes = String(body.notes || "").trim() || null;

  const { data, error } = await supabase
    .from("reference_links")
    .insert({ label, property_id, project_id, entity_id, url, link_type, notes })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ reference_link: data }, { status: 201 });
}

// PATCH /api/agent/reference-links — edit a reference link (12/14/2026; the
// Deal Flow folder rename left old-path links with no way to fix them).
// Body: { id, label?, url?, link_type?, notes?, property_id?, project_id?,
// entity_id? }. Only the fields sent change; "" or null clears one (label
// can't be cleared). property/project/entity take a uuid or display code.
// The row must still point at a property or a project afterward.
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
  for (const f of ["label", "url", "link_type", "notes"] as const) {
    if (f in body) patch[f] = String(body[f] ?? "").trim() || null;
  }
  if ("label" in patch && !patch.label) {
    return NextResponse.json({ error: "label can't be blank." }, { status: 400 });
  }
  const links = [
    ["property_id", "properties"],
    ["project_id", "projects"],
    ["entity_id", "entities"],
  ] as const;
  try {
    for (const [f, table] of links) {
      if (f in body) patch[f] = await resolveOptionalId(table, body[f]);
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Provide at least one field to change." }, { status: 400 });
  }

  const { data, error } = await supabase.from("reference_links").update(patch).eq("id", id).select().maybeSingle();
  if (error) {
    const msg = error.message.includes("reference_links_property_or_project")
      ? "A reference link must keep a property_id or a project_id."
      : error.message;
    return NextResponse.json({ error: msg }, { status: error.message.includes("property_or_project") ? 400 : 500 });
  }
  if (!data) return NextResponse.json({ error: `Reference link ${id} not found.` }, { status: 404 });
  return NextResponse.json({ reference_link: data });
}

// DELETE /api/agent/reference-links?id=… — remove a reference link (12/14/2026).
export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });
  const { data, error } = await supabase.from("reference_links").delete().eq("id", id).select("id, label").maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: `Reference link ${id} not found.` }, { status: 404 });
  return NextResponse.json({ deleted: data });
}
