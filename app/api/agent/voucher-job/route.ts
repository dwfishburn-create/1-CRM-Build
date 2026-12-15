import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { runVoucherJob } from "@/lib/vouchers";
import { isUuid } from "@/lib/resolveRecordId";

// POST /api/agent/voucher-job — run the CBRE voucher job now (12/14/2026).
// Body: { payment_id?, dry_run? }. Used by the morning sweep right after it
// advances a voucher from Outlook mail, so the next task appears (or the old
// one closes) without waiting for tomorrow's cron. See lib/vouchers.ts.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const paymentId = String(body.payment_id ?? "").trim() || undefined;
  if (paymentId && !isUuid(paymentId)) {
    return NextResponse.json({ error: "payment_id must be a commission payment id (uuid)." }, { status: 400 });
  }
  try {
    return NextResponse.json(await runVoucherJob({ paymentId, dryRun: body.dry_run === true }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
