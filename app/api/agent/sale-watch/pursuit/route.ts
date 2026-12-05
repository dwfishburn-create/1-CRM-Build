import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { startCsPursuit, SaleWatchError } from "@/lib/saleWatch";

// POST /api/agent/sale-watch/pursuit { property_id, project_code?, note?, dry_run? }
// Turns a watched property into a CS project at Pursuit (10%) once there's a
// real seller conversation (migration 044, 12/5/2026). Refused for a
// colleague's client or a property already in an active CS project.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body.property_id) return NextResponse.json({ error: "property_id is required." }, { status: 400 });
  try {
    const out = await startCsPursuit({
      property_id: String(body.property_id),
      project_code: body.project_code as string | null,
      note: body.note as string | null,
      dry_run: body.dry_run === true,
    });
    return NextResponse.json(out, { status: "dry_run" in out ? 200 : 201 });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Request failed.";
    return NextResponse.json({ error: message }, { status: e instanceof SaleWatchError ? 400 : /not found/i.test(message) ? 404 : 500 });
  }
}
