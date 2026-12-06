import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { listSaleWatch, setSaleWatch, SaleWatchError } from "@/lib/saleWatch";

// /api/agent/sale-watch — the seller watch list (migration 044, 12/5/2026).
// GET  ?tier=a|b|c&limit= — watch-list properties, A first, each with its
//      current owner and latest owner signal.
// POST { property_id (uuid or PROP-####), sale_watch? (a|b|c|null to clear),
//        sale_watch_reason?, sale_watch_since?, sale_watch_review_on?,
//        retail_subtype? } — only the fields present are written; the review
//        task follows the review date.

function fail(e: unknown) {
  const message = e instanceof Error ? e.message : "Request failed.";
  const status = e instanceof SaleWatchError ? 400 : /not found/i.test(message) ? 404 : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  try {
    const properties = await listSaleWatch({ tier: sp.get("tier"), limit: sp.get("limit") ? Number(sp.get("limit")) : undefined });
    return NextResponse.json({ properties, count: properties.length });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body.property_id) return NextResponse.json({ error: "property_id is required." }, { status: 400 });
  const input: Record<string, unknown> = { property_id: String(body.property_id) };
  for (const k of ["sale_watch", "sale_watch_reason", "sale_watch_since", "sale_watch_review_on", "retail_subtype"])
    if (k in body) input[k] = body[k];
  try {
    return NextResponse.json(await setSaleWatch(input as Parameters<typeof setSaleWatch>[0]));
  } catch (e) {
    return fail(e);
  }
}
