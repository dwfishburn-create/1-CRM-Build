import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { provenance } from "@/lib/provenance";
import { listSends, logSend, updateSend, SendError } from "@/lib/matchSends";

// /api/agent/requirement-match-sends — offerings sent to a requirement's party
// and the response (migration 044, 12/5/2026, Investment Sales Matching).
//
// GET   ?requirement_id= &property_id= &contact_id= &response= &limit=
//       (ids or display codes)
// POST  { requirement_id, property_id? | offering_label?, contact_id?, sent_on?,
//         sent_by?, channel?, response?, response_on?, response_note?,
//         pass_reason?, activity_id? (uuid or LOG-####), dry_run? }
//       Same requirement + offering + recipient again = a re-send (updates
//       sent_on). A send at no_response gets a Waiting On follow-up task due
//       7 business days out; any other response completes it.
// PATCH { id (uuid or SEND-####), response?, response_on?, response_note?,
//         pass_reason?, channel?, sent_on?, sent_by? }

function fail(e: unknown) {
  const message = e instanceof Error ? e.message : "Request failed.";
  const status = e instanceof SendError ? 400 : /not found/i.test(message) ? 404 : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  try {
    const sends = await listSends({
      requirement_id: sp.get("requirement_id"),
      property_id: sp.get("property_id"),
      contact_id: sp.get("contact_id"),
      response: sp.get("response"),
      limit: sp.get("limit") ? Number(sp.get("limit")) : undefined,
    });
    return NextResponse.json({ sends, count: sends.length });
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
  if (!body.requirement_id) return NextResponse.json({ error: "requirement_id is required." }, { status: 400 });
  try {
    const out = await logSend(
      {
        requirement_id: String(body.requirement_id),
        property_id: body.property_id as string | null,
        offering_label: body.offering_label as string | null,
        contact_id: body.contact_id as string | null,
        sent_on: body.sent_on as string | null,
        sent_by: body.sent_by as string | null,
        channel: body.channel as string | null,
        response: body.response as string | null,
        response_on: body.response_on as string | null,
        response_note: body.response_note as string | null,
        pass_reason: body.pass_reason as string | null,
        activity_id: body.activity_id as string | null,
        dry_run: body.dry_run === true,
      },
      provenance(body)
    );
    return NextResponse.json(out, { status: "dry_run" in out || out.resend ? 200 : 201 });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const id = String(body.id ?? "").trim();
  if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });
  const { id: _id, ...rest } = body;
  void _id;
  try {
    return NextResponse.json(await updateSend(id, rest));
  } catch (e) {
    return fail(e);
  }
}
