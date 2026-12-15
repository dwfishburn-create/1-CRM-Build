import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import { resolveOptionalId } from "@/lib/resolveRecordId";

const CONFIDENCE_LEVELS = [
  "confirmed",
  "broker_reported",
  "market_estimate",
  "rumor",
];

// GET /api/agent/sale-comps?limit=50 — list sale comps, most recent sale first.
// Optional ?id= (one comp), ?property_id= (uuid or PROP-#### code) or
// ?entity_id= (uuid or ENT-####: comps where it's the buyer or seller) —
// added 12/14/2026 with PATCH, so a session can find a comp before editing it.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const limitParam = params.get("limit");
  const limit = limitParam ? Math.min(Number(limitParam) || 50, 200) : 50;

  let query = supabase
    .from("sale_comps")
    .select(
      "*, property:properties!property_id(display_code, address), " +
        "buyer_entity:entities!buyer_entity_id(id, display_code, name), seller_entity:entities!seller_entity_id(id, display_code, name)"
    )
    .order("sale_date", { ascending: false, nullsFirst: false })
    .limit(limit);
  const id = params.get("id");
  if (id) query = query.eq("id", id);
  const rawProperty = params.get("property_id");
  if (rawProperty) {
    try {
      const pid = await resolveOptionalId("properties", rawProperty);
      if (pid) query = query.eq("property_id", pid);
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 404 });
    }
  }

  const rawEntity = params.get("entity_id");
  if (rawEntity) {
    try {
      const eid = await resolveOptionalId("entities", rawEntity);
      if (eid) query = query.or(`buyer_entity_id.eq.${eid},seller_entity_id.eq.${eid}`);
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 404 });
    }
  }

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ sale_comps: data });
}

// POST /api/agent/sale-comps — create a sale comp.
// Body: { property_address, property_id?, sale_date?, sale_price?, buyer?,
//         seller?, building_sf?, land_acres?, cap_rate?, property_type?,
//         confidence_level? ("confirmed" | "broker_reported" |
//         "market_estimate" | "rumor" — defaults to "broker_reported"),
//         source?, why_it_matters?, notes? }
// price_per_sf is a generated column (sale_price / building_sf) — do not
// send it. Mirrors app/sale-comps/actions.ts:createSaleComp field-for-field.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const property_address = String(body.property_address || "").trim();
  if (!property_address) {
    return NextResponse.json(
      { error: "property_address is required." },
      { status: 400 }
    );
  }

  let property_id: string | null;
  let buyer_entity_id: string | null;
  let seller_entity_id: string | null;
  try {
    property_id = await resolveOptionalId("properties", body.property_id);
    buyer_entity_id = await resolveOptionalId("entities", body.buyer_entity_id);
    seller_entity_id = await resolveOptionalId("entities", body.seller_entity_id);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  const sale_date = body.sale_date ? String(body.sale_date) : null;
  const sale_price_raw = String(body.sale_price ?? "").trim();
  const buyer = String(body.buyer || "").trim() || null;
  const seller = String(body.seller || "").trim() || null;
  const building_sf_raw = String(body.building_sf ?? "").trim();
  const land_acres_raw = String(body.land_acres ?? "").trim();
  const cap_rate_raw = String(body.cap_rate ?? "").trim();
  const property_type = String(body.property_type || "").trim() || null;
  const confidence_level_raw = String(body.confidence_level || "").trim();
  const confidence_level = CONFIDENCE_LEVELS.includes(confidence_level_raw)
    ? confidence_level_raw
    : "broker_reported";
  const source = String(body.source || "").trim() || null;
  const why_it_matters = String(body.why_it_matters || "").trim() || null;
  const notes = String(body.notes || "").trim() || null;

  const { data, error } = await supabase
    .from("sale_comps")
    .insert({
      property_address,
      property_id,
      sale_date,
      sale_price: sale_price_raw ? Number(sale_price_raw) : null,
      buyer,
      seller,
      buyer_entity_id,
      seller_entity_id,
      building_sf: building_sf_raw ? Number(building_sf_raw) : null,
      land_acres: land_acres_raw ? Number(land_acres_raw) : null,
      cap_rate: cap_rate_raw ? Number(cap_rate_raw) : null,
      property_type,
      confidence_level,
      source,
      why_it_matters,
      notes,
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ sale_comp: data }, { status: 201 });
}

// PATCH /api/agent/sale-comps — edit a sale comp (12/14/2026). Body: { id,
// …any POST field }. Only the fields sent change; "" or null clears one
// (property_address can't be cleared). property_id takes a uuid or PROP-####.
// price_per_sf is generated — never sent.
const TEXT_FIELDS = ["property_address", "buyer", "seller", "property_type", "source", "why_it_matters", "notes"] as const;
const NUMBER_FIELDS = ["sale_price", "building_sf", "land_acres", "cap_rate"] as const;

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
  for (const f of TEXT_FIELDS) {
    if (f in body) patch[f] = String(body[f] ?? "").trim() || null;
  }
  if ("property_address" in patch && !patch.property_address) {
    return NextResponse.json({ error: "property_address can't be blank." }, { status: 400 });
  }
  for (const f of NUMBER_FIELDS) {
    if (f in body) {
      const raw = String(body[f] ?? "").trim();
      if (!raw) patch[f] = null;
      else {
        const n = Number(raw);
        if (Number.isNaN(n)) return NextResponse.json({ error: `${f} must be a number.` }, { status: 400 });
        patch[f] = n;
      }
    }
  }
  if ("sale_date" in body) {
    const v = String(body.sale_date ?? "").trim();
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return NextResponse.json({ error: "sale_date must be YYYY-MM-DD." }, { status: 400 });
    }
    patch.sale_date = v || null;
  }
  if ("confidence_level" in body) {
    const v = String(body.confidence_level ?? "").trim();
    if (!CONFIDENCE_LEVELS.includes(v)) {
      return NextResponse.json(
        { error: `confidence_level must be one of: ${CONFIDENCE_LEVELS.join(", ")}.` },
        { status: 400 }
      );
    }
    patch.confidence_level = v;
  }
  try {
    if ("property_id" in body) patch.property_id = await resolveOptionalId("properties", body.property_id);
    // Comp parties as CRM records (migration 052): uuid or ENT-#### code; "" unlinks.
    if ("buyer_entity_id" in body) patch.buyer_entity_id = await resolveOptionalId("entities", body.buyer_entity_id);
    if ("seller_entity_id" in body) patch.seller_entity_id = await resolveOptionalId("entities", body.seller_entity_id);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Provide at least one field to change." }, { status: 400 });
  }

  const { data, error } = await supabase.from("sale_comps").update(patch).eq("id", id).select().maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: `Sale comp ${id} not found.` }, { status: 404 });
  return NextResponse.json({ sale_comp: data });
}
