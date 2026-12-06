import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { provenance } from "@/lib/provenance";
import { bulkCreateRequirements, investorRoster, type RosterRow } from "@/lib/investorRoster";

// /api/agent/requirements/bulk — investor buyer roster (migration 044,
// 12/5/2026, Investment Sales Matching design §3.4).
// GET  ?include_closed=1 — the roster: every investor requirement with its
//      party and send counts (what the .xlsx export holds).
// POST { rows: [...], dry_run?, allow_duplicates?, source_batch_id? } — up to
//      50 requirements, one per investor / buyer group. Run dry_run first.
//      Each row: first_name, last_name, email, phone, title, group_name, plus
//      any requirement field (sides defaults to investor, asset_classes to
//      retail). A party who already has an active/on-hold investor
//      requirement is skipped unless allow_duplicates.

export async function GET(request: NextRequest) {
  try {
    const roster = await investorRoster({ includeClosed: request.nextUrl.searchParams.get("include_closed") === "1" });
    return NextResponse.json({ roster, count: roster.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Lookup failed." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const rows = body.rows;
  if (!Array.isArray(rows) || rows.length === 0) return NextResponse.json({ error: "rows must be a non-empty array." }, { status: 400 });
  if (rows.length > 50) return NextResponse.json({ error: "Up to 50 rows per call — split the load." }, { status: 400 });
  try {
    const out = await bulkCreateRequirements(rows as RosterRow[], {
      dryRun: body.dry_run === true,
      allowDuplicates: body.allow_duplicates === true,
      provenance: provenance(body),
    });
    return NextResponse.json(out, { status: out.dry_run ? 200 : 201 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Load failed." }, { status: 500 });
  }
}
